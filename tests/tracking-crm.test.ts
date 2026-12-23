import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import CustomError from "../src/errors/customError.error";
import { enroll, findContact } from "../src/services/tracking/crm";
import type { Stage } from "../src/services/tracking/types";

const phone = "+593900000000";
const date = "2026-12-23";
const locationId = "nicoleLocal";
const buyer = { id: "buyer", phone, locationId, firstName: "María Elena" };
const lookup = { contacts: [buyer] };
const history = { conversations: [{ id: "thread", contactId: buyer.id, locationId }] };
const message = { dateAdded: date + "T13:10:00Z", direction: "outbound", messageType: "TYPE_WHATSAPP" };
const page = (...messages: object[]) => ({ messages: { messages, nextPage: false } });
const find = (stage: Stage = "production") => findContact(phone, "MARIA Ruiz", stage, date);
const conflict = (err: unknown) => err instanceof CustomError && err.status === 409 && !/privado|593/.test(err.message);

function mockCRM(t: TestContext) {
  const previous = process.env;
  process.env = { ...previous, HIGHLEVEL_LOCATION_ID: locationId, HIGHLEVEL_PIT: "prueba-simulada" };
  t.after(() => { process.env = previous; });
  const calls: { url: URL; init: RequestInit }[] = [];
  const replies: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url: new URL(url), init });
    if (!replies.length) throw new Error("Solicitud no prevista");
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply instanceof Response ? reply : Response.json(reply);
  });
  t.after(() => assert.equal(replies.length, 0));
  return { calls, replies };
}

test("Busca el teléfono E.164 principal en Nicole y comprueba la conversación antes de autorizar", async t => {
  const { calls, replies } = mockCRM(t);
  replies.push(lookup, history, page());
  assert.equal(await find(), buyer.id);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url.pathname, "/contacts/lookup");
  assert.equal(calls[0].url.searchParams.get("phone"), phone);
  assert.equal(calls[0].url.searchParams.get("locationId"), locationId);
  assert.equal(new Headers(calls[0].init.headers).get("Version"), "v3");
  assert.equal(calls[1].url.searchParams.get("contactId"), buyer.id);
  assert.equal(calls[2].url.pathname, "/conversations/thread/messages");
  assert.ok(calls.every(c => c.init.method === "GET"));
});

test("El número ficticio, los números extranjeros y los fijos no llegan al CRM", async t => {
  const { calls } = mockCRM(t);
  for (const invalid of ["", "9999999999", "+593999999999", "+59342222222", "+598900000000", "+5939000000001"]) {
    await assert.rejects(findContact(invalid, "", "route", date), conflict);
  }
  assert.equal(calls.length, 0);
});

test("Frena contactos ausentes, duplicados, de otra cuenta, con teléfono secundario o nombre distinto", async t => {
  const { replies } = mockCRM(t);
  for (const response of [
    { contacts: [] }, { contacts: [buyer, buyer] }, { ...lookup, nextCursor: "next" },
    { contacts: [{ ...buyer, locationId: "otra" }] },
    { contacts: [{ ...buyer, phone: "+593900000001", additionalPhones: [phone] }] },
    { contacts: [{ ...buyer, firstName: "Mariana" }] },
    { contacts: [{ ...buyer, firstName: "María 🌼" }] },
    { contacts: [{ ...buyer, firstName: "" }] },
    { contacts: [{ ...buyer, id: "../otro" }] },
    new Error("privado"), Response.json({ message: "privado" }, { status: 403 }),
  ]) {
    replies.push(response);
    await assert.rejects(find(), conflict);
    assert.equal(replies.length, 0);
  }
});

test("La prueba interna omite el historial pero respeta No molestar global y de WhatsApp", async t => {
  const { calls, replies } = mockCRM(t);
  for (const patch of [
    { dnd: true },
    { dndSettings: { whatsApp: { status: "permanent" } } },
    { dndSettings: { WhatsApp: { status: "active" } } },
  ]) {
    replies.push({ contacts: [{ ...buyer, ...patch }] });
    await assert.rejects(findContact(phone, "", "route", date), /No molestar/);
  }
  replies.push({ contacts: [{ ...buyer, dndSettings: { whatsApp: { status: "inactive" }, SMS: { status: "active" } } }] });
  assert.equal(await findContact(phone, "", "route", date), buyer.id);
  assert.equal(calls.length, 4);
});

const m1 = "Hoy es el día de su pedido de Nicole Pastry y ya está en producción. Le avisaremos cuando esté listo para retirar o en camino.";
const m2a = "Su pedido de Nicole Pastry ya está listo, María.";
const m2b = "Su pedido de Nicole Pastry ya va en camino, María.";
const thanks = "Muchas gracias por elegir Nicole Pastry, María.";

test("Detecta las cuatro plantillas, incluso el otro M2 o una etapa posterior", async t => {
  const { replies } = mockCRM(t);
  const cases: [Stage, string][] = [
    ["production", m1], ["pickup", m2a], ["route", m2b], ["thanks", thanks],
    ["pickup", m2b], ["production", m2a], ["route", thanks],
  ];
  for (const [stage, body] of cases) {
    replies.push(lookup, history, page({ ...message, body }));
    await assert.rejects(find(stage), /Ya hay un aviso/);
  }
});

