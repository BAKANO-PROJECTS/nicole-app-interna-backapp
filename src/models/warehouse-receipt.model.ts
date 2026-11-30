import { Schema, model, Document, Types } from "mongoose";

/**
 * Ficha de ingreso de bodega (usuario bodega@nicole.com.ec, rol WAREHOUSE_RECEIVER).
 *
 * Una ficha = una factura de proveedor recibida en bodega. Guarda la fecha de ingreso
 * (`receivedAt`) y la fecha de pago (`dueDate` = fecha de la factura + días de crédito).
 * Las líneas recibidas se guardan además como movimientos IN normales
 * (`WarehouseMovement`, `batchId` = id de esta ficha), así el inventario, Contífico
 * y las pantallas del gerente de bodega siguen funcionando igual.
 *
 * Pagado: rápido de marcar, lento de desmarcar (motivo obligatorio). Todo queda en `history`.
 * Las fotos van en `WarehouseReceiptPhoto` para no cargar las listas.
 */
export interface IReceiptLine {
  rawMaterial: Types.ObjectId;
  name: string;
  unit: "g" | "ml" | "u";
  invoiceQty: number; // lo que dice la factura (unidad del back: g / ml / u)
  receivedQty: number; // lo que llegó de verdad: esto entra al inventario
  unitCost: number; // USD por unidad del back, sin IVA
}

export interface IReceiptEvent {
  at: Date;
  by: string;
  action: "CREATED" | "PAID" | "UNPAID";
  note?: string;
}

export interface IWarehouseReceipt extends Document {
  number: number;
  provider: Types.ObjectId;
  providerName: string;
  invoiceRef: string;
  invoiceDate: Date;
  creditDays: number;
  dueDate: Date;
  invoiceTotal: number; // total a pagar de la factura (con IVA)
  lines: IReceiptLine[];
  hasDifference: boolean;
  readByAI: boolean;
  photoCount: number;
  receivedAt: Date;
  user: Types.ObjectId;
  userName: string;
  isPaid: boolean;
  paidAt?: Date;
  paidBy?: string;
  history: IReceiptEvent[];
}

const ReceiptLineSchema = new Schema<IReceiptLine>(
  {
    rawMaterial: { type: Schema.Types.ObjectId, ref: "RawMaterial", required: true },
    name: { type: String, required: true, trim: true },
    unit: { type: String, enum: ["g", "ml", "u"], required: true },
    invoiceQty: { type: Number, required: true, min: 0 },
    receivedQty: { type: Number, required: true, min: 0 },
    unitCost: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const ReceiptEventSchema = new Schema<IReceiptEvent>(
  {
    at: { type: Date, required: true },
    by: { type: String, required: true },
    action: { type: String, enum: ["CREATED", "PAID", "UNPAID"], required: true },
    note: { type: String, trim: true },
  },
  { _id: false }
);

const WarehouseReceiptSchema = new Schema<IWarehouseReceipt>(
  {
    number: { type: Number, required: true, unique: true },
    provider: { type: Schema.Types.ObjectId, ref: "Provider", required: true },
    providerName: { type: String, required: true, trim: true },
    invoiceRef: { type: String, required: true, trim: true },
    invoiceDate: { type: Date, required: true },
    creditDays: { type: Number, required: true, min: 0 },
    dueDate: { type: Date, required: true, index: true },
    invoiceTotal: { type: Number, required: true, min: 0 },
    lines: { type: [ReceiptLineSchema], default: [] },
    hasDifference: { type: Boolean, default: false },
    readByAI: { type: Boolean, default: false },
    photoCount: { type: Number, default: 0 },
    receivedAt: { type: Date, required: true, index: true },
    user: { type: Schema.Types.ObjectId, ref: "User", required: true },
    userName: { type: String, required: true },
    isPaid: { type: Boolean, default: false, index: true },
    paidAt: { type: Date, index: true },
    paidBy: { type: String },
    history: { type: [ReceiptEventSchema], default: [] },
  },
  { timestamps: true, versionKey: false }
);

// Una misma factura del mismo proveedor no puede entrar dos veces.
WarehouseReceiptSchema.index({ provider: 1, invoiceRef: 1 }, { unique: true });

export const WarehouseReceiptModel = model<IWarehouseReceipt>("WarehouseReceipt", WarehouseReceiptSchema);

/** Fotos de la ficha: la factura y lo que llegó (JPEG comprimido, data URL). */
export interface IWarehouseReceiptPhoto extends Document {
  receipt: Types.ObjectId;
  kind: "INVOICE" | "GOODS";
  photo: string;
}

const WarehouseReceiptPhotoSchema = new Schema<IWarehouseReceiptPhoto>(
  {
    receipt: { type: Schema.Types.ObjectId, ref: "WarehouseReceipt", required: true, index: true },
    kind: { type: String, enum: ["INVOICE", "GOODS"], required: true },
    photo: { type: String, required: true },
  },
  { timestamps: true, versionKey: false }
);

export const WarehouseReceiptPhotoModel = model<IWarehouseReceiptPhoto>("WarehouseReceiptPhoto", WarehouseReceiptPhotoSchema);
