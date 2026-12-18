import { createHash, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import { models } from "../models";
import { APP_INVOICES_FILTER, isPosInvoice } from "../utils/pos-invoice";
import { ContificoService } from "./contifico.service";
import { collectionAmounts } from "./invoice-totals";
import { sucreeProductId } from "./sucree-catalog.service";

const svc = new ContificoService("sucree");
const cents = (v: unknown) => Math.round(Number(v) * 100);
const minute = 60_000;
const eligible = {
  contificoSource: "sucree", invoiceNeeded: true, invoiceStatus: "PENDING",
  invoiceQueuedAt: { $exists: true }, invoiceSubmissionAt: null, invoiceInfo: null,
  ...APP_INVOICES_FILTER, settledInIsland: { $ne: true }, voidedAt: null,
  productionStage: { $ne: "VOID" }, "webOrder.discard.at": null,
};

// Solo el botón puede retomar un intento con rechazo confirmado. La marca
// corresponde al intento exacto, nunca a un timeout posterior ni a toda la orden.
export function canRetryRejectedInvoice(order: any): boolean {
  return order.invoiceStatus === "ERROR" && !order.invoiceInfo && !!order.invoiceSubmissionAt &&
    Number(order.invoiceRejectedAttemptAt) === Number(order.invoiceSubmissionAt);
}

export function readyForInvoice(order: any, manual = false): boolean {
  if (order.contificoSource !== "sucree" || !order.invoiceNeeded || order.invoiceInfo ||
      ((order.invoiceSubmissionAt || order.invoiceStatus === "ERROR") && !(manual && canRetryRejectedInvoice(order))) ||
      order.invoiceStatus === "PROCESSED" ||
      order.settledInIsland || isPosInvoice(order) || order.isGlobalCourtesy || order.voidedAt ||
      order.productionStage === "VOID" || order.webOrder?.discard?.at ||
      /^(VOID|CANCEL|ANUL|RETURN|DEVUEL)/i.test(order.status || "") ||
      order.dispatchStatus === "RETURNED" || /^restock/i.test(order.salesChannel || "")) return false;
  if (order.webOrder?.externalId && order.webOrder.paymentStatus !== "PAID") return false;
  if (order.clientLink?.status === "PENDING" &&
      order.clientLink.invoiceDeadlineHandled !== "CONSUMIDOR_FINAL") return false;
  const paid = order.payments || [];
  return cents(order.totalValue) > 0 && paid.length > 0 &&
    paid.every((p: any) => p.status === "PAID" && ["TC", "TRA", "EF"].includes(p.forma_cobro) && cents(p.monto) > 0) &&
    paid.reduce((sum: number, p: any) => sum + cents(p.monto), 0) === cents(order.totalValue);
}

// Se llama desde un evento nuevo de venta/cobro. Los PENDING históricos no se incorporan en lote.
export function queueSucreeInvoice(order: any): void {
  if (!readyForInvoice(order)) return;
  order.invoiceQueuedAt ??= new Date();
  order.invoiceStatus = "PENDING";
}

export function invoiceValidationError(order: any): string | undefined {
  const data = order.invoiceData;
  const id = String(data?.ruc || "").replace(/\s/g, "");
  if (!/^\d{10}(\d{3})?$/.test(id) || !data?.businessName?.trim() || !data.email?.trim())
    return "Revisar identificación, razón social y correo antes de facturar.";
  if (cents(order.totalValue) >= 5000 && /^9+$/.test(id)) return "Desde $50 se requieren datos de factura.";
  if (!order.products?.length || order.products.some((p: any) => !p.contifico_id?.trim() ||
      !(p.quantity > 0) || !(p.price >= 0))) return "Revisar productos y códigos de Contífico Sucrée.";
}

const review = "Verificar en Contífico antes de reintentar. La emisión no se pudo confirmar.";
export async function issueSucreeInvoice(order: any, service = svc, manual = false): Promise<{ok: boolean; error?: string}> {
  if (!order.invoiceQueuedAt || !readyForInvoice(order, manual)) return { ok: false, error: "Pedido no disponible para emitir." };
  const retry = manual && canRetryRejectedInvoice(order);
  const snapshot = {
    ...eligible, _id: order._id, updatedAt: order.updatedAt,
    ...(retry ? {
      invoiceStatus: "ERROR", invoiceSubmissionAt: order.invoiceSubmissionAt,
      invoiceRejectedAttemptAt: order.invoiceSubmissionAt,
    } : {}),
  };
  // El catálogo puede haber tardado demasiado en el checkout. Reintentar solo la lectura.
  if (order.webOrder?.externalId && order.products.some((p: any) => !p.contifico_id)) {
    const catalog = await service.getCachedProducts(2000, true);
    if (!Array.isArray(catalog) || !catalog.length) throw new Error("Catálogo no disponible");
    for (const p of order.products) p.contifico_id ||= sucreeProductId(p.name, catalog);
  }
  const error = invoiceValidationError(order);
  if (error) {
    await models.orders.updateOne(snapshot, { $set: { invoiceStatus: "ERROR", invoiceError: error } });
    return { ok: false, error };
  }

  // Un único emisor (botón, link o cron). Si la conexión se corta tras enviar el POST,
  // conservar la marca y solicitar conciliación. Nunca volver a crear a ciegas.
  const at = new Date(Math.max(Date.now(), Number(order.invoiceSubmissionAt || 0) + 1));
  const claimed = await models.orders.findOneAndUpdate(snapshot, {
    $set: { invoiceSubmissionAt: at, invoiceStatus: "PENDING", products: order.products },
    ...(retry ? { $push: { auditLog: { user: "Sistema", at, action: "Reintento manual tras rechazo confirmado de factura" } } } : {}),
  }, { new: true });
  if (!claimed) return { ok: false, error: "Pedido actualizado o factura ya en proceso." };
  const lock = { _id: order._id, invoiceSubmissionAt: at, invoiceInfo: null };
  let doc;
  try {
    doc = await service.createInvoice(claimed);
    if (!doc?.id && (doc?.beforeSubmit === true || doc?.balanceRejected === true)) {
      await models.orders.updateOne(lock, { $set: {
        invoiceStatus: "ERROR", invoiceError: doc.error, invoiceRejectedAttemptAt: at,
      } });
      return { ok: false, error: doc.error };
    }
    if (!doc?.id || doc.error) throw new Error(review);
  } catch {
    await models.orders.updateOne(lock, { $set: { invoiceStatus: "ERROR", invoiceError: review } });
    return { ok: false, error: review };
  }
  const stored = await models.orders.updateOne(lock, {
    $set: { invoiceStatus: "PROCESSED", invoiceInfo: doc, invoiceNextSriCheck: new Date() },
    $unset: { invoiceError: 1 },
  });
  if (!stored.modifiedCount) return { ok: false, error: review };

  // El cobro y el envío al SRI nunca deben provocar una segunda factura.
  try {
    const amounts = collectionAmounts(claimed, doc.total);
    for (const [index, payment] of claimed.payments.entries()) {
      const monto = amounts[index];
      const { forma_cobro, numero_comprobante, tipo_ping, numero_tarjeta } = payment;
      const fecha = new Date(payment.fecha).toLocaleDateString("en-CA", { timeZone: "America/Guayaquil" });
      await service.registerCollection(doc.id, { forma_cobro, monto, numero_comprobante, tipo_ping, numero_tarjeta, fecha });
    }
  } catch {
    await models.orders.updateOne({ _id: order._id, "invoiceInfo.id": doc.id }, {
      $set: { invoiceCollectionError: "Factura emitida. Conciliar cobros con Contífico." },
    });
    console.warn("[sucree-invoices] revisar cobros", String(order._id));
  }
  return { ok: true };
}

// Contífico firma de forma asíncrona. No dejar temporizadores vivos tras la respuesta de Vercel.
export async function checkSri(order: any, service = svc) {
  const id = order.invoiceInfo.id;
  const match = { _id: order._id, "invoiceInfo.id": id };
  const state = (await service.getDocumentEstado(id))?.estado;
  if (state === "Autorizado") {
    const doc = await service.getDocument(id);
    if (!doc?.autorizacion) return;
    await models.orders.updateOne(match, {
      $set: { "invoiceInfo.autorizacion": doc.autorizacion, invoiceSentToSriAt: order.invoiceSentToSriAt || new Date() },
      $unset: { invoiceNextSriCheck: 1 },
    });
  } else if (state === "Firmado" && !order.invoiceSentToSriAt) {
    const response = await service.sendToSri(id);
    if (response?.error) throw new Error("Revisar envío al SRI");
    await models.orders.updateOne(match, { $set: { invoiceSentToSriAt: new Date() } });
  } else if (/rechaz|devuelt|no autorizado|anulad/i.test(state || "") ||
             Date.now() - Number(order.invoiceSubmissionAt) > 24 * 60 * minute) {
    await models.orders.updateOne(match, {
      $set: { invoiceError: "Documento emitido. Revisar autorización SRI en Contífico." },
      $unset: { invoiceNextSriCheck: 1 },
    });
  }
}

export async function sucreeInvoiceCron(req: Request, res: Response) {
  res.set("Cache-Control", "private, no-store");
  const secret = process.env.CRON_SECRET;
  const hash = (v: string) => createHash("sha256").update(v).digest();
  if (!secret || !timingSafeEqual(hash(req.get("authorization") || ""), hash("Bearer " + secret))) {
    res.sendStatus(401);
    return;
  }
  const result = { issued: 0, checked: 0, errors: 0 };
  const start = Date.now();
  // Caída entre el POST y el guardado: visible en la bandeja de errores, sin reenvío.
  await models.orders.updateMany({
    contificoSource: "sucree", invoiceSubmissionAt: { $lt: new Date(start - 10 * minute) },
    invoiceStatus: "PENDING", invoiceInfo: null,
  }, { $set: { invoiceStatus: "ERROR", invoiceError: review } });
  const pending = await models.orders.find(eligible).sort({ invoiceQueuedAt: 1 }).limit(10);
  for (const order of pending) {
    if (Date.now() - start > 150_000) break;
    try {
      if ((await issueSucreeInvoice(order)).ok) result.issued++;
      else result.errors++;
    } catch { result.errors++; }
  }
  for (let i = 0; i < 20 && Date.now() - start < 245_000; i++) {
    const order = await models.orders.findOneAndUpdate({
      contificoSource: "sucree", invoiceStatus: "PROCESSED", "invoiceInfo.id": { $exists: true },
      invoiceNextSriCheck: { $lte: new Date(start) }, voidedAt: null, productionStage: { $ne: "VOID" },
    }, { $set: { invoiceNextSriCheck: new Date(Date.now() + 2 * minute) } }, { sort: { invoiceNextSriCheck: 1 } });
    if (!order) break;
    try { await checkSri(order); result.checked++; } catch { result.errors++; }
  }
  console.log("[sucree-invoices]", JSON.stringify(result));
  res.json(result);
}
