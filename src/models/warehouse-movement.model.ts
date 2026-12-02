import { Schema, model, Document, Types } from "mongoose";

export interface IWarehouseMovement extends Document {
  type: "IN" | "OUT" | "LOSS";
  rawMaterial: Types.ObjectId;
  quantity: number; // Always positive, stored in backend units (g / ml / unit)
  unitCost?: number; // Cost per backend unit (USD/g or USD/ml) at the time of movement
  totalValue?: number; // Pre-computed total (USD) = qty_display * unitCost_display
  date: Date;
  provider?: Types.ObjectId; // For IN
  receptionPoint?: string; // For IN — warehouse/location receiving the goods
  entity?: string; // For OUT — dispatch destination
  user: Types.ObjectId;
  responsible?: string; // Who received or delivered
  observation?: string;
  invoiceRef?: string;
  invoiceDueDate?: Date;
  isPaid?: boolean;
  batchId?: string;
  company?: "nicole" | "sucree"; // For OUT desde Bodega → empresa que recibe (nicole = La Finestra, sucree = Sucrenda)
  expiryDate?: Date; // For IN — fecha de caducidad del lote recibido
  // Sincronización con Contífico (movimiento-inventario)
  contificoMovementId?: string;
  /**
   * PENDING = enviado, esperando respuesta · SYNCED = creado en Contífico · ERROR = Contífico respondió con error
   * (no se creó) · TIMEOUT = se envió y no hubo respuesta (puede existir: el barrido lo busca antes de reintentar)
   * · SKIPPED = material sin vínculo con Contífico.
   */
  contificoSyncStatus?: "PENDING" | "SYNCED" | "ERROR" | "TIMEOUT" | "SKIPPED";
  contificoSyncError?: string;
  contificoRef?: string; // "Ref <id del movimiento>", va en la descripción para buscarlo en Contífico
  contificoDescription?: string; // descripción enviada (el reintento manda la misma)
  contificoBodega?: string; // bodega pedida (el reintento usa la misma)
  contificoSyncAt?: Date; // último intento
  contificoAttempts?: number;
}

const WarehouseMovementSchema = new Schema<IWarehouseMovement>(
  {
    type: {
      type: String,
      enum: ["IN", "OUT", "LOSS"],
      required: true,
    },
    rawMaterial: {
      type: Schema.Types.ObjectId,
      ref: "RawMaterial",
      required: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 0,
    },
    unitCost: {
      type: Number,
      min: 0,
      // Cost per backend unit (USD/g or USD/ml) paid at the time of this movement.
      // Allows auditing price deviations from the catalog cost.
    },
    totalValue: {
      type: Number,
      min: 0,
      // Total USD value of this movement. Stored for instant reporting.
    },
    date: {
      type: Date,
      default: Date.now,
      required: true,
    },
    provider: {
      type: Schema.Types.ObjectId,
      ref: "Provider",
    },
    receptionPoint: {
      type: String,
      trim: true,
    },
    entity: {
      type: String,
      trim: true,
    },
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    responsible: {
      type: String,
      trim: true,
    },
    observation: {
      type: String,
      trim: true,
    },
    invoiceRef:     { type: String, trim: true, index: true },
    invoiceDueDate: { type: Date },
    isPaid:         { type: Boolean, default: false },
    batchId:        { type: String, trim: true, index: true },
    company:        { type: String, enum: ["nicole", "sucree"], index: true },
    expiryDate:     { type: Date, index: true },
    contificoMovementId: { type: String, trim: true },
    contificoSyncStatus: { type: String, enum: ["PENDING", "SYNCED", "ERROR", "TIMEOUT", "SKIPPED"], index: true },
    contificoSyncError:  { type: String, trim: true },
    contificoRef:        { type: String, trim: true },
    contificoDescription: { type: String, trim: true },
    contificoBodega:     { type: String, trim: true },
    contificoSyncAt:     { type: Date },
    contificoAttempts:   { type: Number, default: 0 },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

export const WarehouseMovementModel = model<IWarehouseMovement>(
  "WarehouseMovement",
  WarehouseMovementSchema
);
