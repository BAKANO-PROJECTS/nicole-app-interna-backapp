# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

- **Dev server:** `pnpm dev` (ts-node-dev with auto-restart, default port 8100)
- **Build:** `pnpm build` (tsc → `dist/`)
- **Start prod:** `pnpm start` (runs `node dist/index.js`)
- **Watch compile:** `pnpm compile` (tsc --watch)
- **Format:** `pnpm format` (Prettier)
- **Seed users:** `pnpm seed:users`
- **Seed vendedores:** `pnpm seed:sellers` (`-- --source sucree`, `-- --dry-run`)
- **Tests:** `pnpm test` (o `npm test`): compila `tests/` con `tsconfig.test.json` a `dist-test/` y corre el test runner de Node (`node --test`), sin dependencias nuevas. Hoy cubre el reparto del despacho (`utils/dispatch-allocation.ts`).

## Tech Stack

- Express 5 + TypeScript (CommonJS, target ES2024)
- MongoDB via Mongoose (connection string from `DB_URI` env var)
- JWT authentication (Bearer tokens, 2h expiry)
- Cloudinary for file uploads, Multer for multipart handling
- Contífico API integration (external accounting/ERP system)
- Google Generative AI (`@google/genai`) and OpenAI SDKs
- Resend for email delivery
- PDFKit for PDF generation
- Deployed on Vercel (`vercel.json` routes all traffic to `dist/index.js`)

## Architecture

### Request Flow

All routes are mounted under `/api` prefix. The flow is:
`Express app → CORS → JSON parser (50mb limit) → /api router → route-specific handlers → globalErrorHandler`

### API Routes (`/api/...`)

| Prefix | Router |
|---|---|
| `/orders` | Order CRUD and management |
| `/products` | Product catalog (Contífico integration) |
| `/persons` | Person/client records |
| `/documents` | Document generation |
| `/analytics` | Sales/reporting analytics |
| `/users` | Auth (login) and user management |
| `/production` | Production workflow |
| `/pos` | Point of sale operations |
| `/replenishment` | Inventory replenishment |
| `/delivery-personnel` | Delivery person management |
| `/providers` | Supplier management |
| `/raw-materials` | Raw material inventory |
| `/provider-categories` | Supplier categorization |
| `/warehouse` | Warehouse/stock movements |
| `/bodega` | Interfaz del usuario de bodega (WAREHOUSE_RECEIVER; también SUPPLY_CHAIN_MANAGER, admin, superadmin). Ficha de ingreso `WarehouseReceipt` (foto de factura + fotos de lo que llegó en `WarehouseReceiptPhoto`, JPEG comprimido; fecha de pago = fecha de factura + días de crédito; lo que llegó entra como movimientos IN con `batchId` = id de la ficha y se sincroniza a Contífico igual que hoy). Pagado: `PATCH /receipts/:id/pay`; desmarcar `PATCH /receipts/:id/unpay` con motivo (≥ 8), todo en `history`. Envíos a producción `POST /dispatches`: OUT con `company` (nicole = La Finestra, sucree = Sucrenda), valorizados a `RawMaterial.averageCost` (costo promedio, lo mueve cada ingreso: `utils/average-cost.util.ts`). `GET /summary?month=` y `GET /months`: el mes es un filtro por fecha (hora de Ecuador), nada se borra. `POST /invoice-read`: Claude lee la foto de la factura (`ANTHROPIC_API_KEY`; sin clave responde 503 y se ingresa a mano) |
| `/sellers` | Vendedores asignables a la factura (comisiones) |
| `/inventory` | Toma de inventario (solo los lunes, una por lunes y empresa: `INVENTORY_COUNT_WEEKDAY`): catálogo, conteo por bloques y utensilios con foto. El mismo día se reabre un bloque cerrado (`POST /week/blocks/:block/reopen`); desde la medianoche se empieza otra toma (`POST /week/new`). Movimiento de inventario, solo lectura (`GET /movement/periods`, `GET /movement?from=`): producto terminado de una toma a la siguiente, + Ingreso de producción − despachos (islas y pedidos) = debería haber, contra lo contado (`services/inventory-movement.service.ts`); empieza con la toma del 23/11/2026 (`INVENTORY_MOVEMENT_START`), lo anterior no se muestra. Lista maestra (paso P1a, 30/11/2026): el catálogo guarda aparte de los bloques `productMeta` por código de Producto terminado (activo, `whole` = entero, `yieldPortions`/`yieldPortionCode` = rinde N porciones de otro producto activo de la lista); una pantalla vieja que no lo manda lo conserva. `saveCatalog` no deja borrar ni cambiar el código de productos con fichas de producción o tomas, responde 409 si llega `baseUpdatedAt` y otra persona guardó después, y 503 si Contífico no responde y hay códigos nuevos |
| `/web-orders` | Pedidos de la tienda online (sin JWT, header `x-api-key` = `WEB_ORDERS_API_KEY`) |

