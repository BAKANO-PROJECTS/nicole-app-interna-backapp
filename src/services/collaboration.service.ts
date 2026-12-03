import mongoose from "mongoose";
import { models } from "../models";
import { CollaborationModel } from "../models/collaboration.model";
import { ContificoService } from "./contifico.service";
import { channelLabel, lotStatus } from "../utils/collaboration";

/**
 * Panel de la colaboración (Panettone de Autor con Michela Pincay, 03/12/2026).
 *
 * Una sola verdad para el panel de Michela, los lotes y el contador de la landing:
 *  - Lo FACTURADO en Contífico desde `startDate` (cajas de las islas y lo que factura la app).
 *  - Más los pedidos de la app que todavía no tienen factura (la app factura web y WhatsApp
 *    con el cron de la noche; sin esto el contador iría un día atrasado).
 * No se usa el stock de Contífico: allá no se registran los ingresos de producción y queda negativo.
 * Nunca devuelve datos de clientes (nombres, teléfonos, cédulas).
 */

export const COLLABORATION_KEY = "michela-panettone";
const DEFAULTS = {
  title: "Panettone de Autor con Michela Pincay",
  startDate: "2026-12-03",
  lotSize: 500,
  lotsOpen: 1,
  commissionRate: 0.2,
};
const IVA = 1.15;
const RESTOCK = "Restock";
const TODAY_TTL_MS = 5 * 60 * 1000;
const CACHE = "collaboration_sales_cache";

const contifico = new ContificoService("nicole");

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const ecToday = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
const dmy = (ymd: string) => ymd.split("-").reverse().join("/");
const ecDay = (d: Date) => new Date(new Date(d).getTime() - 5 * 3600 * 1000).toISOString().slice(0, 10);
const round2 = (n: number) => Math.round(n * 100) / 100;

function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T12:00:00Z`); d <= new Date(`${to}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

export async function getCollaboration() {
  return CollaborationModel.findOneAndUpdate(
    { key: COLLABORATION_KEY },
    { $setOnInsert: { key: COLLABORATION_KEY, ...DEFAULTS } },
    { upsert: true, new: true },
  ).lean();
}

interface InvoicedRow {
  docId: string;
  day: string;
  pos: string;
  units: number;
}

/**
 * Facturas de un día con el producto. Caché en Mongo como `soldDay` del conector: un día cerrado
 * bajado después de las 06:00 del día siguiente no se vuelve a pedir; hoy, cada 5 min. Contífico
 * tarda ~12 s por día: con caché vieja de hoy se responde lo guardado y se refresca por detrás, y
 * una sola consulta por día aunque lleguen muchas visitas a la vez.
 */
const inFlight = new Map<string, Promise<InvoicedRow[]>>();

