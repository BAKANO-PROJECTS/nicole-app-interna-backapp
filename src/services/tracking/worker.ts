import { syncMessages, watchMessage } from "./events";
import { randomUUID } from "node:crypto";
import { Claims, Controls, Records } from "../../models/order-tracking.model";
import CustomError from "../../errors/customError.error";
import { current, present, save, claimId, keyOf, slot } from "./board";
import { loadOrder, loadOrders } from "./orders";
import { discover, type Setup } from "./flows";
import { active } from "./control";
import { enroll, findContact } from "./crm";
import { due, ecDay, type TrackingOrder } from "./rules";
import type { Mark } from "./types";

const actor = "Automatización";

async function dispatch(date: string, candidate: TrackingOrder, setup: Setup) {
  const id = candidate.id;
  const order = await loadOrder(date, id);
  if (!order || order.phone !== candidate.phone) return;
  const snapshot = current(date, order, await Records.findById(keyOf(date, id)).lean());
  const stage = due(present(date, order, snapshot, new Date()), date, new Date());
  if (!stage) return;
  const field = slot(stage);
  const started = await save(snapshot, {
    [field]: { state: "processing", by: actor, at: new Date().toISOString() },
  }, actor, "verificar:" + stage);
  const _id = claimId(date, order.phone, field);
  const attempt = randomUUID();
  let result: Mark;
  let claimed = false;
  let requested = false;
  try {
    const contact = await findContact(order.phone, order.name, stage, date, order.id);
    const [updated, saved, enabled] = await Promise.all([
      loadOrder(date, id), Records.findById(snapshot._id).lean(), active(date, setup.key),
    ]);
    // Conservar la etapa previa para volver a evaluar la ventana y la situación del pedido.
    if (!enabled || !updated || updated.name !== order.name || saved?.version !== started.version ||
        due(present(date, updated, snapshot, new Date()), date, new Date()) !== stage) {
      throw new CustomError("Cambió el pedido o la automatización. Revisa antes de reintentar.", 409);
    }
    try {
      await Claims.updateOne({ _id, attempt: "rejected" }, { $set: { owner: id, at: new Date(), attempt } }, { upsert: true });
      claimed = true;
    } catch (e: any) {
      if (e?.code !== 11000) throw e;
      throw new CustomError("Ya se reservó este aviso para el celular. Verifica el historial y registra el envío.", 409);
    }
    requested = true;
    const at = new Date().toISOString();
    result = await enroll(contact, setup.ids[stage]);
    if (result.state !== "error") await watchMessage(date, id + ":" + field, stage, contact, at);
  } catch (e) {
    result = {
      state: requested ? "unknown" : "error",
      detail: e instanceof CustomError ? e.message : "No se pudo completar la operación. Revisa en el CRM.",
    };
  }
  if (claimed && result.state === "error") {
    // Conservar la auditoría y liberar solo rechazos definitivos. Nunca reintentar un timeout.
    await Claims.updateOne({ _id, attempt }, { $set: { attempt: "rejected" } });
  }
  await Records.updateOne({ _id: started._id, ["history." + field + ".state"]: "processing" }, {
    $set: { ["history." + field]: { ...result, by: actor, at: new Date().toISOString() } },
    $inc: { version: 1 }, $push: { audit: { at: new Date(), by: actor, action: stage + ":" + result.state, detail: setup.ids[stage] + " " + (result.detail || "") } },
  });
  return result.state;
}

export async function runTracking() {
  if (process.env.VERCEL_ENV !== "production") return { mode: "manual" };
  const [summary] = await Promise.all([dispatchDue(), syncMessages()]);
  return summary;
}

async function dispatchDue() {
  const now = new Date();
  const date = ecDay(now);
  const hour = new Date(+now - 18000000).toISOString().slice(11, 16);
  if (hour < "08:00" || hour > "20:00" || process.env.VERCEL_ENV !== "production" ||
      !(await Controls.exists({ _id: date, active: true }))) return { mode: "manual" };
  const setup = await discover(true);
  if (!(await active(date, setup.key))) return { mode: "paused" };
  const [orders, records] = await Promise.all([loadOrders(date), Records.find({ date }).select("-audit").lean()]);
  const saved = new Map(records.map(r => [r._id, r]));
  const queue = orders.filter(o => due(present(date, o, current(date, o, saved.get(keyOf(date, o.id))), now), date, now));
  const summary = { mode: "auto", due: queue.length, accepted: 0, review: 0 };
  // Separar admisiones al CRM y acotar la duración de cada lote.
  for (const order of queue.slice(0, 18)) {
    if (Date.now() - +now > 45000) break;
    try {
      const state = await dispatch(date, order, setup);
      if (state === "accepted") summary.accepted++;
      else if (state) summary.review++;
    } catch {
      summary.review++;
    }
  }
  return summary;
}
