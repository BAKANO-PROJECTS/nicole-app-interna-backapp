/**
 * Bodega (usuario bodega@nicole.com.ec, rol WAREHOUSE_RECEIVER). Pedido de Operaciones (Mauro, 30/11/2026).
 *
 * Etapa 1 — llega el proveedor: foto de la factura → fotos de lo que llegó → corroborar
 *   cantidades → días de crédito → ficha de ingreso (`WarehouseReceipt`). Lo que llegó entra al
 *   inventario como movimientos IN normales (mismo `batchId` que la ficha), así el gerente de
 *   bodega y Contífico lo ven igual que hoy.
 * Pagado: un toque para marcar; para desmarcar, motivo obligatorio. Solo se distingue pagada / vencida.
 * Etapa 2 — Bodega → producción: salida OUT con `company` (nicole = La Finestra, sucree = Sucrenda),
 *   valorizada al costo promedio (`RawMaterial.averageCost`).
 * Cierre de mes: no se borra nada; los totales salen filtrando por fecha (hora de Ecuador).
 */
import mongoose, { Types } from "mongoose";
import { randomUUID } from "crypto";
import { WarehouseReceiptModel, WarehouseReceiptPhotoModel } from "../models/warehouse-receipt.model";
import { WarehouseMovementModel } from "../models/warehouse-movement.model";
import { RawMaterialModel } from "../models/raw-material.model";
import { ProviderModel } from "../models/provider.model";
import { syncMovementToContifico } from "./contifico-sync.service";
import { outgoingCost } from "../utils/average-cost.util";

export type BodegaCompany = "nicole" | "sucree";
export const BODEGA_COMPANY_LABEL: Record<BodegaCompany, string> = { nicole: "La Finestra", sucree: "Sucrenda" };

export const BODEGA_RULES = {
  maxGoodsPhotos: 6,
  maxGoodsPhotoChars: 160_000, // JPEG comprimido en el celular (igual que los utensilios)
  maxInvoicePhotoChars: 1_400_000, // la factura va con más resolución para poder leerla
  minUnpayReason: 8,
  maxCreditDays: 365,
};

type Who = { id: string; name: string };

const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
const JPEG_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Hoy en Ecuador (UTC-5, sin horario de verano). */
export const todayEc = (now = Date.now()) => new Date(now - 5 * 3600 * 1000).toISOString().slice(0, 10);
const startOfDayEc = (day: string) => new Date(`${day}T00:00:00-05:00`);
const noonEc = (day: string) => new Date(`${day}T12:00:00-05:00`);
const dayOfEc = (d: Date) => new Date(d.getTime() - 5 * 3600 * 1000).toISOString().slice(0, 10);
const monthOfEc = (d: Date) => dayOfEc(d).slice(0, 7);

export function monthRange(month: string) {
  if (!MONTH_RE.test(month)) throw fail("Mes no válido. Usa AAAA-MM.");
  const [y, m] = month.split("-").map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  return { start: new Date(`${month}-01T00:00:00-05:00`), end: new Date(`${next}-01T00:00:00-05:00`) };
}

function addDays(day: string, n: number) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const isOverdue = (r: { isPaid: boolean; dueDate: Date }) => !r.isPaid && r.dueDate < startOfDayEc(todayEc());

function receiptView(r: any) {
  return {
    id: String(r._id),
    number: r.number,
    provider: { id: String(r.provider), name: r.providerName },
    invoiceRef: r.invoiceRef,
    invoiceDate: dayOfEc(new Date(r.invoiceDate)),
    creditDays: r.creditDays,
    dueDate: dayOfEc(new Date(r.dueDate)),
    invoiceTotal: r.invoiceTotal,
    lines: (r.lines || []).map((l: any) => ({ ...l, rawMaterial: String(l.rawMaterial) })),
    hasDifference: !!r.hasDifference,
    readByAI: !!r.readByAI,
    photoCount: r.photoCount || 0,
    receivedAt: r.receivedAt,
    receivedDay: dayOfEc(new Date(r.receivedAt)),
    userName: r.userName,
    isPaid: !!r.isPaid,
    paidAt: r.paidAt || null,
    paidDay: r.paidAt ? dayOfEc(new Date(r.paidAt)) : null,
    paidBy: r.paidBy || null,
    overdue: isOverdue(r),
    history: r.history || [],
  };
}

