import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getBranchPuntoCodes } from "../../config/contifico-pos.config";
import { WHOLE_CAKE_PORTIONS } from "../../config/inventory.config";
import { models } from "../../models";
import type { IInventoryCatalog, IInventoryCatalogProduct } from "../../models/inventory-catalog.model";
import type { IOrder } from "../../models/order.model";
import type { IPOSDailyEntry } from "../../models/pos-daily-entry.model";
import type { IProductionEntry } from "../../models/production-entry.model";
import { exactNameRegex } from "../../utils/branch-company";
import { codeKey } from "../../utils/code-key";
import { resolveProduct } from "../../utils/contifico-categorias.util";
import { RESTOCK_CHANNELS } from "../../utils/future-sales.util";
import { receptionDayOf } from "../../utils/reception-day.util";
import { normalizeString } from "../../utils/string.utils";
import { buildWholeLinks, wholeRules } from "../../utils/whole-cake";
import { masterListService } from "../master-list.service";
import { POSRestockService } from "../pos-restock.service";

const dayMs = 86400000;
const ecDay = (at: Date) => new Date(at.getTime() - 5 * 3600000).toISOString().slice(0, 10);
const key = (name: string) => normalizeString(name).replace(/\s+/g, " ");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) =>
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString().startsWith(v), "Fecha inválida");
const schema = z.object({
  empresa: z.enum(["nicole", "sucree"]),
  producto: z.string().trim().min(1).max(140).describe("Código o nombre de Producto terminado"),
  desde: day, hasta: day,
});
const describe = (p: IInventoryCatalogProduct) => ({ codigo: p.code, nombre: p.name, unidad: p.unit });

