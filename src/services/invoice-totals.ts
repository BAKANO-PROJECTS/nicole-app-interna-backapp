import { isPrecioIvaIncluido, lineDiscountPercent } from "../config/precio-final.config";
import CustomError from "../errors/customError.error";

// El margen valida la suma original, nunca un faltante en el pago del cliente.
export const ROUNDING_LIMIT_CENTS = 5;
const cents = (n: number) => Math.round(Number(n.toFixed(8)) * 100 + 1e-8);
const tax = (base: number) => Math.floor((base * 15 + 50) / 100);
const gross = (base: number) => base + tax(base);
const invalid = (message: string): never => { throw new CustomError(message, 422); };

interface Item {
  name: string;
  quantity: number;
  price: number;
  contifico_id?: string;
  isCourtesy?: boolean;
}

interface Sale {
  products: Item[];
  totalValue: number;
  globalDiscountPercentage?: number;
  isGlobalCourtesy?: boolean;
}

export function invoiceTotals(order: Sale) {
  if (!order.products?.length) invalid("Falta el detalle de la factura.");
  const rows = order.products.map(p => {
    const quantity = Number(p.quantity);
    const price = Number(p.price);
    const discount = lineDiscountPercent(p, order);
    if (!Number.isFinite(price) || price < 0 || !Number.isFinite(quantity) || quantity <= 0)
      invalid("Revisa el precio y la cantidad de los productos.");
    const unit = Number((isPrecioIvaIncluido(p) ? price / 1.15 : price).toFixed(6));
    const factor = quantity * (100 - discount) / 100;
    const raw = unit * factor;
    const base = cents(raw);
    return { p, quantity, discount, factor, unit, base, residual: raw * 100 - base };
  });
  const original = rows.reduce((sum, row) => sum + row.base, 0);
  const target = cents(Number(order.totalValue));
  if (!Number.isSafeInteger(target) || target < 0 || !Number.isSafeInteger(original) ||
      Math.abs(gross(original) - target) > ROUNDING_LIMIT_CENTS ||
      (original === 0) !== (target === 0)) {
    invalid("La suma del detalle no coincide con el total. Revisa el pedido antes de facturar (margen $0,05).");
  }

  // La base y el IVA se expresan en centavos. Al subir la base en uno, el
  // total puede subir dos. En ese salto solo se admite el centavo inferior.
  let base = Math.floor(target * 100 / 115);
  if (gross(base + 1) <= target) base++;
  const difference = target - gross(base);
  if (difference < 0 || difference > 1) invalid("No se pudo conciliar el IVA de la factura.");

  // Asignar centavos primero a las líneas con mayor residuo a favor del ajuste.
  // Se conserva el orden, la cantidad, el descuento y los precios del pedido.
  const direction = Math.sign(base - original);
  let remaining = Math.abs(base - original);
  const candidates = rows.filter(r => r.factor > 0 && r.base > 0)
    .sort((a, b) => direction * (b.residual - a.residual));
  for (const row of candidates) {
    if (!remaining) break;
    const next = row.base + direction;
    if (next <= 0) continue;
    const price = Number((next / 100 / row.factor).toFixed(6));
    if (cents(price * row.factor) !== next) continue;
    row.unit = price;
    row.base = next;
    remaining--;
  }
  if (remaining) invalid("No se pudo distribuir el redondeo sin cambiar más de un centavo por línea.");

  return {
    detalles: rows.map(({ p, quantity, discount, unit, base }) => ({
      producto_id: p.contifico_id || "9pgenB6GQcVWoeNQ",
      cantidad: quantity, precio: unit, descripcion: p.name, porcentaje_iva: 15,
      base_cero: 0, base_gravable: base / 100, base_no_gravable: 0, porcentaje_descuento: discount,
    })),
    subtotal_0: 0,
    subtotal_12: base / 100, // Nombre histórico de la base gravable en Contífico.
    subtotal_15: 0,
    iva: tax(base) / 100,
    total: gross(base) / 100,
  };
}

/** El monto original permanece en payments. Aplicar el centavo solo al último abono. */
export function collectionAmounts(order: { totalValue: number; payments: { monto: number }[] }, total: number) {
  const amounts = order.payments.map(p => cents(Number(p.monto)));
  const expected = cents(Number(order.totalValue));
  const diff = expected - cents(Number(total));
  if (!amounts.length || amounts.some(n => !Number.isSafeInteger(n) || n <= 0) ||
      amounts.reduce((s, n) => s + n, 0) !== expected || ![0, 1].includes(diff))
    invalid("El total devuelto por Contífico requiere conciliación.");
  const index = amounts.findLastIndex(n => n > diff);
  if (index === -1) invalid("No se pudo aplicar el redondeo al cobro.");
  amounts[index] -= diff;
  return amounts.map(n => n / 100);
}
