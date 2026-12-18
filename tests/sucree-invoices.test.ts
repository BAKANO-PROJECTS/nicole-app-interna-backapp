import test from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import { models } from "../src/models";
import { ContificoService } from "../src/services/contifico.service";
import { queueWebInvoice, applyWebPayment } from "../src/controllers/web-order.controller";
import { checkSri, issueSucreeInvoice, invoiceValidationError, readyForInvoice, sucreeInvoiceCron } from "../src/services/sucree-invoices.service";

function sale(): any {
  const o: any = { _id: "test", contificoSource: "sucree", invoiceNeeded: true, totalValue: 22.12,
    invoiceData: { ruc: "9999999999999", email: "test@example.org", businessName: "Consumidor Final" },
    webOrder: { externalId: "web", paymentStatus: "PAID" }, updatedAt: new Date(),
    products: [{ name: "Cake Navideño", quantity: 4, price: 4.8087, contifico_id: "cake" }] };
  applyWebPayment(o, "Payphone", "test");
  queueWebInvoice(o);
  return o;
}

test("solo Sucrée pagada y sin emisión previa entra en la cola nueva", async () => {
  const o = sale();
  assert.equal(o.invoiceStatus, "PENDING");
  assert.ok(o.invoiceQueuedAt);
  assert.equal(readyForInvoice(o), true);
  assert.equal(readyForInvoice({ ...o, webOrder: undefined, clientLink: { status: "COMPLETED" } }), true);
  for (const patch of [{ contificoSource: "nicole" }, { invoiceInfo: { id: "prev" } }, { invoiceStatus: "ERROR" },
    { invoiceStatus: "PROCESSED" }, { invoiceSubmissionAt: new Date() }, { settledInIsland: true },
    { productionStage: "VOID" }, { posInvoiceBranch: "Entre Ríos" }, { voidedAt: new Date() },
    { webOrder: { ...o.webOrder, discard: { at: new Date() } } }, { isGlobalCourtesy: true },
    { webOrder: { ...o.webOrder, paymentStatus: "PENDING_VERIFICATION" } }, { clientLink: { status: "PENDING" } },
    { payments: [] }, { payments: [{ status: "PAID", monto: 22.11, forma_cobro: "TC" }] },
    { payments: [{ status: "PAID", monto: 22.12, forma_cobro: "CR" }] }]) {
    assert.equal(readyForInvoice({ ...o, ...patch }), false);
  }
  assert.equal((await issueSucreeInvoice({ ...o, invoiceQueuedAt: undefined })).ok, false);
  assert.match(invoiceValidationError({ ...o, totalValue: 50 })!, /50/);
  assert.match(invoiceValidationError({ ...o, products: [{}] })!, /productos/);
});

test("botón y cron simultáneos solo emiten una vez. El cobro fallido no reabre el documento", async t => {
  const order = sale();
  let locked = false, posts = 0;
  const changes: any[] = [];
  t.mock.method(models.orders, "findOneAndUpdate", async (match: any) => {
    assert.equal(match.invoiceSubmissionAt, null);
    assert.equal(match.invoiceInfo, null);
    assert.equal(match.updatedAt, order.updatedAt);
    if (locked) return null;
    locked = true;
    return order;
  });
  t.mock.method(models.orders, "updateOne", async (_q: any, change: any) => {
    changes.push(change.$set);
    return { modifiedCount: 1 };
  });
  const api: any = {
    createInvoice: async () => { posts++; return { id: "test", total: "22.12" }; },
    registerCollection: async () => { throw new Error("cobro"); },
  };
  const results = await Promise.all([issueSucreeInvoice(order, api), issueSucreeInvoice(order, api)]);
  assert.equal(posts, 1);
  assert.equal(results.filter(x => x.ok).length, 1);
  assert.equal(changes[0].invoiceStatus, "PROCESSED");
  assert.ok(changes[0].invoiceNextSriCheck);
  assert.ok(changes[1].invoiceCollectionError);
  locked = false;
  api.createInvoice = async () => ({ error: "no pertenece a la empresa" });
  assert.equal((await issueSucreeInvoice(order, api)).ok, false);
  assert.equal(changes.at(-1).invoiceStatus, "ERROR");
});

