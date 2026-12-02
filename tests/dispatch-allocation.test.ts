import { test } from "node:test";
import assert from "node:assert/strict";
import { allocateDispatch } from "../src/utils/dispatch-allocation";

/** Pedido de reposición de ejemplo: productos con lo pedido, lo ya enviado, su código y su empresa. */
type P = { name: string; quantity: number; sent?: number; code?: string | null };
type O = { id: string; company: string; products: P[] };

const acc = {
  productsOf: (o: O) => o.products,
  nameOf: (p: P) => p.name,
  orderedOf: (p: P) => p.quantity,
  sentOf: (_o: O, p: P) => p.sent || 0,
  codeOf: (_o: O, p: P) => p.code ?? null,
  companyOf: (o: O) => o.company,
};

/** Resultado legible: "pedido:producto=cantidad". */
const flat = (plan: Map<O, Map<P, number>>) =>
  [...plan].flatMap(([o, m]) => [...m].map(([p, q]) => `${o.id}:${p.name}=${q}`)).sort();

test("sin código: igual que antes (primer producto con ese nombre, por ronda, excedente al último)", () => {
  const r1: O = { id: "r1", company: "nicole", products: [{ name: "Tiramisu porcion", quantity: 5 }, { name: "Tiramisu porcion", quantity: 9 }] };
  const r2: O = { id: "r2", company: "nicole", products: [{ name: "Tiramisu porcion", quantity: 3, sent: 1 }] };
  const { plan, results } = allocateDispatch([r1, r2], [{ name: "Tiramisu porcion", quantity: 9 }], acc);
  // r1 solo usa su PRIMER "Tiramisu porcion" (5); r2 tiene 2 pendientes; el excedente (2) va al último que coincidió.
  assert.deepEqual(flat(plan), ["r1:Tiramisu porcion=5", "r2:Tiramisu porcion=4"]);
  assert.deepEqual(results, [{ item: "Tiramisu porcion", requested: 9, distributed: 9, excess: 2, remaining: 0 }]);
});

test("con código y dos nombres para el mismo código en un pedido: reparte entre los dos", () => {
  const r1: O = { id: "r1", company: "nicole", products: [
    { name: "Tiramisu isla", quantity: 5, code: "CAKP-012" },
    { name: "Tiramisú SM", quantity: 3, code: "cakp-012 " },
    { name: "Croissant", quantity: 4, code: "PAN-002" },
  ] };
  const { plan, results } = allocateDispatch([r1], [{ name: "Tiramisu porcion", code: "CAKP-012", quantity: 7 }], acc);
  assert.deepEqual(flat(plan), ["r1:Tiramisu isla=5", "r1:Tiramisú SM=2"]);
  assert.equal(results[0].remaining, 0);
  assert.equal(results[0].excess, 0);
});

test("código que no está en ningún pedido: no reparte nada y queda pendiente", () => {
  const r1: O = { id: "r1", company: "nicole", products: [{ name: "Croissant", quantity: 4, code: "PAN-002" }] };
  const { plan, results } = allocateDispatch([r1], [{ name: "Fraisier", code: "CAKE-018", quantity: 3 }], acc);
  assert.equal(plan.size, 0);
  assert.deepEqual(results, [{ item: "Fraisier", requested: 3, distributed: 0, excess: 0, remaining: 3 }]);
});

test("con empresa: el mismo código en Nicole y Sucrée no se mezcla", () => {
  const nicole: O = { id: "n", company: "nicole", products: [{ name: "Brownie", quantity: 4, code: "HEL-001" }] };
  const sucree: O = { id: "s", company: "sucree", products: [{ name: "Brownie Sucrée", quantity: 4, code: "HEL-001" }] };
  const { plan } = allocateDispatch([nicole, sucree], [{ name: "Brownie", code: "HEL-001", company: "sucree", quantity: 3 }], acc);
  assert.deepEqual(flat(plan), ["s:Brownie Sucrée=3"]);
  // Sin empresa (pantalla vieja): se comporta como antes, por código en cualquier pedido.
  const sinEmpresa = allocateDispatch([nicole, sucree], [{ name: "Brownie", code: "HEL-001", quantity: 6 }], acc);
  assert.deepEqual(flat(sinEmpresa.plan), ["n:Brownie=4", "s:Brownie Sucrée=2"]);
});

test("con código: respeta lo ya enviado y manda el excedente al último producto que coincidió", () => {
  const r1: O = { id: "r1", company: "nicole", products: [{ name: "Tiramisu isla", quantity: 5, sent: 5, code: "CAKP-012" }] };
  const r2: O = { id: "r2", company: "nicole", products: [{ name: "Tiramisu SM", quantity: 3, code: "CAKP-012" }] };
  const { plan, results } = allocateDispatch([r1, r2], [{ name: "Tiramisu porcion", code: "CAKP-012", quantity: 5 }], acc);
  assert.deepEqual(flat(plan), ["r2:Tiramisu SM=5"]);
  assert.deepEqual(results[0], { item: "Tiramisu porcion", requested: 5, distributed: 5, excess: 2, remaining: 0 });
});

test("cantidades raras: negativas o con decimales se redondean y nunca restan", () => {
  const r1: O = { id: "r1", company: "nicole", products: [{ name: "Croissant", quantity: 4 }] };
  const neg = allocateDispatch([r1], [{ name: "Croissant", quantity: -3 }], acc);
  assert.equal(neg.plan.size, 0);
  const dec = allocateDispatch([r1], [{ name: "Croissant", quantity: 2.6 }], acc);
  assert.deepEqual(flat(dec.plan), ["r1:Croissant=3"]);
});
