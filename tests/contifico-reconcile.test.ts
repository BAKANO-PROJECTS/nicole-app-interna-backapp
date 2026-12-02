import { test } from "node:test";
import assert from "node:assert/strict";
import {
  contificoRef,
  descriptionWithRef,
  failureStatus,
  findByRef,
  movementList,
  reconcileAction,
} from "../src/utils/contifico-reconcile";

test("un corte de espera después de enviar es TIMEOUT (pudo crearse), no ERROR", () => {
  assert.equal(failureStatus(true), "TIMEOUT");
  assert.equal(failureStatus(false), "ERROR");
});

test("la referencia siempre entra completa en la descripción de 200 caracteres", () => {
  const ref = contificoRef("6a1f00aa11bb22cc33dd44ee");
  const largo = descriptionWithRef("App Nicole — Ingreso ".repeat(20), ref);
  assert.ok(largo.length <= 200);
  assert.ok(largo.endsWith(`· ${ref}`));
  assert.equal(descriptionWithRef("Ingreso harina · Ficha 12", ref), `Ingreso harina · Ficha 12 · ${ref}`);
});

test("lee la lista de movimientos de Contífico en los dos formatos y busca por referencia", () => {
  const lista = [{ id: "A1", descripcion: "Ingreso azúcar · Ref 111" }, { id: "B2", descripcion: "Egreso · Ref 222" }];
  assert.deepEqual(movementList(lista), lista);
  assert.deepEqual(movementList({ results: lista }), lista);
  assert.equal(movementList({ error: "x" }), null);
  assert.deepEqual(findByRef(lista, "Ref 222"), { id: "B2" });
  assert.equal(findByRef(lista, "Ref 333"), null);
});

test("barrido: solo reintenta cuando Contífico confirma que no existe", () => {
  assert.equal(reconcileAction(true, { ok: true, found: { id: "X" } }), "MARK_SYNCED");
  assert.equal(reconcileAction(true, { ok: true, found: null }), "RETRY");
  // Contífico no dejó buscar: nunca se reintenta a ciegas.
  assert.equal(reconcileAction(true, { ok: false }), "WAIT");
  // Movimiento viejo sin referencia: no se puede comprobar → a mano.
  assert.equal(reconcileAction(false, { ok: true, found: null }), "MANUAL");
});
