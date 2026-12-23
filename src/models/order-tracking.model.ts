import { Schema, model } from "mongoose";
import type { History } from "../services/tracking/rules";
import type { Stage } from "../services/tracking/types";

interface Entry {
  _id: string;
  date: string;
  version: number;
  destination: string;
  history: History;
  audit: Array<{ at: Date; by: string; action: string; detail?: string }>;
}

const record = new Schema<Entry>({
  _id: String, date: { type: String, index: true }, version: Number,
  destination: String, history: Schema.Types.Mixed,
  audit: [{ at: Date, by: String, action: String, detail: String }],
}, { versionKey: false, minimize: false });
export const Records = model<Entry>("OrderTracking", record);

// La llave primaria identifica fecha, celular y plantilla, aun entre instancias de Vercel.
export const Claims = model("OrderTrackingClaim", new Schema({
  _id: String, owner: String, attempt: String, at: Date,
}, { versionKey: false }));

interface Control {
  _id: string;
  key?: string;
  at: Date;
  by?: string;
  active?: boolean;
  tested?: Stage[];
  audit?: Array<{ at: Date; by: string; action: string }>;
}

export const Controls = model<Control>("OrderTrackingControl", new Schema<Control>({
  _id: String, key: String, at: Date, by: String, active: Boolean, tested: [String],
  audit: [{ at: Date, by: String, action: String }],
}, { versionKey: false }));
