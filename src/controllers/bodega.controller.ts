import { Response, NextFunction } from "express";
import { HttpStatusCode } from "axios";
import { AuthRequest } from "../types/AuthRequest";
import { bodegaService, todayEc } from "../services/bodega.service";
import { readInvoicePhoto, invoiceReaderConfigured } from "../services/bodega-invoice-reader.service";

/** Bodega: el usuario de bodega (WAREHOUSE_RECEIVER) y el gerente de bodega, que lo supervisa. */
// Mismos roles que el front (revisión de Diego, 30/11/2026): el usuario de bodega y el gerente de bodega (supervisa).
const ALLOWED_ROLES = ["WAREHOUSE_RECEIVER", "SUPPLY_CHAIN_MANAGER"];

function allowed(req: AuthRequest, res: Response): boolean {
  if (req.user && ALLOWED_ROLES.includes(req.user.role)) return true;
  res.status(HttpStatusCode.Forbidden).send({ message: "Esta sección es solo para Bodega." });
  return false;
}
const who = (req: AuthRequest) => ({ id: String(req.user!.id), name: req.user?.name || req.user?.email || "Bodega" });

/** Envuelve cada acción: rol, errores con status (400/404/409/422/502/503) y el resto al manejador global. */
const handle =
  (fn: (req: AuthRequest) => Promise<unknown>) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!allowed(req, res)) return;
    try {
      res.status(HttpStatusCode.Ok).send(await fn(req));
    } catch (e: any) {
      if (e?.status && e.status < 600) return res.status(e.status).send({ message: e.message });
      next(e);
    }
  };

export const getConfig = handle(async () => ({ today: todayEc(), invoiceReader: invoiceReaderConfigured() }));
export const readInvoice = handle(async (req) => readInvoicePhoto(req.body?.photo));
export const createReceipt = handle(async (req) => bodegaService.createReceipt(req.body, who(req)));
export const listReceipts = handle(async (req) => bodegaService.listReceipts(String(req.query.filter || "todas")));
export const getReceipt = handle(async (req) => bodegaService.getReceipt(String(req.params.id)));
export const payReceipt = handle(async (req) => bodegaService.markPaid(String(req.params.id), who(req)));
export const unpayReceipt = handle(async (req) => bodegaService.markUnpaid(String(req.params.id), req.body?.reason, who(req)));
export const createDispatch = handle(async (req) => bodegaService.createDispatch(req.body, who(req)));
export const listDispatches = handle(async (req) => bodegaService.listDispatches(String(req.query.month || todayEc().slice(0, 7))));
export const getSummary = handle(async (req) => bodegaService.summary(String(req.query.month || todayEc().slice(0, 7))));
export const getClosedMonths = handle(async () => bodegaService.closedMonths());
export const getInventory = handle(async () => bodegaService.inventory());
export const getProviders = handle(async () => bodegaService.providers());
