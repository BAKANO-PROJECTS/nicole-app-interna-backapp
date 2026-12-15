type Sale = {
  totalValue?: number;
  contificoSource?: string;
  isGlobalCourtesy?: boolean;
  webOrder?: { externalId?: string };
  clientLink?: { customerEmail?: string };
  productionStage?: string;
  voidedAt?: Date | null;
  payments?: { monto?: number; status?: string; forma_cobro?: string }[];
  wheelEmail?: string;
  wheelPaidAt?: Date;
  wheelQueued?: boolean;
};
export function buyerMail(raw: unknown) {
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return email.length <= 254 &&
    /^[^\s,;<>@]+@[^\s,;<>@]+\.[^\s,;<>@]+$/.test(email) &&
    !["noname@noname.com", "consumidorfinal@nicole.com.ec"].includes(email)
    ? email
    : "";
}
export function wheelContact(order: Sale) {
  return (
    buyerMail(order.clientLink?.customerEmail) || buyerMail(order.wheelEmail)
  );
}
export function paidCents(order: Sale) {
  return (order.payments || []).reduce(
    (sum, p) =>
      p.status === "PAID" && p.forma_cobro !== "CR"
        ? sum + Math.round(Number(p.monto) * 100)
        : sum,
    0,
  );
}
export function settled(order: Sale) {
  const total = Math.round(Number(order.totalValue) * 100);
  return (
    !order.webOrder?.externalId &&
    order.contificoSource !== "sucree" &&
    !order.isGlobalCourtesy &&
    !order.voidedAt &&
    order.productionStage !== "VOID" &&
    total > 0 &&
    paidCents(order) >= total
  );
}
// Se llama al registrar cobros. Nunca al consultar el histórico ni al guardar una edición sin pago.
export function registerWheel(order: Sale, email?: unknown) {
  if (order.webOrder?.externalId || order.contificoSource === "sucree") return;
  if (!wheelContact(order) && buyerMail(email))
    order.wheelEmail = buyerMail(email);
  if (!order.wheelPaidAt && settled(order)) order.wheelPaidAt = new Date();
  if (
    order.wheelPaidAt &&
    wheelContact(order) &&
    order.wheelQueued === undefined &&
    settled(order)
  )
    order.wheelQueued = true;
}
