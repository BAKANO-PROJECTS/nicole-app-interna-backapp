import { sucreeInvoiceCron } from "../services/sucree-invoices.service";
import express from "express";
import * as OrderController from "../controllers/order.controller";
import { setDeliveryManaged } from "../controllers/delivery-managed.controller";
import * as ClientLinkController from "../controllers/client-link.controller";
import * as ReservaController from "../controllers/reserva.controller";
import { authMiddleware } from "../middlewares/auth.middleware";

const router = express.Router();

router.get("/sucree-invoices/cron", sucreeInvoiceCron);

// POST /api/orders
router.post("/", authMiddleware as any, OrderController.createOrder);

// GET /api/orders
router.get("/", authMiddleware as any, OrderController.getOrders);

// GET /api/orders/invoice-status
router.get("/invoice-status", authMiddleware as any, OrderController.getInvoiceStatus);

// GET /api/orders/reports/delivery
router.get("/delivery-slots", authMiddleware as any, OrderController.getDeliverySlots);

router.get("/reports/delivery", authMiddleware as any, OrderController.getDeliveryReport);

// Panel de reservas sin pago (antes de /:id)
router.get("/reservas", authMiddleware as any, ReservaController.listReservas);
router.post("/reservas/discard", authMiddleware as any, ReservaController.discardReservas);
router.post("/:id/reserva/contact", authMiddleware as any, ReservaController.markContacted);
router.post("/:id/reserva/contact/undo", authMiddleware as any, ReservaController.undoContact);
router.patch("/:id/reserva/contact/note", authMiddleware as any, ReservaController.setContactNote);
router.post("/:id/reserva/restore", authMiddleware as any, ReservaController.restoreReserva);

// GET /api/orders/:id
router.get("/:id", authMiddleware as any, OrderController.getOrderById);

// PUT /api/orders/:id
router.put("/:id", authMiddleware as any, OrderController.updateOrder);

// POST /api/orders/bulk-assign
router.post("/bulk-assign", authMiddleware as any, OrderController.bulkAssignOrders);

// POST /api/orders/reassign-delivery
router.post("/reassign-delivery", authMiddleware as any, OrderController.reassignDelivery);

// POST /api/orders/client-links/cron (CRON_SECRET) — recordatorios, plazo de factura y PDF por correo
router.post("/client-links/cron", ClientLinkController.clientLinksCron);

// POST /api/orders/:id/client-link/renew — el link del cliente vale 7 días más
router.post("/:id/client-link/renew", authMiddleware as any, ClientLinkController.renewClientLink);

// POST /api/orders/batch-invoice (Protected by Cron)
router.post("/batch-invoice", OrderController.processPendingInvoices);

// POST /api/orders/invoice/batch-reauthorize
router.post("/invoice/batch-reauthorize", authMiddleware as any, OrderController.batchReauthorizeInvoices);

// POST /api/orders/invoice/sync-authorizations — pull autorizacion from Contifico → DB
router.post("/invoice/sync-authorizations", authMiddleware as any, OrderController.syncInvoiceAuthorizations);

// POST /api/orders/invoice/generate-missing — create invoices for orders that never got one
router.post("/invoice/generate-missing", authMiddleware as any, OrderController.generateMissingInvoices);

// PUT /api/orders/:id/invoice
router.put("/:id/invoice", authMiddleware as any, OrderController.updateInvoiceData);

// POST /api/orders/:id/collection
router.post("/:id/collection", authMiddleware as any, OrderController.registerCollection);

// POST /api/orders/:id/invoice/generate
router.post("/:id/invoice/generate", authMiddleware as any, OrderController.generateInvoice);

// GET /api/orders/:id/invoice-pdf
router.get("/:id/invoice-pdf", authMiddleware as any, OrderController.getInvoicePdf);

// GET /api/orders/:id/invoice-pdf/file — el PDF servido por el backend
router.get("/:id/invoice-pdf/file", authMiddleware as any, OrderController.getInvoicePdfFile);

// GET /api/orders/:id/invoice/auth-status
router.get("/:id/invoice/auth-status", authMiddleware as any, OrderController.getInvoiceAuthStatus);

// POST /api/orders/:id/invoice/authorize
router.post("/:id/invoice/authorize", authMiddleware as any, OrderController.triggerInvoiceAuth);

// POST /api/orders/:id/invoice/regenerate (elimina doc Contifico roto y lo recrea)
router.post("/:id/invoice/regenerate", authMiddleware as any, OrderController.regenerateInvoice);

// POST /api/orders/:id/settle-island
router.post("/:id/settle-island", authMiddleware as any, OrderController.settleOrderInIsland);

router.patch("/:id/delivery-managed", authMiddleware as any, setDeliveryManaged);

// PATCH /api/orders/:id/web-managed — pedido de la tienda online marcado como gestionado
router.patch("/:id/web-managed", authMiddleware as any, OrderController.markWebOrderManaged);

// POST /api/orders/:id/web-transfer/confirm — confirma la transferencia de un pedido web (y factura si invoiceNow)
router.post("/:id/web-transfer/confirm", authMiddleware as any, OrderController.confirmWebTransfer);

// POST /api/orders/:id/web-transfer/reject-proof — rechaza el comprobante; la tienda le pide otro al cliente
router.post("/:id/web-transfer/reject-proof", authMiddleware as any, OrderController.rejectWebTransferProof);

// PUT /api/orders/:id/return
router.put("/:id/return", authMiddleware as any, OrderController.returnOrder);

// DELETE /api/orders/:id
router.delete("/:id", authMiddleware as any, OrderController.deleteOrder);

export default router;
