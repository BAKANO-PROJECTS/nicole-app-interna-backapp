import { test } from "node:test";
import assert from "node:assert/strict";
import { channelLabel, lotStatus } from "../src/utils/collaboration";

test("lote 1 en curso", () => {
  assert.deepEqual(lotStatus(120, 500, 1), { number: 1, size: 500, sold: 120, left: 380, soldOut: false });
});

test("lote 1 agotado espera a que Nicole abra el 2 (aunque se venda de más)", () => {
  assert.deepEqual(lotStatus(503, 500, 1), { number: 1, size: 500, sold: 500, left: 0, soldOut: true });
});

test("al abrir el lote 2 el contador vuelve a empezar", () => {
  assert.deepEqual(lotStatus(503, 500, 2), { number: 2, size: 500, sold: 3, left: 497, soldOut: false });
  assert.deepEqual(lotStatus(0, 500, 2), { number: 2, size: 500, sold: 0, left: 500, soldOut: false });
});

test("canales visibles", () => {
  assert.equal(channelLabel("Tienda Online"), "Web");
  assert.equal(channelLabel("Web"), "WhatsApp");
  assert.equal(channelLabel("Venta con link"), "WhatsApp");
});
