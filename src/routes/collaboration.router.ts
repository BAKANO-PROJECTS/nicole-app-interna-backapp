import express from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import {
  getCollaborationSummary,
  linkCollaborationProduct,
  updateCollaborationLots,
} from "../controllers/collaboration.controller";

/** Panel de la colaboración Panettone de Autor × Michela Pincay. */
const router = express.Router();
router.use(authMiddleware);

router.get("/", getCollaborationSummary);
router.put("/product", linkCollaborationProduct);
router.patch("/lots", updateCollaborationLots);

export default router;
