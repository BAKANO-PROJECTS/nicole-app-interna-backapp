"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.codeKey = void 0;
/**
 * Llave para comparar códigos de Contífico y nombres de empresa: sin espacios de más y en minúsculas.
 * Una sola regla para toda la app (pedido de Diego en la revisión de la lista maestra).
 */
const codeKey = (v) => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
exports.codeKey = codeKey;
