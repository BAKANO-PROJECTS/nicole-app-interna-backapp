import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Types } from "mongoose";
import { z } from "zod";
import { models } from "../../models";
import type { IOrder } from "../../models/order.model";
import { isPosInvoice } from "../../utils/pos-invoice";
import { normalizeString } from "../../utils/string.utils";
import { paidCents } from "../../utils/wheel-payment";
import { companyOfOrder, resolveMasterRows } from "../master-list.service";

const filtro = z.string().trim().min(1).max(100).optional();
const inputSchema = {
  desde: z.string().date().optional(), hasta: z.string().date().optional(),
  fecha_por: z.enum(["registro", "entrega"]).default("registro"),
  marca: z.enum(["nicole", "sucree", "todas"]).default("todas"),
  canal: filtro.describe("Canal exacto"), vendedor: filtro.describe("Parte del nombre del vendedor"),
  id_o_codigo: filtro.describe("ID del pedido o código web"),
  factura_id: filtro.describe("ID de documento en Contífico"), numero_factura: filtro,
  cobro: z.enum(["todos", "pagado", "parcial", "pendiente", "excedente", "sin_cargo"]).default("todos"),
  factura: z.enum(["todas", "procesada", "pendiente", "error", "caja", "sin_estado", "anulada"]).default("todas"),
  conciliacion: z.enum(["todas", "coincide", "diferencia", "sin_total", "sin_vinculo", "caja", "anulada"]).default("todas"),
  incluir_anulados: z.boolean().default(false),
  pagina: z.number().int().positive().default(1), limite: z.number().int().min(1).max(50).default(20),
};
const schema = z.object(inputSchema);
type Params = z.infer<typeof schema>;
type Order = IOrder & { autorizadoSri: boolean; errorCobro: boolean };

// Proyección positiva incluso dentro de subdocumentos. La clave SRI y el texto de errores se quedan en Mongo.
const fields = [
  "_id", "createdAt", "deliveryDate", "deliveryTime", "deliveryType", "deliveryManaged", "branch", "status",
  "salesChannel", "sellerName", "totalValue", "productionStage", "voidedAt", "dispatchStatus",
  "webOrder.code", "webOrder.paymentStatus", "clientLink.status", "clientLink.completedAt", "clientLink.invoiceDeadlineHandled",
  "payments.status", "payments.forma_cobro", "payments.monto", "payments.fecha",
  "products._id", "products.name", "products.quantity", "products.contifico_id",
  "dispatches.reportedAt", "dispatches.receptionStatus", "dispatches.receivedAt",
  "dispatches.items.productId", "dispatches.items.quantitySent", "dispatches.items.quantityReceived", "dispatches.items.itemStatus",
  "contificoSource", "invoiceStatus", "invoiceNeeded", "posInvoiceBranch", "settledInIsland",
  "invoiceInfo.id", "invoiceInfo.documento", "invoiceInfo.numero", "invoiceInfo.total", "invoiceInfo.iva",
  "invoiceInfo.fecha_emision", "invoiceInfo.anulado", "invoiceInfo.estado", "invoiceSentToSriAt",
];
const projection = {
  ...Object.fromEntries(fields.map(k => [k, 1])),
  autorizadoSri: { $ne: [{ $ifNull: ["$invoiceInfo.autorizacion", ""] }, ""] },
  errorCobro: { $ne: [{ $ifNull: ["$invoiceCollectionError", ""] }, ""] },
};

function matchOrders(f: Params) {
  const q: Record<string, unknown> = {};
  if (!f.incluir_anulados) Object.assign(q, { voidedAt: null, productionStage: { $ne: "VOID" } });
  if (f.marca !== "todas") q.contificoSource = f.marca === "sucree" ? "sucree" : { $ne: "sucree" };
  if (f.canal) q.salesChannel = f.canal;
  if (f.id_o_codigo) {
    if (Types.ObjectId.isValid(f.id_o_codigo)) q._id = new Types.ObjectId(f.id_o_codigo);
    else q["webOrder.code"] = f.id_o_codigo.toUpperCase();
  }
  if (f.factura_id) q["invoiceInfo.id"] = f.factura_id;
  if (f.numero_factura) q.$or = [{ "invoiceInfo.documento": f.numero_factura }, { "invoiceInfo.numero": f.numero_factura }];
  const desde = f.desde ?? f.hasta, hasta = f.hasta ?? f.desde;
  if (desde && hasta) {
    // La entrega es un día civil guardado a medianoche UTC. El registro es un instante en Ecuador.
    const offset = f.fecha_por === "registro" ? 5 * 3600000 : 0;
    q[f.fecha_por === "registro" ? "createdAt" : "deliveryDate"] = {
      $gte: new Date(Date.parse(desde) + offset), $lt: new Date(Date.parse(hasta) + offset + 86400000),
    };
  }
  return q;
}

