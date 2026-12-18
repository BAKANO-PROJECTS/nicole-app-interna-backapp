import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { registerWarehouseTools } from "../src/services/mcp/mcp-warehouse-tools";
import { RawMaterialModel } from "../src/models/raw-material.model";
import { WarehouseMovementModel } from "../src/models/warehouse-movement.model";
import { WarehouseReceiptModel } from "../src/models/warehouse-receipt.model";
import { InternalRequisitionModel } from "../src/models/internal-requisition.model";
import { SupplierOrderModel } from "../src/models/supplier-order.model";
import { ProviderModel } from "../src/models/provider.model";

const tools: Record<string, any> = {};
registerWarehouseTools({
  registerTool(name: string, config: any, run: any) {
    tools[name] = { ...config, run: (args: any) => run(z.object(config.inputSchema).parse(args)) };
  },
} as any);

function mockFind(t: TestContext, model: any, docs: unknown[]) {
  const calls: any[] = [];
  t.mock.method(model, "find", (query: any) => {
    const call: any = { query };
    calls.push(call);
    return {
      select(fields: string) { call.select = fields; return this; },
      sort(sort: any) { call.sort = sort; return this; },
      skip(n: number) { call.skip = n; return this; },
      limit(n: number) { call.limit = n; return this; },
      async lean() { return docs; },
    };
  });
  return calls;
}

const flour = { _id: "a", code: "M.1", name: "Harina", unit: "g", provider: "p", quantity: 0 };
const vendor = { _id: "p", name: "Molino", creditDays: 30, phone: "OCULTO", ruc: "OCULTO" };
async function read(name: string, args: any) {
  const result = await tools[name].run(args);
  assert.ok(!result.isError, result.content[0].text);
  assert.doesNotMatch(result.content[0].text, /OCULTO/);
  return JSON.parse(result.content[0].text);
}

test("cinco consultas de solo lectura, fechas válidas y páginas acotadas", async () => {
  assert.equal(Object.keys(tools).length, 5);
  for (const tool of Object.values(tools)) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.throws(() => tool.run({ limite: 51 }));
    assert.throws(() => tool.run({ pagina: 0 }));
  }
  assert.throws(() => tools.bodega_movimientos.run({ desde: "2026-02-29" }));
  assert.ok((await tools.bodega_movimientos.run({ desde: "2026-01-02", hasta: "2026-01-01" })).isError);
});

test("inventario central por código literal con proveedor sin datos de contacto", async t => {
  const calls = mockFind(t, RawMaterialModel, [flour, flour]);
  const providers = mockFind(t, ProviderModel, [vendor]);
  const data = await read("bodega_existencias", { codigo: "m.1", pagina: 2, limite: 1 });
  assert.equal(data.siguiente, 3);
  assert.equal(data.existencias.length, 1);
  assert.equal(data.existencias[0].stock, 0);
  assert.equal(data.existencias[0].catalogo, null);
  assert.equal(data.existencias[0].proveedor.nombre, "Molino");
  assert.equal(calls[0].skip, 1);
  assert.equal(calls[0].limit, 2);
  assert.ok(calls[0].query.code.test("M.1") && !calls[0].query.code.test("Mx1"));
  assert.equal(providers[0].select, "name creditDays");
});

test("movimientos por código, fecha Ecuador, marca explícita y local literal", async t => {
  mockFind(t, RawMaterialModel, [flour]);
  const calls = mockFind(t, WarehouseMovementModel, [{
    rawMaterial: "a", type: "OUT", date: new Date("2027-01-01T04:59:00Z"), quantity: 120, observation: "OCULTO",
  }]);
  const data = await read("bodega_movimientos", {
    codigo: "M.1", desde: "2026-12-31", hasta: "2026-12-31", local: "Isla.*", marca: "sucree",
  });
  const q = calls[0].query;
  assert.deepEqual(q.rawMaterial, { $in: ["a"] });
  assert.equal(q.company, "sucree");
  assert.ok(!q.$or[1].entity.test("Isla X"));
  assert.deepEqual(q.date, { $gte: new Date("2026-12-31T05:00:00Z"), $lt: new Date("2027-01-01T05:00:00Z") });
  assert.equal(data.movimientos[0].fecha, "2026-12-31 23:59");
  assert.equal(data.movimientos[0].marca, null);
});

