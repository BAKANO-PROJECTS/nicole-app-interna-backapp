import express from "express";
import * as ProductController from "../controllers/product.controller";
import { authMiddleware } from "../middlewares/auth.middleware";

const router = express.Router();

// GET /api/products — protegido por auth para leer contificoSource del usuario
router.get("/", authMiddleware, ProductController.getProducts);

router.get("/categories", authMiddleware, ProductController.getCategories);

// Mapa producto → categoría tal cual Contífico (para Excel y resumen de producción)
router.get("/category-map", authMiddleware, ProductController.getContificoCategoryMap);

// Lista maestra (P4): nombre, categoría y orden de la lista de Ricardo para varias filas a la vez
router.post("/master-resolve", authMiddleware, ProductController.resolveMasterList);

export default router;