/**
 * Sube el stock y mezcla el costo promedio en UNA operación atómica (update con pipeline): dos ingresos o
 * un movimiento del gerente al mismo tiempo ya no se pisan. Revisión de Diego, 30/11/2026.
 */
function incomingAtomic(id: Types.ObjectId, q: number, c: number, now: Date, invoiceRef: string) {
  return RawMaterialModel.findOneAndUpdate(
    { _id: id },
    [
      {
        $set: {
          _prevQty: { $max: [0, { $ifNull: ["$quantity", 0] }] },
          _prevAvg: { $ifNull: ["$averageCost", { $cond: [{ $gt: [{ $ifNull: ["$cost", 0] }, 0] }, "$cost", c] }] },
        },
      },
      {
        $set: {
          averageCost: {
            $cond: [
              { $gt: ["$_prevQty", 0] },
              { $divide: [{ $add: [{ $multiply: ["$_prevQty", "$_prevAvg"] }, q * c] }, { $add: ["$_prevQty", q] }] },
              c,
            ],
          },
          quantity: { $add: [{ $ifNull: ["$quantity", 0] }, q] },
          lastMovementDate: now,
          lastInvoice: invoiceRef,
        },
      },
      { $unset: ["_prevQty", "_prevAvg"] },
    ],
    { new: true }
  ).lean();
}

/** Deshace un ingreso atómico (si la ficha falló a medias): baja la cantidad y saca ese precio del promedio. */
function revertIncomingAtomic(id: Types.ObjectId, q: number, c: number) {
  return RawMaterialModel.updateOne({ _id: id }, [
    { $set: { _qty: { $ifNull: ["$quantity", 0] }, _rest: { $subtract: [{ $ifNull: ["$quantity", 0] }, q] } } },
    {
      $set: {
        averageCost: {
          $cond: [
            { $and: [{ $gt: ["$_rest", 0] }, { $ne: ["$averageCost", null] }] },
            { $max: [0, { $divide: [{ $subtract: [{ $multiply: ["$averageCost", "$_qty"] }, q * c] }, "$_rest"] }] },
            "$averageCost",
          ],
        },
        quantity: "$_rest",
      },
    },
    { $unset: ["_qty", "_rest"] },
  ]);
}

/**
 * Contífico va aparte de la operación de bodega: syncMovementToContifico nunca lanza y deja el resultado en el
 * movimiento (contificoSyncStatus). Se espera como máximo `ms` para no acercarse al corte de 60 s de Vercel.
 */
async function syncBounded(tasks: Array<() => Promise<void>>, ms = 15_000) {
  const all = Promise.allSettled(tasks.map((t) => t()));
  await Promise.race([all, new Promise((r) => setTimeout(r, ms))]);
}

/**
 * Número de ficha con contador atómico (colección bodega_counters): varias fichas al mismo tiempo ya no
 * chocan. Arranca desde el número más alto que ya exista (revisión de Diego, 30/11/2026).
 */
async function nextNumber(): Promise<number> {
  const last = await WarehouseReceiptModel.findOne({}, { number: 1 }).sort({ number: -1 }).lean();
  const max = last?.number || 0;
  const res: any = await mongoose.connection
    .collection<{ _id: string; seq: number }>("bodega_counters")
    .findOneAndUpdate(
      { _id: "receipt" },
      [{ $set: { seq: { $add: [{ $max: [{ $ifNull: ["$seq", 0] }, max] }, 1] } } }],
      { upsert: true, returnDocument: "after" }
    );
  return Number((res?.value ?? res)?.seq) || max + 1;
}

class BodegaService {
  /* ---------------- Etapa 1: ficha de ingreso ---------------- */

