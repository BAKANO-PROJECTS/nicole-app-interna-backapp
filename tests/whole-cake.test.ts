import { test } from "node:test";
import assert from "node:assert/strict";
import { buildWholeLinks, wholeRules } from "../src/utils/whole-cake";

const TABLE = { "CAKE-013": { portion: "CAKP-012", portions: 10 }, "CAKE-014": { portion: "CAKP-011", portions: 8 } };

test("la ficha de Ajustes manda sobre la tabla fija; un entero sin rendimiento queda sin porción", () => {
  const links = buildWholeLinks(TABLE, [
    { code: "CAKE-013", whole: true, yieldPortions: 12, yieldPortionCode: "CAKP-012" },
    { code: "PAN-008", whole: true },
  ]);
  assert.deepEqual(links.find((l) => l.whole === "CAKE-013"), { whole: "CAKE-013", portion: "CAKP-012", portions: 12 });
  assert.deepEqual(links.find((l) => l.whole === "PAN-008"), { whole: "PAN-008", portion: "", portions: 0 });
});

test("convierte el entero a porciones solo si su porción está en la lista", () => {
  const rules = wholeRules(buildWholeLinks(TABLE, []), ["CAKP-012", "CAKE-013", "CAKE-014"]);
  assert.deepEqual(rules.convert("cake-013"), { portion: "CAKP-012", factor: 10 });
  // #91: CAKE-014 está en la lista pero su porción (CAKP-011) no: no se convierte, va a su propia fila.
  assert.equal(rules.convert("CAKE-014"), null);
});

test("#97: un entero sin rendimiento (o sin porción en la lista) se sigue ofreciendo en la tablet y la toma", () => {
  const rules = wholeRules(buildWholeLinks(TABLE, [{ code: "PAN-008", whole: true }]), ["CAKP-012", "CAKE-013", "CAKE-014", "PAN-008"]);
  assert.equal(rules.hides("CAKE-013"), true);
  assert.equal(rules.hides("CAKE-014"), false);
  assert.equal(rules.hides("PAN-008"), false);
});

test("#97: dos enteros de la misma porción salen los dos", () => {
  const links = buildWholeLinks(TABLE, [{ code: "CAKE-020", whole: true, yieldPortions: 10, yieldPortionCode: "CAKP-012" }]);
  const rules = wholeRules(links, ["CAKP-012"]);
  assert.deepEqual(rules.wholesOf("CAKP-012").map((w) => w.whole).sort(), ["CAKE-013", "CAKE-020"]);
  assert.deepEqual(rules.wholesOf("PAN-002"), []);
});
