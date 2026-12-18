import type { IOrder } from "../models/order.model";
import { isDiscarded, isReservaOrder, STATUS_PENDING } from "./reserva";
import { paidCents } from "./wheel-payment";

export const RESERVA_NOTE = "RESERVA SIN PAGO: falta cobrar. Contactar al cliente para confirmar los datos del pedido y el pago.";
export const RESERVA_LABEL = "Reserva (falta el pago · contactar al cliente)";
export const PAID_LABEL = "Reserva · Ya pagado";

export function reservaCovered(order: IOrder): boolean {
  const total = Math.round(Number(order.totalValue) * 100);
  const paid = paidCents(order);
  return isReservaOrder(order) && total > 0 && Number.isFinite(paid) && paid >= total;
}

// El código de origen sigue siendo Reserva para que el seguimiento conserve los contactos.
// Solo se reemplazan los avisos generados por la tienda, nunca la nota del cliente.
export function confirmPaidReserva(order: IOrder, user: string, at = new Date()): boolean {
  const web = order.webOrder;
  if (!web || !isReservaOrder(order) || isDiscarded(order) || order.voidedAt ||
      order.productionStage === "VOID" || order.dispatchStatus === "RETURNED" ||
      /^(VOID|CANCEL|ANUL|RETURN|DEVUEL)/i.test(order.status || "") || !reservaCovered(order)) return false;

  const previousStatus = order.status;
  const previousPayment = web.paymentStatus;
  const managed = previousStatus === STATUS_PENDING;
  const oldComments = order.comments;
  const oldMethod = order.paymentMethod;
  const paymentLine = "Pago: " + RESERVA_LABEL;
  const comments = oldComments?.split("\n").map((line, index) => {
    if (index === 0 && line === RESERVA_NOTE) return PAID_LABEL;
    if (line === paymentLine || line.startsWith(paymentLine + " · Ref. ")) {
      return "Pago: " + PAID_LABEL + line.slice(paymentLine.length);
    }
    return line;
  }).join("\n");
  if (oldComments !== comments) order.comments = comments;
  if (oldMethod === RESERVA_LABEL || oldMethod === "Reserva") order.paymentMethod = PAID_LABEL;
  if (!managed && previousPayment === "PAID" && comments === oldComments && oldMethod === order.paymentMethod) return false;

  web.paymentStatus = "PAID";
  if (managed) {
    order.status = "GESTIONADO";
    web.managedAt ??= at;
    web.managedBy ||= user;
  }
  order.auditLog.push({
    at, user, action: "Reserva pagada",
    details: `Cobro completo. Pago ${previousPayment || "sin estado"} → PAID. Gestión ${previousStatus || "sin estado"} → ${order.status || "sin estado"}.`,
  });
  return true;
}
