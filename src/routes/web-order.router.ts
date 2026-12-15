import wheel from "./wheel.router";
import express from "express";
import * as WebOrderController from "../controllers/web-order.controller";
import * as ClientLinkController from "../controllers/client-link.controller";
import { purchaseExclusions } from "../services/purchase-exclusions.service";
import { nicoleWebOrdersOnly, webOrdersApiKeyMiddleware } from "../middlewares/webOrdersApiKey.middleware";

/**
 * Rutas que llama el backapp de la tienda online. Sin JWT: se autentican con
 * el header `x-api-key` = WEB_ORDERS_API_KEY.
 */
const router = express.Router();

router.use(webOrdersApiKeyMiddleware);
router.use("/wheel", wheel);

router.get("/purchase-exclusions", nicoleWebOrdersOnly, async (_req, res) => {
  try {
    res.json(await purchaseExclusions());
  } catch {
    res.status(503).json({ message: "No se pudieron verificar las compras del día." });
  }
});

// GET /api/web-orders/contifico-products?q=
router.get("/contifico-products", WebOrderController.searchContificoProducts);

// GET /api/web-orders/status?externalIds=a,b,c (solo lectura, máx. 100)
router.get("/status", WebOrderController.getWebOrderStatuses);

// GET /api/web-orders/delivery-slots?date=YYYY-MM-DD (cupo de 8 deliveries por hora)
router.get("/delivery-slots", WebOrderController.getDeliverySlots);

// GET /api/web-orders/notify-recipients (correos de administradores de ventas para los avisos)
router.get("/notify-recipients", WebOrderController.getNotifyRecipients);

// GET /api/web-orders/client-links/:token — link de gestión de entrega (v8)
router.get("/client-links/:token", ClientLinkController.getClientLinkPublic);

// POST /api/web-orders/client-links/:token/complete
router.post("/client-links/:token/complete", ClientLinkController.completeClientLinkPublic);

// GET /api/web-orders/whatsapp-sales?from=&to= (ventas por WhatsApp por producto, para las métricas de la tienda)
router.get("/whatsapp-sales", WebOrderController.getWhatsappSales);

// GET /api/web-orders/stock?contificoId= (lote vigente de la colaboración, todos los canales)
router.get("/stock", WebOrderController.getLimitedStock);

// POST /api/web-orders
router.post("/", WebOrderController.createWebOrder);

// PATCH /api/web-orders/:externalId/payment
router.patch("/:externalId/payment", WebOrderController.updateWebOrderPayment);

// PATCH /api/web-orders/:externalId/contifico-links (la tienda configuró el código de un producto)
router.patch("/:externalId/contifico-links", WebOrderController.linkWebOrderContifico);

// PATCH /api/web-orders/:externalId/reminder (recordatorios por correo de una reserva)
router.patch("/:externalId/reminder", WebOrderController.updateWebOrderReminder);

export default router;
