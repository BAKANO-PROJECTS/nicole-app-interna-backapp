import { Schema, model, models as mongooseModels, Document } from "mongoose";

/**
 * Catálogo del inventario semanal de una empresa: bloques (producto terminado, en proceso,
 * materia prima) → categorías → productos, más las unidades de medida. Lo edita el Jefe de
 * Operaciones desde Ajustes, con los nombres que quiera. Es independiente de Contífico.
 */
export interface IInventoryCatalogProduct {
  code: string;
  name: string;
  unit: string;
}

export interface IInventoryCatalogCategory {
  name: string;
  products: IInventoryCatalogProduct[];
}

export interface IInventoryCatalogBlock {
  key: "pt" | "pp" | "mp";
  title: string;
  categories: IInventoryCatalogCategory[];
}

/**
 * Datos de cada producto de la lista que viven APARTE de los bloques (lista maestra, Operaciones 30/11/2026):
 * activo/desactivado y rendimiento en porciones. Van aparte para que una versión anterior de la app, que
 * reemplaza los bloques completos al guardar, no los borre. Un producto sin ficha cuenta como activo.
 */
export interface IInventoryProductMeta {
  code: string;
  active: boolean;
  whole: boolean; // "es entero" (torta entera, panettone): puede tener rendimiento en porciones
  yieldPortions?: number; // 1 entero rinde N porciones…
  yieldPortionCode?: string; // …de este producto (ya existente en Producto terminado)
}

export interface IInventoryCatalog extends Document {
  company: "nicole" | "sucree";
  blocks: IInventoryCatalogBlock[];
  units: string[];
  productMeta: IInventoryProductMeta[];
  /** Revisar diferencias (P1e): lo que Ricardo marcó como "no se produce en planta" (deja de salir como pendiente). */
  notProduced: Array<{ key: string; label: string; by: string; at: Date }>;
  /**
   * Interruptor de la lista maestra en las islas (P3c): islas de la empresa que ya usan la lista de Ricardo
   * en Configuración Stock y Cierre. Vacío = apagado en todas (así arranca). Se enciende isla por isla.
   */
  masterSwitch: {
    branches: string[];
    history: Array<{ branch: string; on: boolean; by: string; at: Date }>;
  };
  updatedBy: string;
}

const ProductSchema = new Schema<IInventoryCatalogProduct>(
  {
    code: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    unit: { type: String, required: true, trim: true },
  },
  { _id: false }
);

const CategorySchema = new Schema<IInventoryCatalogCategory>(
  {
    name: { type: String, required: true, trim: true },
    products: { type: [ProductSchema], default: [] },
  },
  { _id: false }
);

const BlockSchema = new Schema<IInventoryCatalogBlock>(
  {
    key: { type: String, enum: ["pt", "pp", "mp"], required: true },
    title: { type: String, required: true, trim: true },
    categories: { type: [CategorySchema], default: [] },
  },
  { _id: false }
);

const ProductMetaSchema = new Schema<IInventoryProductMeta>(
  {
    code: { type: String, required: true, trim: true },
    active: { type: Boolean, default: true },
    whole: { type: Boolean, default: false },
    yieldPortions: { type: Number, min: 1, max: 500 },
    yieldPortionCode: { type: String, trim: true },
  },
  { _id: false }
);

const InventoryCatalogSchema = new Schema<IInventoryCatalog>(
  {
    company: { type: String, enum: ["nicole", "sucree"], required: true, unique: true },
    blocks: { type: [BlockSchema], default: [] },
    units: { type: [String], default: [] },
    productMeta: { type: [ProductMetaSchema], default: [] },
    notProduced: {
      type: [new Schema({ key: { type: String, required: true }, label: String, by: String, at: Date }, { _id: false })],
      default: [],
    },
    masterSwitch: {
      branches: { type: [String], default: [] },
      history: {
        type: [new Schema({ branch: String, on: Boolean, by: String, at: Date }, { _id: false })],
        default: [],
      },
    },
    updatedBy: { type: String, default: "sistema" },
  },
  { timestamps: true }
);

export const InventoryCatalogModel =
  mongooseModels.InventoryCatalog || model<IInventoryCatalog>("InventoryCatalog", InventoryCatalogSchema);
