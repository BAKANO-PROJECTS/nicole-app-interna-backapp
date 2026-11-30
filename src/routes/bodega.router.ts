import express from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import {
  getConfig, readInvoice, createReceipt, listReceipts, getReceipt, payReceipt, unpayReceipt,
  createDispatch, listDispatches, getSummary, getClosedMonths, getInventory, getProviders,
} from "../controllers/bodega.controller";

/** Bodega (usuario bodega@nicole.com.ec): fichas de ingreso, pagado, envíos a producción, mes e inventario. */
const router = express.Router();
router.use(authMiddleware);

router.get("/config", getConfig);
router.post("/invoice-read", readInvoice);
router.post("/receipts", createReceipt);
router.get("/receipts", listReceipts);
router.get("/receipts/:id", getReceipt);
router.patch("/receipts/:id/pay", payReceipt);
router.patch("/receipts/:id/unpay", unpayReceipt);
router.post("/dispatches", createDispatch);
router.get("/dispatches", listDispatches);
router.get("/summary", getSummary);
router.get("/months", getClosedMonths);
router.get("/inventory", getInventory);
router.get("/providers", getProviders);

export default router;
