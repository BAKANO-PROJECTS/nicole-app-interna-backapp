"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const apply_with_rollback_1 = require("../src/utils/apply-with-rollback");
/**
 * Stock de ejemplo con la misma regla que outgoingAtomic: la salida solo baja si alcanza, en un solo paso
 * (en JavaScript, comprobar y restar dentro de la misma función síncrona no se interrumpe).
 */
function stock(initial) {
    const qty = { ...initial };
    return {
        qty,
        out: async (s) => {
            if ((qty[s.id] ?? 0) < s.q)
                return false;
            qty[s.id] -= s.q;
            return true;
        },
        back: async (s) => {
            qty[s.id] += s.q;
        },
    };
}
(0, node_test_1.test)("lote completo: aplica todas las líneas", async () => {
    const st = stock({ harina: 10, azucar: 5 });
    const r = await (0, apply_with_rollback_1.applyWithRollback)([{ id: "harina", q: 4 }, { id: "azucar", q: 5 }], st.out, st.back);
    strict_1.default.deepEqual(r, { ok: true });
    strict_1.default.deepEqual(st.qty, { harina: 6, azucar: 0 });
});
(0, node_test_1.test)("si una línea no alcanza, devuelve las ya aplicadas y dice cuál falló", async () => {
    const st = stock({ harina: 10, azucar: 2 });
    const r = await (0, apply_with_rollback_1.applyWithRollback)([{ id: "harina", q: 4 }, { id: "azucar", q: 5 }], st.out, st.back);
    strict_1.default.equal(r.ok, false);
    strict_1.default.deepEqual(!r.ok && r.failed, { id: "azucar", q: 5 });
    strict_1.default.deepEqual(st.qty, { harina: 10, azucar: 2 });
});
(0, node_test_1.test)("si algo lanza error a medias, deshace lo aplicado y deja pasar el error", async () => {
    const st = stock({ harina: 10, azucar: 5 });
    const boom = async (s) => {
        if (s.id === "azucar")
            throw new Error("Mongo caído");
        return st.out(s);
    };
    await strict_1.default.rejects((0, apply_with_rollback_1.applyWithRollback)([{ id: "harina", q: 4 }, { id: "azucar", q: 1 }], boom, st.back), /Mongo caído/);
    strict_1.default.deepEqual(st.qty, { harina: 10, azucar: 5 });
});
(0, node_test_1.test)("4 envíos de 1000 al mismo tiempo con 2500 de stock: salen 2, fallan 2 y nunca queda negativo", async () => {
    const st = stock({ harina: 2500 });
    const results = await Promise.all([1, 2, 3, 4].map(() => (0, apply_with_rollback_1.applyWithRollback)([{ id: "harina", q: 1000 }], st.out, st.back)));
    strict_1.default.equal(results.filter((r) => r.ok).length, 2);
    strict_1.default.equal(results.filter((r) => !r.ok).length, 2);
    strict_1.default.equal(st.qty.harina, 500);
});
(0, node_test_1.test)("la misma materia prima dos veces en un lote cuenta las dos salidas", async () => {
    const st = stock({ harina: 5 });
    const r = await (0, apply_with_rollback_1.applyWithRollback)([{ id: "harina", q: 3 }, { id: "harina", q: 3 }], st.out, st.back);
    strict_1.default.equal(r.ok, false);
    strict_1.default.equal(st.qty.harina, 5);
});
