import { matchesName, provesOrder } from "./buyer";
import CustomError from "../../errors/customError.error";
import { normalizeEcPhone } from "../../utils/phone.utils";
import { ec, hl, locationId } from "../mcp/highlevel.service";
import type { Mark, Stage } from "./types";

interface Contact {
  id: string;
  locationId: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  dnd?: boolean;
  dndSettings?: Record<string, { status: string }>;
}

interface Conversation {
  id: string;
  contactId: string;
  locationId: string;
}

interface Message {
  contactId?: string;
  messageType: string;
  dateAdded: string;
  direction: string;
  body?: string;
}

interface Page {
  messages: Message[];
  lastMessageId?: string;
  nextPage: boolean;
}

const validId = (id: string) => typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
const conflict = (message: string) => new CustomError(message, 409);
const historyError = () => conflict("No se pudo verificar todo el historial de WhatsApp. Revisar en el CRM.");

function fold(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z]+/g, " ").trim();
}

function validateBuyer(contact: Contact, phone: string, name: string) {
  // El lookup también incluye teléfonos secundarios, pero el flujo enviará al principal.
  if (!validId(contact.id) || contact.locationId !== locationId("nicole") ||
      normalizeEcPhone(contact.phone) !== normalizeEcPhone(phone)) {
    throw conflict("Verifica que el celular sea el principal del contacto de Nicole.");
  }
  const blocked = Object.entries(contact.dndSettings ?? {}).some(([key, channel]) =>
    key.toLowerCase() === "whatsapp" && channel?.status?.toLowerCase() !== "inactive"
  );
  if (contact.dnd || blocked) throw conflict("El contacto tiene activado No molestar para WhatsApp.");
  const first = contact.firstName?.normalize("NFC").trim() || "";
  if (!/^[\p{L} .’'-]{2,60}$/u.test(first) || !/\p{L}/u.test(first)) {
    throw conflict("Revisa el nombre del contacto en el CRM. Debe estar completo y sin emojis.");
  }
  return !name || matchesName(name, first, contact.lastName);
}

// Un M2 distinto o un aviso posterior también impiden volver a una etapa anterior.
function alreadyNotified(body: string, stage: Stage) {
  const text = fold(body);
  if (/pedido agradecimiento|gracias por elegir nicole pastry|esperamos que disfrute su pedido/.test(text)) return true;
  if (stage === "thanks") return false;
  if (/pedido listo retiro|pedido en camino|ya (esta listo|va en camino)|le espera en la tienda que eligio|nuestro motorizado le contactara/.test(text)) return true;
  return stage === "production" &&
    /pedido hoy produccion|hoy es el dia de su pedido|ya esta en produccion/.test(text);
}

interface Evidence { buyer: string; link?: string; code?: string; matched: boolean; contactId: string }
async function checkThread(id: string, date: string, stage: Stage, proof: Evidence) {
  const query = new URLSearchParams({ limit: "100", type: "TYPE_WHATSAPP" });
  // HighLevel pagina hacia atrás. Si no alcanzamos el inicio del día, no arriesgar un duplicado.
  for (let count = 0; count < 3; count++) {
    const { messages: page } = await hl<{ messages: Page }>("nicole", `/conversations/${id}/messages?${query}`);
    if (!Array.isArray(page?.messages) || typeof page.nextPage !== "boolean") throw historyError();
    let reachedYesterday = false;
    for (const message of page.messages) {
      const day = ec(message.dateAdded)?.slice(0, 10);
      if (!day) throw historyError();
      if (!proof.matched && message.contactId === proof.contactId && /whatsapp/i.test(message.messageType) &&
          Date.parse(message.dateAdded) >= Date.parse(date) - 45 * 86400000) {
        proof.matched = provesOrder(message.body || "", message.direction === "inbound", proof.buyer, proof.link, proof.code);
      }
      if (day < date) reachedYesterday = true;
      if (day === date && message.direction === "outbound" && /whatsapp/i.test(message.messageType) &&
          alreadyNotified(message.body || "", stage)) {
        throw conflict("Ya hay un aviso de esta etapa o posterior en WhatsApp. Revisa y registra el envío manual.");
      }
    }
    if (reachedYesterday || !page.nextPage) return;
    if (!page.lastMessageId || query.get("lastMessageId") === page.lastMessageId) throw historyError();
    query.set("lastMessageId", page.lastMessageId);
  }
  throw historyError();
}

async function checkHistory(contactId: string, date: string, stage: Stage, proof: Evidence) {
  const location = locationId("nicole");
  const query = new URLSearchParams({ locationId: location, contactId, limit: "10" });
  const { conversations, total } = await hl<{ conversations: Conversation[]; total?: number }>(
    "nicole", `/conversations/search?${query}`
  );
  if (!Array.isArray(conversations) || conversations.length >= 10 || Number(total) > conversations.length) {
    throw historyError();
  }
  for (const conversation of conversations) {
    if (!validId(conversation.id) || conversation.contactId !== contactId || conversation.locationId !== location) {
      throw historyError();
    }
    await checkThread(conversation.id, date, stage, proof);
  }
}

export async function findContact(phone: string, name: string, stage: Stage, date: string, orderId?: string): Promise<string> {
  if (!/^\+5939\d{8}$/.test(phone) || phone === "+593999999999") {
    throw conflict("Se requiere un celular ecuatoriano válido.");
  }
  try {
    const query = new URLSearchParams({ locationId: locationId("nicole"), phone, limit: "2" });
    const { contacts, nextCursor } = await hl<{ contacts: Contact[]; nextCursor?: string }>(
      "nicole", `/contacts/lookup?${query}`, { version: "v3" }
    );
    if (!Array.isArray(contacts)) throw conflict("No se pudo validar la respuesta del CRM.");
    if (!contacts.length) throw conflict("No hay un contacto con ese celular en el CRM de Nicole.");
    if (contacts.length !== 1 || nextCursor) throw conflict("Hay varios contactos con ese celular. Revisar en el CRM.");
    const contact = contacts[0];
    const proof: Evidence = { matched: validateBuyer(contact, phone, name), contactId: contact.id, buyer: name };
    if (!proof.matched && orderId) {
      const { models } = await import("../../models");
      const order = await models.orders.findById(orderId).select("clientLink.token webOrder.code").lean();
      proof.link = order?.clientLink?.token;
      proof.code = order?.webOrder?.code;
    }
    const mismatch = () => conflict("El nombre no coincide y falta confirmar el pedido en el chat.");
    if (!proof.matched && !orderId) throw mismatch();
    // Nombre vacío reservado para la prueba interna con un contacto elegido por el administrador.
    if (name !== "") await checkHistory(contact.id, date, stage, proof);
    if (!proof.matched) throw mismatch();
    return contact.id;
  } catch (error) {
    if (error instanceof CustomError) throw error;
    throw conflict("No se pudo verificar el contacto o su historial. Revisa la conexión y los permisos del CRM.");
  }
}

export async function enroll(contactId: string, workflowId: string): Promise<Mark> {
  const unknown: Mark = { state: "unknown", detail: "Ingreso sin confirmar. Revisar en el CRM antes de repetir." };
  const rejected: Mark = { state: "error", detail: "El CRM rechazó el ingreso. Verifica el contacto y el flujo publicado." };
  const token = process.env.HIGHLEVEL_PIT;
  if (!token || !validId(contactId) || !validId(workflowId)) {
    return { state: "error", detail: "Falta la configuración del CRM o un identificador válido." };
  }
  try {
    const response = await fetch(`https://services.leadconnectorhq.com/contacts/${contactId}/workflow/${workflowId}`, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${token}`,
        Version: "v3",
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: "{}",
      signal: AbortSignal.timeout(15000),
    });
    if ([401, 403].includes(response.status)) {
      return { state: "error", detail: "Revisa el acceso de Nicole y el permiso contacts.write en el CRM." };
    }
    if (response.status === 429) return { state: "error", detail: "El CRM alcanzó el límite de solicitudes." };
    if ([400, 404, 422].includes(response.status)) return rejected;
    if (!response.ok) return unknown;
    const result = await response.json();
    const accepted = result.succeeded ?? result.succeded;
    if (accepted === false) return rejected;
    if (accepted !== true) return unknown;
    return { state: "accepted", detail: "Ingreso al flujo aceptado. La entrega por WhatsApp se verifica en el CRM." };
  } catch {
    return unknown;
  }
}
