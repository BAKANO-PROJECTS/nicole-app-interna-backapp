"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.applyWithRollback = applyWithRollback;
/**
 * Aplica pasos en orden y, si uno no se puede aplicar (devuelve false) o falla, deshace los ya aplicados en orden
 * inverso. Lo usan los movimientos de stock de bodega y del gerente: o entra todo el lote, o no queda nada a medias.
 * Función pura (recibe cómo aplicar y cómo deshacer), con tests en tests/apply-with-rollback.test.ts.
 */
async function applyWithRollback(steps, apply, revert) {
    const done = [];
    try {
        for (const step of steps) {
            if (!(await apply(step))) {
                await Promise.allSettled([...done].reverse().map((s) => revert(s)));
                return { ok: false, failed: step };
            }
            done.push(step);
        }
        return { ok: true };
    }
    catch (e) {
        await Promise.allSettled([...done].reverse().map((s) => revert(s)));
        throw e;
    }
}
