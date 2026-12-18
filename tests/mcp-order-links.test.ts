import test, { TestContext } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { models } from "../src/models";
import { registerOrderLinkTools } from "../src/services/mcp/mcp-order-links";

const data = [
  {
    _id: "a", webOrder: { code: "NP-123", paymentStatus: "PAID", buyer: { name: "PRIVADO" } },
    createdAt: new Date("2026-12-02T03:00Z"), deliveryDate: null, sellerName: "Véndedor",
    contificoSource: "sucree", totalValue: 22.12, invoiceStatus: "PROCESSED",
    customerName: "PRIVADO", deliveryAddress: "PRIVADO", invoiceData: { email: "PRIVADO" },
    clientLink: { token: "PRIVADO", status: "PENDING", customerEmail: "PRIVADO" },
    payments: [{ monto: 22.12, status: "PAID", forma_cobro: "TC", numero_tarjeta: "PRIVADO", reference: "PRIVADO" }],
    invoiceInfo: { id: "f1", documento: "001-001-1", total: "22.11", iva: "2.88", fecha_emision: "01/12/2026", autorizacion: "PRIVADO" },
    autorizadoSri: true, invoiceError: "PRIVADO", invoiceCollectionError: "PRIVADO",
    products: [{ _id: "p1", name: "PRIVADO", quantity: 4, contifico_id: "abc", customerNote: "PRIVADO" }],
    dispatches: [{ receptionStatus: "PROBLEM", items: [{ productId: "p1", quantitySent: 4, quantityReceived: 0, itemNote: "PRIVADO" }] }],
  },
  {
    _id: "b", totalValue: 12, posInvoiceBranch: "Isla", invoiceStatus: "PENDING", deliveryDate: new Date("2026-12-03T00:00Z"),
    payments: [{ monto: 12, status: "PAID", forma_cobro: "CR" }, { monto: 12, status: "ERROR" }, { monto: 12, status: "PENDING" }],
  },
  { _id: "c", totalValue: 10, settledInIsland: true, payments: [{ status: "PAID", monto: 3, forma_cobro: "ISLA" }] },
  { _id: "d", totalValue: 15, invoiceInfo: { numero: "002", total: "15.00" }, invoiceStatus: "PROCESSED" },
  { _id: "e", totalValue: 8, invoiceStatus: "ERROR", invoiceInfo: { id: "f3", total: null } },
  { _id: "f", totalValue: 9, invoiceStatus: "PENDING" },
  { _id: "g", totalValue: 11, invoiceInfo: { id: "f4", total: 11, anulado: true } },
];

function setup(t: TestContext) {
  let call!: (f: object) => Promise<any>;
  let query: any;
  registerOrderLinkTools({ registerTool(name: string, config: any, cb: any) {
    assert.equal(name, "cruce_pedidos_facturas");
    assert.equal(config.annotations.readOnlyHint, true);
    call = async f => {
      const reply = await cb(z.object(config.inputSchema).parse(f));
      assert.doesNotMatch(reply.content[0].text, /PRIVADO/);
      return JSON.parse(reply.content[0].text);
    };
  } } as any);
  t.mock.method(models.orders, "aggregate", (pipeline: any[]) => {
    query = pipeline[0].$match;
    const fields = Object.keys(pipeline[1].$project);
    assert.ok(fields.includes("clientLink.status"));
    assert.ok(fields.includes("invoiceInfo.id"));
    assert.doesNotMatch(fields.join(" "), /token|customer|invoiceData|autorizacion|numero_tarjeta|reference|notes|proof|identification/i);
    assert.deepEqual(pipeline[2].$sort, { createdAt: -1, _id: -1 });
    return { cursor: async function* () { yield* data; } };
  });
  t.mock.method(require("../src/services/master-list.service"), "resolveMasterRows", async (items: any[]) => {
    assert.equal(items.length, 1);
    assert.equal(items[0].company, "sucree");
    assert.equal(items[0].contificoId, "abc");
    return [{ code: "PT-01" }];
  });
  return { call, match: () => query };
}