  async createReceipt(body: any, who: Who) {
    const providerId = String(body?.provider || "");
    if (!Types.ObjectId.isValid(providerId)) throw fail("Elige el proveedor.");
    const provider = await ProviderModel.findById(providerId).lean();
    if (!provider) throw fail("El proveedor no existe.", 404);

    const invoiceRef = String(body?.invoiceRef || "").trim();
    if (!invoiceRef) throw fail("Falta el número de factura.");
    const invoiceDate = String(body?.invoiceDate || "");
    if (!DAY_RE.test(invoiceDate)) throw fail("Falta la fecha de la factura.");
    if (invoiceDate > todayEc()) throw fail("La fecha de la factura no puede ser futura.");
    const creditDays = Number(body?.creditDays);
    if (!Number.isInteger(creditDays) || creditDays < 0 || creditDays > BODEGA_RULES.maxCreditDays) {
      throw fail("Pon los días de crédito (0 si es de contado).");
    }
    const invoiceTotal = Number(body?.invoiceTotal);
    if (!(invoiceTotal > 0)) throw fail("Falta el total a pagar de la factura.");

    const rawLines: any[] = Array.isArray(body?.lines) ? body.lines : [];
    if (!rawLines.length) throw fail("Agrega los productos de la factura.");
    const ids = rawLines.map((l) => String(l?.rawMaterial || ""));
    if (ids.some((id) => !Types.ObjectId.isValid(id))) throw fail("Elige el producto de cada fila.");
    const materials = await RawMaterialModel.find({ _id: { $in: ids } });
    const byId = new Map(materials.map((m) => [String(m._id), m]));
    const lines = rawLines.map((l, i) => {
      const m = byId.get(ids[i]);
      if (!m) throw fail("Uno de los productos ya no existe en el catálogo.", 404);
      const invoiceQty = Number(l.invoiceQty);
      const receivedQty = Number(l.receivedQty);
      const unitCost = Number(l.unitCost);
      if (!(invoiceQty >= 0) || !(receivedQty >= 0)) throw fail(`Revisa las cantidades de ${m.name}.`);
      if (!(unitCost > 0)) throw fail(`Falta el precio de ${m.name}.`);
      return { rawMaterial: m._id, name: m.name, unit: m.unit, invoiceQty, receivedQty, unitCost };
    });
    if (!lines.some((l) => l.receivedQty > 0)) throw fail("No llegó nada: revisa las cantidades.");

    const goods: string[] = Array.isArray(body?.goodsPhotos) ? body.goodsPhotos : [];
    if (!goods.length) throw fail("Falta la foto de lo que llegó.");
    if (goods.length > BODEGA_RULES.maxGoodsPhotos) throw fail(`Máximo ${BODEGA_RULES.maxGoodsPhotos} fotos de lo que llegó.`);
    for (const p of goods) {
      if (typeof p !== "string" || !JPEG_RE.test(p)) throw fail("Una de las fotos no es válida. Tómala de nuevo.");
      if (p.length > BODEGA_RULES.maxGoodsPhotoChars) throw fail("Una foto es demasiado grande. Tómala de nuevo.");
    }
    const invoicePhoto = body?.invoicePhoto ? String(body.invoicePhoto) : "";
    if (invoicePhoto && (!JPEG_RE.test(invoicePhoto) || invoicePhoto.length > BODEGA_RULES.maxInvoicePhotoChars)) {
      throw fail("La foto de la factura no es válida. Tómala de nuevo.");
    }

    const dup = await WarehouseReceiptModel.findOne({ provider: provider._id, invoiceRef }, { number: 1 }).lean();
    if (dup) throw fail(`Esta factura ya se ingresó en la ficha N° ${dup.number}.`, 409);

    const now = new Date();
    const dueDay = addDays(invoiceDate, creditDays);
    const hasDifference = lines.some((l) => l.invoiceQty !== l.receivedQty);
    const history: any[] = [{ at: now, by: who.name, action: "CREATED", note: `${goods.length} ${goods.length === 1 ? "foto" : "fotos"}` }];

    let receipt: any = null;
    for (let attempt = 0; attempt < 3 && !receipt; attempt++) {
      try {
        receipt = await WarehouseReceiptModel.create({
          number: await nextNumber(),
          provider: provider._id,
          providerName: provider.name,
          invoiceRef,
          invoiceDate: noonEc(invoiceDate),
          creditDays,
          dueDate: noonEc(dueDay),
          invoiceTotal: r2(invoiceTotal),
          lines,
          hasDifference,
          readByAI: !!body?.readByAI,
          photoCount: goods.length + (invoicePhoto ? 1 : 0),
          receivedAt: now,
          user: new Types.ObjectId(who.id),
          userName: who.name,
          isPaid: false,
          history,
        });
      } catch (e: any) {
        // Choque de número con otra ficha guardada al mismo tiempo: se reintenta.
        if (e?.code === 11000 && e?.keyPattern?.number) continue;
        if (e?.code === 11000) throw fail("Esta factura ya se ingresó.", 409);
        throw e;
      }
    }
    if (!receipt) throw fail("No se pudo numerar la ficha. Intenta de nuevo.", 409);

    // Lo que llegó entra al inventario como movimientos IN (mismo formato que Bodega del gerente).
    // Stock y promedio se suben de forma atómica. Si algo falla a medias, se deshace todo (stock, movimientos,
    // fotos y la ficha), así bodega puede volver a ingresar la factura (revisión de Diego, 30/11/2026).
    const batchId = String(receipt._id);
    const applied: Array<{ id: Types.ObjectId; q: number; c: number }> = [];
    const updated = new Map<string, any>();
    let movements: any[] = [];
    try {
      for (const l of lines) {
        if (!(l.receivedQty > 0)) continue;
        const doc = await incomingAtomic(l.rawMaterial as Types.ObjectId, l.receivedQty, l.unitCost, now, invoiceRef);
        if (!doc) throw fail(`${l.name} ya no existe en el catálogo.`, 404);
        applied.push({ id: l.rawMaterial as Types.ObjectId, q: l.receivedQty, c: l.unitCost });
        updated.set(String(l.rawMaterial), doc);
      }
      movements = await WarehouseMovementModel.insertMany(
        lines
          .filter((l) => l.receivedQty > 0)
          .map((l) => ({
            type: "IN",
            rawMaterial: l.rawMaterial,
            quantity: l.receivedQty,
            unitCost: l.unitCost,
            totalValue: r2(l.receivedQty * l.unitCost),
            provider: provider._id,
            user: who.id,
            responsible: who.name,
            observation: `Ficha de ingreso N° ${receipt.number}`,
            date: now,
            invoiceRef,
            invoiceDueDate: noonEc(dueDay),
            isPaid: false,
            batchId,
          }))
      );
      const photoDocs = [
        ...(invoicePhoto ? [{ receipt: receipt._id, kind: "INVOICE", photo: invoicePhoto }] : []),
        ...goods.map((photo) => ({ receipt: receipt._id, kind: "GOODS", photo })),
      ];
      if (photoDocs.length) await WarehouseReceiptPhotoModel.insertMany(photoDocs);
    } catch (e: any) {
      await Promise.allSettled(applied.map((a) => revertIncomingAtomic(a.id, a.q, a.c)));
      await Promise.allSettled([
        WarehouseMovementModel.deleteMany({ batchId }),
        WarehouseReceiptPhotoModel.deleteMany({ receipt: receipt._id }),
        WarehouseReceiptModel.deleteOne({ _id: receipt._id }),
      ]);
      console.error("❌ Bodega, ficha deshecha por error a medias:", e?.message || e);
      if (e?.status) throw e;
      throw fail("No se pudo guardar la ficha y no quedó nada a medias. Intenta de nuevo.", 500);
    }

    await syncBounded(
      movements.map((mv: any) => () => {
        const m = updated.get(String(mv.rawMaterial));
        return syncMovementToContifico({
          movementId: mv._id,
          material: m,
          type: "IN",
          quantity: mv.quantity,
          description: `App Nicole — Ingreso ${m?.name || ""} · Fac ${invoiceRef} · Ficha ${receipt.number}`,
        });
      })
    );

    return receiptView(receipt.toObject());
  }

