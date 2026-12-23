import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import express from "express";
import bcrypt from "bcryptjs";
import { models } from "../src/models";
import router from "../src/routes/tracking.router";
import { generateToken } from "../src/utils/jwt.handle";
import { flowNames, stages } from "../src/services/tracking/flows";
import { runTracking } from "../src/services/tracking/worker";
import { Records, Controls } from "../src/models/order-tracking.model";
import type { Board } from "../src/services/tracking/types";

const port = process.env.TEST_TRACKING_MONGO_PORT;
test("Bandeja y cron aislados: autorización, prueba, concurrencia, incidencias y pausa", { skip: !port }, async t => {
  await mongoose.connect("mongodb://127.0.0.1:" + Number(port) + "/test_" + randomUUID());
  const original = process.env;
  const password = randomUUID();
  process.env = { ...original, VERCEL_ENV: "production", HIGHLEVEL_PIT: randomUUID(), HIGHLEVEL_LOCATION_ID: "test" };
  const date = "2026-12-23";
  const now = new Date(date + "T13:30:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const user = await models.users.create({ name: "Admin", email: "test@example.invalid", role: "admin",
    password: await bcrypt.hash(password, 4) });
  const token = await generateToken(user);
  const data = { customerName: "Ana", customerPhone: "0991234567", deliveryType: "delivery", deliveryDate: new Date(date),
    deliveryTime: "12:00", productionStage: "IN_PROCESS", contificoSource: "nicole", responsible: "Ana" };
  const { insertedIds: ids } = await models.orders.collection.insertMany([
    data, { ...data }, { ...data, customerPhone: "0991234568" }, { ...data, customerPhone: "0991234569" },
  ]);
  const app = express();
  app.use(express.json(), router);
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    process.env = original;
    server.close();
    await mongoose.disconnect();
  });
  await new Promise(resolve => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("listen");
  const local = fetch;
  const request = async (path: string, body?: object, auth = true) => local("http://127.0.0.1:" + address.port + path, {
    headers: { "Content-Type": "application/json", ...(auth && { Authorization: "Bearer " + token }) },
    ...(body && { body: JSON.stringify(body), method: "POST" }),
  });
  const workflows = stages.map(s => ({ id: randomUUID(), name: flowNames[s], locationId: "test", status: "published" }));
  const calls: string[] = [];
  let failing = false;
  t.mock.method(globalThis, "fetch", async (url: string | URL) => {
    const u = new URL(url);
    const path = u.pathname;
    if (path === "/workflows/") return Response.json({ workflows });
    if (path.endsWith("/definition")) return Response.json({ status: "published", definition: {
      triggers: [], settings: { allowReEntry: true }, actions: [{ type: "whatsapp_v2", attributes: {
        template_id: String(123456789 + workflows.findIndex(w => path.includes(w.id))), from_phone_number: "123456789",
      } }],
    } });
    if (path === "/contacts/lookup") {
      const phone = u.searchParams.get("phone")!;
      if (phone.endsWith("69")) await models.orders.updateOne({ _id: ids[3] }, { $set: { productionStage: "VOID" } });
      return Response.json({ contacts: [{ id: phone.slice(1), firstName: "Ana", phone, locationId: "test" }] });
    }
    if (path === "/conversations/search") return Response.json({ conversations: [] });
    if (path.includes("/workflow/")) {
      calls.push(path);
      if (path.includes("4568/")) throw new Error("timeout");
      return Response.json({ succeeded: !failing });
    }
    throw new Error("Petición inesperada");
  });
  assert.equal((await request("/", undefined, false)).status, 401);
  assert.equal((await request("/cron")).status, 401);
  assert.equal((await request("/?date=2026-02-31")).status, 400);
  assert.equal((await request("/" + ids[0], { date, action: "ready" })).status, 409);
  const list = async () => (await (await request("/")).json()) as Board;
  assert.equal((await list()).rows.length, 4);
  assert.equal((await runTracking()).mode, "manual");
  const enable = { date, operation: "enable", confirmed: true, password };
  assert.equal((await request("/setup", enable)).status, 409);
  assert.equal(calls.length, 0);
  for (const stage of stages) {
    t.mock.timers.tick(4000);
    const trial = await request("/setup", { date, operation: "test", stage, phone: "0990000000", password });
    assert.equal(trial.status, 200, await trial.text());
  }
  t.mock.timers.tick(4000);
  assert.equal((await request("/setup", enable)).status, 200);
  assert.equal((await list()).live, true);
  calls.length = 0;
  await Promise.all([runTracking(), runTracking()]);
  await runTracking();
  assert.equal(calls.length, 2);
  assert.equal(new Set(calls).size, 2);
  const { rows } = await list();
  assert.equal(rows.length, 3);
  assert.equal(rows.filter(r => r.m1.state === "accepted").length, 1);
  assert.equal(rows.filter(r => r.m1.state === "unknown").length, 1);
  const id = rows.find(r => r.m1.state === "accepted")!.id;
  const act = (action: string) => request("/" + id, { date, action });
  assert.equal((await act("depart")).status, 200);
  failing = true;
  await runTracking();
  assert.equal(calls.length, 3);
  failing = false;
  assert.equal((await act("retry")).status, 200);
  await runTracking();
  assert.equal(calls.length, 4);
  assert.equal((await act("delivered")).status, 200);
  t.mock.timers.tick(90 * 60000);
  await runTracking();
  assert.equal(calls.length, 5);
  assert.equal((await Records.findById(date + ":" + id))?.history.thanks?.state, "accepted");
  assert.equal((await request("/setup", { date, operation: "disable" })).status, 200);
  assert.equal((await Controls.findById(date))?.active, false);
  assert.equal((await runTracking()).mode, "manual");
  await models.users.updateOne({ _id: user.id }, { $set: { contificoSource: "sucree" } });
  assert.equal((await request("/")).status, 403);
});

test("Las pruebas externas solo acreditan los cuatro flujos exactos y no habilitan clientes", async t => {
  const { externalTrials } = await import("../src/services/tracking/events");
  const original = process.env;
  const rows = stages.map(stage => ({
    stage, mark: { at: new Date().toISOString(), deliveryAt: new Date().toISOString(), state: "accepted", delivery: "read" },
  }));
  process.env = { ...original, TRACKING_VERIFIED_SETUP: "matching", TRACKING_TRIAL_RECEIPTS: JSON.stringify(rows) };
  t.after(() => { process.env = original; });
  assert.deepEqual(externalTrials("matching"), rows);
  assert.deepEqual(externalTrials("other"), []);
  process.env.TRACKING_TRIAL_RECEIPTS = JSON.stringify(rows.slice(1));
  assert.deepEqual(externalTrials("matching"), []);
  process.env.TRACKING_TRIAL_RECEIPTS = "invalid";
  assert.deepEqual(externalTrials("matching"), []);
});