async function fetchInvoicedDay(contificoId: string, day: string): Promise<InvoicedRow[]> {
  const key = `${contificoId}|${day}`;
  const running = inFlight.get(key);
  if (running) return running;
  const job = (async () => {
    const docs = await contifico.getDocuments({ tipo: "FAC", fecha_inicial: dmy(day), fecha_final: dmy(day) });
    const rows: InvoicedRow[] = [];
    for (const d of Array.isArray(docs) ? docs : []) {
      if (d.anulado) continue;
      const units = (d.detalles || [])
        .filter((it: any) => String(it.producto_id) === contificoId)
        .reduce((sum: number, it: any) => sum + Number(it.cantidad || 0), 0);
      if (units > 0) rows.push({ docId: String(d.id), day, pos: String(d.pos || ""), units });
    }
    await mongoose.connection
      .collection<any>(CACHE)
      .updateOne({ _id: key }, { $set: { rows, fetchedAt: new Date() } }, { upsert: true })
      .catch(() => undefined);
    return rows;
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, job);
  return job;
}

async function invoicedDay(contificoId: string, day: string): Promise<InvoicedRow[]> {
  const doc = await mongoose.connection.collection<any>(CACHE).findOne({ _id: `${contificoId}|${day}` }).catch(() => null);
  if (doc?.fetchedAt) {
    const at = new Date(doc.fetchedAt).getTime();
    const closedAt = Date.parse(`${day}T11:00:00Z`) + 86_400_000;
    if ((day < ecToday() && at >= closedAt) || Date.now() - at < TODAY_TTL_MS) return doc.rows;
    fetchInvoicedDay(contificoId, day).catch((e) => console.warn(`⚠️ Colaboración: Contífico ${day}:`, e?.message || e));
    return doc.rows;
  }
  return fetchInvoicedDay(contificoId, day);
}

let posCache: { at: number; map: Map<string, string> } | null = null;
async function posNames(): Promise<Map<string, string>> {
  if (posCache && Date.now() - posCache.at < 600_000) return posCache.map;
  const list: any[] = await contifico.getPuntosEmision().catch(() => []);
  const map = new Map<string, string>((list || []).map((p: any) => [String(p.id), String(p.direccion || p.nombre || "")]));
  if (map.size) posCache = { at: Date.now(), map };
  return map;
}

export interface Sale {
  day: string;
  channel: string;
  deliveryType: string;
  units: number;
  invoiced: boolean;
}

/** Todas las ventas del producto desde startDate, sin datos de clientes. */
async function salesOf(contificoId: string, startDate: string): Promise<Sale[]> {
  const days = daysBetween(startDate, ecToday());
  const invoiced: InvoicedRow[] = [];
  for (let i = 0; i < days.length; i += 4) {
    invoiced.push(...(await Promise.all(days.slice(i, i + 4).map((d) => invoicedDay(contificoId, d)))).flat());
  }

  const projection = { salesChannel: 1, deliveryType: 1, orderDate: 1, products: 1, invoiceInfo: 1 };
  const [appInvoiced, pending, pos] = await Promise.all([
    // Facturas que emitió la app: el canal y la entrega salen del pedido.
    models.orders.find({ "invoiceInfo.id": { $in: invoiced.map((r) => r.docId) } }, projection).lean(),
    models.orders
      .find(
        {
          "products.contifico_id": contificoId,
          orderDate: { $gte: new Date(`${startDate}T05:00:00Z`) },
          salesChannel: { $ne: RESTOCK },
          voidedAt: null,
          invoiceStatus: { $ne: "PROCESSED" },
          // Liquidados en isla y hoy-para-hoy los factura la caja: llegan por Contífico.
          settledInIsland: { $ne: true },
          $or: [{ posInvoiceBranch: { $in: ["", null] } }, { posInvoiceBranch: { $exists: false } }],
          "webOrder.discard.at": { $exists: false },
        },
        projection,
      )
      .lean(),
    posNames(),
  ]);
  const orderByDoc = new Map(appInvoiced.map((o: any) => [String(o.invoiceInfo?.id), o]));
  const unitsIn = (o: any) =>
    (o.products || []).filter((p: any) => p.contifico_id === contificoId).reduce((s: number, p: any) => s + Number(p.quantity || 0), 0);

  const sales: Sale[] = invoiced.map((r) => {
    const order: any = orderByDoc.get(r.docId);
    if (order) {
      return { day: ecDay(order.orderDate), channel: channelLabel(order.salesChannel), deliveryType: order.deliveryType, units: r.units, invoiced: true };
    }
    const place = (pos.get(r.pos) || "").replace(/^C\.?\s*C\.?\s*/i, "").trim();
    return { day: r.day, channel: place ? `Local · ${place}` : "Local", deliveryType: "local", units: r.units, invoiced: true };
  });
  for (const o of pending as any[]) {
    const units = unitsIn(o);
    if (units > 0) sales.push({ day: ecDay(o.orderDate), channel: channelLabel(o.salesChannel), deliveryType: o.deliveryType, units, invoiced: false });
  }
  return sales.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
}

export async function getSummary() {
  const c: any = await getCollaboration();
  const base = { title: c.title, startDate: c.startDate, commissionRate: c.commissionRate };
  if (!c.contificoId) return { ...base, linked: false };

  const [catalog, sales] = await Promise.all([contifico.getCachedProducts(), salesOf(c.contificoId, c.startDate)]);
  const product: any = (Array.isArray(catalog) ? catalog : []).find((p: any) => p.id === c.contificoId) || {};
  const priceNoIva = Number(product.pvp1) || 0;
  const units = sales.reduce((s, x) => s + x.units, 0);
  const byDay = new Map<string, number>();
  for (const s of sales) byDay.set(s.day, (byDay.get(s.day) || 0) + s.units);

  return {
    ...base,
    linked: true,
    product: {
      contificoId: c.contificoId,
      code: product.codigo || c.contificoCode,
      name: product.nombre || "",
      priceNoIva,
      priceWithIva: round2(priceNoIva * IVA),
    },
    units,
    perUnit: round2(priceNoIva * c.commissionRate),
    estimated: round2(units * priceNoIva * c.commissionRate),
    lot: lotStatus(units, c.lotSize, c.lotsOpen),
    daily: daysBetween(c.startDate, ecToday()).map((day) => ({ day, units: byDay.get(day) || 0 })),
    recent: sales.slice(0, 30),
    updatedAt: new Date().toISOString(),
  };
}

/** Buscador del panel: enlaza la colaboración al producto de Contífico con ese código. */
export async function linkProduct(rawCode: unknown) {
  const code = String(rawCode || "").trim();
  if (!/^[A-Za-z0-9._-]{2,30}$/.test(code)) throw new HttpError(400, "Escribe el código del producto en Contífico (ej. PAN-020)");
  const found: any[] = await contifico.getProducts({ filtro: code, result_size: 50 });
  const product = (found || []).find((p: any) => String(p.codigo).toLowerCase() === code.toLowerCase());
  if (!product) throw new HttpError(404, `No hay un producto con el código ${code} en Contífico`);
  await CollaborationModel.updateOne(
    { key: COLLABORATION_KEY },
    // Si nadie abrió el panel antes, el registro se crea aquí: sin DEFAULTS quedaría sin startDate.
    { $set: { contificoId: product.id, contificoCode: product.codigo }, $setOnInsert: DEFAULTS },
    { upsert: true },
  );
  const linkedOrders = await linkPendingWebOrders(product.id);
  return { contificoId: product.id, code: product.codigo, name: product.nombre, pvp1: Number(product.pvp1), linkedOrders };
}

/**
 * La tienda vende el panettone desde antes de que exista en Contífico: esos pedidos web llegan
 * sin `contifico_id` y no se pueden facturar. Al enlazar el código se les pone el id; el cron
 * reintenta los PENDING/ERROR y desde ahí cuentan para el panel y los lotes.
 */
const WEB_PRODUCT_NAME = /^panettone de autor/i;

async function linkPendingWebOrders(contificoId: string) {
  const c: any = await getCollaboration();
  // `$in: [null, ""]` cubre el campo vacío, null y ausente.
  const unlinked = { name: WEB_PRODUCT_NAME, contifico_id: { $in: [null, ""] } };
  const res = await models.orders.updateMany(
    {
      "webOrder.externalId": { $exists: true, $ne: null },
      orderDate: { $gte: new Date(`${c.startDate}T05:00:00Z`) },
      products: { $elemMatch: unlinked },
    },
    { $set: { "products.$[p].contifico_id": contificoId } },
    { arrayFilters: [{ "p.name": WEB_PRODUCT_NAME, "p.contifico_id": { $in: [null, ""] } }] },
  );
  return res.modifiedCount;
}

/** Abre el siguiente lote (lo decide Nicole). */
export async function setLotsOpen(raw: unknown) {
  const lotsOpen = Number(raw);
  if (!Number.isInteger(lotsOpen) || lotsOpen < 1 || lotsOpen > 20) throw new HttpError(400, "Número de lotes inválido");
  await CollaborationModel.updateOne({ key: COLLABORATION_KEY }, { $set: { lotsOpen } }, { upsert: true });
  return getSummary();
}

/** Para la tienda: unidades disponibles del lote vigente, o null si ese producto no es el de la colaboración. */
export async function stockFor(contificoId: string) {
  const c: any = await getCollaboration();
  if (!c.contificoId || c.contificoId !== contificoId) return null;
  const sales = await salesOf(c.contificoId, c.startDate);
  const lot = lotStatus(sales.reduce((s, x) => s + x.units, 0), c.lotSize, c.lotsOpen);
  return { lotSize: lot.size, lot: lot.number, available: lot.left };
}
