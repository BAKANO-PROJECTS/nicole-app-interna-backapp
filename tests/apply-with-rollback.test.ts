import { test } from "node:test";
import assert from "node:assert/strict";
import { applyWithRollback } from "../src/utils/apply-with-rollback";

/**
 * Stock de ejemplo con la misma regla que outgoingAtomic: la salida solo baja si alcanza, en un solo paso
 * (en JavaScript, comprobar y restar dentro de la misma función síncrona no se interrumpe).
 */
function stock(initial: Record<string, number>) {
  const qty = { ...initial };
  return {
    qty,
    out: async (s: { id: string; q: number }) => {
      if ((qty[s.id] ?? 0) < s.q) return false;
      qty[s.id] -= s.q;
      return true;
    },
    back: async (s: { id: string; q: number }) => {
      qty[s.id] += s.q;
    },
  };
}

test("lote completo: aplica todas las líneas", async () => {
  const st = stock({ harina: 10, azucar: 5 });
  const r = await applyWithRollback([{ id: "harina", q: 4 }, { id: "azucar", q: 5 }], st.out, st.back);
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(st.qty, { harina: 6, azucar: 0 });
});

test("si una línea no alcanza, devuelve las ya aplicadas y dice cuál falló", async () => {
  const st = stock({ harina: 10, azucar: 2 });
  const r = await applyWithRollback([{ id: "harina", q: 4 }, { id: "azucar", q: 5 }], st.out, st.back);
  assert.equal(r.ok, false);
  assert.deepEqual(!r.ok && r.failed, { id: "azucar", q: 5 });
  assert.deepEqual(st.qty, { harina: 10, azucar: 2 });
});

test("si algo lanza error a medias, deshace lo aplicado y deja pasar el error", async () => {
  const st = stock({ harina: 10, azucar: 5 });
  const boom = async (s: { id: string; q: number }) => {
    if (s.id === "azucar") throw new Error("Mongo caído");
    return st.out(s);
  };
  await assert.rejects(applyWithRollback([{ id: "harina", q: 4 }, { id: "azucar", q: 1 }], boom, st.back), /Mongo caído/);
  assert.deepEqual(st.qty, { harina: 10, azucar: 5 });
});

test("4 envíos de 1000 al mismo tiempo con 2500 de stock: salen 2, fallan 2 y nunca queda negativo", async () => {
  const st = stock({ harina: 2500 });
  const results = await Promise.all(
    [1, 2, 3, 4].map(() => applyWithRollback([{ id: "harina", q: 1000 }], st.out, st.back))
  );
  assert.equal(results.filter((r) => r.ok).length, 2);
  assert.equal(results.filter((r) => !r.ok).length, 2);
  assert.equal(st.qty.harina, 500);
});

test("la misma materia prima dos veces en un lote cuenta las dos salidas", async () => {
  const st = stock({ harina: 5 });
  const r = await applyWithRollback([{ id: "harina", q: 3 }, { id: "harina", q: 3 }], st.out, st.back);
  assert.equal(r.ok, false);
  assert.equal(st.qty.harina, 5);
});
