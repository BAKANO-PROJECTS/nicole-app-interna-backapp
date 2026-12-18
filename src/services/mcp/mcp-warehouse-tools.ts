import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { RawMaterialModel } from "../../models/raw-material.model";
import { WarehouseMovementModel } from "../../models/warehouse-movement.model";
import { WarehouseReceiptModel } from "../../models/warehouse-receipt.model";
import { InternalRequisitionModel } from "../../models/internal-requisition.model";
import { SupplierOrderModel } from "../../models/supplier-order.model";
import { ProviderModel } from "../../models/provider.model";

const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const text = z.string().trim().min(1).max(100).optional();
const day = z.string().date().optional().describe("AAAA-MM-DD, inclusive, Ecuador");
const dates = { desde: day, hasta: day };
const marca = z.enum(["nicole", "sucree", "todas"]).default("todas");
const common = {
  codigo: text.describe("Código exacto de materia prima"),
  pagina: z.number().int().min(1).max(100000).default(1),
  limite: z.number().int().min(1).max(50).default(20),
};
const rx = (s: string, exact = false) => {
  const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(exact ? "^" + escaped + "$" : escaped, "i");
};
const ec = (d?: Date) => d ? new Date(+new Date(d) - 18000000).toISOString().slice(0, 16).replace("T", " ") : null;
const utcDay = (d?: Date) => d ? new Date(d).toISOString().slice(0, 10) : null;

type Args = { desde?: string; hasta?: string; pagina: number; limite: number };

function period({ desde, hasta }: Args, field: string, utc = false) {
  const start = (date: string) => new Date(date + (utc ? "T00:00:00Z" : "T00:00:00-05:00"));
  if (!desde && !hasta) return {};
  return { [field]: {
    ...(desde && { $gte: start(desde) }),
    ...(hasta && { $lt: new Date(+start(hasta) + 86400000) }),
  } };
}

// Se trae una fila extra para paginar sin contar toda la colección.
async function page(query: any, select: string, sort: Record<string, number>, a: Args) {
  const docs: any[] = await query.select(select).sort({ ...sort, _id: -1 })
    .skip((a.pagina - 1) * a.limite).limit(a.limite + 1).lean();
  return { rows: docs.slice(0, a.limite), pagina: a.pagina, siguiente: docs.length > a.limite ? a.pagina + 1 : null };
}

async function byCode(code: string | undefined, field: string) {
  const ids = code ? (await RawMaterialModel.find({ code: rx(code, true) }).select("_id").lean()).map(m => String(m._id)) : null;
  return {
    query: ids ? { [field]: { $in: ids } } : {},
    matches: (line: any) => !ids || ids.includes(String(line.material ?? line.rawMaterial)),
  };
}

async function materialLookup(ids: unknown[]) {
  const materials = ids.length ? await RawMaterialModel.find({ _id: { $in: ids.filter(Boolean) } }).select("code name unit").lean() : [];
  const map = new Map(materials.map(m => [String(m._id), m]));
  return (id: unknown) => {
    const m = map.get(String(id));
    return { material_id: id ?? null, codigo: m?.code ?? null, insumo: m?.name ?? null, unidad_base: m?.unit ?? null };
  };
}

async function providerLookup(ids: unknown[]) {
  const providers = ids.length ? await ProviderModel.find({ _id: { $in: ids.filter(Boolean) } }).select("name creditDays").lean() : [];
  const map = new Map(providers.map(p => [String(p._id), p]));
  return (id: unknown) => {
    const p = map.get(String(id));
    return p ? { nombre: p.name, dias_credito: p.creditDays ?? null } : null;
  };
}

