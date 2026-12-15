import { createHash } from "node:crypto";
import { CRM_LABEL, ec, hl, locationId, type CrmAccount } from "./highlevel.service";

type Message = {
  id: string;
  contactId: string;
  conversationId: string;
  dateAdded: string;
  direction: string;
  source?: string;
  status?: string;
  body?: string;
  campaignId?: string;
  bulkActionId?: string;
  workflowId?: string;
  meta?: { campaignId?: string; bulkActionId?: string; workflowId?: string };
};
type Options = {
  fecha: string;
  hasta: string;
  origen?: string;
  texto?: string;
  grupo?: string;
  pagina: number;
  limite: number;
};

export function trace(m: Message) {
  return {
    mensaje_id: m.id,
    origen: m.source,
    estado: m.status,
    accion_masiva_id: m.bulkActionId || m.meta?.bulkActionId,
    campana_id: m.campaignId || m.meta?.campaignId,
    flujo_id: m.workflowId || m.meta?.workflowId,
  };
}

export function windowEc(o: Options) {
  const parse = (day: string) => {
    const t = Date.parse(day + "T00:00:00-05:00");
    if (!Number.isFinite(t) || ec(t)?.slice(0, 10) !== day) throw new Error("Fecha inválida");
    return t;
  };
  const start = parse(o.fecha),
    end = parse(o.hasta) + 86400000;
  if (end <= start || end - start > 7 * 86400000) throw new Error("Usa entre 1 y 7 días desde el envío");
  return { start, end };
}

const mass = new Set(["bulk_actions", "campaign", "workflow"]);
const sent = new Set(["sent", "delivered", "read", "opened", "clicked"]);
const delivered = new Set(["delivered", "read", "opened", "clicked"]);
const normalize = (s = "") => s.trim().replace(/\s+/g, " ").toLowerCase();

export function summarize(messages: Message[], o: Options) {
  const { start, end } = windowEc(o);
  const rows = [...new Map(messages.map((m) => [m.id, m])).values()]
    .filter((m) => Date.parse(m.dateAdded) >= start && Date.parse(m.dateAdded) < end)
    .sort((a, b) => Date.parse(a.dateAdded) - Date.parse(b.dateAdded));
  const sources: Record<string, number> = Object.create(null);
  const states: Record<string, number> = Object.create(null);
  const groups = new Map<string, { sample: Message; count: number; people: Set<string> }>();
  const people = new Set<string>(),
    reached = new Set<string>(),
    accepted = new Set<string>();
  const pending = new Map<string, { message: Message; group: string }>();
  const replies = new Map<
    string,
    { conversacion_id: string; grupo: string; envio: string | null; respuesta: string | null; primera_respuesta: string }
  >();
  let attempts = 0;
  for (const m of rows) {
    const t = Date.parse(m.dateAdded);
    if (m.direction === "inbound") {
      const prev = pending.get(m.conversationId);
      if (prev && prev.message.contactId === m.contactId && t > Date.parse(prev.message.dateAdded) && !replies.has(m.contactId)) {
        replies.set(m.contactId, {
          conversacion_id: m.conversationId,
          grupo: prev.group,
          envio: ec(prev.message.dateAdded),
          respuesta: ec(m.dateAdded),
          primera_respuesta: (m.body || "").slice(0, 160),
        });
      }
      continue;
    }
    if (m.direction !== "outbound") continue;
    const source = m.source || "desconocido",
      status = m.status || "desconocido";
    // Un envío masivo posterior interrumpe la atribución al anterior, incluso al filtrar un solo grupo.
    if (mass.has(source) && sent.has(status)) pending.delete(m.conversationId);
    if (t >= start + 86400000) continue;
    sources[source] = (sources[source] || 0) + 1;
    if (o.origen ? source !== o.origen : !mass.has(source)) continue;
    if (o.texto && !normalize(m.body).includes(normalize(o.texto))) continue;
    const info = trace(m);
    const key = createHash("sha256")
      .update(JSON.stringify([source, info.accion_masiva_id, info.campana_id, info.flujo_id, normalize(m.body)]))
      .digest("hex")
      .slice(0, 16);
    if (o.grupo && key !== o.grupo) continue;
    const group = groups.get(key) || { sample: m, count: 0, people: new Set<string>() };
    groups.set(key, group);
    group.count++;
    group.people.add(m.contactId);
    attempts++;
    people.add(m.contactId);
    states[status] = (states[status] || 0) + 1;
    if (delivered.has(status)) reached.add(m.contactId);
    if (sent.has(status)) {
      accepted.add(m.contactId);
      pending.set(m.conversationId, { message: m, group: key });
    }
  }
  const list = [...groups].sort((a, b) => b[1].count - a[1].count);
  const offset = (o.pagina - 1) * o.limite;
  return {
    salientes_del_dia_por_origen: sources,
    intentos: attempts,
    por_estado: states,
    contactos: people.size,
    contactos_enviados: accepted.size,
    contactos_entrega_confirmada: reached.size,
    contactos_con_respuesta_posterior: replies.size,
    criterio:
      "Grupos por origen, referencias disponibles y texto normalizado. Una respuesta posterior por contacto en el mismo chat. No demuestra causalidad, reactivación, intención ni venta. Revisar con crm_mensajes.",
    pagina: o.pagina,
    total_grupos: groups.size,
    grupos: list.slice(offset, offset + o.limite).map(([grupo, g]) => ({
      grupo,
      ...trace(g.sample),
      texto: (g.sample.body || "").slice(0, 160),
      primer_envio: ec(g.sample.dateAdded),
      intentos: g.count,
      contactos: g.people.size,
    })),
    respuestas: [...replies.values()].slice(offset, offset + o.limite),
  };
}

export async function whatsappReport(acc: CrmAccount, o: Options) {
  const { start, end } = windowEc(o);
  const qs = new URLSearchParams({
    locationId: locationId(acc),
    channel: "WhatsApp",
    limit: "1000",
    startDate: new Date(start).toISOString(),
    endDate: new Date(end - 1).toISOString(),
    sortOrder: "asc",
    sortBy: "createdAt",
  });
  const rows: Message[] = [];
  const seen = new Set<string>();
  const began = Date.now();
  for (let page = 0; page < 50 && Date.now() - began < 45000; page++) {
    const data = await hl<{ messages: Message[]; nextCursor?: string; total?: number }>(
      acc,
      "/conversations/messages/export?" + qs,
      { version: "v3" },
    );
    if (
      !Array.isArray(data.messages) ||
      data.messages.some((m) => !m.id || !m.contactId || !m.conversationId || !Number.isFinite(Date.parse(m.dateAdded)))
    ) {
      throw new Error("Exportación incompleta de WhatsApp");
    }
    rows.push(...data.messages);
    if (!data.nextCursor) {
      if (data.total != null && new Set(rows.map((m) => m.id)).size < data.total) break;
      return {
        marca: CRM_LABEL[acc],
        fecha_envio: o.fecha,
        respuestas_hasta: o.hasta,
        consulta_ec: ec(Date.now()),
        mensajes_revisados: rows.length,
        ...summarize(rows, o),
      };
    }
    if (seen.has(data.nextCursor)) break;
    seen.add(data.nextCursor);
    qs.set("cursor", data.nextCursor);
  }
  throw new Error("Exportación parcial. Reduce el periodo de respuestas.");
}