const cents = (n: number) => Math.round(n * 100);
const amount = (v: unknown) => {
  if (typeof v !== "number" && !(typeof v === "string" && v.trim())) return null;
  return Number.isFinite(Number(v)) ? cents(Number(v)) : null;
};
const dollars = (v: number | null) => v === null ? null : v / 100;
const scalar = (v: unknown) => typeof v === "string" || typeof v === "number" ? String(v).trim() || null : null;
const ec = (d?: Date | null) => d ? new Date(d.getTime() - 18000000).toISOString().slice(0, 19) + "-05:00" : null;
const json = (data: unknown) => ({ content: [{ type: "text", text: JSON.stringify(data) }] });

function reconcile(o: Order) {
  const total = cents(o.totalValue), paid = paidCents(o);
  const cobro = paid > total ? "excedente" : total === 0 ? "sin_cargo" :
    paid === total ? "pagado" : paid > 0 ? "parcial" : "pendiente";
  const doc = o.invoiceInfo;
  const id = scalar(doc?.id), numero = scalar(doc?.documento) || scalar(doc?.numero);
  const linked = !!(id || numero);
  const caja = isPosInvoice(o) || !!o.settledInIsland;
  const factura = doc?.anulado === true ? "anulada" : caja && !linked && o.invoiceStatus !== "PROCESSED" ? "caja" :
    o.invoiceStatus === "PROCESSED" ? "procesada" : o.invoiceStatus === "ERROR" ? "error" :
    o.invoiceStatus === "PENDING" ? "pendiente" : "sin_estado";
  const invoiced = linked ? amount(doc?.total) : null;
  const diff = invoiced === null || factura === "anulada" ? null : invoiced - total;
  const conciliacion = factura === "anulada" ? "anulada" : !linked ? (caja ? "caja" : "sin_vinculo") :
    diff === null ? "sin_total" : diff === 0 ? "coincide" : "diferencia";
  return { total, paid, cobro, factura, conciliacion, caja, id, numero, invoiced, diff };
}
type Reconciled = ReturnType<typeof reconcile>;

function detail(o: Order, r: Reconciled) {
  const d = o.invoiceInfo;
  return {
    id: String(o._id), codigo_web: o.webOrder?.code ?? null, contificoSource: companyOfOrder(o),
    registro: ec(o.createdAt), canal: o.salesChannel, vendedor: o.sellerName ?? null,
    anulado: !!o.voidedAt || o.productionStage === "VOID", produccion: o.productionStage,
    enlace_cliente: o.clientLink?.status ? {
      estado: o.clientLink.status, completado: ec(o.clientLink.completedAt), gestion_factura: o.clientLink.invoiceDeadlineHandled ?? null,
    } : null,
    entrega: {
      fecha: o.deliveryDate?.toISOString().slice(0, 10) ?? null, hora: o.deliveryTime ?? null, tipo: o.deliveryType,
      sucursal: o.branch ?? null, transporte_gestionado: !!o.deliveryManaged, estado_pedido: o.status ?? null,
    },
    despacho: o.dispatchStatus ?? null,
    despachos: (o.dispatches ?? []).map(s => ({
      fecha: ec(s.reportedAt), recepcion: s.receptionStatus, recibido: ec(s.receivedAt),
      productos: (s.items ?? []).map(i => ({
        producto_id: i.productId, enviados: i.quantitySent, recibidos: i.quantityReceived ?? null, estado: i.itemStatus ?? null,
      })),
    })),
    total: dollars(r.total), cobro: r.cobro, pago_web: o.webOrder?.paymentStatus ?? null,
    cobrado: dollars(r.paid), saldo: dollars(Math.max(0, r.total - r.paid)),
    pagos: (o.payments ?? []).map(p => ({
      forma: p.forma_cobro, fecha: ec(p.fecha), monto: dollars(cents(p.monto)), estado: p.status ?? null,
    })),
    factura: {
      estado: r.factura, estado_app: o.invoiceStatus ?? null, requerida: !!o.invoiceNeeded,
      caja: r.caja, punto_venta: o.posInvoiceBranch || null, liquidado_isla: !!o.settledInIsland,
      id: r.id, numero: r.numero, total: dollars(r.invoiced), iva: dollars(amount(d?.iva)),
      fecha_emision: scalar(d?.fecha_emision), estado_documento: scalar(d?.estado),
      autorizado_sri: r.id || r.numero ? !!o.autorizadoSri : null, envio_sri: ec(o.invoiceSentToSriAt),
      error_registro_cobro: !!o.errorCobro,
    },
    conciliacion: r.conciliacion, diferencia_factura_menos_pedido: dollars(r.diff),
  };
}