test("el resumen cubre el filtro completo, mantiene centavos y excluye crédito, pendientes y errores", async t => {
  const { call, match } = setup(t);
  const a = await call({ desde: "2026-12-01", limite: 1 });
  assert.deepEqual(match().createdAt, { $gte: new Date("2026-12-01T05:00Z"), $lt: new Date("2026-12-02T05:00Z") });
  assert.equal(a.total, 7);
  assert.equal(a.hay_mas, true);
  assert.equal(a.resumen.cobrado, 25.12);
  assert.deepEqual(a.resumen.por_conciliacion, { diferencia: 1, caja: 2, coincide: 1, sin_total: 1, sin_vinculo: 1, anulada: 1 });
  assert.equal(a.resumen.diferencia_neta_comparables, -0.01);
  const row = a.filas[0];
  assert.equal(row.registro, "2026-12-01T22:00:00-05:00");
  assert.equal(row.enlace_cliente.estado, "PENDING");
  assert.equal(row.entrega.fecha, null);
  assert.equal(row.factura.autorizado_sri, true);
  assert.equal(row.factura.iva, 2.88);
  assert.equal(row.diferencia_factura_menos_pedido, -0.01);
  assert.equal(row.productos[0].codigo, "PT-01");
  assert.equal(row.despachos[0].productos[0].recibidos, 0);
});

test("caja y liquidación en isla quedan aparte, con filtros y fechas de entrega civiles", async t => {
  const { call, match } = setup(t);
  const a = await call({ hasta: "2026-12-03", fecha_por: "entrega", marca: "nicole", factura: "caja", limite: 1 });
  assert.deepEqual(match().deliveryDate, { $gte: new Date("2026-12-03T00:00Z"), $lt: new Date("2026-12-04T00:00Z") });
  assert.deepEqual(match().contificoSource, { $ne: "sucree" });
  assert.equal(a.total, 2);
  assert.equal(a.filas[0].cobro, "pendiente");
  assert.equal(a.filas[0].conciliacion, "caja");
  assert.equal(a.filas[0].diferencia_factura_menos_pedido, null);
  assert.equal(a.filas[0].entrega.fecha, "2026-12-03");
  const b = await call({ desde: "2026-12-01", conciliacion: "caja", limite: 1, pagina: 2 });
  assert.equal(b.filas[0].cobro, "parcial");
  assert.equal(b.filas[0].saldo, 7);
  assert.equal(b.hay_mas, false);
});

test("permite búsquedas directas y aplica vendedor, estado de pago y factura antes de paginar", async t => {
  const { call, match } = setup(t);
  const a = await call({ marca: "sucree", id_o_codigo: "np-123", numero_factura: "001-001-1", factura_id: "f1",
    vendedor: "vendedor", canal: "Tienda Online", cobro: "pagado", factura: "procesada", conciliacion: "diferencia" });
  assert.equal(match()["webOrder.code"], "NP-123");
  assert.equal(match()["invoiceInfo.id"], "f1");
  assert.equal(match().salesChannel, "Tienda Online");
  assert.equal(match().contificoSource, "sucree");
  assert.equal(match().voidedAt, null);
  assert.equal(a.total, 1);
  const id = "0123456789abcdef01234567";
  const b = await call({ id_o_codigo: id, incluir_anulados: true, conciliacion: "sin_total" });
  assert.equal(String(match()._id), id);
  assert.equal("voidedAt" in match(), false);
  assert.equal(b.filas[0].diferencia_factura_menos_pedido, null);
});

test("evita cruce sin acotar, fechas inválidas e intervalos excesivos", async t => {
  const { call, match } = setup(t);
  assert.ok((await call({})).error);
  assert.ok((await call({ desde: "2026-03-01", hasta: "2026-01-01" })).error);
  assert.ok((await call({ desde: "2026-01-01", hasta: "2026-04-01" })).error);
  await assert.rejects(call({ desde: "2026-02-30" }));
  assert.equal(match(), undefined);
});
