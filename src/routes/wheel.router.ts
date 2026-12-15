import { Router } from "express";
import { nicoleWebOrdersOnly } from "../middlewares/webOrdersApiKey.middleware";
import { OrderModel } from "../models/order.model";
import { wheelContact, settled } from "../utils/wheel-payment";

const wheel = Router();
wheel.use(nicoleWebOrdersOnly);
const fields =
  "wheelEmail clientLink.customerEmail wheelPaidAt webOrder.externalId contificoSource totalValue payments.monto payments.status payments.forma_cobro isGlobalCourtesy voidedAt productionStage";
wheel.get("/pending", async (_req, res) => {
  const pending = OrderModel.find({
    wheelQueued: true,
    voidedAt: null,
    productionStage: { $ne: "VOID" },
  })
    .select(fields)
    .sort({ wheelPaidAt: 1 })
    .lean()
    .cursor();
  const ids: string[] = [];
  for await (const order of pending) {
    if (settled(order) && wheelContact(order)) ids.push(String(order._id));
    if (ids.length === 50) break;
  }
  res.json({ ids });
});
wheel.post("/accepted", async (req, res) => {
  const ids = req.body?.ids;
  if (
    !Array.isArray(ids) ||
    ids.length > 50 ||
    !ids.every((id) => typeof id === "string" && /^[a-f0-9]{24}$/.test(id))
  )
    return res.sendStatus(400);
  const result = await OrderModel.updateMany(
    { _id: { $in: ids }, wheelQueued: true },
    { $set: { wheelQueued: false } },
    { timestamps: false },
  );
  res.json({ accepted: result.modifiedCount });
});
wheel.get("/:id", async (req, res) => {
  if (!/^[a-f0-9]{24}$/.test(req.params.id)) return res.sendStatus(400);
  const order = await OrderModel.findById(req.params.id).select(fields).lean();
  if (!order?.wheelPaidAt || !settled(order) || !wheelContact(order))
    return res.json({ valid: false });
  res.json({ valid: true, email: wheelContact(order) });
});
export default wheel;
