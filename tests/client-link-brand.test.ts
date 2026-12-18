import { ContificoService } from "../src/services/contifico.service";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import { AddressInfo } from "node:net";
import { models } from "../src/models";
import router from "../src/routes/order.router";
import { generateToken } from "../src/utils/jwt.handle";
import { clientLinkUrl, completeClientLink, publicClientLinkView, runClientLinkCron } from "../src/services/client-link.service";
import { EmailService } from "../src/services/email.service";

test("venta con enlace por marca sin enviar mensajes ni persistir pedidos", async (t) => {
  const store = process.env.TIENDA_PUBLIC_URL;
  const mail = process.env.RESEND_API_KEY;
  process.env.TIENDA_PUBLIC_URL = "https://nicole.example.org/";
  process.env.RESEND_API_KEY = randomUUID();
  t.after(() => {
    if (store === undefined) delete process.env.TIENDA_PUBLIC_URL;
    else process.env.TIENDA_PUBLIC_URL = store;
    if (mail === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = mail;
  });
  const server = express().use(express.json()).use("/orders", router).listen(0, "127.0.0.1");
  t.after(() => { server.close(); });
  await new Promise(resolve => server.once("listening", resolve));
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/orders";
  const jwt = await generateToken({ role: "SALES_REP", name: "Prueba" });
  const post = (path: string, data: object) => fetch(url + path, {
    method: "POST", body: JSON.stringify(data),
    headers: { "content-type": "application/json", authorization: "Bearer " + jwt },
  });

  let order: any;
  t.mock.method(models.orders.prototype, "save", async function(this: any) {
    await this.validate();
    order = this;
    return this;
  });
  t.mock.method(models.sellers, "findOne", async () => null);
  t.mock.method(models.orders, "findById", async () => order);
  t.mock.method(models.orders, "findOne", async () => order);
  t.mock.method(models.users, "find", () => ({ select: () => ({ lean: () => [] }) }));
  const send = t.mock.method(EmailService.prototype, "sendBranded", async () => true);
  const line = { name: "Pastel", price: 10, quantity: 1 };
  const sale = {
    customerPhone: "0900000000", totalValue: 11.5, salesChannel: "WhatsApp",
    clientLink: { plannedType: "retiro", customerEmail: "prueba@example.org" },
    products: [{ ...line, source: "sucree" }],
  };
  const mixed = { ...sale, products: [...sale.products, { ...line, source: "nicole" }] };
  assert.equal((await post("", mixed)).status, 400);
  assert.equal(Boolean(order), false);
  const created = await post("", sale);
  assert.equal(created.status, 201);
  const result: any = await created.json();
  const token = order.clientLink.token;
  const expected = "https://sucree.com.ec/pedido/" + token;
  assert.match(token, /^[a-f0-9]{32}$/);
  assert.equal(result.clientLinkUrl, expected);
  assert.match(result.clientWhatsappMessage, /¡Hola! Gracias por tu compra en Sucrée/);
  assert.ok(result.clientWhatsappMessage.includes(expected));
  assert.doesNotMatch(result.clientWhatsappMessage, /Nicole|2 horas|Cliente 09/);
  assert.equal(publicClientLinkView(order).buyerNameKnown, false);
  assert.equal(order.productionStage, "AWAITING_CLIENT");

  order.clientLink.expiresAt = new Date(0);
  await assert.rejects(completeClientLink(token, {}), { status: 410 });
  const renewed: any = await (await post("/" + order.id + "/client-link/renew", {})).json();
  assert.equal(renewed.clientLinkUrl, expected);
  assert.equal(renewed.clientWhatsappMessage, result.clientWhatsappMessage);
  assert.equal(publicClientLinkView(order).status, "PENDING");

  t.mock.method(models.orders, "find", (filter: any) => ({
    limit: () => filter["clientLink.status"] === "PENDING" ? [order] : [],
  }));
  assert.equal((await runClientLinkCron()).reminded, 1);
  assert.equal(send.mock.calls[0].arguments[0]!.cta?.url, expected);
  assert.equal(send.mock.calls[0].arguments[0]!.brand, "Sucrée");

  order.invoiceStatus = "PROCESSED"; // Evita facturación real en esta prueba.
  const input = {
    acceptedTerms: true, deliveryType: "retiro", branch: "Entre Ríos", date: "2099-02-01",
    time: "16:00", recipient: { self: true }, buyer: { name: "Ana Prueba" },
  };
  await assert.rejects(completeClientLink(token, { ...input, deliveryType: "delivery" }), { status: 400 });
  await completeClientLink(token, input);
  assert.equal(order.customerName, "Ana Prueba");
  assert.equal(order.branch, "Entre Ríos");
  assert.equal(order.productionStage, "PENDING");
  assert.equal(publicClientLinkView(order).status, "COMPLETED");
  assert.equal(send.mock.calls[1].arguments[0]!.brand, "Sucrée");
  assert.ok(send.mock.calls[1].arguments[0]!.bodyHtml.includes(expected));
  await assert.rejects(completeClientLink(token, input), { status: 409 });
  assert.equal((await post("/" + order.id + "/client-link/renew", {})).status, 409);

  // El cliente completa el mismo pedido pagado. Solo se usa la cuenta de Sucrée.
  const paid = await post("", { ...sale, products: [{ ...line, contifico_id: "cake", source: "sucree" }],
    paymentDetails: { forma_cobro: "TRA", monto: 11.5, numero_comprobante: "prueba" } });
  assert.equal(paid.status, 201);
  const paidId = order.id;
  assert.equal(order.invoiceQueuedAt, undefined);
  t.mock.method(models.orders, "findOneAndUpdate", async (filter: any) => {
    assert.equal(String(filter._id), paidId);
    assert.equal(filter.invoiceSubmissionAt, null);
    return order;
  });
  const saves: any[] = [];
  t.mock.method(models.orders, "updateOne", async (_q: any, change: any) => {
    saves.push(change.$set);
    return { modifiedCount: 1 };
  });
  const invoice = t.mock.method(ContificoService.prototype, "createInvoice", async function(this: any, data: any) {
    assert.equal(this.source, "sucree");
    assert.equal(data.id, paidId);
    return { id: "test-doc", total: 11.5 };
  });
  const payment = t.mock.method(ContificoService.prototype, "registerCollection", async () => ({}));
  await completeClientLink(order.clientLink.token, { ...input, invoice: { needed: true, ruc: "0100000001",
    businessName: "Ana Prueba", email: "prueba@example.org" } });
  assert.equal(invoice.mock.callCount(), 1);
  assert.equal(payment.mock.callCount(), 1);
  assert.equal(saves[0].invoiceStatus, "PROCESSED");
  assert.equal(saves[0].invoiceInfo.id, "test-doc");

  const legacy: any = await (await post("", { ...sale, products: [line] })).json();
  assert.match(legacy.clientWhatsappMessage, /Nicole Pastry Arts/);
  assert.equal(legacy.clientLinkUrl, "https://nicole.example.org/pedido/" + order.clientLink.token);
  assert.equal(clientLinkUrl(order.clientLink.token, undefined), legacy.clientLinkUrl);
});

test("Sucrée usa su nombre visible y conserva la dirección de envío configurada", async (t) => {
  const previous = process.env.RESEND_API_KEY;
  process.env.RESEND_API_KEY = randomUUID();
  t.after(() => {
    if (previous === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = previous;
  });
  const service = new EmailService();
  const sent: Array<{ from: string; html: string }> = [];
  t.mock.method((service as any).resend.emails, "send", async (data: any) => {
    sent.push(data);
    return { error: null };
  });
  const params = { to: "prueba@example.org", subject: "Pedido", bodyHtml: "Detalles" };
  assert.ok(await service.sendBranded(params));
  assert.ok(await service.sendBranded({ ...params, brand: "Sucrée" }));
  assert.match(sent[0].html, /Nicole Pastry Arts/);
  assert.match(sent[1].html, /Sucrée/);
  assert.doesNotMatch(sent[1].html, /Nicole Pastry/);
  const address = (from: string) => from.match(/<([^>]+)>/)?.[1] || from;
  assert.ok(sent[1].from.startsWith("Sucrée <"));
  assert.ok(address(sent[1].from) === address(sent[0].from));
});
