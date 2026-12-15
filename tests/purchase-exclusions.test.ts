import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { purchaseHashes, ecuadorDay, invoiceBuyers } from "../src/services/purchase-exclusions.service";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");
test("El día de Nicole cambia a las 05:00 UTC", () => {
  assert.equal(ecuadorDay(new Date("2026-12-16T04:59:59Z")), "2026-12-15");
  assert.equal(ecuadorDay(new Date("2026-12-16T05:00:00Z")), "2026-12-16");
});
test("Deduplica alias, identificaciones y devuelve solo hashes", () => {
  assert.deepEqual(purchaseHashes([
    { email: " A.B+uno@googlemail.com;otro@example.org", ruc: "0123456789001" },
    { email: "ab@gmail.com", cedula: "0123456789" },
    { email: "inválido", cedula: "9999999999999" },
  ]), { emails: [sha("ab@gmail.com"), sha("otro@example.org")], ids: [sha("0123456789")] });
});
test("Se exige completar la paginación de Contífico y se ignoran las anuladas", async () => {
  const page = Array.from({length:500}, (_,i) => ({
    id: "doc-"+i, tipo_documento: "FAC", fecha_emision: "15/12/2026", anulado: i===0, persona: {},
  }));
  const read = (second: Response) => invoiceBuyers("2026-12-15", "test", async url =>
    String(url).endsWith("result_page=1") ? Response.json(page) : second);
  assert.equal((await read(Response.json([]))).length, 499);
  await assert.rejects(read(Response.json(page)));
  await assert.rejects(read(Response.json({})));
  await assert.rejects(read(new Response(null, { status: 503 })));
});