  async listReceipts(filter: string) {
    const q: any = {};
    if (filter === "pagadas") q.isPaid = true;
    if (filter === "vencidas") Object.assign(q, { isPaid: false, dueDate: { $lt: startOfDayEc(todayEc()) } });
    const docs = await WarehouseReceiptModel.find(q).sort({ receivedAt: -1 }).limit(300).lean();
    return docs.map(receiptView);
  }

  async getReceipt(id: string) {
    if (!Types.ObjectId.isValid(id)) throw fail("Ficha no válida.", 404);
    const doc = await WarehouseReceiptModel.findById(id).lean();
    if (!doc) throw fail("La ficha no existe.", 404);
    const photos = await WarehouseReceiptPhotoModel.find({ receipt: doc._id }, { kind: 1, photo: 1 }).sort({ createdAt: 1 }).lean();
    return { ...receiptView(doc), photos: photos.map((p) => ({ kind: p.kind, photo: p.photo })) };
  }

  async markPaid(id: string, who: Who) {
    if (!Types.ObjectId.isValid(id)) throw fail("Ficha no válida.", 404);
    const now = new Date();
    const doc = await WarehouseReceiptModel.findOneAndUpdate(
      { _id: id, isPaid: false },
      { $set: { isPaid: true, paidAt: now, paidBy: who.name }, $push: { history: { at: now, by: who.name, action: "PAID" } } },
      { new: true }
    ).lean();
    if (!doc) {
      const exists = await WarehouseReceiptModel.exists({ _id: id });
      if (!exists) throw fail("La ficha no existe.", 404);
      return this.getReceiptLite(id); // ya estaba pagada: no se duplica el historial
    }
    await WarehouseMovementModel.updateMany({ batchId: String(doc._id), type: "IN" }, { $set: { isPaid: true } });
    return receiptView(doc);
  }

