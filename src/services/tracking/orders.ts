import { models } from "../../models";
import { normalizeEcPhone } from "../../utils/phone.utils";
import { NOT_DISCARDED, NOT_UNCONFIRMED_RESERVA, STATUS_PENDING } from "../../utils/reserva";
import { paidCents } from "../../utils/wheel-payment";
import type { TrackingOrder } from "./rules";

interface Source {
  _id: unknown;
  orderNumber?: string | number;
  customerName: string;
  customerPhone: string;
  clientLink?: { buyer?: { name?: string; phone?: string } };
  webOrder?: { code?: string; buyer?: { name?: string; phone?: string } };
  deliveryTime?: string;
  deliveryType: "delivery" | "retiro";
  branch?: string;
  exitPoint?: string;
  responsible: string;
  totalValue: number;
  payments?: { monto: number; status?: string; forma_cobro: string }[];
  productionStage: string;
  skipProduction?: boolean;
  status?: string;
  pickupDeliveredAt?: Date;
  dispatchStatus?: string;
  dispatches?: {
    destination: string;
    receptionStatus: string;
    receivedAt?: Date;
    items: { quantitySent: number; quantityReceived?: number; itemStatus?: string }[];
  }[];
}

const fields = [
  "_id orderNumber customerName customerPhone deliveryTime deliveryType branch exitPoint responsible",
  "totalValue payments.monto payments.status payments.forma_cobro productionStage skipProduction",
  "clientLink.buyer.name clientLink.buyer.phone webOrder.buyer.name webOrder.buyer.phone webOrder.code",
  "status pickupDeliveredAt dispatchStatus dispatches.destination dispatches.receptionStatus dispatches.receivedAt",
  "dispatches.items.quantitySent dispatches.items.quantityReceived dispatches.items.itemStatus",
].join(" ");

function scope(date: string, seller?: string) {
  // Las fechas de entrega son días civiles guardados en UTC, no instantes de Ecuador.
  const start = Date.parse(date);
  const name = seller?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return {
    deliveryDate: { $gte: new Date(start), $lt: new Date(start + 86400000) },
    deliveryType: { $in: ["retiro", "delivery"] },
    contificoSource: { $in: ["nicole", null] },
    salesChannel: { $nin: ["Restock", "Restock-Bodega"] },
    voidedAt: null,
    productionStage: { $nin: ["VOID", "AWAITING_CLIENT"] },
    "clientLink.status": { $ne: "PENDING" },
    dispatchStatus: { $ne: "RETURNED" },
    ...NOT_DISCARDED,
    ...NOT_UNCONFIRMED_RESERVA,
    ...(seller !== undefined && {
      $or: [{ responsible: new RegExp(`^${name}$`, "i") }, { status: STATUS_PENDING }],
    }),
  };
}

function mobile(value?: string) {
  const local = normalizeEcPhone(value);
  return /^09\d{8}$/.test(local) && local !== "0999999999" ? "+593" + local.slice(1) : "";
}

function instant(date?: Date) {
  return date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

export function trackingOrder(o: Source): TrackingOrder {
  const id = String(o._id);
  const recipient = o.customerName?.trim() || "";
  // Si hay comprador explícito nunca sustituir su teléfono por el de quien recibe el regalo.
  const buyer = o.clientLink?.buyer ?? o.webOrder?.buyer;
  const phone = mobile(buyer ? buyer.phone : o.customerPhone);
  const name = buyer ? buyer.name?.trim() || "" : recipient;
  const branch = (o.branch || o.exitPoint || "").trim();
  const dispatches = o.dispatches || [];
  const problem = o.dispatchStatus === "PROBLEM" || o.dispatchStatus === "PARTIAL" || dispatches.some(d =>
    d.receptionStatus === "PROBLEM" || (d.receptionStatus === "RECEIVED" && (
      !d.items?.length || d.items.some(i =>
        i.itemStatus !== "OK" || !(i.quantitySent > 0) || i.quantityReceived !== i.quantitySent
      ) || (o.deliveryType === "retiro" && d.destination?.trim().toLowerCase() !== branch.toLowerCase())
    ))
  );
  // El POS considera recibidos también los despachos con novedad. Aquí se exige recepción completa.
  const storeReady = o.deliveryType === "retiro" && !problem && !!branch &&
    o.dispatchStatus === "SENT" && dispatches.length > 0 &&
    dispatches.every(d => d.receptionStatus === "RECEIVED" && instant(d.receivedAt));
  const time = o.deliveryTime?.trim() || "";
  const code = o.webOrder?.code || o.orderNumber || id.slice(-8).toUpperCase();
  return {
    id, code: String(code), type: o.deliveryType, branch, name, phone, recipient,
    time: /^([01]?\d|2[0-3]):[0-5]\d$/.test(time) ? time.padStart(5, "0") : "",
    responsible: o.responsible || "",
    balance: Math.max(0, Math.round(o.totalValue * 100) - paidCents({ payments: o.payments })) / 100,
    production: o.productionStage || "PENDING",
    skipProduction: !!o.skipProduction,
    differentRecipient: !!buyer && (name.toLowerCase() !== recipient.toLowerCase() || phone !== mobile(o.customerPhone)),
    storeReady,
    storeReadyAt: storeReady ? dispatches.map(d => instant(d.receivedAt)).sort().at(-1) : undefined,
    storeIssue: problem,
    posDelivered: o.status === "DELIVERED",
    posDeliveredAt: o.status === "DELIVERED" ? instant(o.pickupDeliveredAt) : undefined,
  };
}

export async function loadOrders(date: string, seller?: string): Promise<TrackingOrder[]> {
  const list = await models.orders.find(scope(date, seller)).select(fields).lean<Source[]>();
  return list.map(trackingOrder).sort((a, b) =>
    (a.time || "24:00").localeCompare(b.time || "24:00") || a.id.localeCompare(b.id)
  );
}

export async function loadOrder(date: string, id: string, seller?: string): Promise<TrackingOrder | undefined> {
  if (!/^[0-9a-f]{24}$/i.test(id)) return;
  const o = await models.orders.findOne({ ...scope(date, seller), _id: id }).select(fields).lean<Source | null>();
  return o ? trackingOrder(o) : undefined;
}