test("redondeo de cuatro cakes con IVA verificable y banco exclusivo de Sucrée, sin red", async t => {
  const service: any = new ContificoService("sucree");
  service.nextInvoiceNumber = async () => "prueba";
  service.resolvePosId = async () => "pos";
  service.resolveVendedorPayload = async () => null;
  service.getBankAccounts = async () => [{ estado: "A", nombre: "BANCO INTERNACIONAL", id: "sucree" }];
  const bodies: any[] = [];
  t.mock.method(axios, "post", async (_url: string, body: any) => { bodies.push(body); return { data: { id: "test" } }; });
  const o = sale();
  const result = await service.createInvoice(o);
  assert.equal(result.roundingDifferenceCents, 1);
  assert.equal(o.totalValue, 22.12);
  assert.equal(bodies[0].total, 22.11);
  assert.equal(bodies[0].iva, 2.88);
  assert.equal(Math.round((bodies[0].subtotal_12 + bodies[0].iva) * 100), 2211);
  assert.equal((await service.createInvoice({ ...o, totalValue: 24 })).error != null, true);
  assert.equal(bodies.length, 1);
  await service.registerCollection("test", { forma_cobro: "TRA", caja_id: "prueba", cuenta_bancaria_id: "nicole" });
  assert.equal(bodies[1].cuenta_bancaria_id, "sucree");
});

test("se solicita autorización solo al firmar y se verifica en otra ejecución", async t => {
  let state = "No se ha firmado", sends = 0;
  const changes: any[] = [];
  const api: any = { getDocumentEstado: async () => ({ estado: state }), sendToSri: async () => { sends++; },
    getDocument: async () => ({ autorizacion: "autorizada" }) };
  t.mock.method(models.orders, "updateOne", async (_q: any, change: any) => changes.push(change));
  const o = { ...sale(), invoiceInfo: { id: "test" }, invoiceSubmissionAt: new Date() };
  await checkSri(o, api);
  assert.equal(sends, 0);
  state = "Firmado";
  await checkSri(o, api);
  o.invoiceSentToSriAt = changes[0].$set.invoiceSentToSriAt;
  await checkSri(o, api);
  assert.equal(sends, 1);
  state = "Autorizado";
  await checkSri(o, api);
  assert.equal(changes[1].$set["invoiceInfo.autorizacion"], "autorizada");
  assert.equal(changes[1].$unset.invoiceNextSriCheck, 1);
});

test("el cron deniega acceso si falta el secreto o el bearer", async () => {
  const original = process.env.CRON_SECRET;
  try {
    for (const value of ["", "test"]) {
      process.env.CRON_SECRET = value;
      let status;
      await sucreeInvoiceCron({ get: () => "" } as any,
        { set: () => {}, sendStatus: (v: number) => { status = v; } } as any);
      assert.equal(status, 401);
    }
  } finally {
    if (original === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = original;
  }
});

test("solo el botón reintenta el rechazo comprobado y una reserva nueva bloquea el segundo clic", async t => {
  const attempt = new Date(Date.now() - 5000);
  const o = { ...sale(), invoiceStatus: "ERROR", invoiceSubmissionAt: attempt };
  assert.equal(readyForInvoice(o, true), false);
  o.invoiceRejectedAttemptAt = attempt;
  assert.equal(readyForInvoice(o), false);
  assert.equal(readyForInvoice(o, true), true);
  assert.equal(readyForInvoice({ ...o, invoiceInfo: { id: "doc" } }, true), false);
  assert.equal(readyForInvoice({ ...o, invoiceSubmissionAt: new Date() }, true), false);
  let current = attempt;
  t.mock.method(models.orders, "findOneAndUpdate", async (match: any, update: any) => {
    assert.equal(match.invoiceStatus, "ERROR");
    assert.equal(match.invoiceRejectedAttemptAt, attempt);
    if (match.invoiceSubmissionAt !== current) return null;
    current = update.$set.invoiceSubmissionAt;
    return o;
  });
  t.mock.method(models.orders, "updateOne", async () => ({ modifiedCount: 1 }));
  const charges: number[] = [];
  const api: any = {
    createInvoice: async () => ({ id: "doc", total: 22.11 }),
    registerCollection: async (_id: string, p: any) => charges.push(p.monto),
  };
  await Promise.all([issueSucreeInvoice(o, api, true), issueSucreeInvoice(o, api, true)]);
  assert.deepEqual(charges, [22.11]);
  assert.equal(o.payments[0].monto, 22.12);
});

test("un timeout no se considera un rechazo de saldo ni habilita otra emisión", async t => {
  const o = sale();
  const changes: any[] = [];
  t.mock.method(models.orders, "findOneAndUpdate", async () => o);
  t.mock.method(models.orders, "updateOne", async (_q: any, change: any) => changes.push(change.$set));
  const api: any = { createInvoice: async () => { throw new Error("timeout"); } };
  await issueSucreeInvoice(o, api);
  assert.equal(changes[0].invoiceRejectedAttemptAt, undefined);
  api.createInvoice = async () => ({ balanceRejected: true, error: "descuadre" });
  await issueSucreeInvoice(o, api);
  assert.ok(changes[1].invoiceRejectedAttemptAt instanceof Date);
});