### Layered Structure

- **Routes** (`src/routes/`) — Define endpoints, apply `authMiddleware`, delegate to controllers
- **Controllers** (`src/controllers/`) — Handle req/res, call services
- **Services** (`src/services/`) — Business logic and external API calls
- **Models** (`src/models/`) — Mongoose schemas/models

### Key Patterns

- **Auth middleware** (`src/middlewares/auth.middleware.ts`) — Verifies JWT Bearer token, attaches decoded payload to `req.user` (typed as `AuthRequest`)
- **Custom errors** — Throw `CustomError` (from `src/errors/customError.error.ts`) with status code; caught by `globalErrorHandler`
- **Contífico service** (`src/services/contifico.service.ts`) — External ERP integration. Credentials: `CONTIFICO_API_KEY`, `CONTIFICO_TOKEN`. Catálogo, categorías y puntos de emisión van por `cachedCatalog()`: caché compartido por cuenta (no por instancia: casi todos los servicios hacen `new ContificoService()` por llamada) en memoria + colección Mongo `contifico_catalog_cache`. Fresco 1 h; hasta 7 días responde lo guardado y refresca por detrás; si Contífico falla sirve lo último guardado. Bajar el catálogo tarda ~17 s, por eso nunca debe pedirse sin caché en pantallas que se recargan (cocina, Operaciones). Las ventas del día (`getDaySalesByPos`) tienen su propio caché Mongo (`contifico_sales_cache`) y se deduplican si varias sucursales las piden a la vez; el reporte de Operaciones (`getDailySales(…, allowStale = true)`) acepta lo guardado (hoy hasta 45 min; un día cerrado, si se bajó después de las 06:00 EC del día siguiente) y refresca por detrás, el formulario de cierre siempre pide fresco (5 min). `POST /api/pos/cache/warm` (Bearer `CRON_SECRET`, workflow `cache-warm.yml` cada 30 min de 07:00 a 22:30 EC) deja al día catálogo y ventas de hoy y de ayer.
- **Numeración de facturas** — El número sale de `nextInvoiceNumber()`: serie fija (001-001 = CDP) + contador atómico en Mongo (`InvoiceSequence`). El contador continúa la secuencia real de la serie: se siembra/corrige con `pnpm seed:invoice-sequence -- --desde 14/01/2026` (máximo entre Mongo y todo el historial de Contífico). La re-sincronización automática sólo sube el contador (`$max`); bajarlo es manual (`--force`). Los secuenciales del rango `CONTIFICO_SECUENCIALES_EXCLUIDOS` (1000001–1000010, las 10 facturas del 07–08/09/2026) se saltan al asignar y se ignoran al leer Contífico. Historia completa en `src/config/contifico-emision.config.ts`.
- **Vendedor en la factura** — `resolveVendedorPayload()` mapea el pedido a una persona `es_vendedor` de Contífico (catálogo `Seller`, expuesto en `/api/sellers`) y lo envía como `vendedor_id`. Es la base del reporte de comisiones.
- **Catálogo de vendedores** — `sellers` se siembra desde las personas `es_vendedor` de cada cuenta con `pnpm seed:sellers -- --source <nicole|sucree>`. `createOrder` valida la cédula filtrando por `contificoSource`, así que un vendedor de Nicole en un pedido de Sucree devuelve 400; el selector del frontend filtra por la cuenta del carrito.
- **Precio con IVA incluido** — Los productos listados en `src/config/precio-final.config.ts` (Delivery y la Torta Personalizada de Sucree, `TORT-001`) se cotizan a precio final: la base se calcula hacia atrás (`precio / 1.15`) y el total de la factura da exactamente el valor tecleado. El frontend replica la lista en `src/constants/pricing.ts`.
- **Pedidos de la tienda online** — La tienda (nicole-tienda-backapp) llama `POST /api/web-orders` (idempotente por `webOrder.externalId`), `PATCH /api/web-orders/:externalId/payment`, `GET /api/web-orders/contifico-products?q=` y `GET /api/web-orders/status?externalIds=` (solo lectura, máx. 100 ids, proyección mínima para avisar al cliente en qué va su pedido), autenticada con `x-api-key` (`webOrdersApiKey.middleware.ts`, comparación en tiempo constante). El pedido se crea con `salesChannel`/`responsible` = "Tienda Online", `status: "PENDIENTE_GESTION"` y el subdocumento `webOrder`; los precios se guardan sin IVA (`precio / 1.15`) salvo los de precio final. No se toca `invoiceStatus`: se factura como cualquier pedido. El equipo lo cierra con `PATCH /api/orders/:id/web-managed` (JWT) → `status: "GESTIONADO"`. `GET /api/orders?webPending=true` lista los pendientes (también para SALES_REP) y `salesChannel=` filtra por canal. Reglas propias de los pedidos web (se detectan por `webOrder.externalId`: `webOrder` es un path anidado y existe vacío en todo documento): no se facturan con el producto de prueba (`assertWebOrderProductsLinked` → 400 si algún ítem no tiene `contifico_id`); transferencia pagada → `payments[0]` TRA automático si no había cobros (Payphone solo deja nota en `auditLog`); `registerCollection` marca `webOrder.paymentStatus = PAID` al cubrir el total y no encola factura sin RUC; `generateMissingInvoices` ignora `PENDIENTE_GESTION`; `DELETE` responde 409 (se anulan, no se borran). Comprobante de transferencia: `POST /web-orders` y `PATCH /web-orders/:externalId/payment` aceptan `paymentProofUrl` opcional (https; en el PATCH puede venir solo, sin `paymentStatus`, y `""`/`null` lo quita cuando la tienda lo rechaza) → `webOrder.paymentProofUrl`/`paymentProofAt` + entrada en `auditLog`. Avisos y confirmación (v6): `GET /web-orders/notify-recipients` devuelve los correos (minúsculas, sin duplicados) de los `SALES_MANAGER` de Nicole (`contificoSource` nicole/both/sin definir) y los `superadmin` para los avisos de la tienda; `POST /api/orders/:id/web-transfer/confirm` (JWT; admin, superadmin, SALES_MANAGER, sales) registra el cobro TRA con `applyWebPayment` (+ `payments[0].comprobanteUrl`), pone `webOrder.paymentStatus = PAID`, encola la factura y con `invoiceNow` llama a `generateInvoice` tal cual (valida productos antes de registrar nada); sin comprobante exige `withoutProof: true`. `POST /api/orders/:id/web-transfer/reject-proof` guarda `webOrder.proofRejected { reason, at, by }` y limpia el comprobante; la tienda lo lee en `/web-orders/status` (`proofRejected`, `paymentProofUrl`) y un comprobante nuevo lo limpia. Quién recibe (v7): en pedidos web `customerName`/`customerPhone` son de quien recibe/retira (motorizado, WhatsApp); el comprador va en `webOrder.buyer { name, phone }` y el comentario lleva "Compra: … · Recibe: …"; `invoiceData.phone` (opcional, también en el esquema) es el teléfono de la factura y `createInvoice`/regeneración lo usan como `telefonos` antes que `customerPhone`. Contrato: `docs/api-contract.md` del backapp de la tienda.
- **Venta con link (v8)** — El asesor solo cobra y el cliente gestiona la entrega en la tienda (`<TIENDA_PUBLIC_URL>/pedido/<token>`). `POST /api/orders` con `clientLink: { plannedType: delivery|retiro, customerEmail? }` crea el pedido sin fecha (`deliveryDate: null`), con `productionStage: AWAITING_CLIENT` (producción no lo ve) y el subdocumento `clientLink` (token de 32 hex, vence a los 7 días, plazo de factura de 48 h); responde `clientLinkUrl` + `clientWhatsappMessage`. El envío estimado va solo como línea Delivery del carrito; un retiro con línea Delivery da 400. Sin `sellerIdentification`, el vendedor es el del catálogo con el mismo nombre que el usuario logueado (aplica también al pedido manual). La tienda llama `GET /api/web-orders/client-links/:token` y `POST /api/web-orders/client-links/:token/complete` (x-api-key): al completar, `customerName`/`customerPhone` pasan a quien recibe (el comprador queda en `clientLink.buyer`), se guardan las notas por producto (`products[].customerNote`) y el pedido pasa a PENDING. Retiro solo en islas (el CDP da 400); el delivery sale del CDP. Factura: con datos del cliente se emite al momento (`services/invoice-issue.service.ts`, mismos pasos que el cron); sin datos, < $50 → Consumidor Final y ≥ $50 → aviso al asesor (`invoiceDeadlineHandled`). El cliente no edita después de confirmar (409); el asesor renueva un link vencido con `POST /api/orders/:id/client-link/renew`. `POST /api/orders/client-links/cron` (Bearer `CRON_SECRET`, obligatorio; workflow `client-links-cron.yml` cada hora) manda el recordatorio a las 24 h, aplica el plazo de 48 h y envía por correo el PDF de la factura autorizada. Avisos en la campana: modelo `Notification`, `GET /api/notifications`, `PATCH /:id/read`, `POST /read-all`. Links de Payphone: `POST /api/payphone/links` (centavos; `PAYPHONE_TOKEN`, `PAYPHONE_STORE_ID`). `GET /api/orders?clientLinkPending=true` lista los pendientes. Todas las rutas de `/orders` (salvo los dos crons), `/persons` y `/delivery-personnel` piden JWT. Contrato: `docs/api-contract.md` del backapp de la tienda.
- **Lista maestra de producto terminado** (`services/master-list.service.ts`, P3a–3b, 30/11/2026) — Traductor por código de Contífico: `masterListService.getIndex(company)` devuelve nombre, categoría, orden y activo según la lista de Ajustes generales (catálogo del inventario, bloque `pt`); el código sale del código explícito, del `contifico_id` o del nombre (`resolveProduct`, con alias). Lo que no está sale como "Fuera de la lista" (`compareMaster` lo deja al final). Solo lee: pedidos, cierres y despachos conservan su nombre; pedidos de venta, precios y facturación siguen con Contífico. `POST /production/dispatch/progress` acepta `items[].code` y `items[].company` opcionales: con código reparte entre todos los productos de reposición con ese código (y, si viene la empresa, solo en pedidos de esa empresa); sin código, por nombre exacto como antes. La regla vive en `utils/dispatch-allocation.ts` (función pura con tests); `utils/code-key.ts` es la única llave para comparar códigos. El reporte de Operaciones ya agrupa por código desde la Orden 8. Sin interruptor (Operaciones, 02/12/2026): `usesMasterList(branch)` = la isla (no el CDP) es de una empresa cuya lista de Producto terminado tiene productos; si falla, false. Código al lado del nombre (P3d): cierres (`posDailyEntries.items[].code`), bajas (`posLosses.code`) e inventario inicial (`items[].code`) guardan el código de Contífico al guardar (del `contificoId` de Configuración Stock o del nombre; suministros y desconocidos = null; si Contífico falla, null y se guarda igual). Nadie lo lee todavía; la llave sigue siendo `productName`. Las reposiciones ya llevan `contifico_id`. Los pedidos de venta no se tocan: su código se saca al leer. Configuración Stock (P3g): `GET /api/pos/restock/master-config?branch=` → `{ on: false }` si la empresa no tiene lista (o ante error); si no: productos de la isla con nombre/categoría/orden de la lista, "Fuera de la lista", suministros aparte, y `available` (activos de la lista que la isla no tiene) para agregar; se guardan con nombre e id de Contífico, como siempre. Cierre (P3h): `getDailyForm` devuelve `master: true` y por producto `code`, `masterName`, `masterCategory`, `masterCategoryIndex`, `masterPosition`, `masterActive` (solo para mostrar y agrupar; `productName` sigue siendo la llave del cierre y de la venta; ante error sale como hoy). Pantalla Cocina (P4a): `GET /production/summary?master=1` agrupa por código (empresa + código) con `_id` = nombre de la lista, `category` de la lista ("Fuera de la lista", "Suministros · informativo" = nombres isGeneral sin código; Sucrée con sufijo " · Sucrée"), `code`, `categoryIndex`, `position`, `supply`, `names` (nombres originales). Mismos ítems y cantidades que sin `master`; sin `master`, igual que antes. Resto de P4 (02/12/2026): `POST /api/products/master-resolve` (`resolveMasterRows`: nombre, grupo y orden de la lista para varias filas; lo usan Resumen, Excel, Órdenes, Recepción). Operaciones (`operations-report.service`) agrega `masterName`, `masterCategory`, `masterCategoryIndex`, `masterPosition`, `supply` por producto y `master` por sucursal (el `name` sigue siendo la llave de notas y Excel). Ventas a futuro, Panel de Gerencia (`topProducts` agrupado por código), Histórico de producción (nombre actual por código) e Inventario inicial (orden de la lista) usan la lista. Conector MCP: `productos_mas_vendidos` sale de lo FACTURADO en Contífico (`soldByCode`, máx. 31 días, por código con la lista, sin Delivery; decisión de Operaciones) y `operaciones_locales` muestra los nombres de la lista. P4n: sin categorías fijas en la cocina (con `master` manda la lista; sin ella, la categoría de Contífico); el filtro de lo que no se produce no cambió.
- **File uploads** — Multer middleware saves to `uploads/` dir with unique filenames (100MB limit, max 10 files)
- **Startup** — `index.ts` connects to MongoDB, seeds default users, then starts the HTTP server (10min timeout)

