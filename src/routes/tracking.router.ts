import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { cron, list, operator, settings, update } from "../controllers/tracking.controller";
import CustomError from "../errors/customError.error";
import type { ErrorRequestHandler } from "express";

const router = Router();
router.use((_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
router.get("/cron", cron);
router.use(authMiddleware, operator);
router.get("/", list);
router.post("/setup", settings);
router.post("/:id", update);

const safeError: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof CustomError) res.status(err.status).send({ message: err.message });
  else res.status(503).send({ message: "No se pudo completar el seguimiento. Actualiza antes de repetir." });
};
router.use(safeError);
export default router;
