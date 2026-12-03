import { Response, NextFunction } from "express";
import { HttpStatusCode } from "axios";
import { AuthRequest } from "../types/AuthRequest";
import { getSummary, linkProduct, setLotsOpen } from "../services/collaboration.service";

/** Panel de colaboración: la colaboradora (COLLABORATOR, solo lectura) y Dirección, que enlaza el producto y abre lotes. */
const VIEW_ROLES = ["COLLABORATOR", "admin", "superadmin"];
const MANAGE_ROLES = ["admin", "superadmin"];

const handle =
  (roles: string[], fn: (req: AuthRequest) => Promise<unknown>) =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      res.status(HttpStatusCode.Forbidden).send({ message: "No tienes acceso a esta sección." });
      return;
    }
    try {
      res.status(HttpStatusCode.Ok).send(await fn(req));
    } catch (e: any) {
      if (e?.status && e.status < 600) return res.status(e.status).send({ message: e.message });
      next(e);
    }
  };

export const getCollaborationSummary = handle(VIEW_ROLES, async (req) => ({
  ...(await getSummary()),
  canManage: MANAGE_ROLES.includes(req.user!.role),
}));
export const linkCollaborationProduct = handle(MANAGE_ROLES, async (req) => linkProduct(req.body?.code));
export const updateCollaborationLots = handle(MANAGE_ROLES, async (req) => setLotsOpen(req.body?.lotsOpen));
