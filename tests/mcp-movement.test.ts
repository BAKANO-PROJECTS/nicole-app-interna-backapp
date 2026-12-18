import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { models } from "../src/models";
import { buildMcpServer } from "../src/services/mcp/mcp-tools";
import { inventoryMovementService as inventory } from "../src/services/inventory-movement.service";

test("El conector compartido expone cruces de lectura y conserva los cortes de la app", async t => {
  const desde = "2026-12-07", hasta = "2026-12-14";
  const server = buildMcpServer("prueba@example.org");
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(b);
  await client.connect(a);
  const list = (await client.listTools()).tools;
  for (const name of ["movimiento_inventario", "listar_tomas_inventario", "toma_inventario",
    "comparar_tomas_inventario", "catalogo_inventario", "trazabilidad_producto", "cruce_pedidos_facturas",
    "bodega_existencias", "bodega_movimientos", "bodega_requisiciones", "bodega_compras", "bodega_facturas"]) {
    assert.equal(list.find(x => x.name === name)?.annotations?.readOnlyHint, true, name);
  }
  t.mock.method(inventory, "getPeriods", (marca: string) => ({
    periods: marca === "sucree" ? [] : [{ from: hasta, open: true }, { from: desde, to: hasta, open: false }],
  }));
  t.mock.method(inventory, "getMovement", (company: string, from: string) => {
    const open = from === hasta;
    const p = { code: "A", name: "Tortá", unit: "u", start: 10, counted: 6, produced: [1, 2],
      toIslands: [4, 0], toOrders: [0, 1], islandsReceived: 2, islandsReceivedSent: 3, wholeCakeCodes: ["EN"] };
    return { company, from, open, to: open ? null : hasta, empty: false, startClosed: false, endClosed: !open,
      startAt: new Date(from + "T06:00Z"), endAt: open ? null : new Date(hasta + "T05:00Z"),
      categories: [{ name: "Pasteles", products: [p, { ...p, code: "B", counted: 11, wholeCakeCodes: [] }] }],
      days: [from, hasta], unmatched: { lines: 0 }, wholeCakes: { cakes: 1, portions: 8 } };
  });
  t.mock.method(models.inventoryMovementNotes, "find", (q: any) => {
    assert.equal(q.company, "nicole");
    return { select: () => ({ lean: () => [{ code: "a", comment: "revisar" }] }) };
  });
  const call = (args: Record<string, unknown>) => client.callTool({ name: "movimiento_inventario", arguments: args });
  const report = async (args: Record<string, unknown>) => {
    const result = await call(args);
    assert.ok(!result.isError);
    return JSON.parse((result.content as any)[0].text).marcas;
  };
  const [nicole, sucree] = await report({ desde, hasta, limite: 1, diario: true });
  assert.equal(sucree.sin_toma, true);
  assert.equal(nicole.periodo.inicio_ec, desde + "T01:00:00-05:00");
  assert.ok(nicole.avisos[0].includes("creación"));
  assert.equal(nicole.siguiente, 2);
  assert.equal(nicole.totales.productos, 2);
  assert.equal(nicole.totales.faltan, 2);
  assert.equal(nicole.totales.sobran, 3);
  assert.equal(nicole.productos[0].nota, "revisar");
  assert.equal(nicole.productos[0].no_llego, 1);
  assert.equal(nicole.productos[0].dias[1].saldo, 8);
  assert.equal((await report({ producto: "torta", filtro: "sobrantes" }))[0].productos[0].codigo, "B");
  assert.equal((await report({ abierta: true }))[0].totales.diferencia, null);
  assert.equal((await call({ marca: "nicole", desde, hasta: "2026-12-16" })).isError, true);
  assert.equal((await call({ desde: hasta, hasta: desde })).isError, true);
  assert.equal((await call({ desde: "2026-02-30" })).isError, true);
});
