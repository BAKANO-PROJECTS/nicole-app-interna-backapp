import { test } from "node:test";
import assert from "node:assert/strict";
import {
  registerWheel,
  wheelContact,
  settled,
} from "../src/utils/wheel-payment";

const mail = "buyer@example.org";
const sale = () => ({
  totalValue: 19.99,
  payments: [
    { monto: 10, status: "PAID" },
    { monto: 9.99, status: "PAID" },
  ],
});
test("La cuota que cubre el saldo encola una invitación incluso si falta el correo hasta después del pago", () => {
  const order: any = sale();
  order.payments[1].status = "PENDING";
  registerWheel(order);
  assert.equal(order.wheelPaidAt, undefined);
  order.payments[1].status = "PAID";
  registerWheel(order);
  assert.ok(order.wheelPaidAt);
  assert.equal(order.wheelQueued, undefined);
  order.clientLink = { customerEmail: mail };
  registerWheel(order);
  assert.equal(order.wheelQueued, true);
  order.wheelQueued = false;
  registerWheel(order);
  assert.equal(order.wheelQueued, false);
});
test("Excluye web, cortesías, otra marca, abonos, anulados y pagos fallidos", () => {
  for (const override of [
    { webOrder: { externalId: "id" } },
    { isGlobalCourtesy: true },
    { contificoSource: "sucree" },
    { voidedAt: new Date() },
    { productionStage: "VOID" },
    { totalValue: 20 },
    { totalValue: 0 },
    { payments: [{ monto: 20, status: "ERROR" }] },
  ]) {
    const order: any = { ...sale(), ...override };
    registerWheel(order, mail);
    assert.equal(order.wheelQueued, undefined);
    assert.equal(settled(order), false);
  }
});
test("El correo corresponde al comprador y nunca a una dirección genérica o factura ajena", () => {
  const order: any = { ...sale(), invoiceData: { email: mail } };
  registerWheel(order, "noname@noname.com");
  assert.equal(wheelContact(order), "");
  registerWheel(order, " BUYER@example.org ");
  assert.equal(wheelContact(order), mail);
  assert.equal(order.wheelQueued, true);
});
test("La promesa de crédito no es un cobro", () => {
  assert.equal(
    settled({
      totalValue: 10,
      payments: [{ monto: 10, status: "PAID", forma_cobro: "CR" }],
    }),
    false,
  );
});
