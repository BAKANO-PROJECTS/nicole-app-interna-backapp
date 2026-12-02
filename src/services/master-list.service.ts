import { models } from "../models";
import { ContificoService } from "./contifico.service";
import { buildContificoCategoryMaps, CategoryMaps, resolveProduct } from "../utils/contifico-categorias.util";
import { normalizeString } from "../utils/string.utils";
import { InventoryCompany } from "../config/inventory.config";
import { companyOfBranch, isCdpBranch } from "../utils/branch-company";

/**
 * Lista maestra de producto terminado (pasos P3a–3b, Operaciones 30/11/2026).
 *
 * La lista que edita el Jefe de Operaciones en Ajustes generales (catálogo del inventario, bloque
 * "Producto terminado") es la única lista de producto terminado. Este servicio es el "traductor"
 * que usarán las pantallas: a partir del CÓDIGO de Contífico de un producto devuelve el nombre,
 * la categoría, el orden y si está activo según esa lista.
 *
 * Reglas:
 * - La llave es el código de Contífico. Si un producto llega sin código, se busca por su id de
 *   Contífico (contifico_id del pedido) y luego por su nombre (nombre de Contífico o alias), igual
 *   que el resto de la app (`resolveProduct`). El nombre queda siempre como respaldo.
 * - Lo que no está en la lista no se pierde: sale como "Fuera de la lista", al final, con su nombre
 *   de Contífico (o el nombre tal cual si no tiene código).
 * - Solo lee. No cambia nada guardado: pedidos, cierres y despachos conservan su nombre.
 * - Pedidos de venta, precios y facturación siguen saliendo de Contífico: esto solo ordena y nombra.
 */

export const OUTSIDE_MASTER_LIST = "Fuera de la lista";

/** Cuánto se guarda en memoria el índice de la lista y los suministros (por instancia del servidor). */
export const MASTER_CACHE_MS = 3 * 60 * 1000;
const indexCache = new Map<InventoryCompany, { at: number; index: Promise<MasterIndex> }>();
let supplyCache: { at: number; names: Set<string> } | null = null;

export interface MasterProduct {
  code: string;
  name: string;
  category: string;
  categoryIndex: number; // posición de la categoría en la lista de Ricardo
  position: number; // posición del producto dentro de toda la lista
  active: boolean;
  whole: boolean;
}

export interface MasterResolved {
  code: string | null;
  name: string;
  category: string;
  categoryIndex: number;
  position: number;
  active: boolean;
  inList: boolean;
}

export interface MasterIndex {
  company: InventoryCompany;
  /** ¿La lista de la empresa tiene al menos un producto en Producto terminado? */
  hasProducts: boolean;
  /** Categorías de la lista en su orden; "Fuera de la lista" no está incluida (va siempre al final). */
  categories: string[];
  byCode: Map<string, MasterProduct>;
  /** Código de Contífico de un producto: código explícito, id de Contífico o nombre (Contífico/alias). */
  codeOf(input: { code?: string | null; contificoId?: string | null; name?: string | null }): string | null;
  /** Nombre, categoría y orden según la lista; lo que no está sale como "Fuera de la lista". */
  resolve(input: { code?: string | null; contificoId?: string | null; name?: string | null }): MasterResolved;
}