  async markUnpaid(id: string, reason: unknown, who: Who) {
    if (!Types.ObjectId.isValid(id)) throw fail("Ficha no válida.", 404);
    const note = String(reason || "").trim();
    if (note.length < BODEGA_RULES.minUnpayReason) throw fail("Escribe el motivo para desmarcar el pago.");
    const now = new Date();
    const doc = await WarehouseReceiptModel.findOneAndUpdate(
      { _id: id, isPaid: true },
      {
        $set: { isPaid: false },
        $unset: { paidAt: 1, paidBy: 1 },
        $push: { history: { at: now, by: who.name, action: "UNPAID", note } },
      },
      { new: true }
    ).lean();
    if (!doc) {
      const exists = await WarehouseReceiptModel.exists({ _id: id });
      if (!exists) throw fail("La ficha no existe.", 404);
      return this.getReceiptLite(id);
    }
    await WarehouseMovementModel.updateMany({ batchId: String(doc._id), type: "IN" }, { $set: { isPaid: false } });
    return receiptView(doc);
  }

  private async getReceiptLite(id: string) {
    const doc = await WarehouseReceiptModel.findById(id).lean();
    return receiptView(doc);
  }

  /* ---------------- Etapa 2: Bodega → producción ---------------- */

  async createDispatch(body: any, who: Who) {
    const company = String(body?.company || "") as BodegaCompany;
    if (!(company in BODEGA_COMPANY_LABEL)) throw fail("Elige a qué empresa va: La Finestra o Sucrenda.");
    const rawLines: any[] = Array.isArray(body?.lines) ? body.lines : [];
    const merged = new Map<string, number>();
    for (const l of rawLines) {
      const id = String(l?.rawMaterial || "");
      const q = Number(l?.quantity);
      if (!Types.ObjectId.isValid(id)) throw fail("Elige el producto de cada fila.");
      if (!(q > 0)) throw fail("Pon la cantidad de cada producto.");
      merged.set(id, (merged.get(id) || 0) + q);
    }
    if (!merged.size) throw fail("Elige un producto y pon la cantidad.");
    const now = new Date();
    const batchId = randomUUID();
    const receivedBy = String(body?.receivedBy || "").trim().slice(0, 80);
    const label = BODEGA_COMPANY_LABEL[company];

    // Stock atómico: solo baja si alcanza (quantity >= q) en la misma operación; si otro envío se llevó el
    // stock un instante antes, este falla en vez de dejar el stock mal. Si falla a medias, se devuelve todo.
    const applied: Array<{ id: string; q: number; doc: any }> = [];
    let movements: any[] = [];
    try {
      for (const [id, q] of merged) {
        const doc: any = await RawMaterialModel.findOneAndUpdate(
          { _id: id, quantity: { $gte: q } },
          { $inc: { quantity: -q }, $set: { lastMovementDate: now } },
          { new: true }
        ).lean();
        if (!doc) {
          const cur: any = await RawMaterialModel.findById(id, { name: 1, unit: 1, quantity: 1 }).lean();
          if (!cur) throw fail("Uno de los productos ya no existe en el catálogo.", 404);
          throw fail(`Solo hay ${cur.quantity} ${cur.unit} de ${cur.name} en bodega.`);
        }
        applied.push({ id, q, doc });
      }
      movements = await WarehouseMovementModel.insertMany(
        applied.map(({ q, doc }) => {
          const unitCost = outgoingCost(doc);
          return {
            type: "OUT",
            rawMaterial: doc._id,
            quantity: q,
            unitCost,
            totalValue: r2(q * unitCost),
            entity: label,
            company,
            user: who.id,
            responsible: receivedBy || who.name,
            observation: `Envío de Bodega a ${label}${receivedBy ? ` · recibe ${receivedBy}` : ""}`,
            date: now,
            batchId,
          };
        })
      );
    } catch (e: any) {
      await Promise.allSettled(applied.map((a) => RawMaterialModel.updateOne({ _id: a.id }, { $inc: { quantity: a.q } })));
      await WarehouseMovementModel.deleteMany({ batchId }).catch(() => undefined);
      if (e?.status) throw e;
      console.error("❌ Bodega, envío deshecho por error a medias:", e?.message || e);
      throw fail("No se pudo registrar el envío y no quedó nada a medias. Intenta de nuevo.", 500);
    }

    await syncBounded(
      movements.map((mv: any, i: number) => () =>
        syncMovementToContifico({
          movementId: mv._id,
          material: applied[i].doc,
          type: "OUT",
          quantity: mv.quantity,
          description: `App Nicole — Egreso ${applied[i].doc.name} · Bodega → ${label}`,
        })
      )
    );
    return {
      batchId,
      company,
      total: r2(movements.reduce((s: number, m: any) => s + (m.totalValue || 0), 0)),
      lines: movements.map((m: any, i: number) => ({
        rawMaterial: String(m.rawMaterial),
        name: applied[i].doc.name,
        unit: applied[i].doc.unit,
        quantity: m.quantity,
        value: m.totalValue,
      })),
    };
  }

