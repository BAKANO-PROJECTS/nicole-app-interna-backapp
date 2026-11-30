/**
 * Costo promedio de bodega (pedido de Operaciones, 30/11/2026): cada ingreso mezcla su
 * precio con lo que ya había, según las cantidades. Es el costo con el que se valorizan
 * los envíos de Bodega a La Finestra y a Sucrenda.
 *
 * Llamar ANTES de sumar la cantidad que entra a `material.quantity`.
 * Unidades del back (g / ml / u) y USD sin IVA por esa unidad.
 */
export function applyIncomingCost(
  material: { quantity: number; cost?: number; averageCost?: number },
  qtyIn: number,
  unitCostIn: number | undefined | null
): void {
  const q = Number(qtyIn);
  const c = Number(unitCostIn);
  if (!(q > 0) || unitCostIn === undefined || unitCostIn === null || !Number.isFinite(c) || c < 0) return;
  const prevQty = Math.max(0, Number(material.quantity) || 0);
  const prevAvg = Number.isFinite(material.averageCost as number)
    ? (material.averageCost as number)
    : Number.isFinite(material.cost as number) && (material.cost as number) > 0
      ? (material.cost as number)
      : c;
  material.averageCost = prevQty > 0 ? (prevQty * prevAvg + q * c) / (prevQty + q) : c;
}

/** Costo con el que sale de bodega: el promedio; si aún no hay, el del catálogo. */
export function outgoingCost(material: { cost?: number; averageCost?: number }): number {
  if (Number.isFinite(material.averageCost as number)) return material.averageCost as number;
  return Number(material.cost) || 0;
}
