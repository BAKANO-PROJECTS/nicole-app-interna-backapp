import express from "express";
import {
  getIncomingDispatches,
  confirmReception,
  getPickupOrders,
  deliverPickupOrder,
  getRestockObjectives,
  getRestockMasterConfig,
  upsertRestockObjective,
  getRestockDailyForm,
  getRestockDailySales,
  getOperationsReport,
  submitRestockDailyEntry,
  getRestockHistory,
  getRestockLeftovers,
  deleteRestockObjective,
  settleOrder,
  getInitialInventory,
  saveInitialInventory,
  getAnomalyNotes,
  saveAnomalyNote,
  warmCache,
} from "../controllers/pos.controller";
import { authMiddleware } from "../middlewares/auth.middleware";

const router = express.Router();

// POST /api/pos/cache/warm — cron de precalentado (CRON_SECRET, sin JWT)
router.post("/cache/warm", warmCache);

// Apply auth middleware to all POS routes
router.use(authMiddleware);

// GET /api/pos/dispatches?branch=San%20Marino
router.get("/dispatches", getIncomingDispatches);

// POST /api/pos/dispatches/:orderId/:dispatchId/confirm
router.post("/dispatches/:orderId/:dispatchId/confirm", confirmReception);

// GET /api/pos/pickups?branch=San%20Marino
router.get("/pickups", getPickupOrders);

// PUT /api/pos/pickups/:orderId/deliver
router.put("/pickups/:orderId/deliver", deliverPickupOrder);

// Restock — physical count system
router.get("/restock/objectives", getRestockObjectives);
router.get("/restock/master-config", getRestockMasterConfig); // Lista maestra P3g (con interruptor de la isla)
router.post("/restock/objectives", upsertRestockObjective);
router.delete("/restock/objectives/:productName", deleteRestockObjective);
router.get("/restock/daily-form", getRestockDailyForm);
router.get("/restock/daily-sales", getRestockDailySales);
router.get("/restock/operations-report", getOperationsReport);
router.post("/restock/daily-entry", submitRestockDailyEntry);
router.get("/restock/history", getRestockHistory);
router.get("/restock/leftovers", getRestockLeftovers);

// Comentarios de anomalías del Detalle del Día (Orden 2)
router.get("/restock/anomaly-notes", getAnomalyNotes);
router.put("/restock/anomaly-notes", saveAnomalyNote);

// Inventario inicial por sucursal y día (Operaciones)
router.get("/initial-inventory", getInitialInventory);
router.put("/initial-inventory", saveInitialInventory);

// Settle order in island
router.put("/orders/:orderId/settle", settleOrder);

export default router;
