import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { receipt } from "../src/services/tracking/receipts";
import type { Stage } from "../src/services/tracking/types";

const locationId = "nicoleTest";
const contactId = "contact";
const at = "2026-12-23T13:00:00.000Z";
const later = (ms: number) => new Date(Date.parse(at) + ms).toISOString();
const thread = { id: "thread", contactId, locationId };
const history = { conversations: [thread] };
const bodies: Record<Stage, string> = {
  production: "Buenos días, Ana. Hoy es el día de su pedido de Nicole Pastry y ya está en producción. Le avisaremos cuando esté listo para retirar o en camino.",
  pickup: "Su pedido de Nicole Pastry ya está listo, Ana. Le espera en la tienda que eligió para retirarlo.",
  route: "Su pedido de Nicole Pastry ya va en camino, Ana. Lo llevamos a la dirección que nos indicó.",
  thanks: "Muchas gracias por elegir Nicole Pastry, Ana. Esperamos que disfrute su pedido y que tenga una feliz Navidad junto a los suyos.",
};
const message = {
  id: "wa-1", contactId, locationId, conversationId: thread.id, dateAdded: later(5000), dateUpdated: later(1200000),
  direction: "outbound", messageType: "TYPE_WHATSAPP", source: "workflow", body: bodies.route, status: "read",
};
const page = (...messages: object[]) => ({ messages: { messages, nextPage: false } });
const expected = { messageId: message.id, delivery: "read", deliveryAt: message.dateUpdated };
const unknown = { delivery: "unknown" };

function mockCRM(t: TestContext) {
  const previous = process.env;
  process.env = { ...previous, HIGHLEVEL_LOCATION_ID: locationId, HIGHLEVEL_PIT: "simulacion" };
  t.after(() => { process.env = previous; });
  const calls: { url: URL; init: RequestInit }[] = [];
  const replies: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url: new URL(url), init });
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply instanceof Response ? reply : Response.json(reply);
  });
  t.after(() => {
    assert.equal(replies.length, 0);
    assert.ok(calls.every(({ init, url }) => init.method === "GET" && url.origin === "https://services.leadconnectorhq.com"));
  });
  return { calls, replies };
}

test("Resuelve las cuatro plantillas por su frase propia y devuelve únicamente el acuse", async t => {
  const { calls, replies } = mockCRM(t);
  for (const stage of Object.keys(bodies) as Stage[]) {
    replies.push(history, page({ ...message, body: bodies[stage] }));
    assert.deepEqual(await receipt(contactId, stage, at), expected);
  }
  assert.equal(calls.length, 8);
  assert.equal(calls[0].url.searchParams.get("contactId"), contactId);
  assert.equal(calls[0].url.searchParams.get("locationId"), locationId);
  assert.equal(calls[1].url.pathname, "/conversations/thread/messages");
  assert.equal(calls[1].url.searchParams.get("type"), "TYPE_WHATSAPP");
});

test("Al conocer el mensaje hace una sola consulta y comprueba nuevamente su identidad", async t => {
  const { calls, replies } = mockCRM(t);
  replies.push({ message });
  assert.deepEqual(await receipt(contactId, "route", at, message.id), expected);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, "/conversations/messages/wa-1");
  for (const patch of [
    { id: "other" }, { locationId: "otro" }, { contactId: "otro" }, { direction: "inbound" },
    { source: "app" }, { source: "campaign" }, { messageType: "TYPE_SMS" }, { body: bodies.production },
    { body: bodies.pickup }, { body: "Ya va en camino" }, { body: "pedido_en_camino" }, { body: "" },
    { dateAdded: later(-15001) }, { dateAdded: later(600001) }, { dateAdded: "inválida" },
  ]) {
    replies.push({ message: { ...message, ...patch } });
    assert.deepEqual(await receipt(contactId, "route", at, message.id), unknown);
  }
});

test("Incluye los extremos del margen desde 15 segundos antes hasta 10 minutos después", async t => {
  const { replies } = mockCRM(t);
  for (const ms of [-15000, 600000]) {
    replies.push(history, page({ ...message, dateAdded: later(ms) }));
    assert.deepEqual(await receipt(contactId, "route", at), expected);
  }
});

test("Distingue la entrega, lectura, envío, fallos y cola sin inventar marcas de tiempo", async t => {
  const { replies } = mockCRM(t);
  for (const [status, delivery] of Object.entries({
    delivered: "delivered", read: "read", sent: "sent", queued: "queued", pending: "queued", scheduled: "queued",
    failed: "failed", undelivered: "failed", opened: "unknown", accepted: "unknown",
  })) {
    replies.push({ message: { ...message, status, dateUpdated: undefined } });
    assert.deepEqual(await receipt(contactId, "route", at, message.id), { delivery, messageId: message.id });
  }
  replies.push({ message: { ...message, dateUpdated: later(-1000) } });
  assert.deepEqual(await receipt(contactId, "route", at, message.id), { delivery: "read", messageId: message.id });
});

test("Descarta otros canales, contactos, subcuentas, momentos y plantillas al buscar el acuse", async t => {
  const { replies } = mockCRM(t);
  replies.push(history, page(
    ...[{ contactId: "otro" }, { locationId: "otra" }, { source: "app" }, { messageType: "TYPE_SMS" },
      { direction: "inbound" }, { dateAdded: later(600001) }, { body: bodies.pickup }].map(p => ({ ...message, id: "otro", ...p })),
    message,
  ));
  assert.deepEqual(await receipt(contactId, "route", at), expected);
});

test("Un segundo aviso posible en otra página o conversación invalida la atribución", async t => {
  const { calls, replies } = mockCRM(t);
  const more = { messages: { nextPage: true, lastMessageId: "cursor", messages: [message] } };
  replies.push(history, more, page({ ...message, id: "msg-2" }));
  assert.deepEqual(await receipt(contactId, "route", at), unknown);
  assert.equal(calls[2].url.searchParams.get("lastMessageId"), "cursor");
  replies.push({ conversations: [thread, { ...thread, id: "thread2" }] }, page(message),
    page({ ...message, conversationId: "thread2", id: "msg-2" }));
  assert.deepEqual(await receipt(contactId, "route", at), unknown);
});

test("Historial incompleto o sin coincidencia y errores del CRM permanecen sin confirmar", async t => {
  const { replies } = mockCRM(t);
  for (const series of [
    [{ conversations: [] }], [{ ...history, total: 2 }], [{ conversations: [{ ...thread, contactId: "otro" }] }],
    [history, page()], [history, { messages: { nextPage: true, messages: [message] } }],
    [history, new Error("información privada")], [Response.json({ error: "privado" }, { status: 403 })],
  ]) {
    replies.push(...series);
    assert.deepEqual(await receipt(contactId, "route", at), unknown);
  }
  replies.push({ message: null });
  assert.deepEqual(await receipt(contactId, "route", at, message.id), unknown);
});

test("Identificadores y fechas inválidas no hacen llamadas al CRM", async t => {
  const { calls } = mockCRM(t);
  assert.deepEqual(await receipt("../otro", "thanks", at), unknown);
  assert.deepEqual(await receipt(contactId, "thanks", at, "../otro"), unknown);
  assert.deepEqual(await receipt(contactId, "thanks", "inválida"), unknown);
  assert.equal(calls.length, 0);
});