  async listDispatches(month: string) {
    const { start, end } = monthRange(month);
    const rows = await WarehouseMovementModel.find({ type: "OUT", company: { $in: ["nicole", "sucree"] }, date: { $gte: start, $lt: end } })
      .sort({ date: -1 })
      .populate("rawMaterial", "name unit")
      .lean();
    const byBatch = new Map<string, any>();
    for (const r of rows as any[]) {
      const key = r.batchId || String(r._id);
      if (!byBatch.has(key)) byBatch.set(key, { batchId: key, date: r.date, day: dayOfEc(new Date(r.date)), company: r.company, receivedBy: r.responsible, total: 0, lines: [] });
      const b = byBatch.get(key);
      b.total = r2(b.total + (r.totalValue || 0));
      b.lines.push({ name: r.rawMaterial?.name || "—", unit: r.rawMaterial?.unit || "", quantity: r.quantity, value: r.totalValue || 0 });
    }
    return [...byBatch.values()];
  }

  /* ---------------- Mes, meses anteriores e inventario ---------------- */

  async summary(month: string) {
    const { start, end } = monthRange(month);
    const [entered, paid, overdue, out] = await Promise.all([
      WarehouseReceiptModel.aggregate([
        { $match: { receivedAt: { $gte: start, $lt: end } } },
        { $group: { _id: null, total: { $sum: "$invoiceTotal" }, count: { $sum: 1 } } },
      ]),
      WarehouseReceiptModel.aggregate([
        { $match: { isPaid: true, paidAt: { $gte: start, $lt: end } } },
        { $group: { _id: null, total: { $sum: "$invoiceTotal" }, count: { $sum: 1 } } },
      ]),
      WarehouseReceiptModel.find({ isPaid: false, dueDate: { $lt: startOfDayEc(todayEc()) } }).sort({ dueDate: 1 }).lean(),
      WarehouseMovementModel.aggregate([
        { $match: { type: "OUT", company: { $in: ["nicole", "sucree"] }, date: { $gte: start, $lt: end } } },
        {
          $group: {
            _id: { company: "$company", rawMaterial: "$rawMaterial" },
            quantity: { $sum: "$quantity" },
            value: { $sum: "$totalValue" },
            batches: { $addToSet: "$batchId" },
          },
        },
        { $lookup: { from: "rawmaterials", localField: "_id.rawMaterial", foreignField: "_id", as: "m" } },
        { $addFields: { m: { $arrayElemAt: ["$m", 0] } } },
      ]),
    ]);

    const companies: Record<BodegaCompany, { value: number; dispatches: number; products: number }> = {
      nicole: { value: 0, dispatches: 0, products: 0 },
      sucree: { value: 0, dispatches: 0, products: 0 },
    };
    const batches: Record<BodegaCompany, Set<string>> = { nicole: new Set(), sucree: new Set() };
    const products = new Map<string, any>();
    for (const row of out as any[]) {
      const c = row._id.company as BodegaCompany;
      const key = String(row._id.rawMaterial);
      companies[c].value = r2(companies[c].value + (row.value || 0));
      companies[c].products += 1;
      (row.batches || []).forEach((b: string) => batches[c].add(b));
      if (!products.has(key)) products.set(key, { rawMaterial: key, name: row.m?.name || "—", unit: row.m?.unit || "", nicole: null, sucree: null });
      products.get(key)[c] = { quantity: row.quantity, value: r2(row.value || 0) };
    }
    companies.nicole.dispatches = batches.nicole.size;
    companies.sucree.dispatches = batches.sucree.size;

    const current = month === todayEc().slice(0, 7);
    return {
      month,
      current,
      closed: month < todayEc().slice(0, 7),
      entered: { total: r2(entered[0]?.total || 0), count: entered[0]?.count || 0 },
      paid: { total: r2(paid[0]?.total || 0), count: paid[0]?.count || 0 },
      // Lo vencido no es "del mes": son las facturas sin pagar con la fecha pasada, de cualquier mes.
      overdue: current
        ? { total: r2(overdue.reduce((s, r: any) => s + r.invoiceTotal, 0)), count: overdue.length, receipts: overdue.map(receiptView) }
        : null,
      companies,
      products: [...products.values()].sort((a, b) => a.name.localeCompare(b.name, "es")),
    };
  }

