import type { Request, Response } from "express";
import { HttpStatusCode } from "axios";
import { POSService } from "../services/pos.service";
import { POSRestockService } from "../services/pos-restock.service";
import { OperationsReportService } from "../services/operations-report.service";
import { PosAnomalyNoteService } from "../services/pos-anomaly-note.service";
import { getECDateRange, getEcuadorNow, getOperationalDateStr } from "../utils/date.utils";

const posService = new POSService();
const posRestockService = new POSRestockService();
const operationsReportService = new OperationsReportService();
const posAnomalyNoteService = new PosAnomalyNoteService();

/**
 * GET /api/pos/dispatches
 * Query Params: branch (required) - e.g. "San Marino"
 */
export async function getIncomingDispatches(req: Request, res: Response) {
  try {
    const { branch, search, filterMode, date, receptionStatus } = req.query;

    const filters: any = {
      search: search as string,
      receptionStatus: receptionStatus as string | string[]
    };

    // --- Date Calculation Logic ---
    let { startDate, endDate } = getECDateRange(getEcuadorNow().toISOString().split('T')[0], false);

    if (date) {
      const range = getECDateRange(String(date), false);
      startDate = range.startDate;
      endDate = range.endDate;
    } else if (filterMode === 'yesterday') {
      const yesterday = getEcuadorNow();
      yesterday.setDate(yesterday.getDate() - 1);
      const range = getECDateRange(yesterday.toISOString().split('T')[0], false);
      startDate = range.startDate;
      endDate = range.endDate;
    } else if (filterMode === 'tomorrow') {
      const tomorrow = getEcuadorNow();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const range = getECDateRange(tomorrow.toISOString().split('T')[0], false);
      startDate = range.startDate;
      endDate = range.endDate;
    } else if (filterMode === 'all') {
      startDate = new Date(0);
      endDate = new Date(2100, 0, 1);
    }

    filters.startDate = startDate.toISOString();
    filters.endDate = endDate.toISOString();

    const dispatches = await posService.getIncomingDispatches(branch as string, filters);

    res.status(HttpStatusCode.Ok).send({
      message: "Incoming dispatches retrieved successfully.",
      count: dispatches.length,
      data: dispatches
    });
  } catch (error: any) {
    console.error("Error retrieving incoming dispatches:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "Failed to retrieve dispatches.", error: error.message });
  }
}

/**
 * POST /api/pos/dispatches/:orderId/:dispatchId/confirm
 * Body: { receivedBy, receptionNotes, items: [{ productId, quantityReceived, itemStatus }] }
 */
export async function confirmReception(req: Request, res: Response) {
  try {
    const { orderId, dispatchId } = req.params as Record<string, string>;
    const { receivedBy, receptionNotes, items } = req.body;

    if (!items || !Array.isArray(items)) {
      res.status(HttpStatusCode.BadRequest).send({ message: "Items array is required for reception confirmation." });
      return;
    }

    const result = await posService.registerReception(orderId, dispatchId, {
      receivedBy: receivedBy || "POS Manager",
      receptionNotes,
      items
    });

    res.status(HttpStatusCode.Ok).send({
      message: "Reception confirmed successfully.",
      data: result
    });
  } catch (error: any) {
    console.error("Error confirming reception:", error);
    if (error.status === 400) return res.status(HttpStatusCode.BadRequest).send({ message: error.message, error: error.message });
    res.status(HttpStatusCode.InternalServerError).send({ message: "Failed to confirm reception.", error: error.message });
  }
}

/**
 * GET /api/pos/pickups
 * Query Params: branch (required)
 */
export async function getPickupOrders(req: Request, res: Response) {
  try {
    const { branch, search, filterMode, date, receivedOnly } = req.query;

    const filters: any = { search: search as string };

    let { startDate, endDate } = getECDateRange(getEcuadorNow().toISOString().split('T')[0], false);

    if (date) {
      const range = getECDateRange(String(date), false);
      startDate = range.startDate;
      endDate = range.endDate;
    } else if (filterMode === 'yesterday') {
      const yesterday = getEcuadorNow();
      yesterday.setDate(yesterday.getDate() - 1);
      const range = getECDateRange(yesterday.toISOString().split('T')[0], false);
      startDate = range.startDate;
      endDate = range.endDate;
    } else if (filterMode === 'tomorrow') {
      const tomorrow = getEcuadorNow();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const range = getECDateRange(tomorrow.toISOString().split('T')[0], false);
      startDate = range.startDate;
      endDate = range.endDate;
    } else if (filterMode === 'all') {
      startDate = new Date(0);
      endDate = new Date(2100, 0, 1);
    }

    filters.startDate = startDate.toISOString();
    filters.endDate = endDate.toISOString();

    let orders = await posService.getPickupOrders(branch as string, filters);

    // Apply "Received" filter if requested
    if (receivedOnly === "true") {
      orders = orders.filter((o: any) => o.posStatus === "RECEIVED");
    }

    res.status(HttpStatusCode.Ok).send({
      message: "Pickup orders retrieved successfully.",
      count: orders.length,
      data: orders
    });
  } catch (error: any) {
    console.error("Error retrieving pickup orders:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "Failed to retrieve pickup orders.", error: error.message });
  }
}

/**
 * PUT /api/pos/pickups/:orderId/deliver
 */
export async function deliverPickupOrder(req: Request, res: Response) {
  try {
    const { orderId } = req.params as Record<string, string>;

    const result = await posService.markAsDelivered(orderId);

    res.status(HttpStatusCode.Ok).send({
      message: "Order marked as delivered successfully.",
      data: result
    });
  } catch (error: any) {
    console.error("Error delivering pickup order:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "Failed to mark order as delivered.", error: error.message });
  }
}


/**
 * GET /api/pos/restock/objectives?branch=X
 */
export async function getRestockObjectives(req: Request, res: Response): Promise<void> {
  try {
    const { branch } = req.query;
    if (!branch) {
      res.status(HttpStatusCode.BadRequest).send({ message: "branch query param is required." });
      return;
    }
    const data = await posRestockService.getObjectives(branch as string);
    res.status(HttpStatusCode.Ok).send({ message: "Objectives retrieved.", count: data.length, data });
  } catch (error: any) {
    console.error("Error retrieving restock objectives:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "Failed to retrieve objectives.", error: error.message });
  }
}

/**
 * GET /api/pos/restock/master-config?branch=X — Configuración Stock con la lista maestra (P3g).
 * Si la empresa de la isla no tiene lista (o algo falla) responde { on: false } y la pantalla sigue como antes.
 */
export async function getRestockMasterConfig(req: Request, res: Response): Promise<void> {
  try {
    const { branch } = req.query;
    if (!branch) {
      res.status(HttpStatusCode.BadRequest).send({ message: "branch query param is required." });
      return;
    }
    const data = await posRestockService.getMasterConfig(branch as string);
    res.status(HttpStatusCode.Ok).send({ data });
  } catch (error: any) {
    // Ante cualquier error, la pantalla sigue como hoy.
    console.error("Error retrieving restock master config:", error);
    res.status(HttpStatusCode.Ok).send({ data: { on: false } });
  }
}

/**
 * POST /api/pos/restock/objectives
 * Body: { branch, productName, unit, contificoId?, objectives: { Mon, Tue, Wed, Thu, Fri, Sat, Sun } }
 */
export async function upsertRestockObjective(req: Request, res: Response): Promise<void> {
  try {
    const { branch, productName, unit, contificoId, isGeneral, requiresMinimum, category, objectives } = req.body;
    if (!branch || !productName || !unit || !objectives) {
      res.status(HttpStatusCode.BadRequest).send({ message: "branch, productName, unit, and objectives are required." });
      return;
    }
    const data = await posRestockService.upsertObjective({ branch, productName, unit, contificoId, isGeneral, requiresMinimum, category, objectives });
    res.status(HttpStatusCode.Ok).send({ message: "Objective saved.", data });
  } catch (error: any) {
    console.error("Error upserting restock objective:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "Failed to save objective.", error: error.message });
  }
}

/**
 * DELETE /api/pos/restock/objectives/:productName?branch=X
 */
export async function deleteRestockObjective(req: Request, res: Response): Promise<void> {
  try {
    const { branch } = req.query;
    const { productName } = req.params as Record<string, string>;

    if (!branch || !productName) {
      res.status(HttpStatusCode.BadRequest).send({ message: "branch query param and productName path param are required." });
      return;
    }

    const deleted = await posRestockService.deleteObjective(branch as string, productName);

    if (deleted) {
      res.status(HttpStatusCode.Ok).send({ message: "Re-stock configuration deleted successfully." });
    } else {
      res.status(HttpStatusCode.NotFound).send({ message: "Configuration not found." });
    }
  } catch (error: any) {
    console.error("Error deleting restock objective:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "Failed to delete objective.", error: error.message });
  }
}

/**
 * GET /api/pos/restock/daily-form?branch=X&date=YYYY-MM-DD
 */
export async function getRestockDailyForm(req: Request, res: Response): Promise<void> {
  try {
    const { branch, date } = req.query;
    if (!branch) {
      res.status(HttpStatusCode.BadRequest).send({ message: "branch query param is required." });
      return;
    }
    const data = await posRestockService.getDailyForm(branch as string, date as string | undefined);
    res.status(HttpStatusCode.Ok).send({ message: "Daily form retrieved.", data });
  } catch (error: any) {
    console.error("Error retrieving daily form:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "Failed to retrieve daily form.", error: error.message });
  }
}

/**
 * GET /api/pos/restock/daily-sales?branch=X&date=YYYY-MM-DD
 * Venta del día de la sucursal según Contífico (porciones vendidas por producto).
 * Es lento (~10-15s la primera vez por día): el frontend lo pide aparte del formulario.
 */
export async function getRestockDailySales(req: Request, res: Response): Promise<void> {
  try {
    const { branch, date } = req.query;
    if (!branch) {
      res.status(HttpStatusCode.BadRequest).send({ message: "branch query param is required." });
      return;
    }
    const data = await posRestockService.getDailySales(branch as string, date as string | undefined);
    res.status(HttpStatusCode.Ok).send({ message: "Daily sales retrieved.", data });
  } catch (error: any) {
    console.error("Error retrieving daily sales:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "Failed to retrieve daily sales.", error: error.message });
  }
}

/**
 * GET /api/pos/restock/operations-report?date=YYYY-MM-DD
 * Reporte del Jefe de Operaciones: Contífico vs datos internos por sucursal
 * (vendido, venta según cierre, bajas con motivos y descuadres).
 */
/**
 * POST /api/pos/cache/warm (Bearer CRON_SECRET) — GitHub Actions (cache-warm.yml) cada 30 min:
 * baja catálogo y ventas de hoy y de ayer para que Cocina y Operaciones no esperen a Contífico.
 */
export async function warmCache(req: Request, res: Response): Promise<void> {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = String(req.headers["authorization"] || "");
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    res.status(HttpStatusCode.Unauthorized).send({ message: "Unauthorized." });
    return;
  }
  const start = Date.now();
  try {
    const today = getOperationalDateStr();
    const y = new Date(`${today}T12:00:00Z`);
    y.setUTCDate(y.getUTCDate() - 1);
    const result = await posRestockService.warmCaches([today, y.toISOString().split("T")[0]]);
    console.log("[cache-warm]", { ...result, ms: Date.now() - start });
    res.status(HttpStatusCode.Ok).send({ ...result, ms: Date.now() - start });
  } catch (error: any) {
    console.error("[cache-warm] falló:", error?.message || error);
    res.status(HttpStatusCode.BadGateway).send({ message: "No se pudo precalentar", error: error?.message });
  }
}

export async function getOperationsReport(req: Request, res: Response): Promise<void> {
  try {
    const date = (req.query.date as string) || new Date(Date.now() - 5 * 3600000).toISOString().split("T")[0];
    const to = req.query.to as string | undefined;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || (to && !/^\d{4}-\d{2}-\d{2}$/.test(to))) {
      res.status(HttpStatusCode.BadRequest).send({ message: "date/to deben ser YYYY-MM-DD" });
      return;
    }
    const data = await operationsReportService.getReport(date, to);
    res.status(HttpStatusCode.Ok).send({ message: "Operations report retrieved.", data });
  } catch (error: any) {
    console.error("Error retrieving operations report:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "Failed to retrieve operations report.", error: error.message });
  }
}

/**
 * POST /api/pos/restock/daily-entry
 * Body: { branch, date, submittedBy, items: [{ productName, bajas, bajasNote?, stockFinal }] }
 */
export async function submitRestockDailyEntry(req: Request, res: Response): Promise<void> {
  try {
    const { branch, submittedBy, items, notasCreditoCajera } = req.body;
    // La fecha del cierre la define siempre el servidor (jornada operativa).
    const date = getOperationalDateStr();
    if (!branch || !submittedBy || !Array.isArray(items)) {
      res.status(HttpStatusCode.BadRequest).send({ message: "branch, submittedBy, and items[] are required." });
      return;
    }
    const sinMotivo = items.find((i: any) =>
      Number(i?.bajas) > 0 && !(i?.detailedLosses || []).some((l: any) => String(l?.reason || "").trim())
    );
    if (sinMotivo) {
      res.status(HttpStatusCode.BadRequest).send({ message: `Falta el motivo de la baja en "${sinMotivo.productName}".` });
      return;
    }
    const entero = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;
    const invalido = items.find((i: any) =>
      !entero(i?.bajas ?? 0) || !entero(i?.ventaFueraIsla ?? 0) || !entero(i?.pedidoFinal ?? 0) ||
      (i?.stockFinal !== null && i?.stockFinal !== undefined && !entero(i.stockFinal))
    );
    if (invalido) {
      res.status(HttpStatusCode.BadRequest).send({ message: `Cantidad inválida en "${invalido.productName}". Usa números enteros sin negativos.` });
      return;
    }
    const notaInvalida = (Array.isArray(notasCreditoCajera) ? notasCreditoCajera : []).find((n: any) => {
      const monto = Number(n?.monto);
      return !String(n?.factura || "").trim() || !String(n?.motivo || "").trim() || !(monto > 0) || Math.round(monto * 100) / 100 !== monto;
    });
    if (notaInvalida) {
      res.status(HttpStatusCode.BadRequest).send({ message: "Nota de crédito incompleta o con monto inválido." });
      return;
    }
    const requestedByUserId = (req as any).user?.id || (req as any).user?._id;
    const data = await posRestockService.submitDailyEntry(
      branch, date, items, submittedBy, requestedByUserId,
      Array.isArray(notasCreditoCajera) ? notasCreditoCajera : []
    );

    // Alerta a los Jefes de Operaciones (correo vía Resend). Se espera aquí
    // porque en serverless el proceso muere al responder, pero nunca bloquea:
    // cualquier error solo se loguea dentro del servicio.
    await operationsReportService.sendClosingAlert(branch, date, submittedBy);

    res.status(HttpStatusCode.Ok).send({ message: "Daily entry submitted.", data });
  } catch (error: any) {
    console.error("Error submitting daily entry:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "Failed to submit daily entry.", error: error.message });
  }
}

/**
 * GET /api/pos/restock/history?branch=X&from=YYYY-MM-DD&to=YYYY-MM-DD
 */
export async function getRestockHistory(req: Request, res: Response): Promise<void> {
  try {
    const { branch, from, to } = req.query;
    if (!branch || !from || !to) {
      res.status(HttpStatusCode.BadRequest).send({ message: "branch, from, and to query params are required." });
      return;
    }
    const data = await posRestockService.getHistory(branch as string, from as string, to as string);
    res.status(HttpStatusCode.Ok).send({ message: "History retrieved.", count: data.length, data });
  } catch (error: any) {
    console.error("Error retrieving restock history:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "Failed to retrieve history.", error: error.message });
  }
}

/**
 * GET /api/pos/restock/leftovers
 * Query: from, to (YYYY-MM-DD, requeridos), branch (opcional, "all" = todas)
 * F10 — sobrantes de cierre por día y sucursal + cuadre de inventario.
 */
export async function getRestockLeftovers(req: Request, res: Response): Promise<void> {
  try {
    const { from, to, branch } = req.query;
    if (!from || !to) {
      res.status(HttpStatusCode.BadRequest).send({ message: "from and to query params are required." });
      return;
    }
    const data = await posRestockService.getLeftovers({
      from: from as string,
      to: to as string,
      branch: branch as string | undefined,
    });
    res.status(HttpStatusCode.Ok).send({ message: "Leftovers retrieved.", ...data });
  } catch (error: any) {
    console.error("Error retrieving POS leftovers:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "Failed to retrieve leftovers.", error: error.message });
  }
}

/**
 * PUT /api/pos/orders/:orderId/settle
 * Marks an order as settled in a physical island branch.
 */
export async function settleOrder(req: Request, res: Response): Promise<void> {
  try {
    const { orderId } = req.params as Record<string, string>;
    const { islandName } = req.body;

    if (!islandName) {
      res.status(HttpStatusCode.BadRequest).send({ message: "islandName is required in body." });
      return;
    }

    const result = await posService.settleOrder(orderId, islandName);

    res.status(HttpStatusCode.Ok).send({
      message: "Order settled in island successfully.",
      data: result
    });
  } catch (error: any) {
    console.error("Error settling order from POS:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "Failed to settle order.", error: error.message });
  }
}
/** Solo Operaciones y administración registran el inventario inicial. */
const INITIAL_INVENTORY_ROLES = ["OPERATIONS_MANAGER", "SUPERADMIN", "ADMIN", "SALES_MANAGER", "RETAILMANAGER"];
function canEditInitialInventory(req: Request): boolean {
  const role = String((req as any).user?.role || "").toUpperCase();
  return INITIAL_INVENTORY_ROLES.includes(role);
}

/** GET /api/pos/initial-inventory?branch=&date=YYYY-MM-DD */
export async function getInitialInventory(req: Request, res: Response): Promise<void> {
  try {
    const branch = String(req.query.branch || "");
    const date = String(req.query.date || "");
    if (!branch || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      res.status(HttpStatusCode.BadRequest).send({ message: "branch y date (AAAA-MM-DD) son obligatorios." });
      return;
    }
    res.status(HttpStatusCode.Ok).send(await posRestockService.getInitialInventory(branch, date));
  } catch (error: any) {
    console.error("Error leyendo inventario inicial:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "No se pudo leer el inventario inicial." });
  }
}

/** PUT /api/pos/initial-inventory  Body: { branch, date, items: [{ productName, unit, quantity }], note? } */
export async function saveInitialInventory(req: Request, res: Response): Promise<void> {
  try {
    if (!canEditInitialInventory(req)) {
      res.status(HttpStatusCode.Forbidden).send({ message: "Solo Operaciones puede registrar el inventario inicial." });
      return;
    }
    const { branch, date, items, note } = req.body || {};
    if (!branch || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) {
      res.status(HttpStatusCode.BadRequest).send({ message: "branch y date (AAAA-MM-DD) son obligatorios." });
      return;
    }
    const user = (req as any).user?.name || (req as any).user?.email || "Operaciones";
    const saved = await posRestockService.saveInitialInventory({ branch, date, items, note, user });
    res.status(HttpStatusCode.Ok).send({ message: "Inventario inicial guardado.", data: saved });
  } catch (error: any) {
    if (error?.status === 400) {
      res.status(HttpStatusCode.BadRequest).send({ message: error.message });
      return;
    }
    console.error("Error guardando inventario inicial:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "No se pudo guardar el inventario inicial." });
  }
}

/** GET /api/pos/restock/anomaly-notes?from=AAAA-MM-DD&to=AAAA-MM-DD (Orden 2) */
export async function getAnomalyNotes(req: Request, res: Response): Promise<void> {
  try {
    const from = String(req.query.from || "");
    const to = String(req.query.to || from);
    res.status(HttpStatusCode.Ok).send({ data: await posAnomalyNoteService.list(from, to) });
  } catch (error: any) {
    if (error?.status === 400) {
      res.status(HttpStatusCode.BadRequest).send({ message: error.message });
      return;
    }
    console.error("Error leyendo comentarios de anomalías:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "No se pudieron leer los comentarios." });
  }
}

/** PUT /api/pos/restock/anomaly-notes  Body: { branch, date, productName, descuadre, comment } (Orden 2) */
export async function saveAnomalyNote(req: Request, res: Response): Promise<void> {
  try {
    if (!canEditInitialInventory(req)) {
      res.status(HttpStatusCode.Forbidden).send({ message: "Solo Operaciones puede comentar anomalías." });
      return;
    }
    const user = (req as any).user?.name || (req as any).user?.email || "Operaciones";
    const saved = await posAnomalyNoteService.save(req.body || {}, user);
    res.status(HttpStatusCode.Ok).send({ message: "Comentario guardado.", data: saved });
  } catch (error: any) {
    if (error?.status === 400) {
      res.status(HttpStatusCode.BadRequest).send({ message: error.message });
      return;
    }
    console.error("Error guardando comentario de anomalía:", error);
    res.status(HttpStatusCode.InternalServerError).send({ message: "No se pudo guardar el comentario." });
  }
}
