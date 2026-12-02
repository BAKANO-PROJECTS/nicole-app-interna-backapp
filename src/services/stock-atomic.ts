import { Types } from "mongoose";
import { RawMaterialModel } from "../models/raw-material.model";

/**
 * Operaciones de stock ATÓMICAS de bodega (una sola operación de Mongo por material), compartidas por la
 * interfaz de bodega y por los movimientos del gerente (revisión de Diego, #89 y #95). Dos movimientos al
 * mismo tiempo ya no se pisan, y una salida nunca deja el stock en negativo.
 */

type Id = Types.ObjectId | string;

/**
 * Entrada: sube la cantidad y mezcla el costo promedio en la MISMA operación (update con pipeline).
 * Sin costo (`c` null), solo sube la cantidad y el promedio queda igual (como applyIncomingCost).
 */
export function incomingAtomic(id: Id, q: number, c: number | null, set: Record<string, unknown> = {}) {
  if (c === null || !Number.isFinite(c) || c < 0) {
    return RawMaterialModel.findOneAndUpdate({ _id: id }, { $inc: { quantity: q }, $set: set }, { new: true }).lean();
  }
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
          ...set,
        },
      },
      { $unset: ["_prevQty", "_prevAvg"] },
    ],
    { new: true }
  ).lean();
}

/**
 * Deshace una entrada atómica (si el lote falló a medias): baja la cantidad y saca ese precio del promedio.
 * Ojo (revisión de Diego, #95): usa el promedio que haya EN ESE MOMENTO; si entró otro ingreso entre medio, el
 * promedio queda aproximado. Es aceptable porque solo pasa cuando algo falla a medias.
 */
export function revertIncomingAtomic(id: Id, q: number, c: number | null) {
  if (c === null || !Number.isFinite(c) || c < 0) {
    return RawMaterialModel.updateOne({ _id: id }, { $inc: { quantity: -q } });
  }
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

/** Salida: solo baja si alcanza (quantity >= q) en la misma operación. Devuelve null si no alcanza. */
export function outgoingAtomic(id: Id, q: number, set: Record<string, unknown> = {}) {
  return RawMaterialModel.findOneAndUpdate(
    { _id: id, quantity: { $gte: q } },
    { $inc: { quantity: -q }, $set: set },
    { new: true }
  ).lean();
}

/** Deshace una salida atómica (devuelve la cantidad). */
export function revertOutgoingAtomic(id: Id, q: number) {
  return RawMaterialModel.updateOne({ _id: id }, { $inc: { quantity: q } });
}