async function cross(f: Params) {
  if (!f.desde && !f.hasta && !f.id_o_codigo && !f.factura_id && !f.numero_factura)
    return { ...json({ error: "Indica fechas o un identificador del pedido o de la factura." }), isError: true };
  if (f.desde && f.hasta && (f.desde > f.hasta || Date.parse(f.hasta) - Date.parse(f.desde) >= 62 * 86400000))
    return { ...json({ error: "Elige un rango ordenado de hasta 62 días inclusive." }), isError: true };
  const cursor = models.orders.aggregate<Order>([
    { $match: matchOrders(f) }, { $project: projection }, { $sort: { createdAt: -1, _id: -1 } },
  ]).cursor({ batchSize: 100 });
  const offset = (f.pagina - 1) * f.limite;
  const page: { order: Order; rec: Reconciled }[] = [];
  const por_cobro: Record<string, number> = {}, por_factura: Record<string, number> = {}, por_conciliacion: Record<string, number> = {};
  let total = 0, pedidos = 0, cobros = 0, saldo = 0, diferencias = 0;
  for await (const order of cursor) {
    if (f.vendedor && !normalizeString(order.sellerName ?? "").includes(normalizeString(f.vendedor))) continue;
    const rec = reconcile(order);
    if ((f.cobro !== "todos" && rec.cobro !== f.cobro) || (f.factura !== "todas" && rec.factura !== f.factura) ||
      (f.conciliacion !== "todas" && rec.conciliacion !== f.conciliacion)) continue;
    if (total >= offset && page.length < f.limite) page.push({ order, rec });
    total++;
    pedidos += rec.total;
    cobros += rec.paid;
    saldo += Math.max(0, rec.total - rec.paid);
    diferencias += rec.diff ?? 0;
    por_cobro[rec.cobro] = (por_cobro[rec.cobro] ?? 0) + 1;
    por_factura[rec.factura] = (por_factura[rec.factura] ?? 0) + 1;
    por_conciliacion[rec.conciliacion] = (por_conciliacion[rec.conciliacion] ?? 0) + 1;
  }

  // Solo la traducción de códigos usa el catálogo. Nunca se busca una factura por similitud o por monto.
  const items = page.flatMap(({ order }) => (order.products ?? []).map(p => ({
    name: p.name, contificoId: p.contifico_id, company: companyOfOrder(order),
  })));
  const codes = items.length ? await resolveMasterRows(items) : [];
  let i = 0;
  const filas = page.map(({ order, rec }) => ({
    ...detail(order, rec),
    productos: (order.products ?? []).map(p => ({
      producto_id: String(p._id ?? "") || null, codigo: codes[i++]?.code ?? null,
      contifico_id: p.contifico_id ?? null, cantidad: p.quantity,
    })),
  }));
  return json({
    fuente: "Pedidos y copia interna de factura. Autorización según constancia guardada. Sin vínculo no acredita falta de factura.",
    total, pagina: f.pagina, limite: f.limite, hay_mas: total > offset + filas.length,
    resumen: { total_pedidos: dollars(pedidos), cobrado: dollars(cobros), saldo: dollars(saldo),
      diferencia_neta_comparables: dollars(diferencias), por_cobro, por_factura, por_conciliacion },
    filas,
  });
}

export function registerOrderLinkTools(server: McpServer) {
  (server as any).registerTool("cruce_pedidos_facturas", {
    title: "Cruce interno de pedidos, cobros y facturas",
    description: "Por fechas de Ecuador (hasta 62 días) o identificador. Resumen de todos los resultados y detalle paginado. " +
      "Solo suma pagos PAID salvo crédito CR. Compara factura menos pedido en centavos según la copia interna. " +
      "Caja o isla se concilia aparte. Para verificar el estado actual usa contifico_documento con la misma marca e id.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }, inputSchema,
  }, cross);
}
