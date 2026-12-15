import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import mongoose from "mongoose";
import { AddressInfo } from "node:net";
import router from "../src/routes/corporate-prospects.router";
import { UserModel } from "../src/models/user.model";
import { CorporateReply } from "../src/models/corporate-reply.model";
import { NotificationModel } from "../src/models/notification.model";
import { generateToken } from "../src/utils/jwt.handle";

test("prospectos corporativos", async (t) => {
  const token = randomUUID();
  process.env.CORPORATE_INGEST_TOKEN = token;
  const server = express().use(express.json()).use(router).listen(0, "127.0.0.1");
  t.after(() => { server.close(); });
  await new Promise(resolve => server.once("listening", resolve));
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const sample = {
    kind: "human_reply", email: "Compras@example.org", company: "Ejemplo", subject: "Re: invitación",
    receivedAt: new Date().toISOString(), body: "Quisiera una cotización", messageId: randomUUID(),
  };
  const send = (fields = {}, secret: string = token, dry = false) => fetch(url + "/replies", {
    method: "POST", headers: { "X-Dry-Run": dry ? "1" : "0", authorization: "Bearer " + secret, "content-type": "application/json" },
    body: JSON.stringify({ ...sample, ...fields }),
  });
  const list = async (user: object, query = "") => fetch(url + "/" + query, {
    headers: { authorization: "Bearer " + await generateToken(user) },
  });
  assert.equal((await send({}, "incorrecto")).status, 401);
  assert.deepEqual(await (await send({}, token, true)).json(), { ok: true, dryRun: true });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await list({ role: "production" })).status, 403);
  assert.equal((await list({ role: "sales", contificoSource: "sucree" })).status, 403);
  for (const invalid of [
    { kind: "outbound" }, { subject: "Respuesta automática" }, { body: "BAJA" },
    { body: " " }, { email: "mailer-daemon@example.org" }, { email: "inválido" },
  ]) assert.equal((await send(invalid)).status, 422);

  const port = process.env.TEST_CORPORATE_MONGO_PORT;
  await t.test("entrega repetida, avisos y búsqueda con Mongo local", { skip: !port }, async () => {
    await mongoose.connect("mongodb://127.0.0.1:" + Number(port) + "/test_" + randomUUID());
    t.after(async () => { await mongoose.disconnect(); });
    const seller = await UserModel.create({ name: "Ventas", role: "sales", email: "sales@example.org", password: randomUUID() });
    await UserModel.create({ name: "Otra marca", role: "admin", contificoSource: "sucree", email: "other@example.org", password: randomUUID() });
    assert.equal((await send()).status, 201);
    assert.equal((await send()).status, 200);
    assert.equal(await CorporateReply.countDocuments(), 1);
    assert.equal(await NotificationModel.countDocuments(), 1);
    assert.equal(await NotificationModel.countDocuments({ user: seller._id, type: "CORPORATE_REPLY" }), 1);
    assert.equal((await send({ messageId: randomUUID(), receivedAt: new Date().toISOString(), body: "Para 30 personas" })).status, 201);
    assert.equal(await NotificationModel.countDocuments(), 2);
    const result = await (await list(seller, "?q=COMPRAS")).json();
    assert.equal(result.total, 1);
    assert.equal(result.items[0].body, "Para 30 personas");
    assert.equal((await (await list(seller, "?q=.*")).json()).total, 0);
  });
});