  /**
   * Meses cerrados (anteriores al actual) con sus totales, del más reciente al más viejo. Liviano: tres
   * agregados por mes en hora de Ecuador; el detalle por producto se pide con summary(mes) al abrirlo.
   */
  async closedMonths() {
    const current = todayEc().slice(0, 7);
    const tz = "America/Guayaquil";
    const month = (field: string) => ({ $dateToString: { format: "%Y-%m", date: field, timezone: tz } });
    const [rec, paid, out] = await Promise.all([
      WarehouseReceiptModel.aggregate([{ $group: { _id: month("$receivedAt"), total: { $sum: "$invoiceTotal" }, count: { $sum: 1 } } }]),
      WarehouseReceiptModel.aggregate([
        { $match: { isPaid: true, paidAt: { $ne: null } } },
        { $group: { _id: month("$paidAt"), total: { $sum: "$invoiceTotal" }, count: { $sum: 1 } } },
      ]),
      WarehouseMovementModel.aggregate([
        { $match: { type: "OUT", company: { $in: ["nicole", "sucree"] } } },
        { $group: { _id: { m: month("$date"), c: "$company" }, value: { $sum: "$totalValue" }, batches: { $addToSet: "$batchId" }, mats: { $addToSet: "$rawMaterial" } } },
      ]),
    ]);
    const months = new Set<string>();
    rec.forEach((x: any) => months.add(x._id));
    out.forEach((x: any) => months.add(x._id.m));
    return [...months]
      .filter((m) => m && m < current)
      .sort()
      .reverse()
      .map((m) => {
        const e = rec.find((x: any) => x._id === m);
        const p = paid.find((x: any) => x._id === m);
        const co = (c: BodegaCompany) => {
          const o: any = out.find((x: any) => x._id.m === m && x._id.c === c);
          return { value: r2(o?.value || 0), dispatches: o?.batches?.length || 0, products: o?.mats?.length || 0 };
        };
        return {
          month: m,
          current: false,
          closed: true,
          entered: { total: r2(e?.total || 0), count: e?.count || 0 },
          paid: { total: r2(p?.total || 0), count: p?.count || 0 },
          overdue: null,
          companies: { nicole: co("nicole"), sucree: co("sucree") },
          products: [], // el detalle sale de summary(mes)
        };
      });
  }

  /** Proveedores para elegir en la ficha (liviano: sin conteos). */
  async providers() {
    const docs = await ProviderModel.find({}, { name: 1, ruc: 1, creditDays: 1 }).sort({ name: 1 }).lean();
    return docs.map((p: any) => ({ id: String(p._id), name: p.name, ruc: p.ruc || "", creditDays: Number(p.creditDays) || 0 }));
  }

  async inventory() {
    const docs = await RawMaterialModel.find({}, { name: 1, unit: 1, quantity: 1, cost: 1, averageCost: 1, lastMovementDate: 1, category: 1 })
      .sort({ name: 1 })
      .lean();
    return docs.map((m: any) => {
      const unitCost = outgoingCost(m);
      return {
        id: String(m._id),
        name: m.name,
        unit: m.unit,
        category: m.category || "",
        quantity: m.quantity || 0,
        unitCost,
        value: r2(Math.max(0, m.quantity || 0) * unitCost),
        lastMovementDay: m.lastMovementDate ? dayOfEc(new Date(m.lastMovementDate)) : null,
      };
    });
  }
}

export const bodegaService = new BodegaService();