### Environment Variables

Required: `DB_URI`, `JWT_SECRET`, `CONTIFICO_API_KEY`, `CONTIFICO_TOKEN`. Check `.env` for additional keys (Cloudinary, Resend, Google AI, OpenAI, Firebase).

Optional, integración con la tienda online: `WEB_ORDERS_API_KEY=` (clave compartida para `/api/web-orders`; sin ella esas rutas responden 503), `CONTIFICO_DELIVERY_ID=` (producto de Contífico del ítem Delivery de los pedidos web; default `0pZeVwVRNf8ZAaGW`, "Delivery" código 950 de Nicole, en `precio-final.config.ts`).
`CONTIFICO_PAYPHONE_TIPO_PING` (opcional, default `D`): procesador del cobro TC de pedidos web pagados con Payphone. Los pedidos web sin datos de factura se facturan a Consumidor Final (9999999999999) con el correo del cliente; al quedar pagados entran en cola (`invoiceStatus` PENDING) para el cron nocturno, que no factura pedidos web anulados.

Venta con link (v8): `TIENDA_PUBLIC_URL` (default `https://nicolepastry.com.ec`, base del link del cliente), `FRONTEND_URL` (link "Ver pedido" en los correos), `PAYPHONE_TOKEN` y `PAYPHONE_STORE_ID` (links de pago; sin ellos `/api/payphone/links` da 503), `CRON_SECRET` (obligatorio para el cron de links).