export function registerWarehouseTools(server: McpServer) {
  // Evita expandir las sobrecargas genéricas del SDK para cada herramienta.
  const add = <T extends z.ZodRawShape>(name: string, description: string, extra: T,
    read: (args: z.infer<z.ZodObject<T & typeof common>>) => Promise<unknown>) => {
    const inputSchema = { ...extra, ...common };
    (server as any).registerTool(name, { description, inputSchema, annotations }, async (args: any) => {
      if (args.desde && args.hasta && args.desde > args.hasta) {
        return { isError: true, content: [{ type: "text", text: "Desde debe ser anterior o igual a hasta." }] };
      }
      try {
        return { content: [{ type: "text", text: JSON.stringify(await read(args)) }] };
      } catch {
        return { isError: true, content: [{ type: "text", text: "No se pudo consultar bodega." }] };
      }
    });
  };

  add("bodega_existencias", "Inventario central actual por nombre o código, costos USD por unidad y proveedores. Marca filtra solo el catálogo Contífico vinculado. No hay stock por local.",
    { nombre: text, marca, proveedor: text }, async a => {
      const vendors = a.proveedor ? await ProviderModel.find({ name: rx(a.proveedor) }).select("_id").lean() : null;
      const vendorIds = vendors?.map(v => v._id);
      const { rows, ...meta } = await page(RawMaterialModel.find({
        ...(a.codigo && { code: rx(a.codigo, true) }),
        ...(a.nombre && { name: rx(a.nombre) }),
        ...(a.marca !== "todas" && { contificoSource: a.marca }),
        ...(vendorIds && { $or: [{ provider: { $in: vendorIds } }, { "providers.provider": { $in: vendorIds } }] }),
      }), "name code category quantity unit cost averageCost minStock maxStock lastMovementDate contificoSource provider providers.provider providers.price providers.isMain", { name: 1 }, a);
      const provider = await providerLookup(rows.flatMap(m => [m.provider, ...(m.providers ?? []).map((p: any) => p.provider)]));
      return { ...meta, existencias: rows.map(m => ({
        material_id: m._id, codigo: m.code ?? null, insumo: m.name, categoria: m.category, unidad: m.unit,
        stock: m.quantity, minimo: m.minStock, maximo: m.maxStock, costo: m.cost, costo_promedio: m.averageCost ?? null,
        catalogo: m.contificoSource ?? null, ultimo_movimiento: ec(m.lastMovementDate), proveedor: provider(m.provider),
        proveedores: (m.providers ?? []).map((p: any) => ({ proveedor: provider(p.provider), precio: p.price, principal: p.isMain })),
      })) };
    });

  add("bodega_movimientos", "Entradas IN, salidas OUT y bajas LOSS por fecha Ecuador. Local busca destino o punto de recepción. Marca filtra solo empresa explícita del movimiento. Cantidades positivas en unidades base.",
    { ...dates, tipo: z.enum(["IN", "OUT", "LOSS"]).optional(), local: text, marca, lote: text, factura: text }, async a => {
      const code = await byCode(a.codigo, "rawMaterial");
      const { rows, ...meta } = await page(WarehouseMovementModel.find({
        ...code.query, ...period(a, "date"),
        ...(a.tipo && { type: a.tipo }), ...(a.lote && { batchId: a.lote }),
        ...(a.factura && { invoiceRef: a.factura }),
        ...(a.marca !== "todas" && { company: a.marca }),
        ...(a.local && { $or: [{ receptionPoint: rx(a.local) }, { entity: rx(a.local) }] }),
      }), "type date rawMaterial quantity unitCost totalValue provider receptionPoint entity company batchId invoiceRef isPaid", { date: -1 }, a);
      const [material, provider] = await Promise.all([
        materialLookup(rows.map(m => m.rawMaterial)), providerLookup(rows.map(m => m.provider).filter(Boolean)),
      ]);
      return { ...meta, movimientos: rows.map(m => ({
        id: m._id, fecha: ec(m.date), tipo: m.type, ...material(m.rawMaterial), cantidad: m.quantity,
        costo_unitario: m.unitCost, valor: m.totalValue, marca: m.company ?? null, lote: m.batchId ?? null,
        destino: m.entity, recepcion: m.receptionPoint, proveedor: provider(m.provider), factura: m.invoiceRef,
        pagada: m.type === "IN" && m.invoiceRef ? m.isPaid ?? null : null,
      })) };
    });

  add("bodega_requisiciones", "Pedidos internos por local, marca registrada y fecha de registro o despacho. Cruza salidas OUT por lote y material. Un ítem POS sin vínculo solo aparece al omitir código.",
    { ...dates, local: text, marca: text, lote: text, fechaPor: z.enum(["registro", "despacho"]).default("registro"),
      estado: z.enum(["REQUESTED", "PREPARING", "DISPATCHED", "CONFIRMED", "CANCELLED"]).optional() }, async a => {
      const code = await byCode(a.codigo, "items.material");
      const field = a.fechaPor === "despacho" ? "dispatchedAt" : "createdAt";
      const { rows, ...meta } = await page(InternalRequisitionModel.find({
        ...code.query, ...period(a, field),
        ...(a.estado && { status: a.estado }), ...(a.lote && { movementBatchId: a.lote }),
        ...(a.local && { $or: [{ branch: rx(a.local) }, { area: rx(a.local) }] }),
        ...(a.marca && a.marca !== "todas" && { brand: /^sucr[eé]e$/i.test(a.marca) ? /^sucr[eé]e$/i : rx(a.marca, true) }),
      }), "source branch area brand createdAt closingDate neededForDate status dispatchedAt confirmedAt movementBatchId items.material items.name items.unit items.quantity items.quantityDispatched", { [field]: -1 }, a);
      const batches = rows.map(r => r.movementBatchId).filter(Boolean);
      const outputs = batches.length ? await WarehouseMovementModel.find({
        type: "OUT", batchId: { $in: batches }, ...(a.codigo && { rawMaterial: code.query["items.material"] }),
      }).select("batchId rawMaterial quantity").lean() : [];
      const material = await materialLookup(rows.flatMap(r => r.items.filter(code.matches).map((i: any) => i.material)));
      return { ...meta, requisiciones: rows.map(r => ({
        id: r._id, lote: r.movementBatchId ?? null, registro: ec(r.createdAt), origen: r.source,
        sucursal: r.branch, area: r.area, marca: r.brand ?? null, cierre: utcDay(r.closingDate), para: utcDay(r.neededForDate),
        estado: r.status, despacho: ec(r.dispatchedAt), confirmacion: ec(r.confirmedAt),
        items: r.items.filter(code.matches).map((i: any) => ({
          ...material(i.material), nombre: i.name, unidad: i.unit, solicitado: i.quantity, despachado: i.quantityDispatched ?? null,
        })),
        salidas: outputs.filter(m => m.batchId === r.movementBatchId).map(m => ({
          id: m._id, ...material(m.rawMaterial), cantidad: m.quantity,
        })),
      })) };
    });

  add("bodega_compras", "Órdenes a proveedores por registro, entrega prevista o recepción. El estimado corresponde a la orden completa. Para pagos consulta bodega_facturas por proveedor y factura.",
    { ...dates, proveedor: text, factura: text, fechaPor: z.enum(["registro", "entrega", "recepcion"]).default("registro"),
      estado: z.enum(["PENDING", "SENT", "RECEIVED", "CANCELLED"]).optional() }, async a => {
      const field = { registro: "createdAt", entrega: "deliveryDate", recepcion: "receivedAt" }[a.fechaPor];
      const code = await byCode(a.codigo, "items.material");
      const vendors = a.proveedor ? await ProviderModel.find({ name: rx(a.proveedor) }).select("_id").lean() : null;
      const { rows, ...meta } = await page(SupplierOrderModel.find({
        ...code.query, ...period(a, field, field === "deliveryDate"),
        ...(vendors && { provider: { $in: vendors.map(v => v._id) } }),
        ...(a.factura && { invoiceRef: a.factura }), ...(a.estado && { status: a.estado }),
      }), "provider createdAt deliveryDate status receptionStatus receivedAt invoiceRef totalEstimatedValue items.material items.name items.unit items.quantity items.quantityReceived items.itemStatus", { [field]: -1 }, a);
      const provider = await providerLookup(rows.map(r => r.provider));
      const material = await materialLookup(rows.flatMap(r => r.items.filter(code.matches).map((i: any) => i.material)));
      return { ...meta, compras: rows.map(r => ({
        id: r._id, proveedor: provider(r.provider), factura: r.invoiceRef, registro: ec(r.createdAt), entrega: utcDay(r.deliveryDate),
        estado: r.status, recepcion: r.receptionStatus, recibido: ec(r.receivedAt), estimado_orden: r.totalEstimatedValue,
        items: r.items.filter(code.matches).map((i: any) => ({
          ...material(i.material), nombre: i.name, unidad: i.unit, pedido: i.quantity, recibido: i.quantityReceived ?? null, estado: i.itemStatus,
        })),
      })) };
    });

  add("bodega_facturas", "Fichas de ingreso de insumos por proveedor, factura y pago registrado en bodega. El total con IVA es de toda la factura aunque se filtre por código. Costos unitarios sin IVA. El lote vincula entradas IN.",
    { ...dates, proveedor: text, factura: text, pagada: z.boolean().optional(),
      fechaPor: z.enum(["ingreso", "factura", "vencimiento", "pago"]).default("ingreso") }, async a => {
      const field = { ingreso: "receivedAt", factura: "invoiceDate", vencimiento: "dueDate", pago: "paidAt" }[a.fechaPor];
      const code = await byCode(a.codigo, "lines.rawMaterial");
      const { rows, ...meta } = await page(WarehouseReceiptModel.find({
        ...code.query, ...period(a, field), ...(a.proveedor && { providerName: rx(a.proveedor) }),
        ...(a.factura && { invoiceRef: a.factura }), ...(a.pagada !== undefined && { isPaid: a.pagada }),
        ...(field === "paidAt" && { paidAt: { $ne: null, ...period(a, field)[field] } }),
      }), "number providerName invoiceRef receivedAt invoiceDate dueDate invoiceTotal creditDays hasDifference isPaid paidAt lines.rawMaterial lines.name lines.unit lines.invoiceQty lines.receivedQty lines.unitCost", { [field]: -1 }, a);
      const material = await materialLookup(rows.flatMap(r => r.lines.filter(code.matches).map((i: any) => i.rawMaterial)));
      return { ...meta, facturas: rows.map(r => ({
        ficha: r.number, lote: r._id, proveedor: r.providerName, factura: r.invoiceRef, ingreso: ec(r.receivedAt),
        emision: ec(r.invoiceDate)?.slice(0, 10), vence: ec(r.dueDate)?.slice(0, 10), dias_credito: r.creditDays,
        total_factura_con_iva: r.invoiceTotal, diferencia: r.hasDifference, pagada: r.isPaid, pago: ec(r.paidAt),
        lineas: r.lines.filter(code.matches).map((i: any) => ({
          ...material(i.rawMaterial), nombre: i.name, unidad: i.unit, facturado: i.invoiceQty, recibido: i.receivedQty, costo_sin_iva: i.unitCost,
        })),
      })) };
    });
}