test("requisiciones cruzan por lote y código sin duplicar salidas ni inferir vínculos por nombre", async t => {
  mockFind(t, RawMaterialModel, [flour]);
  const item = { material: "a", quantity: 50, quantityDispatched: 40, itemNote: "OCULTO" };
  const req = mockFind(t, InternalRequisitionModel, [
    { movementBatchId: "lote", items: [item, item, { name: "Harina" }] },
  ]);
  const out = mockFind(t, WarehouseMovementModel, [{ batchId: "lote", rawMaterial: "a", quantity: 80 }]);
  const data = await read("bodega_requisiciones", { codigo: "M.1", marca: "sucree", local: "Ríos" });
  assert.ok(req[0].query.brand.test("Sucrée"));
  assert.deepEqual(req[0].query["items.material"], { $in: ["a"] });
  assert.deepEqual(out[0].query, { type: "OUT", rawMaterial: { $in: ["a"] }, batchId: { $in: ["lote"] } });
  assert.equal(data.requisiciones[0].items.length, 2);
  assert.equal(data.requisiciones[0].salidas.length, 1);
  assert.equal(data.requisiciones[0].salidas[0].cantidad, 80);
  const all = await read("bodega_requisiciones", {});
  assert.equal(all.requisiciones[0].items[2].codigo, null);
});

test("compras por entrega conservan fecha lógica y separan estimado de lo recibido", async t => {
  mockFind(t, RawMaterialModel, [flour]);
  mockFind(t, ProviderModel, [vendor]);
  const calls = mockFind(t, SupplierOrderModel, [{
    deliveryDate: new Date("2026-10-10"), provider: "p", invoiceRef: "F", invoicePhotoUrl: "OCULTO",
    totalEstimatedValue: 50, items: [{ material: "a", quantity: 30, quantityReceived: 0 }, { material: "b" }],
  }]);
  const data = await read("bodega_compras", { fechaPor: "entrega", desde: "2026-10-10", codigo: "M.1", proveedor: "Molino" });
  assert.deepEqual(calls[0].query.deliveryDate.$gte, new Date("2026-10-10T00:00:00Z"));
  assert.equal(data.compras[0].entrega, "2026-10-10");
  assert.equal(data.compras[0].items.length, 1);
  assert.equal(data.compras[0].items[0].recibido, 0);
  assert.equal(data.compras[0].estimado_orden, 50);
});

test("facturas filtran líneas por insumo y conservan el total del documento y el pago registrado", async t => {
  mockFind(t, RawMaterialModel, [flour]);
  const calls = mockFind(t, WarehouseReceiptModel, [{
    _id: "lote", invoiceRef: "F", invoiceTotal: 42, isPaid: true, paidAt: new Date("2026-12-25T05:30:00Z"),
    history: ["OCULTO"], paidBy: "OCULTO", lines: [{ rawMaterial: "a", receivedQty: 10 }, { rawMaterial: "b" }],
  }]);
  const data = await read("bodega_facturas", { fechaPor: "pago", pagada: true, hasta: "2026-12-25", codigo: "M.1" });
  assert.deepEqual(calls[0].query.paidAt.$lt, new Date("2026-12-26T05:00:00Z"));
  assert.equal(calls[0].query.isPaid, true);
  assert.equal(data.facturas[0].pago, "2026-12-25 00:30");
  assert.equal(data.facturas[0].total_factura_con_iva, 42);
  assert.equal(data.facturas[0].lineas.length, 1);
  assert.equal(data.facturas[0].lineas[0].recibido, 10);
  assert.doesNotMatch(calls[0].select, /history|paidBy|photo/i);
});

test("no filtra detalles internos de errores del servidor", async t => {
  t.mock.method(RawMaterialModel as any, "find", () => { throw new Error("OCULTO"); });
  const result = await tools.bodega_existencias.run({});
  assert.ok(result.isError);
  assert.doesNotMatch(result.content[0].text, /OCULTO/);
});
