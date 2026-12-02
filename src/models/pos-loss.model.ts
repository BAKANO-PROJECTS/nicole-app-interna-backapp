import { Schema, model, Document } from "mongoose";

export interface IPOSLoss extends Document {
  branch: string;
  productName: string;
  /** Código de Contífico del producto al guardar (lista maestra P3d). Solo informa. */
  code?: string | null;
  quantity: number;
  reason: string;
  category: "Transport" | "Storage" | "Production" | "Other";
  date: Date;
  submittedBy: string;
}

const POSLossSchema = new Schema<IPOSLoss>(
  {
    branch: { type: String, required: true },
    productName: { type: String, required: true },
    code: { type: String },
    quantity: { type: Number, required: true },
    reason: { type: String, required: true },
    category: {
      type: String,
      enum: ["Transport", "Storage", "Production", "Other"],
      default: "Other"
    },
    date: { type: Date, required: true },
    submittedBy: { type: String, required: true },
  },
  { timestamps: true }
);

POSLossSchema.index({ branch: 1, date: 1, productName: 1 });

export const POSLossModel = model<IPOSLoss>("POSLoss", POSLossSchema);
