/**
 * Llave para comparar códigos de Contífico y nombres de empresa: sin espacios de más y en minúsculas.
 * Una sola regla para toda la app (pedido de Diego en la revisión de la lista maestra).
 */
export const codeKey = (v: unknown): string => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
