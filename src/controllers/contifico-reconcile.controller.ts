import type { Request, Response } from "express";
import { HttpStatusCode } from "axios";
import { reconcileContificoMovements } from "../services/contifico-sync.service";

/** Roles que pueden lanzar el barrido a mano (gerente de bodega y administración). */
const MANUAL_ROLES = ["SUPPLY_CHAIN_MANAGER", "ADMIN", "SUPERADMIN"];

async function run(res: Response, who: string) {
  const start = Date.now();
  try {
    const summary = await reconcileContificoMovements();
    console.log("[contifico-reconcile]", who, { ...summary, ms: Date.now() - start });
    res.status(HttpStatusCode.Ok).send({ data: summary, ms: Date.now() - start });
  } catch (error: any) {
    console.error("[contifico-reconcile] falló:", error?.message || error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "No se pudo revisar la sincronización con Contífico." });
  }
}

/** POST /api/warehouse/contifico/reconcile/cron — Bearer CRON_SECRET (workflow contifico-reconcile.yml). */
export async function reconcileContificoCron(req: Request, res: Response): Promise<void> {
  const secret = process.env.CRON_SECRET;
  if (!secret || String(req.headers["authorization"] || "") !== `Bearer ${secret}`) {
    res.status(HttpStatusCode.Unauthorized).send({ message: "Unauthorized." });
    return;
  }
  await run(res, "cron");
}

/** POST /api/warehouse/contifico/reconcile — JWT del gerente de bodega o administración (botón). */
export async function reconcileContificoManual(req: Request, res: Response): Promise<void> {
  const role = String((req as any).user?.role || "").toUpperCase();
  if (!MANUAL_ROLES.includes(role)) {
    res.status(HttpStatusCode.Forbidden).send({ message: "Solo el gerente de bodega puede lanzar esta revisión." });
    return;
  }
  await run(res, String((req as any).user?.email || role));
}