Conector MCP, CRM (HighLevel), solo lectura: `HIGHLEVEL_PIT` + `HIGHLEVEL_LOCATION_ID` (subcuenta de Nicole) y `HIGHLEVEL_SUCREE_PIT` + `HIGHLEVEL_SUCREE_LOCATION_ID` (subcuenta de Sucrée). Las herramientas `crm_*` reciben `marca: nicole | sucree` (default nicole); una marca sin credenciales responde error y no se registra nada si faltan las dos.

Asistente de ventas (`/api/sales-assistant`, JWT; roles admin, superadmin, sales, SALES_MANAGER, SALES_REP): `ANTHROPIC_API_KEY` + `ANTHROPIC_WORKSPACE_ID` (obligatorio si la clave es de usuario `sk-ant-usr-…`; espacio "Nicole asistente de ventas") (sin la clave el análisis igual corre: lee el CRM y los pedidos, y las conversaciones que esperan respuesta salen sin clasificar en Tareas con el aviso "IA pendiente"). Al pulsar "Analizar ahora" lee del CRM (mismas credenciales HighLevel, solo lectura) las conversaciones desde ayer 17:00 (Ecuador) hasta ese momento, Claude (`claude-opus-5-5`, salida JSON) las clasifica con la guía de ventas por WhatsApp (CALIENTE / TIBIO / REBOTO / FRIO / POSTVENTA; descarta el resto) con prioridad, paso y seguimiento, y escribe el mensaje propuesto (de usted, sin emojis); catálogo y reglas en `config/sales-assistant-guide.config.ts`. Solo WhatsApp. Se suman los links de entrega pendientes y las reservas sin pago (TAREA), cuyo mensaje también escribe Claude. Modelos `SalesAssistantAnalysis` y `SalesAssistantMark` (casillas por `key`, se mantienen entre análisis; TTL 30 días). Límites por el corte de 60 s de Vercel en `services/sales-assistant.service.ts`.

