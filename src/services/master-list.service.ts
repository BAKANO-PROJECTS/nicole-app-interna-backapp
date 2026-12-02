import { models } from "../models";
import { ContificoService } from "./contifico.service";
import { inventoryService } from "./inventory.service";
import { buildContificoCategoryMaps, CategoryMaps, resolveProduct } from "../utils/contifico-categorias.util";
import { normalizeString } from "../utils/string.utils";
import { InventoryCompany, INVENTORY_COMPANIES } from "../config/inventory.config";
import { companyOfBranch, exactNameRegex, isCdpBranch, normalizeCompany } from "../utils/branch-company";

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
  async getIndex(company: InventoryCompany, maps?: CategoryMaps): Promise<MasterIndex> {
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

    return { company, categories, byCode, codeOf, resolve };
  }
}

export const masterListService = new MasterListService();

const badRequest = (message: string) => Object.assign(new Error(message), { status: 400 });

/**
 * Interruptor de la lista maestra en las islas (P3c). Apagado en todas al empezar. Se enciende isla por
 * isla (primero una isla de Nicole, se revisa al día siguiente, luego la otra). Solo guarda el estado:
 * mientras ninguna pantalla lo lea (P3g–3h), encenderlo no cambia nada.
 * No toca `updatedAt` del catálogo, para no dar un falso "otra persona guardó la lista" en Ajustes.
 */
export class MasterSwitchService {
  private companyOf(v: unknown): InventoryCompany {
    const c = String(v || "").toLowerCase() as InventoryCompany;
    if (!INVENTORY_COMPANIES.includes(c)) throw badRequest("Empresa no válida. Usa nicole o sucree.");
    return c;
  }

  /** Islas activas de la empresa (sin el CDP) y en cuáles está encendida la lista maestra. */
  async get(companyRaw: unknown) {
    const company = this.companyOf(companyRaw);
    const [catalog, branches] = await Promise.all([
      models.inventoryCatalogs.findOne({ company }).select("masterSwitch").lean() as Promise<any>,
      models.branches.find({ isActive: { $ne: false } }).select("name company").sort({ sortOrder: 1 }).lean() as Promise<any[]>,
    ]);
    const on = new Set((catalog?.masterSwitch?.branches || []).map((b: string) => normalizeString(b)));
    const islands = branches
      .filter((b) => (normalizeCompany(b.company) || "nicole") === company && !isCdpBranch(b.name))
      .map((b) => ({ branch: b.name as string, on: on.has(normalizeString(b.name)) }));
    const history = (catalog?.masterSwitch?.history || []).slice(-20).reverse();
    return { company, islands, history };
  }

  /** Enciende o apaga la lista maestra en una isla de la empresa. */
  async set(body: any, user: string) {
    const company = this.companyOf(body?.company);
    const name = String(body?.branch || "").trim();
    const branch: any = name ? await models.branches.findOne({ name: exactNameRegex(name), isActive: { $ne: false } }).lean() : null;
    if (!branch || isCdpBranch(branch.name)) throw badRequest("Elige una isla activa.");
    if ((normalizeCompany(branch.company) || "nicole") !== company) throw badRequest(`${branch.name} no es una isla de esta empresa.`);
    const on = body?.on === true;
    // P3f: solo se enciende si "Revisar diferencias" está en cero para esa isla (todo lo que tiene la isla
    // está en la lista o marcado "no se produce en planta"). Apagar siempre se puede.
    if (on) {
      const diffs: any = await inventoryService.catalogDifferences(company);
      if (!diffs.contificoOk) {
        throw badRequest("Contífico no respondió y no se puede revisar la isla. Intenta de nuevo en unos minutos.");
      }
      const pending = (diffs.pending || []).filter((d: any) =>
        (d.branches || []).some((b: string) => normalizeString(b) === normalizeString(branch.name))
      );
      if (pending.length) {
        const names = pending.slice(0, 5).map((d: any) => d.name).join(", ");
        throw badRequest(
          `${branch.name} todavía tiene ${pending.length} producto(s) por decidir en "Revisar diferencias" (${names}${pending.length > 5 ? "…" : ""}). ` +
            `Déjalo en cero y vuelve a encender.`
        );
      }
    }
    // Si el catálogo de la empresa aún no existe, se crea con su lista inicial (no con upsert: quedaría vacío).
    await inventoryService.getCatalog(company);
    await models.inventoryCatalogs.updateOne(
      { company },
      {
        ...(on ? { $addToSet: { "masterSwitch.branches": branch.name } } : { $pull: { "masterSwitch.branches": branch.name } }),
        $push: { "masterSwitch.history": { branch: branch.name, on, by: user, at: new Date() } },
      },
      { timestamps: false }
    );
    return this.get(company);
  }

  /** ¿Esta isla ya usa la lista maestra? Si algo falla, responde false (sigue como hoy). */
  async isOnForBranch(branchName: string): Promise<boolean> {
    try {
      if (!branchName || isCdpBranch(branchName)) return false;
      const company = await companyOfBranch(branchName);
      const catalog: any = await models.inventoryCatalogs.findOne({ company }).select("masterSwitch.branches").lean();
      return (catalog?.masterSwitch?.branches || []).some((b: string) => normalizeString(b) === normalizeString(branchName));
    } catch {
      return false;
    }
  }
}

export const masterSwitchService = new MasterSwitchService();

/** Empresa del pedido para la lista maestra (Sucrée = contificoSource "sucree"; el resto, Nicole). */
export const companyOfOrder = (order: { contificoSource?: string | null }): InventoryCompany =>
  normalizeString(String(order?.contificoSource || "")) === "sucree" ? "sucree" : "nicole";
