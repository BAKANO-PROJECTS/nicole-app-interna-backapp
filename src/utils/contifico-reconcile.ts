/**
 * Reglas puras de la sincronización de movimientos de bodega con Contífico (con tests en tests/).
 *
 * Revisión de Diego (#95): que se corte la espera NO significa que Contífico rechazó el movimiento. Si ya
 * enviamos la petición y no hubo respuesta, Contífico pudo haberlo creado: eso es TIMEOUT, no ERROR, y antes de
 * reintentarlo hay que buscarlo en Contífico para no duplicar el inventario.
 */
export type ContificoSyncStatus = "PENDING" | "SYNCED" | "ERROR" | "TIMEOUT" | "SKIPPED";

/** Estado ante un fallo: si la petición ya salió hacia Contífico, el resultado es desconocido (TIMEOUT). */
export function failureStatus(sent: boolean): "ERROR" | "TIMEOUT" {
  return sent ? "TIMEOUT" : "ERROR";
}

/** Referencia única del movimiento local; va en la descripción para poder encontrarlo en Contífico. */
export const contificoRef = (movementId: unknown): string => `Ref ${String(movementId)}`;

/** Descripción para Contífico (máx. 200): si hay que recortar, se recorta el texto, nunca la referencia. */
export function descriptionWithRef(base: string, ref: string, max = 200): string {
  const tail = ` · ${ref}`;
  const room = Math.max(0, max - tail.length);
  return `${String(base || "").slice(0, room)}${tail}`;
}

/** Lista de movimientos que devuelve Contífico, en el formato que venga (arreglo o { results }). */
export function movementList(body: unknown): any[] | null {
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object" && Array.isArray((body as any).results)) return (body as any).results;
  return null;
}

/** Busca en la lista el movimiento con esa referencia en la descripción. */
export function findByRef(list: any[], ref: string): { id: string } | null {
  const hit = list.find((m) => String(m?.descripcion ?? m?.description ?? "").includes(ref));
  return hit ? { id: String(hit.id ?? hit.codigo ?? "") } : null;
}

export type LookupResult = { ok: true; found: { id: string } | null } | { ok: false };
export type ReconcileAction = "MARK_SYNCED" | "RETRY" | "MANUAL" | "WAIT";

/**
 * Qué hacer con un movimiento que quedó PENDING, TIMEOUT o ERROR:
 * - sin referencia (movimientos de antes de este cambio): no se puede comprobar → revisión a mano;
 * - Contífico no dejó buscar: esperar al próximo barrido (nunca reintentar a ciegas);
 * - ya existe en Contífico: marcarlo SYNCED con su id;
 * - no existe: recién ahí se reintenta.
 */
export function reconcileAction(hasRef: boolean, lookup: LookupResult): ReconcileAction {
  if (!hasRef) return "MANUAL";
  if (!lookup.ok) return "WAIT";
  return lookup.found ? "MARK_SYNCED" : "RETRY";
}