Bodega (`/api/bodega`): `BODEGA_INVOICE_MODEL` (opcional, default `claude-sonnet-5-5`) = modelo que lee la foto de la factura. Stock de bodega con operaciones atómicas (`incomingAtomic` con pipeline para el costo promedio, envíos con `quantity: {$gte: q}`); si una ficha o un envío falla a medias se deshace todo; número de ficha con contador atómico (`bodega_counters`); Contífico se espera máx. 15 s (cada llamada corta a los 12 s y deja el error en el movimiento). Roles: WAREHOUSE_RECEIVER y SUPPLY_CHAIN_MANAGER.

Optional, punto de emisión de facturas (`src/config/contifico-emision.config.ts`):
`CONTIFICO_ESTABLECIMIENTO` (default `001`), `CONTIFICO_PUNTO_EMISION` (default `001` = Matriz / CDP),
`CONTIFICO_SECUENCIAL_MINIMO` (piso opcional del contador, default 0), `CONTIFICO_SECUENCIALES_EXCLUIDOS` (default `1000001-1000010`: rango que se salta y se ignora al leer Contífico).

### Models (Mongoose)

`Order`, `DailySummary`, `User`, `ParLevel`, `DeliveryPerson`, `Provider`, `RawMaterial`, `ProviderCategory`, `WarehouseMovement`, `Seller`, `InvoiceSequence`, `Notification` — all exported from `src/models/index.ts`.

### Scripts

Utility scripts in `scripts/` for database seeding and Contífico API exploration (run with `ts-node-dev`).
