import { Schema, model } from "mongoose";
import { z } from "zod";
import { receipt } from "./receipts";
import { stages } from "./flows";
import type { Board, Stage, Mark } from "./types";

interface Event {
  _id: string;
  scope: string;
  stage: Stage;
  contactId: string;
  messageId?: string;
  at: string;
  delivery?: Mark["delivery"];
  deliveryAt?: string;
  next?: Date | null;
}
const Events = model<Event>("TrackingReceipt", new Schema<Event>({
  _id: String, stage: String, contactId: String, at: String, messageId: String,
  delivery: String, deliveryAt: String, scope: { type: String, index: true },
  next: { type: Date, index: true },
}, { versionKey: false }));

export async function watchMessage(scope: string, subject: string, stage: Stage, contactId: string, at: string) {
  await Events.updateOne({ _id: scope + ":" + subject }, {
    $set: { scope, stage, contactId, at, next: new Date(), delivery: "unknown" },
    $unset: { messageId: 1, deliveryAt: 1 },
  }, { upsert: true });
}

export async function syncMessages() {
  const now = Date.now();
  const pending = await Events.find({ next: { $lte: new Date(now), $ne: null } }).sort({ next: 1 }).limit(20).lean();
  for (const e of pending) {
    if (Date.now() - now > 20000) break;
    const age = now - Date.parse(e.at);
    const result = await receipt(e.contactId, e.stage, e.at, e.messageId).catch(() => null);
    const known = result && result.delivery !== "unknown" ? result : null;
    const stop = age > 48 * 3600000 || ["read", "failed"].includes(known?.delivery || "") ||
      (!known && !e.messageId && age > 30 * 60000);
    const wait = (age < 600000 ? 1 : age < 3600000 ? 5 : 60) * 60000;
    await Events.updateOne({ _id: e._id, at: e.at, next: e.next }, {
      $set: { ...(known || {}), next: stop ? null : new Date(Date.now() + wait) },
    });
  }
}

export async function dayReceipts(date: string) {
  const entries = await Events.find({ scope: date }).select("_id delivery deliveryAt").lean();
  return new Map(entries.map(e => [e._id, { delivery: e.delivery, deliveryAt: e.deliveryAt }]));
}

// Pruebas realizadas con el mismo cliente de HighLevel durante la puesta en marcha.
// La evidencia no autoriza envíos y solo corresponde a esta versión exacta de los flujos.
export function externalTrials(key: string): NonNullable<Board["trials"]> {
  if (!key || process.env.TRACKING_VERIFIED_SETUP !== key) return [];
  try {
    const rows = z.array(z.object({
      stage: z.enum(["production", "pickup", "route", "thanks"]),
      mark: z.object({ state: z.literal("accepted"), at: z.string().datetime(),
        delivery: z.enum(["delivered", "read"]), deliveryAt: z.string().datetime() }),
    })).length(4).parse(JSON.parse(process.env.TRACKING_TRIAL_RECEIPTS || "[]"));
    return stages.every(s => rows.some(r => r.stage === s)) ? rows : [];
  } catch { return []; }
}

export async function testReceipts(key: string) {
  const trials = new Map(externalTrials(key).map(t => [t.stage, t.mark]));
  if (key) {
    const entries = await Events.find({ scope: "test:" + key }).lean();
    for (const e of entries) trials.set(e.stage, {
      state: "accepted", at: e.at, delivery: e.delivery, deliveryAt: e.deliveryAt,
    });
  }
  return Array.from(trials, ([stage, mark]) => ({ stage, mark }));
}
