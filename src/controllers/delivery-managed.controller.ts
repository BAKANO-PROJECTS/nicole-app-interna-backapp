import { Response } from "express";
import { Types } from "mongoose";
import { models } from "../models";
import { AuthRequest } from "../types/AuthRequest";
import { NOT_DISCARDED, STATUS_PENDING } from "../utils/reserva";

const ROLES = ["admin", "superadmin", "SALES_MANAGER", "SALES_REP", "sales"];

/** PATCH /api/orders/:id/delivery-managed. No modifica el estado web ni el despacho. */
export async function setDeliveryManaged(req: AuthRequest, res: Response) {
  const { id } = req.params;
  const managed = req.body?.managed;
  if (!Types.ObjectId.isValid(String(id)) || typeof managed !== "boolean") {
    res.status(400).send({ message: "Se requiere un pedido válido y una marca de gestión booleana." });
    return;
  }

  const user = req.user?.email && await models.users.findOne({ email: req.user.email }).lean();
  if (!user || !ROLES.includes(user.role)) {
    res.status(403).send({ message: "No tienes permiso para gestionar deliveries." });
    return;
  }

  // Mismo alcance que la lista: propios y pendientes web para los vendedores.
  const seller = user.role === "SALES_REP" || user.role === "sales";
  const name = user.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const scope = {
    _id: id,
    ...NOT_DISCARDED,
    deliveryType: "delivery",
    ...(seller && { $or: [{ responsible: new RegExp(`^${name}$`, "i") }, { status: STATUS_PENDING }] }),
  };
  const action = managed ? "Delivery gestionado" : "Delivery pendiente";
  // Comparación y cambio atómicos: los reintentos no duplican la auditoría.
  const result = await models.orders.updateOne(
    { ...scope, deliveryManaged: managed ? { $ne: true } : true },
    {
      $set: { deliveryManaged: managed, updatedBy: user.name },
      $push: { auditLog: { user: user.name, action, at: new Date() } },
    },
  );
  if (!result.matchedCount && !(await models.orders.exists(scope))) {
    res.status(404).send({ message: "No se encontró un pedido de delivery disponible." });
    return;
  }
  res.status(200).send({ deliveryManaged: managed });
}
