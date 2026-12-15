import { createHash } from "node:crypto";
import { OrderModel } from "../models/order.model";

type Buyer = { email?: string; ruc?: string; cedula?: string };
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

// Misma normalización que tools/navidad/audience.cjs de la tienda.
export function purchaseHashes(buyers: Buyer[]) {
  const emails = new Set<string>(), ids = new Set<string>();
  for (const buyer of buyers) {
    for (const email of (buyer.email || "").toLowerCase().split(/[;,\s]+/)) {
      if (!/^[^@]+@[^@]+\.[^@]+$/.test(email)) continue;
      const [local, domain] = email.split("@");
      const alias = ["gmail.com", "googlemail.com"].includes(domain)
        ? local.split("+")[0].replaceAll(".", "") + "@gmail.com"
        : email;
      emails.add(hash(alias));
    }
    for (const key of [buyer.ruc, buyer.cedula]) {
      const digits = String(key || "").replace(/\D/g, "").slice(0, 10);
      if (digits && !/^(9+|0+)$/.test(digits)) ids.add(hash(digits));
    }
  }
  return { emails: [...emails], ids: [...ids] };
}

export function ecuadorDay(now: Date) {
  return new Date(+now - 5 * 3600000).toISOString().slice(0, 10);
}

async function internalBuyers(date: string): Promise<Buyer[]> {
  const from = new Date(date + "T00:00:00-05:00");
  const range = { $gte: from, $lt: new Date(+from + 86400000) };
  const rows = await OrderModel.find({
    contificoSource: { $ne: "sucree" },
    $or: [{ createdAt: range }, { orderDate: range }, { wheelPaidAt: range }, { "payments.fecha": range }],
  }).select("invoiceData.email invoiceData.ruc webOrder.customerEmail webOrder.customerIdNumber clientLink.customerEmail wheelEmail")
    .maxTimeMS(10000).lean();
  return rows.flatMap(o => [
    { email: o.invoiceData?.email, ruc: o.invoiceData?.ruc },
    { email: o.webOrder?.customerEmail, cedula: o.webOrder?.customerIdNumber },
    { email: o.clientLink?.customerEmail },
    { email: o.wheelEmail },
  ]);
}

// No registrar excepciones del proveedor: podrían contener cabeceras o datos personales.
export async function invoiceBuyers(date: string, key: string, request = fetch): Promise<Buyer[]> {
  if (!key) throw Error("Contífico sin configurar");
  const day = date.split("-").reverse().join("/");
  const buyers: Buyer[] = [];
  const seen = new Set<string>();
  const size = 500;
  const signal = AbortSignal.timeout(50000);
  for (let page = 1; page <= 30; page++) {
    const params = new URLSearchParams({
      tipo: "FAC", fecha_inicial: day, fecha_final: day, result_size: String(size), result_page: String(page),
    });
    const response = await request("https://api.contifico.com/sistema/api/v1/documento/?" + params, {
      headers: { Authorization: key }, signal, redirect: "error",
    });
    if (!response.ok) throw Error("Contífico no disponible");
    const docs = await response.json();
    if (!Array.isArray(docs)) throw Error("Formato inválido");
    for (const doc of docs) {
      if (!doc?.id || seen.has(doc.id) || doc.tipo_documento !== "FAC" || doc.fecha_emision !== day)
        throw Error("Lote de facturas inválido");
      seen.add(doc.id);
      if (!doc.anulado && doc.persona) buyers.push(doc.persona);
    }
    if (docs.length < size) return buyers;
  }
  throw Error("Lectura incompleta");
}

// El segundo lote también debe excluir a quienes compraron después del último envío del 15.
export async function campaignBuyers(
  date: string,
  orders = internalBuyers,
  invoices: (day: string) => Promise<Buyer[]> = day => invoiceBuyers(day, process.env.CONTIFICO_API_KEY || ""),
) {
  const days = date === "2026-12-16" ? ["2026-12-15", date] : [date];
  const buyers = await Promise.all(days.flatMap(day => [orders(day), invoices(day)]));
  return { date, ...purchaseHashes(buyers.flat()) };
}

export async function purchaseExclusions() {
  const date = ecuadorDay(new Date());
  const result = await campaignBuyers(date);
  if (date !== ecuadorDay(new Date())) throw Error("Cambio de día");
  return result;
}
