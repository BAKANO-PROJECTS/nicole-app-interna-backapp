/**
 * Sincronización de movimientos de bodega hacia Contífico.
 *
 * Cada ingreso (IN) / egreso (OUT/LOSS) hecho en la app se refleja en Contífico
 * como movimiento-inventario (ING/EGR) — solo para materiales vinculados
 * (contificoId). El resultado se guarda en el movimiento local
 * (contificoMovementId / contificoSyncStatus) para trazabilidad.
 */
import { WarehouseMovementModel } from "../models/warehouse-movement.model";
import {
  ContificoSyncStatus,
  LookupResult,
  contificoRef,
  descriptionWithRef,
  failureStatus,
  findByRef,
  movementList,
  reconcileAction,
} from "../utils/contifico-reconcile";

const BASE = "https://api.contifico.com/sistema/api/v1";

const KEYS: Record<"nicole" | "sucree", string | undefined> = {
  nicole: process.env.CONTIFICO_API_KEY,
  sucree: process.env.CONTIFICO_SUCREE_API_KEY,
};

// Cache de bodegas por cuenta (1h)
const bodegaCache: Record<string, { at: number; list: any[] }> = {};

function normalize(s: string) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim();
}

async function getBodegas(source: "nicole" | "sucree"): Promise<any[]> {
  const key = KEYS[source];
  if (!key) return [];
  const cached = bodegaCache[source];
  if (cached && Date.now() - cached.at < 60 * 60 * 1000) return cached.list;

  try {
    const res = await fetch(`${BASE}/bodega/`, { headers: { Authorization: key }, signal: AbortSignal.timeout(8_000) });
    const list = res.ok ? await res.json() : [];
    bodegaCache[source] = { at: Date.now(), list: Array.isArray(list) ? list : [] };
    return bodegaCache[source].list;
  } catch {
    return cached?.list || [];
  }
}

/** Resuelve la bodega Contífico: match por nombre → "principal" → primera. */
async function resolveBodegaId(source: "nicole" | "sucree", bodegaName?: string): Promise<string | null> {
  const bodegas = await getBodegas(source);
  if (!bodegas.length) return null;

  if (bodegaName) {
    const target = normalize(bodegaName);
    const exact = bodegas.find((b: any) => normalize(b.nombre) === target);
    if (exact) return exact.id;
    const partial = bodegas.find(
      (b: any) => normalize(b.nombre).includes(target) || target.includes(normalize(b.nombre))
    );
    if (partial) return partial.id;
  }

  const principal = bodegas.find((b: any) => /principal/i.test(b.nombre));
  return (principal || bodegas[0]).id;
}

function fechaEcuador(): string {
  const now = new Date(Date.now() - 5 * 60 * 60 * 1000);
  return `${String(now.getUTCDate()).padStart(2, "0")}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${now.getUTCFullYear()}`;
}

export interface SyncParams {
  movementId: any; // _id del WarehouseMovement local
  material: { contificoId?: string; contificoSource?: string; name?: string };
  type: "IN" | "OUT" | "LOSS";
  quantity: number;
  bodegaName?: string;
  description?: string;
}

/**
 * Empuja un movimiento a Contífico y etiqueta el movimiento local con el resultado.
 * NUNCA lanza: el resultado queda en contificoSyncStatus/Error.
 * - Antes de enviar queda PENDING con su referencia (si Vercel congela la función a medias, el barrido lo ve).
 * - Si Contífico responde con error: ERROR (no se creó).
 * - Si la petición ya salió y no hubo respuesta (corte de espera, red): TIMEOUT, porque pudo haberse creado.
 */
export async function syncMovementToContifico(params: SyncParams): Promise<void> {
  const { movementId, material, type, quantity } = params;

  const tag = async (status: ContificoSyncStatus, extra: Record<string, any> = {}) => {
    try {
      await WarehouseMovementModel.updateOne(
        { _id: movementId },
        { $set: { contificoSyncStatus: status, ...extra } }
      );
    } catch { /* trazabilidad best-effort */ }
  };

  let sent = false;
  try {
    if (!material?.contificoId) {
      await tag("SKIPPED");
      return;
    }
    const source = material.contificoSource === "sucree" ? "sucree" : "nicole";
    const key = KEYS[source];
    if (!key) {
      await tag("SKIPPED");
      return;
    }

    const bodegaId = await resolveBodegaId(source, params.bodegaName);
    if (!bodegaId) {
      await tag("ERROR", { contificoSyncError: "Sin bodegas en Contífico" });
      return;
    }

    const ref = contificoRef(movementId);
    const descripcion = descriptionWithRef(params.description || `App Nicole — ${type} ${material.name || ""}`, ref);
    const payload = {
      tipo: type === "IN" ? "ING" : "EGR",
      fecha: fechaEcuador(),
      bodega_id: bodegaId,
      descripcion,
      detalles: [
        {
          producto_id: material.contificoId,
          cantidad: String(quantity),
          precio: "0.0",
        },
      ],
    };

    await WarehouseMovementModel.updateOne(
      { _id: movementId },
      {
        $set: {
          contificoSyncStatus: "PENDING",
          contificoRef: ref,
          contificoDescription: descripcion,
          contificoBodega: params.bodegaName || null,
          contificoSyncAt: new Date(),
        },
        $inc: { contificoAttempts: 1 },
      }
    ).catch(() => undefined);

    sent = true;
    const res = await fetch(`${BASE}/movimiento-inventario/`, {
      method: "POST",
      headers: { Authorization: key, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12_000), // Contífico colgado → TIMEOUT en el movimiento, no cuelga la pantalla
    });

    if (res.status === 201 || res.status === 200) {
      const data: any = await res.json();
      await tag("SYNCED", { contificoMovementId: data.id, contificoSyncError: null });
      console.log(`🔄 Contífico sync OK: ${payload.tipo} ${data.codigo || data.id} (${material.name})`);
    } else {
      const errBody = await res.text();
      await tag("ERROR", { contificoSyncError: `HTTP ${res.status}: ${errBody.slice(0, 200)}` });
      console.error(`❌ Contífico sync falló (${res.status}) para ${material.name}:`, errBody.slice(0, 200));
    }
  } catch (err: any) {
    const status = failureStatus(sent);
    await tag(status, { contificoSyncError: err.message?.slice(0, 200) });
    console.error(`❌ Contífico sync ${status}:`, err.message);
  }
}

