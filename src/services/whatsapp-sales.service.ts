import { models } from "../models";
import { CONTIFICO_DELIVERY_ID, CONTIFICO_PRECIO_FINAL_IDS } from "../config/precio-final.config";
import { COUNTS_AS_SALE, NOT_UNCONFIRMED_RESERVA } from "../utils/reserva";

/** Canales de los asesores por WhatsApp (en la app se llaman así; ver utils/collaboration.channelLabel). */
const WHATSAPP_CHANNELS = ["Web", "Venta con link"];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 3600 * 1000;
const IVA = 0.15;

/**
 * Ventas por WhatsApp por producto entre dos días de Ecuador (ambos incluidos), por fecha del pedido.
 * Mismo criterio de venta que analytics: cobrada, sin anulados, descartados ni reservas sin confirmar.
 * Sin datos de clientes: solo producto, unidades y dinero con IVA (como la tienda) y con el descuento global.
 * En la app el precio es la base y el 15 % se suma al facturar, salvo los de precio final (precio-final.config).
 */
export async function whatsappSalesByProduct(from: string, to: string) {
  if (!DAY_RE.test(from) || !DAY_RE.test(to) || from > to) throw Object.assign(new Error("Rango inválido"), { status: 400 });
  const start = new Date(`${from}T05:00:00Z`); // 00:00 en Ecuador (UTC-5)
  const end = new Date(new Date(`${to}T05:00:00Z`).getTime() + DAY_MS);
  if (end.getTime() - start.getTime() > 367 * DAY_MS) throw Object.assign(new Error("Máximo un año"), { status: 400 });

  const rows = await models.orders.aggregate([
    {
      $match: {
        salesChannel: { $in: WHATSAPP_CHANNELS },
        orderDate: { $gte: start, $lt: end },
        invoiceStatus: { $ne: "VOID" },
        ...NOT_UNCONFIRMED_RESERVA,
        ...COUNTS_AS_SALE,
      },
    },
    { $unwind: "$products" },
    {
      $match: {
        "products.contifico_id": { $ne: CONTIFICO_DELIVERY_ID },
        "products.name": { $not: /delivery|env[ií]o/i },
      },
    },
    {
      $group: {
        // Mismo producto con el nombre escrito distinto = una fila (por código; sin código, por nombre sin mayúsculas).
        _id: {
          $cond: [
            { $gt: [{ $strLenCP: { $ifNull: ["$products.contifico_id", ""] } }, 0] },
            "$products.contifico_id",
            { $concat: ["nombre:", { $toLower: { $trim: { input: "$products.name" } } }] },
          ],
        },
        cid: { $first: "$products.contifico_id" },
        name: { $first: "$products.name" },
        quantity: { $sum: "$products.quantity" },
        orders: { $addToSet: "$_id" },
        revenue: {
          $sum: {
            $multiply: [
              "$products.price",
              "$products.quantity",
              { $cond: [{ $in: ["$products.contifico_id", [...CONTIFICO_PRECIO_FINAL_IDS]] }, 1, 1 + IVA] },
              { $subtract: [1, { $divide: [{ $ifNull: ["$globalDiscountPercentage", 0] }, 100] }] },
            ],
          },
        },
      },
    },
    { $sort: { quantity: -1 } },
    { $limit: 500 },
  ]);
  return rows.map((r: any) => ({
    contificoId: r.cid || "",
    name: r.name,
    quantity: r.quantity,
    cents: Math.round(r.revenue * 100),
  }));
}