const codeKey = (code: unknown) => String(code ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/** Orden de la lista maestra: categoría, posición; lo de fuera al final y por nombre. */
export function compareMaster(a: MasterResolved, b: MasterResolved): number {
  if (a.categoryIndex !== b.categoryIndex) return a.categoryIndex - b.categoryIndex;
  if (a.position !== b.position) return a.position - b.position;
  return a.name.localeCompare(b.name, "es");
}

export class MasterListService {
  private contifico: Record<InventoryCompany, ContificoService> = {
    nicole: new ContificoService("nicole"),
    sucree: new ContificoService("sucree"),
  };

  /** Mapas de Contífico de la empresa (copia del catálogo con caché; si Contífico falla, mapas vacíos). */
  contificoMaps(company: InventoryCompany): Promise<CategoryMaps> {
    return buildContificoCategoryMaps(this.contifico[company]);
  }

  /**
   * Índice de la lista maestra de una empresa. Lee el catálogo guardado tal cual: si todavía no existe,
   * el índice queda vacío y todo sale como "Fuera de la lista" (no crea nada).
   */
  /**
   * Índice de la lista guardado unos minutos en memoria (revisión de Diego, #100): la cocina, el cierre y el
   * Resumen lo piden en cada carga. Se borra al guardar la lista en Ajustes (`clearMasterListCache`).
   */
  async getIndex(company: InventoryCompany, maps?: CategoryMaps): Promise<MasterIndex> {
    const hit = indexCache.get(company);
    if (hit && Date.now() - hit.at < MASTER_CACHE_MS) return hit.index;
    const index = this.buildIndex(company, maps);
    indexCache.set(company, { at: Date.now(), index });
    index.catch(() => indexCache.delete(company)); // si falla, no se guarda el error
    return index;
  }

  private async buildIndex(company: InventoryCompany, maps?: CategoryMaps): Promise<MasterIndex> {
    const [catalog, contificoMaps] = await Promise.all([
      models.inventoryCatalogs.findOne({ company }).select("blocks productMeta").lean() as Promise<any>,
      maps ? Promise.resolve(maps) : this.contificoMaps(company),
    ]);
    const meta = new Map<string, any>((catalog?.productMeta || []).map((m: any) => [codeKey(m.code), m]));
    const pt = (catalog?.blocks || []).find((b: any) => b.key === "pt");

    const categories: string[] = [];
    const byCode = new Map<string, MasterProduct>();
    let position = 0;
    for (const cat of pt?.categories || []) {
      const categoryIndex = categories.length;
      categories.push(cat.name);
      for (const p of cat.products || []) {
        const k = codeKey(p.code);
        if (!k || byCode.has(k)) continue;
        const m = meta.get(k);
        byCode.set(k, {
          code: p.code,
          name: p.name,
          category: cat.name,
          categoryIndex,
          position: position++,
          active: m?.active !== false,
          whole: !!m?.whole,
        });
      }
    }

    const codeOf: MasterIndex["codeOf"] = ({ code, contificoId, name }) => {
      if (code && String(code).trim()) return String(code).trim();
      const r = resolveProduct(contificoMaps, String(name || ""), contificoId || null);
      return r.codigo;
    };

    const resolve: MasterIndex["resolve"] = (input) => {
      const code = codeOf(input);
      const found = code ? byCode.get(codeKey(code)) : undefined;
      if (found) {
        return {
          code: found.code,
          name: found.name,
          category: found.category,
          categoryIndex: found.categoryIndex,
          position: found.position,
          active: found.active,
          inList: true,
        };
      }
      const contificoName = code ? contificoMaps.nameByCode.get(code) : undefined;
      return {
        code,
        name: contificoName || String(input.name || "").trim() || String(code || ""),
        category: OUTSIDE_MASTER_LIST,
        categoryIndex: categories.length,
        position: Number.MAX_SAFE_INTEGER,
        active: true,
        inList: false,
      };
    };

    return { company, hasProducts: byCode.size > 0, categories, byCode, codeOf, resolve };
  }
}

export const masterListService = new MasterListService();

/**
 * Borra lo guardado en memoria (al guardar la lista en Ajustes, o los suministros de una isla).
 * Ojo: en Vercel cada instancia tiene su propia memoria. Esto borra solo la instancia que atendió el guardado;
 * las demás siguen con la lista anterior hasta MASTER_CACHE_MS (3 min). El cambio NO sale al instante en todas.
 */
export function clearMasterListCache(company?: InventoryCompany) {
  if (company) indexCache.delete(company);
  else indexCache.clear();
  supplyCache = null;
}

/** Nombres que alguna isla tiene como suministro (isGeneral), guardados unos minutos en memoria. */
async function supplyNames(): Promise<Set<string>> {
  if (supplyCache && Date.now() - supplyCache.at < MASTER_CACHE_MS) return supplyCache.names;
  const docs = (await models.posStockObjectives.find({ isGeneral: true }).select("productName").lean()) as any[];
  supplyCache = { at: Date.now(), names: new Set(docs.map((o) => normName(o.productName))) };
  return supplyCache.names;
}

/** Resultado del traductor para las pantallas (P4): incluye el grupo ya armado para mostrar y ordenar. */
export interface MasterRow extends MasterResolved {
  company: InventoryCompany;
  supply: boolean; // suministro de las islas (sin código de Contífico): "Suministros · informativo"
  key: string; // llave de la fila: empresa + código (o el nombre si no tiene código)
  group: string; // categoría de la lista, "Fuera de la lista" o "Suministros · informativo" (Sucrée con " · Sucrée")
  groupIndex: number; // orden del grupo (Nicole, luego Sucrée, al final suministros)
}

const SUPPLY_GROUP = "Suministros · informativo";
const normName = (v: unknown) => String(v ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().replace(/\s+/g, " ");

/**
 * Traductor para varias filas a la vez (P4: Resumen, Excel, Órdenes, Recepción, Inventario inicial, Histórico).
 * Cada fila: nombre + contificoId (o código) + empresa. Suministro = nombre que alguna isla tiene como
 * suministro (isGeneral) y que no tiene código. Solo lee.
 */
export async function resolveMasterRows(
  items: Array<{ name?: string | null; contificoId?: string | null; code?: string | null; company?: string | null }>
): Promise<MasterRow[]> {
  const supplies = await supplyNames();
  const indexes = new Map<InventoryCompany, MasterIndex>();
  const out: MasterRow[] = [];
  for (const it of items) {
    const company: InventoryCompany = normalizeString(String(it.company || "")) === "sucree" ? "sucree" : "nicole";
    if (!indexes.has(company)) indexes.set(company, await masterListService.getIndex(company));
    const index = indexes.get(company)!;
    const r = index.resolve({ code: it.code || null, contificoId: it.contificoId || null, name: it.name || "" });
    const offset = company === "sucree" ? 1000 : 0;
    const suffix = company === "sucree" ? " · Sucrée" : "";
    const supply = !r.code && supplies.has(normName(it.name));
    out.push({
      ...r,
      company,
      supply,
      key: supply ? `s|${normName(it.name)}` : r.code ? `${company}|${r.code.toLowerCase()}` : `n|${normName(it.name)}`,
      group: supply ? SUPPLY_GROUP : (r.inList ? r.category : OUTSIDE_MASTER_LIST) + suffix,
      groupIndex: supply ? 1e6 : offset + r.categoryIndex,
      name: supply ? String(it.name || "").trim() : r.name,
    });
  }
  return out;
}

/**
 * ¿La isla usa la lista maestra? Sin interruptor (decisión de Operaciones, 02/12/2026): todas las islas de
 * una empresa la usan en cuanto la lista de esa empresa tiene productos en Producto terminado. El CDP no.
 * Si algo falla, responde false y la isla se ve como antes.
 */
export async function usesMasterList(branchName: string): Promise<boolean> {
  try {
    if (!branchName || isCdpBranch(branchName)) return false;
    const company = await companyOfBranch(branchName);
    return (await masterListService.getIndex(company)).hasProducts;
  } catch {
    return false;
  }
}

/** Empresa del pedido para la lista maestra (Sucrée = contificoSource "sucree"; el resto, Nicole). */
export const companyOfOrder = (order: { contificoSource?: string | null }): InventoryCompany =>
  normalizeString(String(order?.contificoSource || "")) === "sucree" ? "sucree" : "nicole";