test("No confunde el texto del M1, el día anterior en Ecuador, mensajes entrantes ni otros canales con M2", async t => {
  const { replies } = mockCRM(t);
  replies.push(lookup, history, page(
    { ...message, body: m1 },
    { ...message, body: m2b, dateAdded: date + "T04:59:59Z" },
    { ...message, body: thanks, direction: "inbound" },
    { ...message, body: m2b, messageType: "TYPE_SMS" },
  ));
  assert.equal(await find("route"), buyer.id);
});

test("Busca en la página siguiente y falla cerrado ante historial incompleto", async t => {
  const { calls, replies } = mockCRM(t);
  const more = { messages: { nextPage: true, lastMessageId: "cursor", messages: [{ ...message, body: "Hola" }] } };
  replies.push(lookup, history, more, page({ ...message, body: m1 }));
  await assert.rejects(find(), /Ya hay un aviso/);
  assert.equal(calls[3].url.searchParams.get("lastMessageId"), "cursor");
  for (const result of [{}, { messages: { nextPage: true, messages: [] } }, new Error("privado")]) {
    replies.push(lookup, history, result);
    await assert.rejects(find(), conflict);
  }
});

test("El ingreso por API acredita solo aceptación, incluida la respuesta anterior de HighLevel", async t => {
  const { calls, replies } = mockCRM(t);
  for (const reply of [{ succeeded: true }, { succeded: true }]) {
    replies.push(reply);
    const result = await enroll(buyer.id, "wf-test");
    assert.equal(result.state, "accepted");
    assert.match(result.detail!, /[Ii]ngreso/);
  }
  assert.equal(calls.length, 2);
  const { url, init } = calls[0];
  assert.equal(url.href, "https://services.leadconnectorhq.com/contacts/buyer/workflow/wf-test");
  assert.equal(init.method, "POST");
  assert.equal(init.body, "{}");
  assert.equal(init.redirect, "error");
  assert.equal(new Headers(init.headers).get("Version"), "v3");
  assert.equal(new Headers(init.headers).get("Authorization"), "Bearer prueba-simulada");
});

test("Diferencia rechazo explícito de resultado incierto, sin reintentar ni exponer el error del CRM", async t => {
  const { calls, replies } = mockCRM(t);
  const cases: [unknown, string][] = [
    [{ succeeded: false }, "error"], [{ succeded: false }, "error"],
    [new Response("privado", { status: 403 }), "error"], [new Response("privado", { status: 429 }), "error"],
    [new Response("privado", { status: 422 }), "error"], [new Response("privado", { status: 503 }), "unknown"],
    [new Response("privado", { status: 408 }), "unknown"], [new Response("privado"), "unknown"],
    [new Error("privado"), "unknown"], [{ succeeded: "true" }, "unknown"], [{}, "unknown"],
  ];
  for (const [reply, expected] of cases) {
    replies.push(reply);
    const mark = await enroll(buyer.id, "wf-test");
    assert.equal(mark.state, expected);
    assert.doesNotMatch(mark.detail!, /privado/);
  }
  assert.equal(calls.length, cases.length);
  assert.equal((await enroll(buyer.id, "../mal")).state, "error");
  delete process.env.HIGHLEVEL_PIT;
  assert.equal((await enroll(buyer.id, "wf-test")).state, "error");
  assert.equal(calls.length, cases.length);
});

import { matchesName, provesOrder } from "../src/services/tracking/buyer";

test("Variantes verificables sin coincidencias parciales arbitrarias", () => {
  assert.ok(matchesName("María Fernanda León", "Mafer"));
  assert.ok(matchesName("María Roxana Pérez", "Roxana"));
  assert.ok(matchesName("Ana García", "AnaGarcía"));
  assert.ok(matchesName("Verónica Molina", "Veronika"));
  assert.ok(matchesName("Alejandra León", "Ale"));
  assert.ok(matchesName("Ariana Bravo", "Od.", "Ariana Bravo"));
  assert.ok(!matchesName("María Ruiz", "Mariana"));
  assert.ok(!matchesName("María Ruiz", "Eva", "Ruiz"));
  assert.ok(!matchesName("Juan", "Ju"));
  assert.ok(!matchesName("Pamela", "."));
});

test("Prueba del pedido por enlace individual, código completo o identificación en respuesta entrante", () => {
  const token = "a".repeat(32);
  assert.ok(provesOrder("https://example.org/pedido/" + token, false, "Ana Ruiz", token));
  assert.ok(!provesOrder("Enlace a /pedido/abc", false, "Ana Ruiz", token));
  assert.ok(provesOrder("Mi pedido NC-00001", true, "Ana Ruiz", undefined, "NC-00001"));
  assert.ok(!provesOrder("Mi pedido NC-000010", true, "Ana Ruiz", undefined, "NC-00001"));
  assert.ok(provesOrder("Soy ANA Ruíz", true, "Ana Ruiz"));
  assert.ok(!provesOrder("Hola Ana Ruiz", false, "Ana Ruiz"));
  assert.ok(!provesOrder("Soy Ana", true, "Ana Ruiz"));
});
