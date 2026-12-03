import { Schema, model } from "mongoose";

/**
 * Colaboración con una influencer sobre un producto de Contífico (Panettone de Autor con
 * Michela Pincay, 03/12/2026). Un documento por colaboración (`key`). Las ventas no se
 * guardan aquí: se leen de Contífico y de los pedidos de la app (collaboration.service).
 */
export interface ICollaboration {
  key: string;
  title: string;
  /** Producto de Contífico (cuenta Nicole) enlazado desde el buscador del panel. */
  contificoId?: string;
  contificoCode?: string;
  /** Desde cuándo cuentan las ventas (YYYY-MM-DD, hora de Ecuador). */
  startDate: string;
  lotSize: number;
  /** Lotes abiertos: el siguiente lo abre Nicole cuando se agota el actual. */
  lotsOpen: number;
  /** Parte de la colaboradora sobre el precio sin IVA (0.2 = 20 %). */
  commissionRate: number;
}

const CollaborationSchema = new Schema<ICollaboration>(
  {
    key: { type: String, required: true, unique: true },
    title: { type: String, required: true },
    contificoId: { type: String, trim: true },
    contificoCode: { type: String, trim: true },
    startDate: { type: String, required: true },
    lotSize: { type: Number, default: 500, min: 1 },
    lotsOpen: { type: Number, default: 1, min: 1 },
    commissionRate: { type: Number, default: 0.2, min: 0, max: 1 },
  },
  { timestamps: true, versionKey: false },
);

export const CollaborationModel = model<ICollaboration>("Collaboration", CollaborationSchema);
