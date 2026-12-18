import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { models } from "../src/models";
import { masterListService } from "../src/services/master-list.service";
import { POSRestockService } from "../src/services/pos-restock.service";
import { registerTraceTools } from "../src/services/mcp/mcp-trace-tools";

const base = { empresa: "sucree", producto: "limon", desde: "2026-11-30", hasta: "2026-11-30" };
let call: (args: typeof base) => Promise<any>;
registerTraceTools({
  registerTool(name: string, config: any, handle: typeof call) {
    assert.equal(name, "trazabilidad_producto");
    assert.equal(config.annotations.readOnlyHint, true);
    call = handle;
  },
} as any);

function fixture(t: TestContext, empresa = "sucree") {
  const local = empresa === "sucree" ? "Entre Ríos" : "San Marino";
  const queries = new Map<string, any>();
  const stub = (model: any, key: string, data: any, method = "find") =>
    t.mock.method(model, method, (filter: any) => {
      queries.set(key, filter);
      return { select: () => ({ lean: async () => data }) };
    });
  stub(models.inventoryCatalogs, "catalog", { blocks: [{ key: "pt", categories: [{ products: [
    { code: "A1", name: "Tarta de limón", unit: "unidad" },
    { code: "B2", name: "Tarta de café", unit: "unidad" },
  ] }] }] }, "findOne");
  t.mock.method(masterListService, "contificoMaps", async (company: string) => {
    assert.equal(company, empresa);
    return {
      byId: new Map(), byName: new Map(), nameByCode: new Map(),
      codeById: new Map([["id1", "A1"], ["id2", "B2"]]), codeByName: new Map([["tarta", "A1"]]),
    };
  });
  stub(models.branches, "branches", [{ name: local }]);
  stub(models.productionEntries, "entries", [{ date: base.desde, operatorName: "PRIVADO",
    items: [{ code: "A1", quantity: 10 }, { code: "B2", quantity: 57 }] }]);
  const d = {
    _id: "d", destination: local, reportedAt: new Date("2026-11-30T05:00Z"),
    receptionStatus: "PROBLEM", receivedAt: new Date("2026-12-01T04:59Z"), receivedBy: "PRIVADO",
    items: [{ productId: "p", quantitySent: 4, quantityReceived: 3, itemNote: "PRIVADO" },
      { productId: "q", quantitySent: 11, quantityReceived: 11 }],
  };
  const order = {
    _id: "o", customerName: "PRIVADO", salesChannel: "Restock", orderDate: new Date("2026-11-29"),
    products: [{ _id: "p", name: "Anterior", contifico_id: "id1" }, { _id: "q", name: "Tarta de limón", contifico_id: "id2" }],
    dispatches: [d, { ...d, reportedAt: new Date("2026-12-01T05:00Z"), receivedAt: null, receptionStatus: "PENDING" }],
  };
  stub(models.orders, "orders", [order, { ...order, salesChannel: "Web",
    dispatches: [{ ...d, destination: "PRIVADO", receivedAt: null, receptionStatus: "PENDING" }] }]);
  stub(models.posDailyEntries, "closures", [{ branch: local, date: new Date(base.desde), submittedBy: "PRIVADO",
    items: [{ code: "A1", stockFinal: null, bajas: 1, ventaFueraIsla: 1, ventaCombo: 2 }] }]);
  const sales = t.mock.method(POSRestockService.prototype, "getDailySales", async () => ({
    available: true, products: { Tarta: 2 }, notasCredito: [{ cliente: "PRIVADO" }],
  }));
  return { queries, sales };
}

test("Sucrée separa la producción, despachos y recepción real en Ecuador sin consultar cajas de Nicole", async t => {
  const { queries, sales } = fixture(t);
  const res = await call(base);
  const raw = res.content[0].text;
  assert.doesNotMatch(raw, /PRIVADO/);
  const result = JSON.parse(raw);
  assert.equal(queries.get("orders").contificoSource, "sucree");
  assert.equal(queries.get("orders").salesChannel.$ne, "Restock-Bodega");
  assert.equal(queries.get("orders").$or[0]["dispatches.reportedAt"].$lt.toISOString(), "2026-12-01T05:00:00.000Z");
  assert.equal(queries.get("closures").status, "submitted");
  assert.equal(queries.get("entries").company, "sucree");
  assert.equal(queries.get("branches").company, "sucree");
  assert.equal(sales.mock.callCount(), 0);
  assert.deepEqual(result.diario, [{ fecha: base.desde, producido: 10, a_islas: 4, a_pedidos: 4, recibido_islas: 3 }]);
  assert.equal(result.despachos[0].fecha_cierre_asignada, base.desde);
  assert.equal(result.despachos[1].recibido, null);
  assert.equal(result.despachos[1].local, null);
  assert.equal(result.cierres[0].stock_final, null);
  assert.equal(result.cierres[0].venta_manual, 3);
  assert.deepEqual(result.ventas_contifico, []);
});

test("Nicole vincula unidades de Contífico solo con caja y producto identificados", async t => {
  const { queries, sales } = fixture(t, "nicole");
  const args = { ...base, empresa: "nicole", producto: "a1" };
  const raw = (await call(args)).content[0].text;
  assert.doesNotMatch(raw, /PRIVADO/);
  assert.deepEqual(queries.get("orders").contificoSource, { $in: ["nicole", null] });
  assert.deepEqual(JSON.parse(raw).ventas_contifico, [{ local: "San Marino", fecha: base.desde, unidades: 2 }]);
  sales.mock.mockImplementation(async () => ({ available: true, products: { Otro: 8 } } as any));
  assert.equal(JSON.parse((await call(args)).content[0].text).ventas_contifico[0].unidades, null);
});

test("no mezcla nombres ambiguos ni admite fechas imposibles o rangos excesivos", async t => {
  const { queries } = fixture(t);
  for (const hasta of ["2026-11-31", "2026-11-28", "2026-12-07"]) {
    assert.equal((await call({ ...base, hasta })).isError, true);
  }
  assert.equal(queries.size, 0);
  const result = JSON.parse((await call({ ...base, producto: "tarta" })).content[0].text);
  assert.equal(result.coincidencias, 2);
  assert.equal(queries.size, 1);
});
