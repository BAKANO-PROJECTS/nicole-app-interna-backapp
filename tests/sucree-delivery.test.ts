import test from "node:test";
import assert from "node:assert/strict";
import { validateWebOrderBody } from "../src/controllers/web-order.controller";
import { requireDeliveryCharge } from "../src/services/delivery-charge.service";

const web = {
  brand: "sucree", externalId: "test", orderCode: "SC-TEST",
  customerName: "Prueba", customerPhone: "0900000000", customerEmail: "test@example.org",
  deliveryType: "delivery", deliveryAddress: "Prueba", deliveryDate: "2099-01-01", deliveryTime: "10:00",
  paymentMethod: "Reserva", paymentStatus: "PENDING_VERIFICATION",
  products: [{ name: "Pastel", quantity: 1, price: 11.5 }], deliveryValue: 3, totalValue: 14.5,
};

test("Sucrée cobra el envío completo en reservas, pagos y cupones", () => {
  assert.deepEqual(validateWebOrderBody(web), []);
  for (const deliveryValue of [undefined, 0, -1, 0.001]) {
    assert.ok(validateWebOrderBody({ ...web, deliveryValue, totalValue: 11.5 }).length);
  }
  const paid = { ...web, paymentMethod: "Payphone", paymentStatus: "PAID" };
  assert.ok(validateWebOrderBody({ ...paid, totalValue: 11.5 }).length);
  const coupon = { ...paid, couponCode: "TEST", couponPercent: 50, couponDiscountCents: 575 };
  assert.deepEqual(validateWebOrderBody({ ...coupon, totalValue: 8.75 }), []);
  assert.ok(validateWebOrderBody({ ...coupon, totalValue: 5.75 }).length);
  assert.deepEqual(validateWebOrderBody({ ...web, deliveryType: "retiro", deliveryValue: 0, totalValue: 11.5 }), []);
  assert.ok(validateWebOrderBody({ ...web, brand: undefined, orderCode: "test", deliveryValue: 0 }, "sucree").length);
});

test("el total manual incluye el envío incluso con cortesía de productos", () => {
  const cake = { name: "Pastel", price: 10, quantity: 1 };
  const delivery = { name: "Delivery", price: 3, quantity: 1 };
  const sale = { contificoSource: "sucree", deliveryType: "delivery", deliveryValue: 3, totalValue: 14.5,
    products: [cake, delivery] };
  requireDeliveryCharge(sale);
  requireDeliveryCharge({ ...sale, globalDiscountPercentage: 100, totalValue: 3 });
  requireDeliveryCharge({ ...sale, products: [{ ...cake, isCourtesy: true }, delivery], totalValue: 3 });
  for (const invalid of [
    { deliveryValue: 0 }, { totalValue: 11.5 }, { isGlobalCourtesy: true },
    { products: [cake, { ...delivery, isCourtesy: true }] }, { products: [cake] },
  ]) {
    assert.throws(() => requireDeliveryCharge({ ...sale, ...invalid }), { status: 400 });
  }
});
