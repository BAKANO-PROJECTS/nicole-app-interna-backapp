import { test } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import { ContificoService } from "../src/services/contifico.service";
import { collectionAmounts, invoiceTotals } from "../src/services/invoice-totals";

const line = (price: number, quantity = 1, name = "Producto") => ({ name, price, quantity, contifico_id: name });
const order = {
  totalValue: 191,
  products: [line(30.434, 1, "Ginger Cake"), line(43.4783, 3, "Canasta esencial"), line(6, 1, "Delivery")],
  invoiceData: { ruc: "9999999999999" },
};
function balanced(invoice: ReturnType<typeof invoiceTotals>) {
  const sum = invoice.detalles.reduce((s, p) => {
    const computed = Math.round(p.precio * p.cantidad * (100 - p.porcentaje_descuento) + 1e-7);
    assert.equal(Math.round(p.base_gravable * 100), computed);
    return s + computed;
  }, 0);
  assert.equal(Math.round(invoice.subtotal_12 * 100), sum);
  assert.equal(Math.round(invoice.iva * 100), Math.round(sum * 15 / 100));
  assert.equal(Math.round(invoice.total * 100), sum + Math.round(sum * 15 / 100));
}
test("el asiento de 191 cuadra por línea y mantiene el importe del pedido", () => {
  const original = structuredClone(order);
  const invoice = invoiceTotals(order);
  balanced(invoice);
  assert.deepEqual(invoice.detalles.map(d => d.base_gravable), [30.43, 130.44, 5.22]);
  assert.equal(invoice.subtotal_12, 166.09);
  assert.equal(invoice.iva, 24.91);
  assert.equal(invoice.total, 191);
  assert.deepEqual(order, original);
});

test("ambas marcas usan la misma base y el mismo IVA en POST y PUT", async t => {
  const payloads: any[] = [];
  for (const method of ["post", "put"] as const) {
    t.mock.method(axios, method, async (_url: string, payload: any) => {
      payloads.push(payload);
      return { data: { id: "prueba", total: payload.total } };
    });
  }
  for (const source of ["sucree", "nicole"] as const) {
    const svc: any = new ContificoService(source);
    svc.nextInvoiceNumber = async () => "prueba";
    svc.resolvePosId = async () => "pos";
    svc.resolveVendedorPayload = async () => null;
    await svc.createInvoice(order);
    await svc.repairDocument("prueba", order);
    const bad = { ...order, totalValue: 192 };
    assert.equal((await svc.createInvoice(bad)).beforeSubmit, true);
    await assert.rejects(svc.repairDocument("prueba", bad), {status: 422});
  }
  assert.equal(payloads.length, 4);
  for (const p of payloads) {
    balanced(p);
    assert.equal(p.total, 191);
    assert.equal(p.iva, 24.91);
  }
});

test("el máximo es cinco centavos, se reparte el residuo y se respetan cortesías y delivery", () => {
  const products = Array.from({ length: 9 }, () => line(1.0049));
  const invoice = invoiceTotals({ totalValue: 10.40, products });
  balanced(invoice);
  assert.equal(invoice.total, 10.40);
  assert.throws(() => invoiceTotals({ totalValue: 10.41, products }), {status: 422});
  const discounted = invoiceTotals({ totalValue: 14.78, globalDiscountPercentage: 15,
    products: [line(10), { ...line(2), isCourtesy: true }, line(5, 1, "Delivery")] });
  balanced(discounted);
  assert.deepEqual(discounted.detalles.map(d => d.porcentaje_descuento), [15, 100, 0]);
  assert.equal(discounted.detalles[1].base_gravable, 0);
  assert.equal(invoiceTotals({ ...order, totalValue: 0, isGlobalCourtesy: true }).total, 0);
});

test("un salto de IVA deja como máximo un centavo identificado, sin alterar cobros originales", () => {
  const sale = { totalValue: 35, products: [line(30.434)], payments: [{ monto: 5 }, { monto: 30 }] };
  const invoice = invoiceTotals(sale);
  balanced(invoice);
  assert.equal(invoice.total, 34.99);
  assert.deepEqual(collectionAmounts(sale, invoice.total), [5, 29.99]);
  assert.deepEqual(sale.payments, [{ monto: 5 }, { monto: 30 }]);
  assert.throws(() => collectionAmounts(sale, 35.01));
  assert.throws(() => collectionAmounts(sale, 34.98));
  assert.throws(() => collectionAmounts({ ...sale, payments: [{ monto: 34.99 }] }, 34.99));
  for (let n = 100; n <= 10000; n++) {
    const price = n / 100;
    const result = invoiceTotals({ totalValue: price, products: [line(price, 1, "Delivery")] });
    balanced(result);
    assert.ok([0, 1].includes(n - Math.round(result.total * 100)));
  }
});

test("solo una respuesta de rechazo inequívoca de Contífico habilita la corrección de un asiento", async t => {
  const svc: any = new ContificoService("sucree");
  svc.nextInvoiceNumber = async () => "prueba";
  svc.resolvePosId = async () => "pos";
  svc.resolveVendedorPayload = async () => null;
  const data: any = { mensaje: "Los saldos de debe y haber del asiento de Prueba no cuadran", cod_error: 0 };
  const response = { status: 400, data };
  t.mock.method(axios, "post", async () => { throw { response }; });
  t.mock.method(console, "error", () => {});
  assert.equal((await svc.createInvoice(order)).balanceRejected, true);
  response.status = 503;
  assert.equal((await svc.createInvoice(order)).balanceRejected, undefined);
  response.status = 400;
  data.id = "existente";
  assert.equal((await svc.createInvoice(order)).balanceRejected, undefined);
});
