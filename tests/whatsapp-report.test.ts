import { test } from "node:test";
import assert from "node:assert/strict";
import { summarize, whatsappReport, windowEc } from "../src/services/mcp/whatsapp-report";

const opts = { fecha: "2026-12-14", hasta: "2026-12-15", pagina: 1, limite: 10 };
const send = {
  id: "a",
  contactId: "1",
  conversationId: "x",
  dateAdded: "2026-12-14T05:00:00Z",
  direction: "outbound",
  source: "bulk_actions",
  body: "Hola",
  status: "read",
};
const reply = { ...send, id: "b", direction: "inbound", dateAdded: "2026-12-15T06:00:00Z" };

test("deduplica envíos y respuestas, conserva reintentos, ignora fallidos y otros chats", () => {
  const r = summarize(
    [
      reply,
      send,
      send,
      { ...send, id: "c" },
      { ...reply, id: "d" },
      { ...send, id: "e", contactId: "2", conversationId: "y", status: "failed" },
      { ...reply, id: "f", conversationId: "y", contactId: "2" },
    ],
    opts,
  );
  assert.deepEqual([r.intentos, r.contactos, r.contactos_entrega_confirmada, r.contactos_con_respuesta_posterior], [3, 2, 1, 1]);
  assert.equal(summarize([send, { ...reply, conversationId: "y" }], opts).respuestas.length, 0);
});

test("respeta Ecuador, fecha de envío, mensajes previos y campañas posteriores", () => {
  assert.throws(() => windowEc({ ...opts, fecha: "2026-02-30" }));
  assert.equal(summarize([{ ...send, dateAdded: "2026-12-14T04:59:59Z" }], opts).intentos, 0);
  assert.equal(summarize([send, reply], { ...opts, hasta: opts.fecha }).respuestas.length, 0);
  assert.equal(
    summarize([send, { ...send, id: "c", source: "workflow", dateAdded: "2026-12-15T05:00:00Z" }, reply], {
      ...opts,
      origen: "bulk_actions",
    }).respuestas.length,
    0,
  );
  assert.equal(summarize([{ ...send, source: "app" }], opts).intentos, 0);
});

test("recorre el cursor y rechaza un total incompleto", async (t) => {
  process.env.HIGHLEVEL_PIT = "test";
  process.env.HIGHLEVEL_LOCATION_ID = "test";
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    calls++;
    const next = new URL(url).searchParams.get("cursor");
    return Response.json({ messages: next ? [reply] : [send], nextCursor: next ? null : "page2", total: calls > 2 ? 3 : 2 });
  });
  assert.equal((await whatsappReport("nicole", opts)).respuestas.length, 1);
  await assert.rejects(whatsappReport("nicole", opts), /parcial/);
});
