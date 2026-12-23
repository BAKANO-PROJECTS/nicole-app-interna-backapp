import { dayReceipts } from "./events";
import { createHash } from "node:crypto";
import { Claims, Records } from "../../models/order-tracking.model";
import CustomError from "../../errors/customError.error";
import { loadOrder, loadOrders } from "./orders";
import { ecDay, makeRow, retryStage, type History, type TrackingOrder } from "./rules";
import { connection, type Operator } from "./control";
import type { Stage, Action, Board, TrackingRow } from "./types";

export type Slot = "m1" | "m2" | "thanks";
export const slot = (s: Stage): Slot => s === "production" ? "m1" : s === "thanks" ? "thanks" : "m2";
export const digest = (s: string) => createHash("sha256").update(s).digest("hex");
export const keyOf = (date: string, id: string) => date + ":" + id;
export const claimId = (date: string, phone: string, field: Slot) => digest([date, phone, field].join(":"));
export const slots: Slot[] = ["m1", "m2", "thanks"];
export const changed = () => new CustomError("El pedido cambió. Actualiza la lista y vuelve a verificarlo.", 409);

export interface Snapshot {
  _id: string;
  version: number;
  destination: string;
  history: History;
}

export function current(date: string, order: TrackingOrder, saved?: Snapshot | null): Snapshot {
  return saved || {
    _id: keyOf(date, order.id), version: 0, history: {},
    destination: digest([order.phone, order.type, order.branch].join("|")),
  };
}

export function present(date: string, order: TrackingOrder, saved: Snapshot, now: Date): TrackingRow {
  const row = makeRow(order, saved.history, date, now);
  if (saved.destination !== current(date, order).destination) {
    row.alerts.push("El destino o la modalidad cambiaron. Revisar y continuar de forma manual.");
    row.paused = true;
    row.actions = row.actions.filter(a => a.startsWith("manual") || a === "delivered");
  }
  for (const field of slots) {
    const mark = row[field];
    if (mark.state === "processing" && mark.at && +now - Date.parse(mark.at) > 300000) {
      row[field] = { ...mark, state: "unknown", detail: "No se recibió confirmación. Concilia el aviso en el CRM." };
      if (date === ecDay(now)) row.actions.push(({ m1: "manual1", m2: "manual2", thanks: "manual3" } as const)[field]);
    }
  }
  return row;
}

export async function save(snapshot: Snapshot, patch: History, by: string, action: string, detail?: string) {
  const { _id, version, destination } = snapshot;
  const history = { ...snapshot.history, ...patch };
  try {
    const result = await Records.updateOne({ _id, version }, {
      $set: { history, destination, date: _id.slice(0, 10) },
      $inc: { version: 1 }, $push: { audit: { by, action, detail, at: new Date() } },
    }, { upsert: version === 0 });
    if (!result.matchedCount && !result.upsertedCount) throw changed();
    return { _id, version: version + 1, history, destination };
  } catch (e: any) {
    if (e?.code === 11000) throw changed();
    throw e;
  }
}

export async function board(date: string, user: Operator): Promise<Board> {
  const [orders, config, records, receipts] = await Promise.all([
    loadOrders(date, user.seller), connection(date, user.manager),
    Records.find({ date }).select("-audit").lean(), dayReceipts(date),
  ]);
  const now = new Date();
  const saved = new Map(records.map(r => [r._id, r]));
  const counts = new Map<string, number>();
  for (const o of orders) counts.set(o.phone, (counts.get(o.phone) || 0) + 1);
  const rows = orders.map(o => {
    const row = present(date, o, current(date, o, saved.get(keyOf(date, o.id))), now);
    for (const field of slots) {
      const update = receipts.get(keyOf(date, o.id) + ":" + field);
      if (update && ["accepted", "unknown", "manual"].includes(row[field].state)) {
        row[field] = { ...row[field], ...update };
      }
    }
    if (o.phone && counts.get(o.phone)! > 1) row.alerts.push("Celular repetido. Revisar juntos los pedidos y conciliar en el CRM.");
    if (!config.live) row.actions = row.actions.filter(a => a !== "retry");
    return row;
  });
  return { ...config, date, today: ecDay(now), rows };
}

export async function record(date: string, id: string, action: Action, user: Operator) {
  const at = new Date();
  const order = await loadOrder(date, id, user.seller);
  if (!order) throw new CustomError("Pedido no disponible.", 404);
  const snap = current(date, order, await Records.findById(keyOf(date, id)).lean());
  const row = present(date, order, snap, at);
  if (!row.actions.includes(action)) throw changed();
  const by = user.name;
  const when = at.toISOString();
  let patch: History;
  if (action === "pause" || action === "resume") patch = { paused: action === "pause" };
  else if (action === "ready" || action === "depart") patch = { readyAt: when };
  else if (action === "delivered") patch = { deliveredAt: when };
  else if (action === "retry") {
    const stage = retryStage(row, date, at);
    if (!stage || !(await connection(date, false)).live) throw changed();
    patch = { [slot(stage)]: { state: "pending", at: when, by } };
  } else {
    const field = ({ manual1: "m1", manual2: "m2", manual3: "thanks" } as const)[action];
    const _id = claimId(date, order.phone, field);
    // También se reserva el teléfono cuando se concilia un aviso enviado fuera de la app.
    await Claims.updateOne({ _id }, { $set: { attempt: "manual" }, $setOnInsert: { owner: id, at } }, { upsert: true });
    patch = { [field]: { state: "manual", at: when, by } };
  }
  await save(snap, patch, by, action);
}
