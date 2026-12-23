import { hl, locationId } from "../mcp/highlevel.service";
import type { Mark, Stage } from "./types";

type Receipt = {
  delivery: NonNullable<Mark["delivery"]>;
  deliveryAt?: string;
  messageId?: string;
};

interface Conversation {
  id: string;
  locationId: string;
  contactId: string;
}

interface Message extends Conversation {
  conversationId?: string;
  source: string;
  direction: string;
  messageType: string;
  dateAdded: string;
  dateUpdated?: string;
  body?: string;
  status?: string;
}

interface Page {
  messages: Message[];
  nextPage: boolean;
  lastMessageId?: string;
}

const phrases: Record<Stage, string> = {
  production: "hoy es el dia de su pedido de nicole pastry y ya esta en produccion",
  pickup: "su pedido de nicole pastry ya esta listo",
  route: "su pedido de nicole pastry ya va en camino",
  thanks: "muchas gracias por elegir nicole pastry",
};

const validId = (id: string) => typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);

function matches(message: Message, contactId: string, stage: Stage, attempt: number): boolean {
  const elapsed = Date.parse(message.dateAdded) - attempt;
  if (!validId(message.id) || message.locationId !== locationId("nicole") || message.contactId !== contactId ||
      message.direction !== "outbound" || message.messageType !== "TYPE_WHATSAPP" || message.source !== "workflow" ||
      !Number.isFinite(elapsed) || elapsed < -15000 || elapsed > 600000 || !message.body) return false;
  // Los nombres y la puntuación cambian. La frase distintiva se exige completa, en orden.
  const text = message.body.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ");
  return (" " + text + " ").includes(" " + phrases[stage] + " ");
}

function statusOf(status?: string): Receipt["delivery"] {
  switch (status) {
    case "scheduled":
    case "pending":
    case "queued": return "queued";
    case "sent":
    case "delivered":
    case "read": return status;
    case "undelivered":
    case "failed": return "failed";
    default: return "unknown";
  }
}

function summarize(message: Message): Receipt {
  const result: Receipt = { delivery: statusOf(message.status), messageId: message.id };
  // Última actualización reportada por HighLevel. No equivale al instante de lectura o entrega.
  const updated = Date.parse(message.dateUpdated || "");
  if (updated >= Date.parse(message.dateAdded)) result.deliveryAt = new Date(updated).toISOString();
  return result;
}

async function search(contactId: string, stage: Stage, attempt: number): Promise<Message | undefined> {
  const location = locationId("nicole");
  const query = new URLSearchParams({ locationId: location, contactId, limit: "10" });
  const { conversations, total } = await hl<{ conversations: Conversation[]; total?: number }>(
    "nicole", `/conversations/search?${query}`
  );
  if (!Array.isArray(conversations) || conversations.length >= 10 || Number(total) > conversations.length) return;
  let found: Message | undefined;
  for (const thread of conversations) {
    if (!validId(thread.id) || thread.locationId !== location || thread.contactId !== contactId) return;
    const params = new URLSearchParams({ limit: "100", type: "TYPE_WHATSAPP" });
    // No atribuir un acuse si se trunca la búsqueda antes de cubrir todo el intervalo.
    for (let index = 0; index < 3; index++) {
      const { messages: page } = await hl<{ messages: Page }>("nicole", `/conversations/${thread.id}/messages?${params}`);
      if (!Array.isArray(page?.messages) || typeof page.nextPage !== "boolean") return;
      let pastWindow = false;
      for (const message of page.messages) {
        const created = Date.parse(message.dateAdded);
        if (!Number.isFinite(created) || (message.conversationId && message.conversationId !== thread.id)) return;
        if (created < attempt - 15000) pastWindow = true;
        if (!matches(message, contactId, stage, attempt)) continue;
        if (found && found.id !== message.id) return;
        found = message;
      }
      if (pastWindow || !page.nextPage) break;
      if (index === 2 || !page.lastMessageId || params.get("lastMessageId") === page.lastMessageId) return;
      params.set("lastMessageId", page.lastMessageId);
    }
  }
  return found;
}

export async function receipt(contactId: string, stage: Stage, at: string, messageId?: string): Promise<Receipt> {
  const unknown: Receipt = { delivery: "unknown" };
  const attempt = Date.parse(at);
  if (!validId(contactId) || !Number.isFinite(attempt) || !Object.hasOwn(phrases, stage)) return unknown;
  try {
    if (messageId !== undefined) {
      if (!validId(messageId)) return unknown;
      const { message } = await hl<{ message: Message }>("nicole", `/conversations/messages/${messageId}`);
      if (message?.id !== messageId || !matches(message, contactId, stage, attempt)) return unknown;
      return summarize(message);
    }
    const found = await search(contactId, stage, attempt);
    return found ? summarize(found) : unknown;
  } catch {
    return unknown;
  }
}
