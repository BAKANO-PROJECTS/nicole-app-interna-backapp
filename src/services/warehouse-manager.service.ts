import { Types } from "mongoose";
import { randomUUID } from "crypto";
import { WarehouseMovementModel } from "../models/warehouse-movement.model";
import { RawMaterialModel } from "../models/raw-material.model";
import { syncMovementToContifico } from "./contifico-sync.service";
import { incomingAtomic, outgoingAtomic, revertIncomingAtomic, revertOutgoingAtomic } from "./stock-atomic";
import { applyWithRollback } from "../utils/apply-with-rollback";

/**
 * Movimientos del gerente de bodega (Bodega › movimiento suelto y lote). Revisión de Diego (#95 punto 4): usan
 * las MISMAS operaciones atómicas de stock que la interfaz de bodega (`stock-atomic.ts`). Una salida solo baja si
 * alcanza (quantity >= q en la misma operación) y, si un lote falla a medias, se devuelve todo.
 */

type MovementType = "IN" | "OUT" | "LOSS";
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });

/** Stock de un material en una bodega (punto de recepción), sumando sus movimientos. Solo lectura. */
async function stockAtLocation(materialId: Types.ObjectId, receptionPoint: string): Promise<number> {
  const [agg] = await WarehouseMovementModel.aggregate([
    { $match: { rawMaterial: materialId, receptionPoint } },
    {
      $group: {
        _id: null,
        inQty: { $sum: { $cond: [{ $eq: ["$type", "IN"] }, "$quantity", 0] } },
        outQty: { $sum: { $cond: [{ $in: ["$type", ["OUT", "LOSS"]] }, "$quantity", 0] } },
      },
    },
  ]);
  return agg ? agg.inQty - agg.outQty : 0;
}

interface Line {
  material: any;
  quantity: number;
  unitCost?: number;
  totalValue?: number;
  receptionPoint?: string;
  fields: Record<string, unknown>; // resto de campos del movimiento
  doc?: any; // material después de la operación atómica
}

/** Revisa el tipo y, en salidas con bodega, que esa bodega tenga stock (como antes). */
async function checkLine(type: MovementType, l: Line) {
  if (type === "IN") return;
  if (l.receptionPoint) {
    const available = await stockAtLocation(l.material._id, l.receptionPoint);
    if (available < l.quantity) {
      throw fail(`Stock insuficiente en "${l.receptionPoint}" para ${l.material.name}. Disponible: ${available} ${l.material.unit}`);
    }
  }
}

/** Aplica las líneas al stock de forma atómica; si una no alcanza, deshace las anteriores y responde 400. */
async function applyStock(type: MovementType, lines: Line[], now: Date) {
  const result = await applyWithRollback(
    lines,
    async (l) => {
      l.doc =
        type === "IN"
          ? await incomingAtomic(l.material._id, l.quantity, l.unitCost ?? null, { lastMovementDate: now })
          : await outgoingAtomic(l.material._id, l.quantity, { lastMovementDate: now });
      return !!l.doc;
    },
    (l) =>
      type === "IN"
        ? revertIncomingAtomic(l.material._id, l.quantity, l.unitCost ?? null)
        : revertOutgoingAtomic(l.material._id, l.quantity)
  );
  if (!result.ok) {
    const cur: any = await RawMaterialModel.findById(result.failed.material._id, { quantity: 1 }).lean();
    throw fail(`Stock insuficiente de ${result.failed.material.name}. Disponible: ${cur?.quantity ?? 0} ${result.failed.material.unit}`);
  }
}

/** Guarda los movimientos; si falla, devuelve el stock de todas las líneas. */
async function saveMovements(type: MovementType, lines: Line[]) {
  try {
    return await WarehouseMovementModel.insertMany(lines.map((l) => l.fields));
  } catch (e) {
    await Promise.allSettled(
      lines.map((l) =>
        type === "IN" ? revertIncomingAtomic(l.material._id, l.quantity, l.unitCost ?? null) : revertOutgoingAtomic(l.material._id, l.quantity)
      )
    );
    throw e;
  }
}

const label = (type: MovementType) => (type === "IN" ? "Ingreso" : type === "LOSS" ? "Baja" : "Egreso");

