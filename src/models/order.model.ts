import { Schema, model, Document, Types } from "mongoose";

export interface IOrderProduct {
  _id?: Types.ObjectId;
  name: string;
  quantity: number;
  price: number;
  contifico_id?: string;
  produced?: number;
  productionStatus?: "PENDING" | "IN_PROCESS" | "COMPLETED";
  productionNotes?: string;
  isCourtesy?: boolean;
  /** Nota del cliente para este producto (link de gestión), ej. el mensaje de la torta. */
  customerNote?: string;
}

export interface IDispatchItem {
  productId: string;
  name: string;
  quantitySent: number;
  quantityReceived?: number;
  itemStatus?: "OK" | "MISSING" | "DAMAGED" | "BAD_CONDITION";
  itemNote?: string;
}

export interface IDispatch {
  _id: Types.ObjectId;
  reportedAt: Date;
  modifiedAt: Date;
  destination: string;
  items: IDispatchItem[];
  notes?: string;
  reportedBy: string;

  // Reception Fields
  receptionStatus: "PENDING" | "RECEIVED" | "PROBLEM";
  receivedAt?: Date;
  receivedBy?: string;
  receptionNotes?: string;
}

/** Datos propios de un pedido creado desde la tienda online. */
export interface IWebOrder {
  /** `_id` de la orden en la tienda. Llave de idempotencia. */
  externalId: string;
  /** Código visible para el cliente, ej. "NP-7K2Q9X". */
  code?: string;
  couponCode?: string;
  couponDiscountCents?: number;
  customerEmail?: string;
  customerIdNumber?: string;
  /** Quien compró (v7). customerName/customerPhone del pedido son de quien recibe/retira. */
  buyer?: { name?: string; phone?: string };
  /** Método de pago tal cual lo manda la tienda: 'Payphone' | 'Transferencia' | 'Reserva' (sin pago). */
  paymentMethod?: string;
  paymentStatus?: "PAID" | "PENDING_VERIFICATION";
  paymentReference?: string;
  deliveryReference?: string;
  /** Km en ruta desde la sucursal de salida (solo delivery). */
  deliveryKm?: number;
  /** Sucursal de salida que eligió la tienda (solo delivery). */
  originBranch?: string;
  /** Foto del comprobante de transferencia que subió el cliente en la tienda (Cloudinary). */
  paymentProofUrl?: string;
  paymentProofAt?: Date;
  /** Último comprobante rechazado desde la app interna (la tienda lo aplica en su cron). Se limpia con uno nuevo. */
  proofRejected?: { reason?: string; at: Date; by?: string };
  receivedAt?: Date;
  managedAt?: Date;
  managedBy?: string;
  /** Reservas: cada contacto del equipo comercial. El último es el que se muestra. */
  contactLog?: Array<{ at: Date; by: string; note?: string }>;
  /** Reservas: descarte lógico (no compró). Ver utils/reserva.ts. */
  discard?: { at: Date; by: string; reason?: string; note?: string; previousStage?: string };
  /** Reservas: correos de recordatorio de la tienda; clickedAt = entró por el enlace del correo. */
  reminder?: { sentCount?: number; lastSentAt?: Date; clickedAt?: Date };
}

/**
 * Link de gestión de entrega (v8). El asesor cobra y el cliente completa la
 * entrega y la factura en la tienda (`/pedido/:token`). Mientras está PENDING el
 * pedido no tiene fecha (`deliveryDate: null`) y producción no lo ve
 * (`productionStage: AWAITING_CLIENT`). Ver services/client-link.service.ts.
 */
export interface IClientLink {
  token: string;
  status: "PENDING" | "COMPLETED";
  /** Lo decide el asesor al cobrar: el cliente no puede cambiarlo. */
  plannedType: "delivery" | "retiro";
  /** Envío que cobró el asesor (IVA incluido). La diferencia con el real se absorbe. */
  estimatedDeliveryValue: number;
  customerEmail?: string;
  /** Quién pagó. Al completar, customerName/customerPhone pasan a quien recibe. */
  buyer: { name: string; phone: string };
  advisorUserId?: string;
  advisorName?: string;
  advisorEmail?: string;
  createdAt: Date;
  expiresAt: Date;
  completedAt?: Date;
  invoiceDeadlineAt: Date;
  invoiceDeadlineHandled?: "CONSUMIDOR_FINAL" | "ADVISOR_NOTIFIED" | "CLIENT_DATA";
  clientRemindedAt?: Date;
  advisorRemindedAt?: Date;
  invoiceEmailedAt?: Date;
  lat?: number;
  lng?: number;
  deliveryKm?: number;
  deliveryReference?: string;
  /** Dirección tal cual la escribió el cliente (deliveryAddress lleva además la referencia). */
  deliveryAddressRaw?: string;
  clientNotes?: string;
  acceptedTermsAt?: Date;
}

