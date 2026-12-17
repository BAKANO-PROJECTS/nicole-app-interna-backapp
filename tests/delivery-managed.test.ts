import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AddressInfo } from "node:net";
import express from "express";
import mongoose from "mongoose";
import router from "../src/routes/order.router";
import { models } from "../src/models";
import { deliveryFilter } from "../src/services/order-delivery.service";
import { generateToken } from "../src/utils/jwt.handle";

test("filtro de gestión incluye deliveries antiguos sin marcar", () => {
  assert.deepEqual(deliveryFilter(undefined), {});
  assert.deepEqual(deliveryFilter("all"), { deliveryType: "delivery" });
  assert.deepEqual(deliveryFilter("true"), { deliveryType: "delivery", deliveryManaged: true });
  assert.deepEqual(deliveryFilter("false"), { deliveryType: "delivery", deliveryManaged: { $ne: true } });
  assert.equal(deliveryFilter("yes"), null);
});

test("gestión de delivery por pedido", async (t) => {
  const server = express().use(express.json()).use("/orders", router).listen(0, "127.0.0.1");
  t.after(() => { server.close(); });
  await new Promise(resolve => server.once("listening", resolve));
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/orders";
  const seller = { name: "Ana", role: "SALES_REP", email: "ana@example.org" };
  const token = await generateToken(seller);
  const patch = (id: unknown, managed: unknown, auth = token) => fetch(url + "/" + id + "/delivery-managed", {
    method: "PATCH", body: JSON.stringify({ managed }),
    headers: { "content-type": "application/json", authorization: auth ? "Bearer " + auth : "" },
  });
  const id = new mongoose.Types.ObjectId();
  assert.equal((await patch(id, true, "")).status, 401);
  assert.equal((await patch(id, "true")).status, 400);
  assert.equal((await patch("incorrecto", false)).status, 400);

  const port = process.env.TEST_DELIVERY_MONGO_PORT;
  await t.test("filtra, ordena y registra cambios sin alterar la gestión web", { skip: !port }, async () => {
    await mongoose.connect("mongodb://127.0.0.1:" + Number(port) + "/test_" + randomUUID());
    t.after(async () => { await mongoose.disconnect(); });
    await models.users.create({ ...seller, password: randomUUID() });
    const base = {
      deliveryType: "delivery", deliveryDate: new Date("2026-12-17"), responsible: "ANA",
      createdAt: new Date("2026-12-15"), status: "PENDIENTE_GESTION",
    };
    const { insertedIds } = await models.orders.collection.insertMany([
      { ...base, _id: id, deliveryTime: "12:30", createdAt: new Date("2026-12-16") },
      { ...base, deliveryTime: "9:40" },
      { ...base, deliveryTime: "09:10", deliveryManaged: true },
      { ...base },
      { ...base, deliveryTime: "07:00", deliveryType: "retiro" },
      { ...base, deliveryTime: "08:00", responsible: "Otro", status: "GESTIONADO" },
      { ...base, deliveryTime: "08:00", deliveryDate: new Date("2026-12-16") },
    ]);
    const list = async (filter: string, date = "deliveryDate") => {
      const response = await fetch(url + "?dateType=" + date + "&deliveryManaged=" + filter, {
        headers: { authorization: "Bearer " + token },
      });
      assert.equal(response.status, 200);
      return (await response.json()).map((order: any) => order.deliveryTime);
    };
    assert.deepEqual(await list("all"), ["09:10", "9:40", "12:30", undefined, "08:00"]);
    assert.deepEqual(await list("false"), ["9:40", "12:30", undefined, "08:00"]);
    assert.equal((await list("all", "createdAt"))[0], "12:30");
    assert.equal((await patch(insertedIds[4], true)).status, 404);
    assert.equal((await patch(insertedIds[5], true)).status, 404);
    assert.deepEqual(await (await patch(id, true)).json(), { deliveryManaged: true });
    assert.equal((await patch(id, true)).status, 200);
    assert.deepEqual(await list("true"), ["09:10", "12:30"]);
    assert.deepEqual(await (await patch(id, false)).json(), { deliveryManaged: false });
    assert.deepEqual(await list("true"), ["09:10"]);
    const saved = await models.orders.findById(id).lean();
    assert.equal(saved?.status, "PENDIENTE_GESTION");
    assert.equal(saved?.auditLog.length, 2);
    assert.equal(saved?.updatedBy, seller.name);
  });
});
