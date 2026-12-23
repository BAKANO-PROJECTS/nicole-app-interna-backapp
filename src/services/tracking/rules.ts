import type { Mark, Stage, TrackingRow } from "./types";

export interface TrackingOrder extends Pick<TrackingRow,
  "id" | "code" | "time" | "type" | "branch" | "name" | "phone" |
  "recipient" | "responsible" | "balance" | "production"> {
  storeReady: boolean;
  storeReadyAt?: string;
  storeIssue?: boolean;
  posDelivered: boolean;
  posDeliveredAt?: string;
  skipProduction?: boolean;
  differentRecipient?: boolean;
}

export interface History {
  paused?: boolean;
  readyAt?: string;
  deliveredAt?: string;
  m1?: Mark;
  m2?: Mark;
  thanks?: Mark;
}

const MINUTE = 60000;
const ecTime = (now: Date) => new Date(now.getTime() - 300 * MINUTE);
export const ecDay = (now: Date): string => ecTime(now).toISOString().slice(0, 10);
const hhmm = (now: Date) => ecTime(now).toISOString().slice(11, 16);
const sent = (mark: Mark) => mark.state === "manual" || mark.state === "accepted";
const canRecord = (mark: Mark) => mark.state !== "manual" && mark.state !== "processing";
const validPhone = (phone: string) => /^\+5939\d{8}$/.test(phone) && phone !== "+593999999999";

function scheduleThanks(deliveredAt: string, date: string) {
  const delivered = Date.parse(deliveredAt);
  const open = Date.parse(date + "T08:00:00-05:00");
  const close = Date.parse(date + "T20:00:00-05:00");
  if (!Number.isFinite(delivered) || ecDay(new Date(delivered)) !== date) return;
  // Adelantar cerca del cierre dejando margen al cron sin bajar de una hora.
  const ideal = Math.min(delivered + 90 * MINUTE, close - 5 * MINUTE);
  const dueAt = Math.max(ideal, delivered + 60 * MINUTE, open);
  if (dueAt <= close && dueAt <= delivered + 120 * MINUTE) return new Date(dueAt).toISOString();
}

function eligible(row: TrackingRow, date: string, now: Date, state: "pending" | "error"): Stage | undefined {
  if (row.paused || !validPhone(row.phone) || !row.name.trim() || date !== ecDay(now)) return;
  const time = hhmm(now);
  if (time < "08:00" || time > "20:00") return;
  if ([row.m1, row.m2, row.thanks].some(m => m.state === "processing")) return;
  if (row.delivered && !row.deliveredAt) return;
  if (row.deliveredAt) {
    if (sent(row.m2) && row.thanks.state === state && row.thanksDue &&
        now.getTime() >= Date.parse(row.thanksDue) &&
        now.getTime() <= Date.parse(row.deliveredAt) + 120 * MINUTE) return "thanks";
    return;
  }
  if (row.readyAt) {
    if (sent(row.m1) && row.m2.state === state && Date.parse(row.readyAt) <= now.getTime()) {
      return row.type === "retiro" ? "pickup" : "route";
    }
    return;
  }
  if (row.m1.state === state && row.m2.state === "pending" &&
      time >= "08:30" && time <= "09:30" && (!row.time || time < row.time) &&
      ["IN_PROCESS", "FINISHED"].includes(row.production)) return "production";
}

export function due(row: TrackingRow, date: string, now: Date): Stage | undefined {
  return eligible(row, date, now, "pending");
}

export function retryStage(row: TrackingRow, date: string, now: Date): Stage | undefined {
  return eligible(row, date, now, "error");
}

// Los bloqueos derivados se calculan al leer, sin ocultar envíos previos o resultados inciertos.
function mark(saved: Mark | undefined, reason?: string): Mark {
  if (reason && (!saved || ["pending", "error"].includes(saved.state))) {
    return { ...saved, state: "blocked", detail: reason };
  }
  return saved || { state: "pending" };
}

