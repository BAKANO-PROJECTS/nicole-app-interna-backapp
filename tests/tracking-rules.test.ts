import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import mongoose from "mongoose";
import { models } from "../src/models";
import { loadOrder, loadOrders, trackingOrder } from "../src/services/tracking/orders";
import { due, ecDay, makeRow, retryStage, type History } from "../src/services/tracking/rules";

const date = "2026-12-24";
const at = (time: string) => new Date(date + "T" + time + ":00-05:00");
const iso = (time: string) => at(time).toISOString();
const base = {
  _id: "1234567890abcdef12345678",
  customerName: "Persona que recibe", customerPhone: "0991234567",
  deliveryTime: "11:00", deliveryType: "retiro" as const, branch: "Centro",
  responsible: "Ana", totalValue: 32.55, productionStage: "IN_PROCESS",
};
const order = trackingOrder(base);
const accepted = { state: "accepted" as const };
const manual = { state: "manual" as const };
const error = { state: "error" as const };
const ready = { m1: accepted, readyAt: iso("10:30") };
const delivered = { ...ready, m2: accepted, deliveredAt: iso("11:00") };
const row = (h: History, time: string, o = order) => makeRow(o, h, date, at(time));
const stage = (h: History, time: string, o = order) => due(row(h, time, o), date, at(time));

test("El comprador recibe el aviso aunque el pedido sea un regalo", () => {
  const buyer = { name: "Comprador", phone: "+593 98-123-4567" };
  const gift = trackingOrder({
    ...base, clientLink: { buyer }, webOrder: { code: "NP-009" },
    payments: [
      { monto: 30.50, status: "PAID", forma_cobro: "TRA" },
      { monto: 1, status: "ERROR", forma_cobro: "TC" },
      { monto: 1, status: "PAID", forma_cobro: "CR" },
    ],
  });
  assert.equal(gift.name, buyer.name);
  assert.equal(gift.recipient, base.customerName);
  assert.equal(gift.phone, "+593981234567");
  assert.equal(gift.balance, 2.05);
  assert.equal(gift.code, "NP-009");
  assert.match(row({}, "08:10", gift).alerts.join(" "), /otra persona.*2\.05/);
  assert.equal(trackingOrder({ ...base, webOrder: { buyer } }).phone, gift.phone);
  assert.equal(trackingOrder({ ...base, webOrder: { buyer: { name: "Ana" } } }).phone, "");
});

test("Sin celular ecuatoriano válido no se automatiza ni se usa el teléfono de quien recibe", () => {
  for (const phone of ["", "9999999999", "0999999999", "+593999999999", "042222222", "0981234567 ext 1"]) {
    const gift = trackingOrder({ ...base, clientLink: { buyer: { phone, name: "Ana" } } });
    assert.equal(gift.phone, "");
    assert.equal(stage({}, "08:05", gift), undefined);
    assert.equal(stage(ready, "10:31", gift), undefined);
    assert.equal(stage(delivered, "12:35", gift), undefined);
    assert.ok(row({}, "08:05", gift).actions.includes("delivered"));
  }
});

test("M1 requiere avance real, fecha de hoy y su ventana en Ecuador", () => {
  assert.equal(ecDay(new Date("2026-12-25T04:59Z")), date);
  assert.equal(stage({}, "07:59"), undefined);
  assert.equal(stage({}, "08:29"), undefined);
  assert.equal(stage({}, "08:30"), "production");
  assert.equal(stage({}, "09:30", { ...order, production: "FINISHED" }), "production");
  assert.equal(stage({}, "09:31"), undefined);
  assert.equal(stage({}, "09:15", { ...order, time: "09:00" }), undefined);
  assert.equal(stage({}, "08:35", { ...order, skipProduction: true }), undefined);
  assert.equal(stage({}, "08:35", { ...order, production: "PENDING" }), undefined);
  assert.equal(stage({ paused: true }, "08:35"), undefined);
  assert.equal(stage({ m1: accepted }, "08:35"), undefined);
  const future = makeRow(order, {}, "2026-12-25", at("09:00"));
  assert.deepEqual(future.actions, ["pause"]);
  assert.equal(due(future, "2026-12-25", at("09:00")), undefined);
  assert.deepEqual(makeRow(order, {}, "2026-12-23", at("09:00")).actions, []);
});

