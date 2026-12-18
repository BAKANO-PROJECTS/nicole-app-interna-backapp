import { test } from "node:test";
import assert from "node:assert/strict";
import { sucreeContificoId } from "../src/services/sucree-catalog.service";

const item = (codigo: string, nombre: string) => ({ id: "id-" + codigo, nombre, codigo, estado: "A" });

test("las cajas y canastas de Sucrée se distinguen por código y nombre", () => {
  const catalog = [
    item("Ev-008", "Caja mini"), item("Ev-009", "Pack x5"), item("Ev-010", "Canasta esencial"),
    item("Ev-011", "Canasta royal"), item("Ev-012", "Canasta Dubai"),
  ];
  assert.equal(sucreeContificoId(" Caja mini  degustación ", catalog), "id-Ev-008");
  assert.equal(sucreeContificoId("Caja Sucrée · Elige 5 favoritos", catalog), "id-Ev-009");
  assert.equal(sucreeContificoId("SUCREE ESSENTIEL", catalog), "id-Ev-010");
  assert.equal(sucreeContificoId("👑 SUCRÉE ROYALE", catalog), "id-Ev-011");
  assert.equal(sucreeContificoId("Caja mini degustación · otro formato", catalog), undefined);
});

test("las coincidencias parciales no eligen un producto con sabor similar", () => {
  const catalog = [
    item("Croi-001", "Dubai"), item("Pfruta-011", "Barra Chocolate Dubai"), item("Ev-012", "Canasta Dubai"),
    item("Pai-002", "Panettone Chocolate"), item("Pai-012", "Panettone de Pistachos"),
    item("Roll-011", "Casa de Jengibre"), item("Roll-002", "Ny Galak"),
  ];
  assert.equal(sucreeContificoId("Barra Dubái", catalog), "id-Pfruta-011");
  assert.equal(sucreeContificoId("Croissant Dubái", catalog), "id-Croi-001");
  assert.equal(sucreeContificoId("Panettone Doble Chocolate", catalog), "id-Pai-002");
  assert.equal(sucreeContificoId("Panettone pistachos y chocolate", catalog), "id-Pai-012");
  assert.equal(sucreeContificoId("Kit casa jengibre", catalog), "id-Roll-011");
  assert.equal(sucreeContificoId("NY Roll Chocolate Blanco y Arroz Crocante", catalog), "id-Roll-002");
  assert.equal(sucreeContificoId("Barra", catalog), undefined);
});

test("los alias fallan de forma segura si el catálogo cambia", () => {
  const good = item("Ev-008", "Caja mini");
  for (const catalog of [
    [], [{ ...good, estado: "I" }], [{ ...good, estado: undefined }], [{ ...good, id: " " }],
    [{ ...good, nombre: "Otra caja" }], [{ ...good, codigo: "Ev-999" }], [good, { ...good, id: "otro" }],
  ]) {
    assert.equal(sucreeContificoId("Caja mini degustación", catalog), undefined);
  }
});
