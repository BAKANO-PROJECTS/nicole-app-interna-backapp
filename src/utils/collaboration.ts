/** Reglas puras del panel de colaboración (tests en tests/collaboration.test.ts). */

/** Canal visible para la colaboradora: los asesores venden por WhatsApp ("Web" y "Venta con link" en la app). */
export function channelLabel(salesChannel?: string): string {
  if (salesChannel === "Tienda Online") return "Web";
  if (salesChannel === "Web" || salesChannel === "Venta con link") return "WhatsApp";
  return salesChannel || "Otro";
}

/** Lote vigente: cuando se vende el último del lote abierto, queda agotado hasta que Nicole abre el siguiente. */
export function lotStatus(sold: number, lotSize: number, lotsOpen: number) {
  const soldInLot = Math.min(lotSize, Math.max(0, sold - lotSize * (lotsOpen - 1)));
  return { number: lotsOpen, size: lotSize, sold: soldInLot, left: lotSize - soldInLot, soldOut: soldInLot >= lotSize };
}
