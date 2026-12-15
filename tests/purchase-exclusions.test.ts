import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { campaignBuyers, purchaseHashes, ecuadorDay, invoiceBuyers } from "../src/services/purchase-exclusions.service";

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
test("El 16 acumula las dos fuentes del 15 y del 16 manteniendo la fecha actual", async () => {
  const orders = async (day: string) => [{ email: day + "@example.org" }];
  const invoices = async (day: string) => [{ cedula: day.replaceAll("-", "") + "01" }];
  const result = await campaignBuyers("2026-12-16", orders, invoices);
  assert.deepEqual(result, {
    date: "2026-12-16",
    emails: ["2026-12-15@example.org", "2026-12-16@example.org"].map(sha),
    ids: ["2026121501", "2026121601"].map(sha),
  });
  for (const date of ["2026-12-15", "2026-12-17"]) {
    const other = await campaignBuyers(date, orders, invoices);
    assert.deepEqual(other.emails, [sha(date + "@example.org")]);
    assert.equal(other.ids.length, 1);
  }
  const unavailable = async (day: string) => {
    if (day === "2026-12-15") throw Error("indisponible");
    return [];
  };
  await assert.rejects(campaignBuyers("2026-12-16", unavailable, invoices));
  await assert.rejects(campaignBuyers("2026-12-16", orders, unavailable));
});