export function makeRow(order: TrackingOrder, history: History, date: string, now: Date): TrackingRow {
  const { storeReady, storeReadyAt, storeIssue, posDelivered, posDeliveredAt, skipProduction,
    differentRecipient, ...summary } = order;
  const today = ecDay(now);
  const readyAt = history.readyAt || (storeReady ? storeReadyAt : undefined);
  const deliveredAt = history.deliveredAt || (posDelivered ? posDeliveredAt : undefined);
  const delivered = !!deliveredAt || posDelivered;
  const thanksDue = deliveredAt && scheduleThanks(deliveredAt, date);
  const alerts: string[] = [];
  const invalid = !validPhone(order.phone) ? "Sin celular válido. Avisar a la tienda." :
    !order.name.trim() ? "Verificar el nombre del comprador." : undefined;
  const issue = storeIssue ? "Revisar novedad en el despacho." : undefined;
  const ended = delivered ? "La entrega ya se confirmó." : undefined;
  const direct = skipProduction ? "Pedido directo de tienda, sin producción." : undefined;
  const late = delivered && !thanksDue ? (deliveredAt ?
    "Sin margen para agradecer dentro del horario. Revisar con Mauro." :
    "Entrega registrada en tienda sin hora. Revisar antes de agradecer.") : undefined;

  const row: TrackingRow = {
    ...summary, alerts, actions: [], paused: !!history.paused, readyAt, delivered, deliveredAt, thanksDue,
    m1: mark(history.m1, ended || invalid || issue || direct || (readyAt ? "Ya está listo o en camino." : undefined)),
    m2: mark(history.m2, ended || invalid || issue),
    thanks: mark(history.thanks, invalid || late || issue),
  };
  if (invalid) alerts.push(invalid);
  if (differentRecipient) alerts.push("Recibe otra persona. Avisar al comprador.");
  if (order.balance > 0) alerts.push(`Cobro pendiente de $${order.balance.toFixed(2)}. Confirmar antes de entregar.`);
  if (issue) alerts.push(issue);
  if (late && !sent(row.thanks)) alerts.push(late);
  if (!row.time) alerts.push("Sin hora programada.");
  if (direct && !readyAt && !delivered) alerts.push(direct);
  if (readyAt && !delivered && !sent(row.m1) && !sent(row.m2)) {
    alerts.push("Falta el primer aviso. Verificar la conversación antes de registrar M2.");
  }
  if (delivered && !sent(row.m2) && !sent(row.thanks)) alerts.push("Falta verificar el segundo aviso.");
  if (date === today && !delivered && !readyAt && !sent(row.m1) && !direct) {
    if (hhmm(now) > "09:30" || (row.time && hhmm(now) >= row.time)) alerts.push("Terminó la ventana de producción.");
    else if (!["IN_PROCESS", "FINISHED"].includes(row.production)) alerts.push("Producción sin confirmar.");
  }
  if (deliveredAt && thanksDue && !sent(row.thanks) && now.getTime() > Date.parse(deliveredAt) + 120 * MINUTE) {
    alerts.push("Venció el plazo de agradecimiento.");
  }
  if (date < today) return row;
  row.actions.push(row.paused ? "resume" : "pause");
  if (date > today) return row;

  if (!delivered) {
    if (!readyAt && !issue) row.actions.push(order.type === "delivery" ? "depart" : "ready");
    row.actions.push("delivered");
  }
  // Son constancias de mensajes ya enviados en el CRM, incluso tras cerrar la ventana.
  if (validPhone(row.phone)) {
    if (canRecord(row.m1)) row.actions.push("manual1");
    if ((readyAt || delivered) && canRecord(row.m2)) row.actions.push("manual2");
    if (delivered && sent(row.m2) && canRecord(row.thanks)) row.actions.push("manual3");
  }
  if (retryStage(row, date, now)) row.actions.push("retry");
  return row;
}
