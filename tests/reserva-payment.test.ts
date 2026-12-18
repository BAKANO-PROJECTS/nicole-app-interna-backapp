import test, { TestContext } from "node:test";
import assert from "node:assert/strict";
import { models } from "../src/models";
import { registerCollection, updateOrder } from "../src/controllers/order.controller";
import { updateWebOrderPayment } from "../src/controllers/web-order.controller";
import { POSService } from "../src/services/pos.service";
import { confirmPaidReserva, RESERVA_LABEL, RESERVA_NOTE } from "../src/utils/reserva-payment";

function reserva(t: TestContext, contificoSource = "nicole") {
  const order = new models.orders({
    contificoSource, status: "PENDIENTE_GESTION", totalValue: 10.25, paymentMethod: RESERVA_LABEL,
    comments: [RESERVA_NOTE, "Pedido web 123", "Pago: " + RESERVA_LABEL + " · Ref. 123", "Notas del cliente: sin nueces"].join("\n"),
    webOrder: { externalId: "123", paymentMethod: "Reserva", paymentStatus: "PENDING_VERIFICATION",
      contactLog: [{ by: "Equipo", note: "viernes" }] },
    payments: [], auditLog: [], invoiceNeeded: true,
  });
  t.mock.method(order, "save", async () => order);
  t.mock.method(models.orders, "findById", async () => order);
  t.mock.method(models.orders, "findOne", async () => order);
  return order;
}

async function request(handler: any, body: any) {
  const res = { code: 0, status(n: number) { this.code = n; return this; }, send() {} };
  await handler({ params: { id: "123", externalId: "123" }, body, user: { name: "Ventas" } }, res, assert.fail);
  assert.equal(res.code, 200);
}

for (const brand of ["nicole", "sucree"]) {
  test(brand + " gestiona la reserva solo al completar el cobro y preserva la nota del cliente", async t => {
    const o = reserva(t, brand);
    await request(registerCollection, { forma_cobro: "TC", monto: 10.24 });
    assert.equal(o.webOrder?.paymentStatus, "PENDING_VERIFICATION");
    assert.equal(o.status, "PENDIENTE_GESTION");
    await request(registerCollection, { forma_cobro: "TRA", monto: 0.01 });
    assert.equal(o.webOrder?.paymentStatus, "PAID");
    assert.equal(o.status, "GESTIONADO");
    assert.equal(o.webOrder?.managedBy, "Ventas");
    assert.ok(o.webOrder?.managedAt);
    assert.equal(o.webOrder?.paymentMethod, "Reserva");
    assert.equal(o.webOrder?.contactLog?.length, 1);
    assert.equal(o.paymentMethod, "Transferencia");
    assert.doesNotMatch(o.comments!, /falta|sin pago/i);
    assert.match(o.comments!, /Ya pagado · Ref. 123\nNotas del cliente: sin nueces/);
    assert.equal(confirmPaidReserva(o, "Test"), false);
    assert.equal(o.auditLog.filter(a => a.action === "Reserva pagada").length, 1);
    assert.equal(o.payments.length, 2);
  });
}

test("edición con cobro y aviso atrasado de tienda mantienen una única gestión", async t => {
  const o = reserva(t);
  await request(updateOrder, { payments: [{ forma_cobro: "EF", monto: 10.25, status: "PAID" }] });
  assert.equal(o.status, "GESTIONADO");
  await request(updateWebOrderPayment, { paymentStatus: "PENDING_VERIFICATION" });
  assert.equal(o.webOrder?.paymentStatus, "PAID");
  assert.equal(o.payments.length, 1);
  assert.equal(o.auditLog.filter(a => a.action === "Reserva pagada").length, 1);
});

test("el pago en isla conserva la entrega y no se suma dos veces", async t => {
  const o = reserva(t);
  o.status = "DELIVERED";
  const pos = new POSService();
  await pos.settleOrder(String(o._id), "Isla");
  await pos.settleOrder(String(o._id), "Isla");
  assert.equal(o.status, "DELIVERED");
  assert.equal(o.webOrder?.paymentStatus, "PAID");
  assert.equal(o.payments.length, 1);
});

test("crédito, error, pendiente, total nulo, anulaciones y otros métodos no se gestionan automáticamente", t => {
  const o = reserva(t);
  for (const [status, forma_cobro] of [["PAID", "CR"], ["ERROR", "EF"], ["PENDING", "TRA"]]) {
    o.payments.push({ status, forma_cobro, monto: 10.25, fecha: new Date() });
  }
  assert.equal(confirmPaidReserva(o, "Ventas"), false);
  o.payments.push({ status: "PAID", forma_cobro: "TRA", monto: 10.25, fecha: new Date() });
  o.totalValue = 0;
  assert.equal(confirmPaidReserva(o, "Ventas"), false);
  o.totalValue = 10.25;
  o.productionStage = "VOID";
  assert.equal(confirmPaidReserva(o, "Ventas"), false);
  o.productionStage = "PENDING";
  o.webOrder!.paymentMethod = "Payphone";
  assert.equal(confirmPaidReserva(o, "Ventas"), false);
  assert.equal(o.status, "PENDIENTE_GESTION");
});

test("confirmación repetida desde tienda gestiona sin duplicar cobros", async t => {
  const o = reserva(t);
  await request(updateWebOrderPayment, { paymentStatus: "PAID" });
  await request(updateWebOrderPayment, { paymentStatus: "PAID" });
  assert.equal(o.webOrder?.paymentStatus, "PAID");
  assert.equal(o.status, "GESTIONADO");
  assert.equal(o.payments.length, 1);
  assert.equal(o.auditLog.filter(a => a.action === "Reserva pagada").length, 1);
});

test("un intento fallido no bloquea el cobro real ni permite volver a cobrar un pedido pagado", async t => {
  const o = reserva(t);
  o.payments.push({ status: "ERROR", forma_cobro: "TC", monto: 10.25, fecha: new Date() });
  await request(registerCollection, { forma_cobro: "TC", monto: 10.25 });
  assert.equal(o.status, "GESTIONADO");
  const res = { code: 0, status(n: number) { this.code = n; return this; }, send() {} };
  await registerCollection({ params: { id: "123" }, body: { forma_cobro: "TC", monto: 0.01 } } as any, res as any, assert.fail);
  assert.equal(res.code, 409);
  assert.equal(o.payments.length, 2);
});
