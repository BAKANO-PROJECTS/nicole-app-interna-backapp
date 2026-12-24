import { isDeliveryLine, isPrecioIvaIncluido, lineDiscountPercent } from "../config/precio-final.config";
import CustomError from "../errors/customError.error";

interface Sale {
  deliveryType: string;
  deliveryValue: number;
  totalValue: number;
  contificoSource?: string;
  isGlobalCourtesy?: boolean;
  globalDiscountPercentage?: number;
  products: { name?: string; contifico_id?: string; price: number; quantity: number; isCourtesy?: boolean }[];
}

export function saleTotal(order: Sale): number {
  if (order.isGlobalCourtesy) return 0;
  let subtotal = 0;
  let iva = 0;
  for (const item of order.products) {
    const amount = Number(item.price) * Number(item.quantity) * ((100 - lineDiscountPercent(item, order)) / 100);
    subtotal += amount;
    if (!isPrecioIvaIncluido(item)) iva += amount * 0.15;
  }
  return Number((subtotal + iva).toFixed(2));
}

export function requireDeliveryCharge(order: Sale) {
  if (order.deliveryType !== "delivery") return;
  const lines = order.products.filter(isDeliveryLine);
  const fee = Math.round(Number(order.deliveryValue) * 100);
  const total = Math.round(Number(order.totalValue) * 100);
  const line = lines[0];
  if (!line || lines.length !== 1 || Number(line.quantity) !== 1 || line.isCourtesy || order.isGlobalCourtesy ||
      !Number.isSafeInteger(fee) || fee < 1 || Math.round(Number(line.price) * 100) !== fee ||
      !Number.isSafeInteger(total) || total < fee) {
    throw new CustomError("El delivery requiere un valor de envío mayor a $0 incluido en el total y sin cortesía.", 400);
  }
  if (order.contificoSource !== "sucree") return;
  if (order.products.some(item => Number(item.price) < 0 || Number(item.quantity) <= 0) ||
      total !== Math.round(saleTotal(order) * 100)) {
    throw new CustomError("El total debe incluir los productos con sus descuentos y el envío completo.", 400);
  }
}
