import test, { TestContext } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { models } from "../src/models";
import { registerCountTools } from "../src/services/mcp/mcp-count-tools";

const inicio = "2026-11-23", fin = "2026-11-30";
const tomas = [fin, inicio, "2026-11-16"].map((weekOf, i) => ({
  weekOf, responsible: "PRIVADO",
  pt: { status: "closed", items: [{ code: "A", name: "Torta", category: "Tortas", quantity: 0, unit: "unid." }] },
  pp: { status: "open", items: [{ code: "B", name: "Masa", quantity: 2, category: "Bases", unit: "kg" }] },
  mp: { status: "closed", closedBy: "PRIVADO", items: [
    { code: "A", name: i ? "Azúcar" : "Azúcar blanca", category: "Insumos", quantity: i ? 1.2 : 0.9, unit: "kg" },
    ...(i ? [{ code: "A", name: "Azúcar", category: "Insumos", quantity: 20, unit: "g" }] : []),
  ] },
  ut: { status: "open", items: [{ utensil: "U", name: "Batidor", quantity: i ? 0 : 2, photo: "PRIVADO" }] },
}));

function mockMcp(t: TestContext) {
  const tools = new Map<string, (args: unknown) => Promise<any>>();
  registerCountTools({ registerTool(name: string, config: any, cb: any) {
    assert.equal(config.annotations.readOnlyHint, true);
    tools.set(name, async args => {
      const result = await cb(z.object(config.inputSchema).parse(args));
      assert.doesNotMatch(result.content[0].text, /PRIVADO/);
      return JSON.parse(result.content[0].text);
    });
  } } as any);
  const query = (value: unknown) => ({
    sort() { return this; },
    select(fields: string) {
      assert.doesNotMatch(fields, /photo|responsible|By/);
      return this;
    },
    async lean() { return value; },
  });
  t.mock.method(models.inventoryCounts, "find", (q: any) => {
    assert.deepEqual(q, { company: "sucree" });
    return query(tomas);
  });
  t.mock.method(models.inventoryCounts, "findOne", (q: any) => {
    assert.equal(q.company, "sucree");
    return query(tomas.find(c => !q.weekOf || c.weekOf === q.weekOf));
  });
  t.mock.method(models.inventoryCatalogs, "findOne", (q: any) => {
    assert.equal(q.company, "nicole");
    return query({
      blocks: [{ key: "pt", categories: [{ name: "Tortas", products:
        ["CAKE-001", "CAKP-001", "CAKE-002", "CAKP-002", "CAKE-003"].map(code => ({ code, name: code, unit: "unid." })) }] }],
      productMeta: [{ code: "CAKE-001", active: false, whole: true, yieldPortionCode: "CAKP-001", yieldPortions: 8 }],
    });
  });
  t.mock.method(models.inventoryUtensils, "find", (q: any) => {
    assert.equal(q.company, "nicole");
    const res = query([{ _id: "U", name: "Batidor", active: true, photo: "PRIVADO" }]);
    t.mock.method(res, "select", (fields: string) => {
      assert.equal(fields, "_id name active");
      return res;
    });
    return res;
  });
  return (name: string, args = {}) => tools.get(name)!({ marca: "sucree", ...args });
}

test("el período abierto depende de la toma siguiente incluso al filtrar o paginar", async t => {
  const call = mockMcp(t);
  const a = await call("listar_tomas_inventario", { limite: 1 });
  assert.equal(a.hay_mas, true);
  assert.equal(a.filas[0].bloques.pt, "closed");
  assert.deepEqual(a.filas[0].periodo_movimiento, { inicio: fin, fin: null, abierto: true });
  const b = await call("listar_tomas_inventario", { hasta: inicio });
  assert.deepEqual(b.filas[0].periodo_movimiento, { inicio, fin, abierto: false });
  assert.equal(b.filas[1].periodo_movimiento, null);
});

test("la toma incluye cuatro bloques, ceros y filtros sin tildes, sin datos personales", async t => {
  const call = mockMcp(t);
  const a = await call("toma_inventario");
  assert.equal(a.fecha, fin);
  assert.deepEqual(a.filas.map((x: any) => x.bloque), ["pt", "pp", "mp", "ut"]);
  assert.equal(a.filas[0].cantidad, 0);
  const b = await call("toma_inventario", { fecha: inicio, codigo: "a", nombre: "AZUCAR", pagina: 2, limite: 1 });
  assert.equal(b.total, 2);
  assert.equal(b.filas[0].unidad, "g");
  assert.equal(b.hay_mas, false);
  await assert.rejects(call("toma_inventario", { fecha: "2026-02-30" }));
  await assert.rejects(call("toma_inventario", { limite: 101 }));
});

test("la comparación no suma unidades ni sustituye ausencias por cero", async t => {
  const call = mockMcp(t);
  const a = await call("comparar_tomas_inventario", { desde: inicio, hasta: fin });
  assert.deepEqual(a.filas.map((x: any) => [x.bloque, x.unidad, x.diferencia]), [
    ["pt", "unid.", 0], ["pp", "kg", 0], ["mp", "kg", -0.3], ["mp", "g", null], ["ut", "unid.", 2],
  ]);
  assert.equal(a.filas[3].final, null);
  const b = await call("comparar_tomas_inventario", { desde: fin, hasta: inicio });
  assert.ok(b.error);
  const c = await call("comparar_tomas_inventario", { desde: inicio, hasta: "2026-12-06" });
  assert.match(c.error, /2026-12-06/);
});

test("la ficha prima sobre la tabla y solo se convierte con porción en la lista maestra", async t => {
  const call = mockMcp(t);
  const a = await call("catalogo_inventario", { marca: "nicole", cantidad_enteros: 3, solo_conversiones: true });
  assert.equal(a.total, 4);
  assert.equal(a.filas[0].activo, false);
  assert.equal(a.filas[0].conversion.total_porciones, 24);
  assert.equal(a.filas[1].enteros[0].codigo, "CAKE-001");
  assert.equal(a.filas[2].conversion.total_porciones, 30);
  const b = await call("catalogo_inventario", { marca: "nicole", codigo: "cake-003" });
  assert.equal(b.filas[0].conversion, null);
  const c = await call("catalogo_inventario", { marca: "nicole", bloque: "ut" });
  assert.equal(c.filas[0].nombre, "Batidor");
});
