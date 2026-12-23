import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Response } from "express";
import type { AuthRequest } from "../src/types/AuthRequest";
import { models } from "../src/models";
import { createOrder } from "../src/controllers/order.controller";

const cake = { name: "Torta", quantity: 1, price: 10 };
const delivery = {
  deliveryType: "delivery",
  deliveryValue: 9,
  deliveryAddress: "Dirección de prueba",
  googleMapsLink: "https://example.org/mapa",
  products: [cake, { name: "Delivery", quantity: 1, price: 9 }],
};

async function confirmation(t: TestContext, input: object) {
  // Validar el documento sin escribir en Mongo ni consultar los cupos reales.
  t.mock.method(models.orders.prototype, "save", async function (this: any) {
    await this.validate();
    return this;
  });
  t.mock.method(models.orders, "find", () => ({ select: () => ({ lean: () => [] }) }));
  const req = {
    body: {
      customerName: "Cliente de prueba",
      customerPhone: "0900000000",
      orderDate: "2026-12-21",
      deliveryDate: "2026-12-23",
      deliveryTime: "10:00",
      ...input,
    },
  } as AuthRequest;
  let message = "";
  let status = 0;
  const res = {
    status(code: number) { status = code; return this; },
    send(data: any) { message = data.whatsappMessage ?? data.clientWhatsappMessage; },
  } as Response;
  await createOrder(req, res, (error) => { throw error; });
  assert.equal(status, 201);
  return message;
}

test("la confirmación manual conserva el día de entrega y separa el envío de los productos", async (t) => {
  const message = await confirmation(t, delivery);
  assert.match(message, /📅 Fecha de Entrega: 23\/12\/2026/);
  assert.match(message, /🕐 Hora de Entrega\/Retiro: 10:00/);
  assert.match(message, /1 x Torta/);
  assert.match(message, /🛵 Valor del delivery: \$9\.00/);
  assert.doesNotMatch(message, /1 x Delivery/);
});

test("el retiro no muestra una tarifa de envío", async (t) => {
  const message = await confirmation(t, {
    deliveryType: "retiro", branch: "Entre Ríos", products: [cake], deliveryDate: "2027-01-01T00:00:00Z",
  });
  assert.match(message, /📅 Fecha de Entrega: 01\/01\/2027/);
  assert.doesNotMatch(message, /🛵 Valor del delivery/);
});

test("el enlace pendiente muestra el envío incluido sin confirmar fecha ni hora", async (t) => {
  const message = await confirmation(t, { ...delivery, clientLink: { plannedType: "delivery" } });
  assert.match(message, /Total de tu pedido: \$20\.50/);
  assert.match(message, /🛵 Delivery estimado \(incluido en el total\): \$9\.00/);
  assert.doesNotMatch(message, /1 x Delivery|23\/12\/2026|2026-12-23|10:00/);
});