/** Un movimiento suelto del gerente. */
export async function createManagerMovement(body: any, userId: string) {
  const { type, rawMaterial, provider, entity, observation, responsible, receptionPoint } = body || {};
  let { unitCost, totalValue } = body || {};
  const quantity = Number(body?.quantity);
  if (!type || !rawMaterial || !body?.quantity) throw fail("Type, Raw Material, and Quantity are required.");
  if (!(quantity > 0)) throw fail("Quantity must be greater than 0.");
  if (!["IN", "OUT", "LOSS"].includes(type)) throw fail("Invalid movement type.");

  const material: any = await RawMaterialModel.findById(rawMaterial).lean();
  if (!material) throw fail("Raw Material not found.", 404);
  if ((type === "OUT" || type === "LOSS") && unitCost === undefined) {
    unitCost = material.cost;
    totalValue = quantity * material.cost;
  }

  const line: Line = {
    material,
    quantity,
    unitCost: unitCost !== undefined && unitCost !== null ? Number(unitCost) : undefined,
    receptionPoint: receptionPoint || undefined,
    fields: {
      type,
      rawMaterial,
      quantity,
      unitCost: unitCost !== undefined ? Number(unitCost) : undefined,
      totalValue: totalValue !== undefined ? Number(totalValue) : undefined,
      provider: type === "IN" ? provider : undefined,
      entity: type === "OUT" ? entity : undefined,
      receptionPoint: receptionPoint || undefined,
      user: userId,
      responsible,
      observation,
      date: body.date ? new Date(body.date) : new Date(),
      expiryDate: type === "IN" && body.expiryDate ? new Date(body.expiryDate) : undefined,
    },
  };
  await checkLine(type, line);
  await applyStock(type, [line], new Date());
  const [movement] = await saveMovements(type, [line]);

  await syncMovementToContifico({
    movementId: movement._id,
    material: line.doc,
    type,
    quantity,
    bodegaName: receptionPoint,
    description: `App Nicole — ${label(type)} ${material.name}${observation ? ` · ${observation}` : ""}`,
  });
  return { movement, currentStock: line.doc.quantity };
}

/** Lote del gerente (varias líneas con la misma cabecera). O entra todo, o no queda nada a medias. */
export async function createManagerBatch(body: any, userId: string) {
  const { type, date, responsible, observation, provider, invoiceRef, invoiceDueDate, receptionPoint, entity, items } = body || {};
  if (!type || !Array.isArray(items) || items.length === 0) throw fail("Type and items are required.");
  if (!["IN", "OUT", "LOSS"].includes(type)) throw fail("Invalid movement type.");
  if (type === "IN" && (!invoiceRef || !invoiceDueDate)) throw fail("invoiceRef and invoiceDueDate are required for IN movements.");

  const batchId = randomUUID();
  const lines: Line[] = [];
  for (const item of items) {
    const quantity = Number(item?.quantity);
    if (!item?.rawMaterial || !(quantity > 0)) continue;
    const material: any = await RawMaterialModel.findById(item.rawMaterial).lean();
    if (!material) throw fail(`Raw Material ${item.rawMaterial} not found.`, 404);
    const point = item.receptionPoint || receptionPoint;
    let unitCost = item.unitCost;
    let totalValue = item.totalValue;
    if ((type === "OUT" || type === "LOSS") && unitCost === undefined) {
      unitCost = material.cost;
      totalValue = quantity * material.cost;
    }
    lines.push({
      material,
      quantity,
      unitCost: unitCost !== undefined && unitCost !== null ? Number(unitCost) : undefined,
      receptionPoint: point || undefined,
      fields: {
        type,
        rawMaterial: item.rawMaterial,
        quantity,
        unitCost: unitCost !== undefined ? Number(unitCost) : undefined,
        totalValue: totalValue !== undefined ? Number(totalValue) : undefined,
        provider: type === "IN" ? item.provider || provider : undefined,
        entity: type === "OUT" ? entity : undefined,
        receptionPoint: point || undefined,
        user: userId,
        responsible,
        observation,
        date: date ? new Date(date) : new Date(),
        invoiceRef: type === "IN" ? invoiceRef : undefined,
        invoiceDueDate: type === "IN" ? invoiceDueDate : undefined,
        isPaid: false,
        batchId,
        expiryDate: type === "IN" && item.expiryDate ? new Date(item.expiryDate) : undefined,
      },
    });
  }
  for (const l of lines) await checkLine(type, l);
  await applyStock(type, lines, new Date());
  const movements = await saveMovements(type, lines);

  await Promise.all(
    movements.map((m: any, i: number) =>
      syncMovementToContifico({
        movementId: m._id,
        material: lines[i].doc,
        type,
        quantity: m.quantity,
        bodegaName: m.receptionPoint,
        description: `App Nicole — ${label(type)} ${lines[i].material.name}${invoiceRef ? ` · Fac ${invoiceRef}` : ""}`,
      })
    )
  );
  return { batchId, movements, count: movements.length };
}