/** Busca en Contífico los movimientos de un día y ve si alguno trae esa referencia. Nunca lanza. */
async function lookupByRef(source: "nicole" | "sucree", day: Date, ref: string): Promise<LookupResult> {
  const key = KEYS[source];
  if (!key) return { ok: false };
  try {
    const ec = new Date(day.getTime() - 5 * 60 * 60 * 1000);
    const from = new Date(ec.getTime() - 86_400_000);
    const to = new Date(ec.getTime() + 86_400_000);
    const dmy = (d: Date) => `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
    const url = `${BASE}/movimiento-inventario/?fecha_inicial=${encodeURIComponent(dmy(from))}&fecha_final=${encodeURIComponent(dmy(to))}`;
    const res = await fetch(url, { headers: { Authorization: key }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return { ok: false };
    const list = movementList(await res.json());
    if (!list) return { ok: false };
    return { ok: true, found: findByRef(list, ref) };
  } catch {
    return { ok: false };
  }
}

/**
 * Barrido (cron o botón del gerente): movimientos de bodega que quedaron PENDING (hace más de 10 min), TIMEOUT
 * o ERROR. Antes de reintentar, busca en Contífico si ya existe (por la referencia de la descripción):
 * si existe lo marca SYNCED; si no existe, reintenta; si Contífico no deja buscar, espera al próximo barrido.
 * Los de antes de este cambio (sin referencia) no se reintentan: quedan para revisión a mano.
 * Se corta a los ~40 s para no acercarse al límite de 60 s de Vercel.
 */
export async function reconcileContificoMovements(opts: { limit?: number; maxAgeDays?: number; budgetMs?: number } = {}) {
  const limit = opts.limit ?? 25;
  const since = new Date(Date.now() - (opts.maxAgeDays ?? 14) * 86_400_000);
  const stale = new Date(Date.now() - 10 * 60 * 1000);
  const deadline = Date.now() + (opts.budgetMs ?? 40_000);
  const pendingStates = {
    $or: [
      { contificoSyncStatus: { $in: ["TIMEOUT", "ERROR"] } },
      { contificoSyncStatus: "PENDING", contificoSyncAt: { $lt: stale } },
    ],
  };
  // Solo los que tienen referencia (desde este cambio) y menos de 5 intentos: un rechazo fijo de Contífico no se
  // reintenta para siempre. Los demás se cuentan para revisión a mano.
  const MAX_ATTEMPTS = 5;
  const aMano = await WarehouseMovementModel.countDocuments({
    createdAt: { $gte: since },
    ...pendingStates,
    $nor: [{ contificoRef: { $exists: true, $nin: [null, ""] }, contificoAttempts: { $lt: MAX_ATTEMPTS } }],
  });
  const candidates = (await WarehouseMovementModel.find({
    createdAt: { $gte: since },
    ...pendingStates,
    contificoRef: { $exists: true, $nin: [null, ""] },
    contificoAttempts: { $lt: MAX_ATTEMPTS },
  })
    .sort({ createdAt: 1 })
    .limit(limit)
    .populate("rawMaterial", "name contificoId contificoSource")
    .lean()) as any[];

  const summary = { revisados: 0, yaEstaban: 0, reintentados: 0, esperar: 0, aMano };
  for (const mv of candidates) {
    if (Date.now() > deadline) break;
    summary.revisados++;
    const material = mv.rawMaterial || {};
    const source = material.contificoSource === "sucree" ? "sucree" : "nicole";
    const lookup = mv.contificoRef ? await lookupByRef(source, new Date(mv.contificoSyncAt || mv.createdAt), mv.contificoRef) : ({ ok: false } as LookupResult);
    const action = reconcileAction(!!mv.contificoRef, lookup);
    if (action === "MARK_SYNCED" && lookup.ok && lookup.found) {
      await WarehouseMovementModel.updateOne(
        { _id: mv._id },
        { $set: { contificoSyncStatus: "SYNCED", contificoMovementId: lookup.found.id, contificoSyncError: null } }
      );
      summary.yaEstaban++;
    } else if (action === "RETRY") {
      await syncMovementToContifico({
        movementId: mv._id,
        material,
        type: mv.type,
        quantity: mv.quantity,
        bodegaName: mv.contificoBodega || undefined,
        description: mv.contificoDescription ? mv.contificoDescription.replace(` · ${mv.contificoRef}`, "") : undefined,
      });
      summary.reintentados++;
    } else if (action === "WAIT") {
      summary.esperar++;
    }
  }
  return summary;
}