test("M2 de retiro requiere entrega íntegra sin novedad en la sucursal elegida", () => {
  const item = { itemStatus: "OK", quantitySent: 2, quantityReceived: 2 };
  const dispatch = { destination: "Centro", receivedAt: at("10:30"), receptionStatus: "RECEIVED", items: [item] };
  const pickup = { ...base, dispatchStatus: "SENT", dispatches: [dispatch] };
  const readyOrder = trackingOrder(pickup);
  assert.equal(readyOrder.storeReadyAt, iso("10:30"));
  assert.equal(stage({ m1: accepted }, "10:31", readyOrder), "pickup");
  assert.equal(stage({ m1: manual }, "10:31", readyOrder), "pickup");
  assert.equal(stage({}, "10:31", readyOrder), undefined);
  assert.ok(row({}, "10:31", readyOrder).actions.includes("manual2"));
  assert.equal(stage({ ...ready, m2: manual }, "10:31", readyOrder), undefined);
  for (const d of [
    { ...dispatch, receptionStatus: "PENDING" }, { ...dispatch, receptionStatus: "PROBLEM" },
    { ...dispatch, destination: "Otra" }, { ...dispatch, items: [] },
    { ...dispatch, items: [{ ...item, itemStatus: "DAMAGED" }] },
    { ...dispatch, items: [{ ...item, quantityReceived: 1 }] },
  ]) assert.equal(stage({ m1: accepted }, "10:31", trackingOrder({ ...pickup, dispatches: [d] })), undefined);
  const partial = trackingOrder({ ...pickup, dispatchStatus: "PARTIAL" });
  assert.equal(partial.storeReady, false);
  assert.equal(stage(ready, "10:31", partial), undefined);
  assert.ok(!row({}, "10:30", partial).actions.includes("ready"));
  assert.equal(stage(ready, "10:31", { ...order, storeIssue: true }), undefined);
});

test("Gestionar transporte no indica salida. No se avisa de salida tras la entrega", () => {
  const data = { ...base, deliveryManaged: true, deliveryType: "delivery" as const };
  const delivery = trackingOrder(data);
  assert.equal(stage({ m1: manual }, "10:31", delivery), undefined);
  assert.ok(row({ m1: manual }, "10:31", delivery).actions.includes("depart"));
  assert.equal(stage(ready, "10:31", delivery), "route");
  assert.equal(stage({ ...ready, paused: true }, "10:31", delivery), undefined);
  assert.equal(stage({ ...ready, deliveredAt: iso("11:00") }, "11:00", delivery), undefined);
  assert.equal(stage(ready, "20:01", delivery), undefined);
});

test("Gracias utiliza entrega real y nunca sale fuera de horario", () => {
  assert.equal(stage(delivered, "12:29"), undefined);
  assert.equal(stage(delivered, "12:30"), "thanks");
  assert.equal(stage(delivered, "13:01"), undefined);
  assert.equal(stage({ ...delivered, m2: undefined }, "12:35"), undefined);
  assert.equal(stage({ ...delivered, thanks: accepted }, "12:35"), undefined);
  assert.equal(stage({ ...delivered, deliveredAt: iso("18:45") }, "19:55"), "thanks");
  assert.equal(stage({ ...delivered, deliveredAt: iso("19:00") }, "19:59"), undefined);
  assert.equal(stage({ ...delivered, deliveredAt: iso("19:00") }, "20:00"), "thanks");
  assert.equal(stage({ ...delivered, deliveredAt: iso("19:01") }, "20:00"), undefined);
  assert.equal(stage({ ...delivered, deliveredAt: iso("19:02") }, "20:35"), undefined);
  const pos = { ...base, status: "DELIVERED" };
  const timeless = row(ready, "11:00", trackingOrder(pos));
  assert.equal(timeless.delivered, true);
  assert.equal(timeless.deliveredAt, undefined);
  assert.equal(timeless.actions.includes("delivered"), false);
  assert.equal(stage(ready, "11:00", trackingOrder(pos)), undefined);
  assert.equal(stage({ ...ready, m2: manual }, "12:30", trackingOrder(pos)), undefined);
  const timed = trackingOrder({ ...pos, pickupDeliveredAt: at("11:00") });
  assert.equal(stage({ ...ready, m2: manual }, "12:30", timed), "thanks");
});

