import { strict as assert } from "node:assert";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import express from "express";
import { sign, verify, type JwtPayload } from "jsonwebtoken";
import { models } from "../src/models";
import router from "../src/routes/user.router";
import { generateToken, JWT_SECRET } from "../src/utils/jwt.handle";

const hour = 3600;
const start = 1_798_000_000;
const account = {
  id: "666aaaaa0000000000000001",
  name: "Prueba",
  email: "sesion@example.org",
  contificoSource: "nicole",
  role: "sales",
};
const original = { ...account, iat: start, exp: start + 12 * hour };

async function fixture(t: TestContext) {
  const state = {
    now: start,
    account: { ...account, updatedAt: new Date(start * 1000 + 999) } as object | null,
    unavailable: false,
  };
  t.mock.method(Date, "now", () => state.now * 1000);
  t.mock.method(models.users, "findById", (id: string) => ({
    select: () => ({
      lean: async () => {
        if (state.unavailable) throw new Error("Fallo simulado en Mongo");
        return id === account.id ? state.account : null;
      },
    }),
  }));
  const server = express().use("/api/users", router).listen(0, "127.0.0.1");
  t.after(() => { server.close(); });
  await new Promise(resolve => server.once("listening", resolve));
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/users/session/renew";
  const renew = (token?: string) => fetch(url, {
    method: "POST",
    headers: token ? { authorization: "Bearer " + token } : {},
  });
  const success = async (token: string) => {
    const response = await renew(token);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const data = await response.json() as { token: string };
    assert.deepEqual(Object.keys(data), ["token"]);
    return data.token;
  };
  const invalid = async (token?: string) => {
    const response = await renew(token);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const data = await response.json() as { code: string; message: string };
    assert.equal(data.code, "SESSION_INVALID");
    assert.ok(data.message);
  };
  return { state, renew, success, invalid };
}

test("renueva a las seis horas, con un límite de 24 horas desde el inicio de sesión", async t => {
  const { state, success, invalid } = await fixture(t);
  let token = await generateToken(account);
  for (const age of [0, 6, 13, 19]) {
    state.now = start + age * hour;
    if (age) token = await success(token);
    const claims = verify(token, JWT_SECRET) as JwtPayload;
    assert.equal(claims.kind, "app-session");
    assert.equal(claims.sessionStart, start);
    assert.equal(claims.iat, state.now);
    assert.equal(claims.exp, start + Math.min(age + 12, 24) * hour);
    assert.equal(claims.role, account.role);
    assert.equal(claims.contificoSource, account.contificoSource);
    state.now = Math.min(state.now + 6 * hour, start + 24 * hour) - 1;
    assert.ok(await success(token) === token);
  }
  state.now = start + 24 * hour;
  await invalid(token);
});

test("acepta el token anterior al cambio, manteniendo la hora de login como origen", async t => {
  const { state, success } = await fixture(t);
  state.now += 7 * hour;
  const token = await success(sign(original, JWT_SECRET));
  const claims = verify(token, JWT_SECRET) as JwtPayload;
  assert.equal(claims.sessionStart, start);
  assert.equal(claims.iat, state.now);
  assert.equal(claims.exp, state.now + 12 * hour);
});

test("rechaza credenciales ausentes, de otro servicio o con fechas inválidas", async t => {
  const { state, invalid } = await fixture(t);
  state.now += 7 * hour;
  await invalid();
  await invalid("invalido");
  await invalid(sign(original, JWT_SECRET, { noTimestamp: true }));
  for (const patch of [
    { kind: "mcp-portal" }, { id: "" }, { id: "invalido" }, { iat: state.now + 1 },
    { kind: "app-session", sessionStart: start + 1 },
    { kind: "app-session", sessionStart: state.now - 24 * hour },
    { kind: "app-session" }, { exp: state.now },
  ]) await invalid(sign({ ...original, ...patch }, JWT_SECRET));
  await invalid(sign({ ...account, iat: start }, JWT_SECRET));
  await invalid(sign({ kind: "mcp-portal", uid: account.id }, JWT_SECRET, { expiresIn: "12h" }));
});

test("una modificación posterior al login también invalida un token ya renovado", async t => {
  const { state, success, invalid } = await fixture(t);
  const token = await generateToken(account);
  state.now += 6 * hour;
  const renewed = await success(token);
  state.account = { ...account, updatedAt: new Date((start + 1) * 1000) };
  await invalid(renewed);
});

test("valida el usuario incluso antes de renovar y distingue errores de disponibilidad", async t => {
  const { state, renew, invalid } = await fixture(t);
  const token = await generateToken(account);
  for (const patch of [
    { role: "admin" }, { email: "otro@example.org" }, { contificoSource: "both" },
    { updatedAt: new Date((start + 1) * 1000) },
  ]) {
    state.account = { ...account, ...patch };
    await invalid(token);
  }
  state.account = null;
  await invalid(token);
  state.unavailable = true;
  const response = await renew(token);
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /SESSION_INVALID|Fallo simulado/);
});