async function trace({ empresa, producto, desde, hasta }: z.infer<typeof schema>) {
  const catalog = await models.inventoryCatalogs.findOne({ company: empresa })
    .select("blocks productMeta").lean() as IInventoryCatalog | null;
  const products = catalog?.blocks.find(b => b.key === "pt")?.categories.flatMap(c => c.products) || [];
  const byCode = products.filter(p => codeKey(p.code) === codeKey(producto));
  const exact = products.filter(p => key(p.name) === key(producto));
  const matches = byCode.length ? byCode : exact.length ? exact : products.filter(p => key(p.name).includes(key(producto)));
  if (matches.length !== 1) return {
    empresa, estado: matches.length ? "Indica un código" : "Sin coincidencias en Producto terminado",
    coincidencias: matches.length, opciones: matches.slice(0, 20).map(describe),
  };
  const target = matches[0];
  const rules = wholeRules(buildWholeLinks(WHOLE_CAKE_PORTIONS[empresa], catalog?.productMeta), products.map(p => p.code));
  const legacy = empresa === "nicole" ? { $in: ["nicole", null] } : "sucree";
  const instant = { $gte: new Date(desde + "T05:00:00Z"), $lt: new Date(Date.parse(hasta) + dayMs + 5 * 3600000) };
  const days = Array.from({ length: 1 + (Date.parse(hasta) - Date.parse(desde)) / dayMs },
    (_, i) => new Date(Date.parse(desde) + i * dayMs).toISOString().slice(0, 10));
  const [maps, branches, entries, orders] = await Promise.all([
    masterListService.contificoMaps(empresa),
    models.branches.find({ company: legacy }).select("name").lean(),
    models.productionEntries.find({ company: empresa, date: { $gte: desde, $lte: hasta } })
      .select("date items.code items.quantity").lean<IProductionEntry[]>(),
    models.orders.find({
      contificoSource: legacy, salesChannel: { $ne: RESTOCK_CHANNELS[1] },
      $or: [{ "dispatches.reportedAt": instant }, { "dispatches.receivedAt": instant }],
    }).select("orderDate salesChannel products._id products.name products.contifico_id dispatches._id " +
      "dispatches.destination dispatches.reportedAt dispatches.receivedAt dispatches.receptionStatus " +
      "dispatches.items.productId dispatches.items.name dispatches.items.quantitySent dispatches.items.quantityReceived")
      .lean<IOrder[]>(),
  ]);
  const names = branches.map(b => b.name);
  const branchOf = (name: string) => names.find(b => codeKey(b) === codeKey(name)) || null;
  const sameCode = (code: string) => codeKey(code) === codeKey(target.code);
  const uniqueName = products.filter(p => key(p.name) === key(target.name)).length === 1;
  const match = (name: string, id?: string, code?: string | null) => {
    const resolved = code || resolveProduct(maps, name, id).codigo;
    return resolved ? sameCode(resolved) : uniqueName && key(target.name) === key(name);
  };
  const daily = days.map(fecha => ({ fecha, producido: 0, a_islas: 0, a_pedidos: 0, recibido_islas: 0 }));
  for (const entry of entries) {
    const row = daily.find(r => r.fecha === entry.date);
    if (!row) continue;
    for (const item of entry.items) if (sameCode(item.code)) row.producido += item.quantity;
  }

  // El destino libre de un pedido puede ser una dirección privada. Solo salen locales del catálogo.
  const dispatches = [];
  for (const order of orders) {
    const island = order.salesChannel === RESTOCK_CHANNELS[0];
    const items = new Map(order.products.map(p => [String(p._id), p]));
    for (const d of order.dispatches) {
      const sent = d.reportedAt ? ecDay(d.reportedAt) : null;
      const marked = d.receptionStatus === "RECEIVED" || d.receptionStatus === "PROBLEM";
      const received = marked && d.receivedAt ? ecDay(d.receivedAt) : null;
      const out = daily.find(r => r.fecha === sent);
      const into = daily.find(r => r.fecha === received);
      if (!out && !into) continue;
      for (const it of d.items) {
        const p = items.get(it.productId);
        if (!(it.quantitySent > 0) || !match(p?.name || it.name, p?.contifico_id)) continue;
        const quantity = marked ? (it.quantityReceived ?? it.quantitySent) : null;
        if (out) out[island ? "a_islas" : "a_pedidos"] += it.quantitySent;
        if (into && island) into.recibido_islas += quantity ?? 0;
        dispatches.push({
          pedido: String(order._id), despacho: String(d._id), tipo: island ? "isla" : "pedido",
          local: branchOf(d.destination), fecha_envio: sent, enviado: it.quantitySent,
          recepcion: d.receptionStatus || "PENDING", fecha_recepcion: received, recibido: quantity,
          fecha_cierre_asignada: island && marked && (d.receivedAt || d.reportedAt) ? receptionDayOf(order, d.receivedAt || d.reportedAt) : null,
        });
      }
    }
  }
  dispatches.sort((a, b) => (a.fecha_envio || "").localeCompare(b.fecha_envio || ""));

  // Los cierres guardan el día civil de Ecuador como medianoche UTC.
  const pos = await models.posDailyEntries.find({
    branch: { $in: names.map(exactNameRegex) }, status: "submitted",
    date: { $gte: new Date(desde), $lt: new Date(Date.parse(hasta) + dayMs) },
  }).select("branch date items.productName items.code items.stockFinal items.bajas items.ventaFueraIsla " +
    "items.ventaCombo items.ventaCasaMia items.ventaDelaCrem").lean<IPOSDailyEntry[]>();
  const cierres = pos.flatMap(doc => doc.items.filter(it => match(it.productName, undefined, it.code)).map(it => ({
    fecha: doc.date.toISOString().slice(0, 10), local: branchOf(doc.branch), stock_final: it.stockFinal ?? null,
    bajas: it.bajas, venta_manual: (it.ventaFueraIsla ?? 0) + (it.ventaCombo ?? 0) + (it.ventaCasaMia ?? 0) + (it.ventaDelaCrem ?? 0),
  })));

  // getDailySales usa exclusivamente la cuenta de Nicole. No inferir cajas por dirección.
  const linked = empresa === "nicole" ? names.filter(n => getBranchPuntoCodes(n)?.length) : [];
  const service = linked.length ? new POSRestockService() : null;
  const facturas = await Promise.all(linked.flatMap(local => days.map(async fecha => {
    const result = await service?.getDailySales(local, fecha, true).catch(() => null);
    const rows = result?.available ? Object.entries(result.products).filter(([name]) => match(name)) : [];
    return { local, fecha, unidades: rows.length === 1 ? rows[0][1] : null };
  })));
  return {
    empresa, desde, hasta, producto: describe(target),
    equivalencias: { porcion: rules.convert(target.code), enteros: rules.wholesOf(target.code) },
    alcance: "Solo el código solicitado, sin convertir enteros. Cruce por producto y fecha, sin vínculo físico por lote. " +
      "Despachos con envío o recepción en el rango. Totales diarios por fecha real de cada evento en Ecuador.",
    catalogo_contifico_disponible: maps.codeById.size > 0,
    diario: daily, lineas_despacho: dispatches.length, despachos: dispatches.slice(0, 60),
    detalle_truncado: dispatches.length > 60, cierres,
    ventas_contifico: facturas, locales_sin_caja_vinculada: names.filter(n => !linked.includes(n)),
    criterio_ventas: "Facturas de caja según Operaciones, sin restar notas de crédito. Nulo si falta lectura o vínculo único del producto. " +
      "La venta manual del cierre se informa por separado. Un cierre ausente no equivale a cero.",
  };
}

export function registerTraceTools(server: McpServer) {
  // Mismo registro sin inferencia de tipos recursiva que las demás herramientas MCP.
  (server as any).registerTool("trazabilidad_producto", {
    description: "Rastrea un producto terminado por código o nombre en una empresa. Ingreso de producción, despachos a islas y pedidos, " +
      "recepciones, cierres y ventas de caja de Nicole si hay vínculo. Fechas AAAA-MM-DD Ecuador, máximo 7 días inclusive. Sin datos personales.",
    inputSchema: schema.shape,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async (input: unknown) => {
    const args = schema.safeParse(input);
    if (!args.success || args.data.desde > args.data.hasta || Date.parse(args.data.hasta) - Date.parse(args.data.desde) >= 7 * dayMs) {
      return { isError: true, content: [{ type: "text", text: "Indica empresa, producto y fechas válidas en orden, máximo 7 días." }] };
    }
    try {
      return { content: [{ type: "text", text: JSON.stringify(await trace(args.data)) }] };
    } catch {
      return { isError: true, content: [{ type: "text", text: "No se pudo consultar la trazabilidad del producto." }] };
    }
  });
}