export interface IOrder extends Document {
  wheelEmail?: string;
  wheelPaidAt?: Date;
  wheelQueued?: boolean;
  deliveryPerson?: {
    name: string;
    identification: string;
    personId?: Types.ObjectId;
  };
  orderDate: Date;
  /** null solo mientras el link de gestión está pendiente. */
  deliveryDate: Date | null;
  deliveryTime?: string;
  /** Coordinación del transporte, independiente del cobro y del estado web. */
  deliveryManaged?: boolean;
  pickupDeliveredAt?: Date;
  customerName: string;
  customerPhone: string;
  salesChannel: string;
  products: IOrderProduct[];
  deliveryType: "delivery" | "retiro";
  branch?: string;
  googleMapsLink?: string;
  deliveryAddress?: string;
  totalValue: number;
  deliveryValue: number;
  paymentMethod: string;
  invoiceNeeded: boolean;
  responsible: string;
  /** Vendedor a cargo — es el que sale en la factura de Contífico para comisiones. */
  sellerName?: string;
  /** Cédula del vendedor. Llave con la que Contífico identifica a la persona. */
  sellerIdentification?: string;
  createdBy: string;
  updatedBy: string;
  auditLog: Array<{
    user: string;
    action: string;
    at: Date;
    details?: string;
  }>;
  comments?: string;
  invoiceData?: {
    ruc: string;
    businessName: string;
    email: string;
    address: string;
    personType?: 'natural' | 'juridica';
    /** Teléfono para la factura (pedidos web v7). Si falta, Contífico recibe customerPhone. */
    phone?: string;
  };
  invoiceStatus?: "PENDING" | "PROCESSED" | "ERROR";
  invoiceError?: string;
  invoiceInfo?: any;
  invoiceSentToSriAt?: Date;
  invoiceQueuedAt?: Date;
  invoiceSubmissionAt?: Date;
  invoiceRejectedAttemptAt?: Date;
  invoiceNextSriCheck?: Date;
  invoiceCollectionError?: string;
  contificoSource?: 'nicole' | 'sucree';
  productionStage: "PENDING" | "IN_PROCESS" | "FINISHED" | "DELAYED" | "VOID" | "AWAITING_CLIENT";
  productionNotes: string;
  voidedAt: Date | null;
  settledInIsland: boolean;
  settledIslandName?: string;
  globalDiscountPercentage: number;
  isGlobalCourtesy: boolean;
  skipProduction: boolean;
  exitPoint?: string;
  /** Isla que factura el pedido (hoy para hoy desde el punto de venta): la app no lo factura. Ver utils/pos-invoice.ts. */
  posInvoiceBranch?: string;

  // Dispatch Fields
  dispatches: IDispatch[];
  dispatchStatus: "NOT_SENT" | "PARTIAL" | "SENT" | "PROBLEM" | "RETURNED";

  paymentDetails?: {
    forma_cobro: string;
    monto: number;
    fecha: string;
    numero_comprobante?: string;
    cuenta_bancaria_id?: string;
    tipo_ping?: string;
    numero_tarjeta?: string;
  };
  payments: Array<{
    forma_cobro: string;
    monto: number;
    fecha: Date;
    numero_comprobante?: string;
    cuenta_bancaria_id?: string;
    tipo_ping?: string;
    numero_tarjeta?: string;
    reference?: string;
    status?: string;
    /** Pedidos web: foto del comprobante de transferencia con la que se confirmó el cobro. */
    comprobanteUrl?: string;
  }>;
  status?: string; // Top level status (e.g. DELIVERED). Pedidos web: PENDIENTE_GESTION → GESTIONADO
  /** Sólo en pedidos que llegan de la tienda online (`/api/web-orders`). */
  webOrder?: IWebOrder;
  clientLink?: IClientLink;
  createdAt: Date;
  updatedAt: Date;
}

