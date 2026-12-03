/**
 * Aplica pasos en orden y, si uno no se puede aplicar (devuelve false) o falla, deshace los ya aplicados en orden
 * inverso. Lo usan los movimientos de stock de bodega y del gerente: o entra todo el lote, o no queda nada a medias.
 * Función pura (recibe cómo aplicar y cómo deshacer), con tests en tests/apply-with-rollback.test.ts.
 */
export async function applyWithRollback<T>(
  steps: T[],
  apply: (step: T) => Promise<boolean>,
  revert: (step: T) => Promise<unknown>
): Promise<{ ok: true } | { ok: false; failed: T }> {
  const done: T[] = [];
  try {
    for (const step of steps) {
      if (!(await apply(step))) {
        await Promise.allSettled([...done].reverse().map((s) => revert(s)));
        return { ok: false, failed: step };
      }
      done.push(step);
    }
    return { ok: true };
  } catch (e) {
    await Promise.allSettled([...done].reverse().map((s) => revert(s)));
    throw e;
  }
}