test("Reintentos solo explícitos ante error conocido. Conciliación manual para resultados inciertos", () => {
  assert.equal(stage({ m1: error }, "08:30"), undefined);
  assert.equal(retryStage(row({ m1: error }, "08:30"), date, at("08:30")), "production");
  assert.equal(retryStage(row({ ...ready, m2: error }, "11:00"), date, at("11:00")), "pickup");
  assert.equal(retryStage(row({ ...delivered, thanks: error }, "12:30"), date, at("12:30")), "thanks");
  assert.ok(!row({ m1: error }, "09:31").actions.includes("retry"));
  assert.ok(!row({ m1: error, paused: true }, "08:30").actions.includes("retry"));
  for (const state of ["processing", "unknown", "accepted", "manual"] as const) {
    const current = row({ m1: { state } }, "08:30");
    assert.equal(due(current, date, at("08:30")), undefined);
    assert.ok(!current.actions.includes("retry"));
    assert.equal(current.actions.includes("manual1"), ["unknown", "accepted"].includes(state));
  }
  assert.ok(!row({}, "08:30").actions.includes("manual2"));
  assert.ok(!row(ready, "11:00").actions.includes("manual3"));
  assert.ok(row(delivered, "12:30").actions.includes("manual3"));
});

const port = process.env.TEST_TRACKING_MONGO_PORT;
test("Alcance de fecha, empresa, ventas válidas y asesor en lista y consulta individual", { skip: !port }, async t => {
  await mongoose.connect("mongodb://127.0.0.1:" + Number(port) + "/test_" + randomUUID());
  t.after(async () => { await mongoose.disconnect(); });
  const record = {
    deliveryDate: new Date(date), deliveryTime: "9:00", deliveryType: "retiro", responsible: "ANA+1",
    customerName: "Ejemplo", customerPhone: "0991234567", totalValue: 5, productionStage: "PENDING",
  };
  const { insertedIds } = await models.orders.collection.insertMany([
    { ...record }, { ...record, responsible: "Ana1", deliveryTime: "10:10", contificoSource: "nicole" },
    { ...record, responsible: "Web", status: "PENDIENTE_GESTION", deliveryTime: "8:30" },
    { ...record, salesChannel: "Restock" }, { ...record, salesChannel: "Restock-Bodega" },
    { ...record, contificoSource: "sucree" }, { ...record, dispatchStatus: "RETURNED" },
    { ...record, deliveryDate: new Date("2026-12-25") }, { ...record, productionStage: "VOID" },
    { ...record, voidedAt: at("08:00") }, { ...record, webOrder: { discard: { at: at("08:00") } } },
    { ...record, status: "PENDIENTE_GESTION", webOrder: { paymentMethod: "Reserva" } },
    { ...record, productionStage: "AWAITING_CLIENT" }, { ...record, clientLink: { status: "PENDING" } },
  ]);
  assert.deepEqual((await loadOrders(date)).map(x => x.time), ["08:30", "09:00", "10:10"]);
  const own = await loadOrders(date, "Ana+1");
  assert.deepEqual(own.map(x => x.time), ["08:30", "09:00"]);
  assert.deepEqual(await loadOrder(date, String(insertedIds[0]), "Ana+1"), own[1]);
  assert.equal(await loadOrder(date, String(insertedIds[1]), "Ana+1"), undefined);
  assert.equal(await loadOrder(date, String(insertedIds[5])), undefined);
});