const DispatchSchema = new Schema<IDispatch>({
  reportedAt: { type: Date, default: Date.now },
  modifiedAt: { type: Date, default: Date.now },
  destination: { type: String, required: true },
  items: [
    {
      productId: { type: String, required: true },
      name: { type: String },
      quantitySent: { type: Number, required: true },
      quantityReceived: { type: Number },
      itemStatus: { type: String, enum: ["OK", "MISSING", "DAMAGED", "BAD_CONDITION"], default: "OK" },
      itemNote: { type: String }
    }
  ],
  notes: { type: String },
  reportedBy: { type: String, default: "Producción" },

  // Reception Fields
  receptionStatus: {
    type: String,
    enum: ["PENDING", "RECEIVED", "PROBLEM"],
    default: "PENDING"
  },
  receivedAt: { type: Date },
  receivedBy: { type: String },
  receptionNotes: { type: String }
});

const OrderSchema = new Schema<IOrder>(
  {
    deliveryPerson: {
      name: { type: String },
      identification: { type: String },
      personId: { type: Schema.Types.ObjectId, ref: "DeliveryPerson" }
    },
    wheelEmail: { type: String, trim: true, lowercase: true },
    wheelPaidAt: Date,
    wheelQueued: Boolean,
    orderDate: { type: Date, required: true },
    deliveryDate: {
      type: Date,
      // Sin fecha solo mientras el cliente no completa su link de gestión.
      required: function (this: any) {
        return this.clientLink?.status !== "PENDING";
      },
      default: undefined,
    },
    deliveryTime: { type: String, required: false },
    deliveryManaged: Boolean,
    pickupDeliveredAt: Date,
    customerName: { type: String, required: true },
    customerPhone: { type: String, required: true },
    salesChannel: { type: String, required: true },
    products: [
      {
        name: { type: String, required: true },
        quantity: { type: Number, required: true },
        price: { type: Number, required: true },
        contifico_id: { type: String },
        produced: { type: Number, default: 0 },
        productionStatus: {
          type: String,
          enum: ["PENDING", "IN_PROCESS", "COMPLETED"],
          default: "PENDING"
        },
        productionNotes: { type: String },
        isCourtesy: { type: Boolean, default: false },
        customerNote: { type: String, trim: true, maxlength: 300 }
      },
    ],
    deliveryType: {
      type: String,
      enum: ["delivery", "retiro"],
      required: true,
    },
    branch: {
      type: String,
      required: false
    },
    googleMapsLink: { type: String },
    deliveryAddress: { type: String },
    totalValue: { type: Number, required: true },
    deliveryValue: { type: Number, default: 0 },
    paymentMethod: { type: String, required: true },
    invoiceNeeded: { type: Boolean, default: false },
    invoiceStatus: {
      type: String,
      enum: ["PENDING", "PROCESSED", "ERROR"],
      default: undefined,
    },
    invoiceError: { type: String, default: undefined },
    responsible: {
      type: String,
      required: true,
    },
    sellerName: { type: String, trim: true },
    sellerIdentification: { type: String, trim: true },
    createdBy: { type: String },
    updatedBy: { type: String },
    auditLog: [
      {
        user: { type: String },
        action: { type: String },
        at: { type: Date, default: Date.now },
        details: { type: String }
      }
    ],
    comments: { type: String },
    invoiceData: {
      ruc: { type: String },
      businessName: { type: String },
      email: { type: String },
      address: { type: String },
      personType: { type: String, enum: ['natural', 'juridica'] },
      phone: { type: String },
    },
    invoiceInfo: { type: Schema.Types.Mixed },
    invoiceSentToSriAt: { type: Date, default: undefined },
    invoiceQueuedAt: Date,
    invoiceSubmissionAt: Date,
    invoiceRejectedAttemptAt: Date,
    invoiceNextSriCheck: Date,
    invoiceCollectionError: String,
    contificoSource: { type: String, enum: ['nicole', 'sucree'], default: 'nicole' },

    // Production Fields
    productionStage: {
      type: String,
      enum: ["PENDING", "IN_PROCESS", "FINISHED", "DELAYED", "VOID", "AWAITING_CLIENT"],
      default: "PENDING"
    },
    productionNotes: { type: String, default: "" },
    voidedAt: { type: Date, default: null },
    settledInIsland: { type: Boolean, default: false },
    settledIslandName: { type: String },
    globalDiscountPercentage: { type: Number, default: 0 },
    isGlobalCourtesy: { type: Boolean, default: false },
    skipProduction: { type: Boolean, default: false },
    exitPoint: { type: String, default: '' },
    posInvoiceBranch: { type: String, default: '' },

    // Dispatch Fields
    dispatches: { type: [DispatchSchema], default: [] },
    dispatchStatus: {
      type: String,
      enum: ["NOT_SENT", "PARTIAL", "SENT", "PROBLEM", "RETURNED"],
      default: "NOT_SENT"
    },

    status: { type: String }, // New top level status

    // Pedido de la tienda online (sólo existe en pedidos creados por /api/web-orders)
    webOrder: {
      externalId: { type: String },
      code: { type: String },
      couponCode: { type: String },
      couponDiscountCents: { type: Number },
      customerEmail: { type: String },
      customerIdNumber: { type: String },
      buyer: {
        type: new Schema({ name: String, phone: String }, { _id: false }),
        default: undefined,
      },
      paymentMethod: { type: String },
      paymentStatus: { type: String, enum: ["PAID", "PENDING_VERIFICATION"] },
      paymentReference: { type: String },
      deliveryReference: { type: String },
      deliveryKm: { type: Number },
      originBranch: { type: String },
      paymentProofUrl: { type: String },
      paymentProofAt: { type: Date },
      proofRejected: {
        type: new Schema({ reason: String, at: Date, by: String }, { _id: false }),
        default: undefined,
      },
      receivedAt: { type: Date },
      managedAt: { type: Date },
      managedBy: { type: String },
      contactLog: {
        type: [new Schema({ at: Date, by: String, note: String }, { _id: false })],
        default: undefined,
      },
      discard: {
        type: new Schema(
          { at: Date, by: String, reason: String, note: String, previousStage: String },
          { _id: false },
        ),
        default: undefined,
      },
      reminder: {
        type: new Schema({ sentCount: Number, lastSentAt: Date, clickedAt: Date }, { _id: false }),
        default: undefined,
      },
    },

    // Link de gestión de entrega (v8). Subdocumento con default undefined para que
    // el índice sparse del token ignore los pedidos que no lo tienen.
    clientLink: {
      type: new Schema<IClientLink>(
        {
          token: { type: String, required: true },
          status: { type: String, enum: ["PENDING", "COMPLETED"], default: "PENDING" },
          plannedType: { type: String, enum: ["delivery", "retiro"], required: true },
          estimatedDeliveryValue: { type: Number, default: 0 },
          customerEmail: { type: String, trim: true, lowercase: true },
          buyer: { type: new Schema({ name: String, phone: String }, { _id: false }) },
          advisorUserId: String,
          advisorName: String,
          advisorEmail: String,
          createdAt: { type: Date, default: Date.now },
          expiresAt: { type: Date, required: true },
          completedAt: Date,
          invoiceDeadlineAt: { type: Date, required: true },
          invoiceDeadlineHandled: { type: String, enum: ["CONSUMIDOR_FINAL", "ADVISOR_NOTIFIED", "CLIENT_DATA"] },
          clientRemindedAt: Date,
          advisorRemindedAt: Date,
          invoiceEmailedAt: Date,
          lat: Number,
          lng: Number,
          deliveryKm: Number,
          deliveryReference: String,
          deliveryAddressRaw: String,
          clientNotes: String,
          acceptedTermsAt: Date,
        },
        { _id: false }
      ),
      default: undefined,
    },

    paymentDetails: {
      forma_cobro: String,
      monto: Number,
      fecha: String,
      numero_comprobante: String,
      cuenta_bancaria_id: String,
      tipo_ping: String,
      numero_tarjeta: String
    },
    payments: [
      {
        forma_cobro: { type: String, required: true },
        monto: { type: Number, required: true },
        fecha: { type: Date, default: Date.now },
        numero_comprobante: String,
        cuenta_bancaria_id: String,
        tipo_ping: String,
        numero_tarjeta: String,
        reference: String, // Contifico or external reference
        comprobanteUrl: String, // Pedidos web: comprobante de la transferencia confirmada
        status: { type: String, enum: ['PENDING', 'PAID', 'ERROR'], default: 'PAID' }
      }
    ]
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// Idempotencia de la tienda online: un externalId = un pedido. Sparse para que los
// pedidos manuales (sin webOrder) no choquen entre sí.
OrderSchema.index({ invoiceQueuedAt: 1 }, { sparse: true });
OrderSchema.index({ invoiceNextSriCheck: 1 }, { sparse: true });
OrderSchema.index({wheelQueued:1,wheelPaidAt:1},{partialFilterExpression:{wheelQueued:true}});
OrderSchema.index({ "webOrder.externalId": 1 }, { unique: true, sparse: true });

OrderSchema.index({ "clientLink.token": 1 }, { unique: true, sparse: true });
OrderSchema.index({ "clientLink.status": 1, "clientLink.createdAt": 1 }, { sparse: true });

export const OrderModel = model<IOrder>("Order", OrderSchema);
