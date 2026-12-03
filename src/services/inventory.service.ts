import { Types } from "mongoose";
import { models } from "../models";
import { getEcuadorNow } from "../utils/date.utils";
import { ContificoService } from "./contifico.service";
import { PRODUCTION_CATALOG } from "../config/production-catalog.config";
import { clearMasterListCache } from "./master-list.service";
import { buildWholeLinks, wholeRules, WholeLink, PortionWhole } from "../utils/whole-cake";
import { RESTOCK_CHANNELS } from "../utils/future-sales.util";
import { isCdpBranch, normalizeCompany } from "../utils/branch-company";
import { normalizeString } from "../utils/string.utils";
import {
  InventoryCompany,
  InventoryBlock,
  InventoryProductBlock,
  INVENTORY_COMPANIES,
  INVENTORY_BLOCKS,
  INVENTORY_PRODUCT_BLOCKS,
  INVENTORY_BLOCK_TITLES,
  INVENTORY_DEFAULT_UNIT,
  INVENTORY_DEFAULT_UNITS,
  INVENTORY_RULES,
  INVENTORY_COUNT_WEEKDAY,
  WHOLE_CAKE_PORTIONS,
} from "../config/inventory.config";

/**
 * Toma de inventario.
 * - Productos en tres bloques: producto terminado (pt), en proceso (pp) y materia prima (mp).
 * - Utensilios (ut): cada uno con foto; cada toma se compara con las anteriores.
 * - Se puede pasar de un bloque a otro sin cerrarlo.
 * - Solo los lunes se empieza una toma (pedido de Operaciones, 23/11/2026): una por lunes y empresa.
 * - Una toma por día y empresa (`weekOf` = fecha de la toma, hora de Ecuador). Ese mismo día un
 *   bloque cerrado se puede reabrir para corregir. Desde la medianoche la toma queda bloqueada
 *   (también los bloques que quedaron abiertos) y se empieza una toma nueva con el botón.
 *   Las tomas guardadas antes del 19/11/2026 tienen como fecha el lunes de su semana.
 * - El catálogo (categorías, productos, unidades) lo edita el Jefe de Operaciones en Ajustes.
 *   Es el catálogo general: el bloque "Producto terminado" es también la lista del Ingreso de
 *   producción (tablet). Sus códigos deben existir en Contífico de la empresa (se valida al guardar).
 */

const badRequest = (message: string) => Object.assign(new Error(message), { status: 400 });

const clean = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ");
const keyOf = (v: string) => clean(v).toLowerCase();

const todayStr = () => getEcuadorNow().toISOString().split("T")[0];
const dm = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}`;
/** ¿La fecha AAAA-MM-DD es día de toma (lunes)? */
const isCountDay = (s: string) => new Date(`${s}T12:00:00.000Z`).getUTCDay() === INVENTORY_COUNT_WEEKDAY;
const NOT_COUNT_DAY = "La toma de inventario se hace solo los lunes.";

function companyOf(v: unknown): InventoryCompany {
  const c = String(v || "").toLowerCase() as InventoryCompany;
  if (!INVENTORY_COMPANIES.includes(c)) throw badRequest("Empresa no válida. Usa nicole o sucree.");
  return c;
}

function blockOf(v: unknown): InventoryBlock {
  const b = String(v || "").toLowerCase() as InventoryBlock;
  if (!INVENTORY_BLOCKS.includes(b)) throw badRequest("Bloque no válido.");
  return b;
}

function nameOf(v: unknown, what: string): string {
  const n = clean(v);
  if (!n) throw badRequest(`Falta el nombre de ${what}.`);
  if (n.length > INVENTORY_RULES.maxNameChars) throw badRequest(`El nombre de ${what} es muy largo.`);
  return n;
}

function quantityOf(v: unknown, integer: boolean): number {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > INVENTORY_RULES.maxQuantity) throw badRequest("Hay una cantidad no válida.");
  if (integer && !Number.isInteger(n)) throw badRequest("Los utensilios se cuentan en números enteros.");
  return Math.round(n * 1000) / 1000;
}

/** Catálogo inicial: producto terminado arranca con el listado de producción de la empresa. */
function defaultCatalog(company: InventoryCompany) {
  const byCategory = new Map<string, Array<{ code: string; name: string; unit: string }>>();
  for (const p of PRODUCTION_CATALOG[company]) {
    if (!byCategory.has(p.category)) byCategory.set(p.category, []);
    byCategory.get(p.category)!.push({ code: p.code, name: p.name, unit: INVENTORY_DEFAULT_UNIT.pt });
  }
  return {
    company,
    units: [...INVENTORY_DEFAULT_UNITS],
    blocks: INVENTORY_PRODUCT_BLOCKS.map((key) => ({
      key,
      title: INVENTORY_BLOCK_TITLES[key],
      categories:
        key === "pt" ? Array.from(byCategory, ([name, products]) => ({ name, products })) : [],
    })),
    updatedBy: "sistema",
  };
}

const catalogView = (c: any) => ({
  company: c.company,
  units: c.units,
  blocks: INVENTORY_PRODUCT_BLOCKS.map((key) => {
    const b = (c.blocks || []).find((x: any) => x.key === key);
    return {
      key,
      title: b?.title || INVENTORY_BLOCK_TITLES[key],
      categories: (b?.categories || []).map((cat: any) => ({
        name: cat.name,
        products: (cat.products || []).map((p: any) => ({ code: p.code, name: p.name, unit: p.unit })),
      })),
    };
  }),
  productMeta: metaView(c.productMeta),
  wholeLinks: wholeLinks(c.company, c.productMeta),
  ...wholeView(c),
  updatedBy: c.updatedBy,
  updatedAt: c.updatedAt || null,
});

/** Ficha aparte de cada producto (activo, entero, rendimiento). Sin ficha = activo y no entero. */
function metaView(list: any[] | undefined) {
  return (list || []).map((m: any) => ({
    code: m.code,
    active: m.active !== false,
    whole: !!m.whole,
    yield: m.whole && m.yieldPortions && m.yieldPortionCode ? { portions: m.yieldPortions, portionCode: m.yieldPortionCode } : null,
  }));
}

/**
 * Tortas enteras y su porción (pedido de Operaciones, 30/11/2026): en el centro de producción (tablet y toma)
 * el entero no se ofrece; se ingresa y se cuenta como porciones en su porción, que muestra el código de sus
 * enteros. La regla vive en un solo lugar (utils/whole-cake.ts) y la usan también el Movimiento.
 */
function wholeLinks(company: unknown, productMeta: any[] | undefined): WholeLink[] {
  return buildWholeLinks(WHOLE_CAKE_PORTIONS[company as InventoryCompany] || {}, productMeta);
}

/** Códigos de Producto terminado de un catálogo (para las reglas de enteros). */
const ptCodesOf = (blocks: any[]) =>
  ((blocks || []).find((b: any) => b.key === "pt")?.categories || []).flatMap((c: any) => (c.products || []).map((p: any) => String(p.code)));

/**
 * Para la toma (y cualquier pantalla): qué enteros se ocultan y qué enteros tiene cada porción, ya calculado en
 * el servidor con la regla única (revisión de Diego, #201: la toma no lo recalcula).
 */
function wholeView(c: any) {
  const rules = wholeRules(wholeLinks(c.company, c.productMeta), ptCodesOf(c.blocks));
  const portionWholes: Record<string, PortionWhole[]> = {};
  const hiddenWholes: string[] = [];
  for (const code of ptCodesOf(c.blocks)) {
    const ws = rules.wholesOf(code);
    if (ws.length) portionWholes[code] = ws;
    if (rules.hides(code)) hiddenWholes.push(code);
  }
  return { portionWholes, hiddenWholes };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class InventoryService {
  private contifico = {
    nicole: new ContificoService("nicole"),
    sucree: new ContificoService("sucree"),
  };

  /**
   * Productos del bloque "Producto terminado" en una lista plana: es lo que ofrece y acepta el
   * Ingreso de producción. Mismo catálogo que la toma de inventario, así siempre coinciden.
   */
  async productionCatalog(
    companyRaw: unknown,
    opts: { onlyActive?: boolean; hideWhole?: boolean } = {}
  ): Promise<Array<{ code: string; name: string; category: string; whole?: string; portions?: number; wholes?: PortionWhole[] }>> {
    const catalog = await this.getCatalog(companyRaw);
    const pt = catalog.blocks.find((b) => b.key === "pt");
    // Lista maestra P1d: lo desactivado deja de OFRECERSE (tablet), pero se sigue aceptando al validar o
    // corregir fichas que ya lo tienen. Por eso solo se filtra cuando se pide.
    const inactive = new Set(catalog.productMeta.filter((m) => !m.active).map((m) => keyOf(m.code)));
    // Tortas enteras: la tablet no ofrece las que se registran en su porción (hideWhole) y cada porción lleva
    // TODOS sus enteros (regla única: utils/whole-cake.ts).
    const rules = wholeRules(catalog.wholeLinks, ptCodesOf(catalog.blocks));
    return (pt?.categories || []).flatMap((cat: any) =>
      (cat.products || [])
        .filter((p: any) => !opts.onlyActive || !inactive.has(keyOf(p.code)))
        .filter((p: any) => !opts.hideWhole || !rules.hides(p.code))
        .map((p: any) => {
          const ws = rules.wholesOf(p.code);
          return {
            code: p.code,
            name: p.name,
            category: cat.name,
            ...(ws.length ? { whole: ws.map((w) => w.whole).join(", "), portions: ws[0].portions, wholes: ws } : {}),
          };
        })
    );
  }

  /**
   * Códigos de "Producto terminado" que no existen en Contífico de la empresa.
   * Devuelve null si Contífico no responde: en ese caso se guarda igual y se avisa.
   */
  private async codesMissingInContifico(company: InventoryCompany, codes: string[]): Promise<string[] | null> {
    if (!codes.length) return [];
    const missingIn = (products: any[]) => {
      const known = new Set(products.map((p) => keyOf(String(p?.codigo || ""))).filter(Boolean));
      return codes.filter((c) => !known.has(keyOf(c)));
    };
    try {
      const products: any[] = (await this.contifico[company].getCachedProducts()) || [];
      if (!products.length) return null;
      const missing = missingIn(products);
      if (!missing.length) return missing;
      // La copia del catálogo puede tener hasta 1 h: un producto recién creado en Contífico
      // todavía no está. Antes de rechazar, se pregunta a Contífico en ese momento (y la copia
      // queda renovada para el resto de la app).
      const fresh: any[] = (await this.contifico[company].getCachedProducts(2000, true, true)) || [];
      return fresh.length ? missingIn(fresh) : missing;
    } catch {
      return null;
    }
  }

  /**
   * Buscador de Ajustes: productos de Contífico de la empresa cuyo nombre o código contiene `q`.
   * Usa la copia del catálogo; con `fresh` pregunta a Contífico en ese momento (para un producto recién
   * creado). Marca los que ya están en la lista (en cualquier bloque) y los inactivos.
   */
  async searchContificoProducts(companyRaw: unknown, qRaw: unknown, fresh: boolean) {
    const company = companyOf(companyRaw);
    const q = keyOf(clean(qRaw));
    if (q.length < 2) return { company, fresh, products: [] };
    let products: any[] = [];
    try {
      products = (await this.contifico[company].getCachedProducts(2000, fresh, fresh)) || [];
    } catch {
      throw Object.assign(new Error("Contífico no responde. Intenta de nuevo en unos minutos."), { status: 503 });
    }
    const catalog = await this.getCatalog(company);
    const inList = new Set(catalog.blocks.flatMap((b: any) => b.categories.flatMap((c: any) => c.products.map((p: any) => keyOf(p.code)))));
    const norm = (v: unknown) => keyOf(String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
    const qn = norm(q);
    const found = products
      .filter((p) => p?.codigo && p?.nombre && (norm(p.nombre).includes(qn) || norm(p.codigo).includes(qn)))
      .map((p) => ({
        code: String(p.codigo),
        name: String(p.nombre).trim(),
        active: String(p.estado || "").toUpperCase() !== "I",
        inList: inList.has(keyOf(p.codigo)),
      }))
      .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, "es"))
      .slice(0, 20);
    return { company, fresh, products: found };
  }

  /** Catálogo de la empresa; si todavía no existe, se crea con el listado inicial. */
  async getCatalog(companyRaw: unknown) {
    const company = companyOf(companyRaw);
    let doc = await models.inventoryCatalogs.findOne({ company }).lean();
    if (!doc) {
      await models.inventoryCatalogs.create(defaultCatalog(company)).catch((e: any) => {
        if (e?.code !== 11000) throw e; // otra petición lo creó al mismo tiempo
      });
      doc = await models.inventoryCatalogs.findOne({ company }).lean();
    }
    return catalogView(doc);
  }

  /** Ajustes: reemplaza el catálogo completo (bloques, categorías, productos y unidades). */
  async saveCatalog(body: any, user: string) {
    const company = companyOf(body?.company);
    const stored: any = await models.inventoryCatalogs.findOne({ company }).lean();

    // Si la pantalla manda con qué versión empezó a editar y otra persona guardó después, no se pisa.
    if (body?.baseUpdatedAt && stored?.updatedAt && new Date(body.baseUpdatedAt).getTime() !== new Date(stored.updatedAt).getTime()) {
      throw Object.assign(new Error("Otra persona guardó la lista mientras la editabas. Recarga la página para ver sus cambios y vuelve a hacer los tuyos."), { status: 409 });
    }

    const unitsIn: unknown[] = Array.isArray(body?.units) ? body.units : [];
    const units: string[] = [];
    for (const u of unitsIn) {
      const n = clean(u);
      if (n && !units.some((x) => keyOf(x) === keyOf(n))) units.push(n.slice(0, 20));
    }
    if (!units.length) throw badRequest("Deja al menos una unidad de medida.");
    if (units.length > INVENTORY_RULES.maxUnits) throw badRequest("Hay demasiadas unidades de medida.");

    const blocksIn: any[] = Array.isArray(body?.blocks) ? body.blocks : [];
    const blocks = INVENTORY_PRODUCT_BLOCKS.map((key) => {
      const b = blocksIn.find((x) => x?.key === key) || {};
      const title = clean(b.title) || INVENTORY_BLOCK_TITLES[key];
      if (title.length > 60) throw badRequest("El nombre del bloque es muy largo.");

      const catsIn: any[] = Array.isArray(b.categories) ? b.categories : [];
      if (catsIn.length > INVENTORY_RULES.maxCategories) throw badRequest(`Hay demasiadas categorías en ${title}.`);
      const catNames = new Set<string>();
      const codes = new Set<string>();
      let total = 0;
      const categories = catsIn.map((cat) => {
        const name = nameOf(cat?.name, `una categoría de ${title}`);
        if (catNames.has(keyOf(name))) throw badRequest(`La categoría "${name}" está repetida en ${title}.`);
        catNames.add(keyOf(name));
        const prodsIn: any[] = Array.isArray(cat?.products) ? cat.products : [];
        total += prodsIn.length;
        if (total > INVENTORY_RULES.maxProductsPerBlock) throw badRequest(`Hay demasiados productos en ${title}.`);
        const products = prodsIn.map((p) => {
          const pname = nameOf(p?.name, `un producto de ${name}`);
          const code = clean(p?.code).slice(0, 30);
          if (!code) throw badRequest(`Falta el código de "${pname}".`);
          if (codes.has(keyOf(code))) throw badRequest(`El código ${code} está repetido en ${title}.`);
          codes.add(keyOf(code));
          const unit = units.find((u) => keyOf(u) === keyOf(clean(p?.unit))) || units[0];
          return { code, name: pname, unit };
        });
        return { name, products };
      });
      return { key, title, categories };
    });

    // Un código con información (fichas de producción o tomas) no se borra ni se le cambia el código.
    const storedCodes = new Map<string, string>(); // key → código guardado
    for (const b of stored?.blocks || []) for (const c of b.categories || []) for (const p of c.products || []) storedCodes.set(keyOf(p.code), p.code);
    const newKeys = new Set(blocks.flatMap((b) => b.categories.flatMap((c) => c.products.map((p) => keyOf(p.code)))));
    const removed = [...storedCodes.entries()].filter(([k]) => !newKeys.has(k)).map(([, code]) => code);
    const withHistory = await this.codesWithHistory(company, removed);
    if (withHistory.length) {
      throw badRequest(
        `Estos productos ya tienen fichas de producción o tomas de inventario y no se pueden borrar ni cambiar de código: ${withHistory.join(", ")}. ` +
          `Déjalos en la lista (o vuelve a poner su código) y guarda de nuevo.`
      );
    }

    // Producto terminado = lista de la tablet de producción: cada código debe existir en Contífico.
    const ptCodes = blocks
      .find((b) => b.key === "pt")!
      .categories.flatMap((c) => c.products.map((p) => p.code));
    const missing = await this.codesMissingInContifico(company, ptCodes);
    const storedPtKeys = new Set(
      ((stored?.blocks || []).find((b: any) => b.key === "pt")?.categories || []).flatMap((c: any) => (c.products || []).map((p: any) => keyOf(p.code)))
    );
    const newPtCodes = ptCodes.filter((c) => !storedPtKeys.has(keyOf(c)));
    if (missing === null && newPtCodes.length) {
      throw Object.assign(
        new Error(`Contífico no responde y no se pueden revisar los códigos nuevos (${newPtCodes.join(", ")}). Intenta de nuevo en unos minutos.`),
        { status: 503 }
      );
    }
    if (missing && missing.length) {
      const empresa = company === "nicole" ? "Nicole" : "Sucrée";
      throw badRequest(
        `Estos códigos de Producto terminado no existen en Contífico de ${empresa}: ${missing.join(", ")}. ` +
          `Copia el código tal cual está en Contífico (o quita el producto) y vuelve a guardar.`
      );
    }

    const doc = await models.inventoryCatalogs
      .findOneAndUpdate(
        { company },
        { $set: { blocks, units, productMeta: this.normalizeMeta(body?.productMeta, stored?.productMeta, ptCodes), updatedBy: user } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      )
      .lean();
    clearMasterListCache(company); // la lista cambió: las pantallas la leen de nuevo
    return {
      ...catalogView(doc),
      aviso:
        missing === null && ptCodes.length
          ? "Guardado, pero Contífico no respondió y no se pudieron revisar los códigos. Revísalos cuando vuelva."
          : null,
    };
  }

  /** De los códigos dados, los que ya aparecen en fichas de producción o en tomas de inventario. */
  private async codesWithHistory(company: InventoryCompany, codes: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const code of codes) {
      const re = new RegExp(`^${escapeRe(code.trim())}$`, "i");
      const [entry, count] = await Promise.all([
        models.productionEntries.exists({ company, "items.code": re }),
        models.inventoryCounts.exists({ company, $or: [{ "pt.items.code": re }, { "pp.items.code": re }, { "mp.items.code": re }] }),
      ]);
      if (entry || count) out.push(code);
    }
    return out;
  }

  /**
   * Fichas aparte (activo, entero, rendimiento) de Producto terminado.
   * Si la pantalla no las manda (versión anterior de la app), se conservan las guardadas.
   * Solo quedan fichas de códigos que siguen en la lista.
   */
  private normalizeMeta(incoming: unknown, storedMeta: any[] | undefined, ptCodes: string[]) {
    const ptByKey = new Map(ptCodes.map((c) => [keyOf(c), c]));
    const source: any[] = Array.isArray(incoming) ? incoming : storedMeta || [];
    const fromBody = Array.isArray(incoming);
    const seen = new Set<string>();
    const meta: Array<{ code: string; active: boolean; whole: boolean; yieldPortions?: number; yieldPortionCode?: string }> = [];
    for (const m of source) {
      const k = keyOf(clean(m?.code));
      if (!k || !ptByKey.has(k) || seen.has(k)) continue;
      seen.add(k);
      const y = m?.yield ?? (m?.yieldPortions ? { portions: m.yieldPortions, portionCode: m.yieldPortionCode } : null);
      meta.push({ code: ptByKey.get(k)!, active: m?.active !== false, whole: !!m?.whole, ...(y ? { yieldPortions: y.portions, yieldPortionCode: y.portionCode } : {}) });
    }
    const activeKeys = new Set(ptCodes.map(keyOf).filter((k) => meta.find((m) => keyOf(m.code) === k)?.active !== false));
    const wholeKeys = new Set(meta.filter((m) => m.whole).map((m) => keyOf(m.code)));
    for (const m of meta) {
      if (m.yieldPortions === undefined && m.yieldPortionCode === undefined) continue;
      const portionKey = keyOf(clean(m.yieldPortionCode));
      const ok =
        m.whole &&
        Number.isInteger(Number(m.yieldPortions)) && Number(m.yieldPortions) >= 1 && Number(m.yieldPortions) <= 500 &&
        ptByKey.has(portionKey) && portionKey !== keyOf(m.code) && activeKeys.has(portionKey) && !wholeKeys.has(portionKey);
      if (!ok) {
        // Lo que manda la pantalla se valida con un mensaje; lo guardado que quedó inválido (por ejemplo, la
        // porción se borró de la lista) se descarta en silencio para no bloquear el guardado.
        if (fromBody) throw badRequest(`Revisa el rendimiento de ${m.code}: debe ser un número entero de porciones de un producto activo de Producto terminado que no sea entero.`);
        delete m.yieldPortions;
        delete m.yieldPortionCode;
        continue;
      }
      m.yieldPortions = Number(m.yieldPortions);
      m.yieldPortionCode = ptByKey.get(portionKey)!;
    }
    return meta;
  }

  /**
   * Revisar diferencias (lista maestra P1e, solo lectura): productos que las islas de la empresa tienen
   * configurados como Producción (no suministros) o que se vendieron en los últimos 30 días, y que no
   * están en Producto terminado. También avisa lo que está desactivado en la lista pero configurado en
   * una isla. No escribe nada en las islas.
   */
  async catalogDifferences(companyRaw: unknown) {
    const company = companyOf(companyRaw);
    await this.getCatalog(company); // crea el catálogo si no existe
    const doc: any = await models.inventoryCatalogs.findOne({ company }).lean();
    const pt = (doc?.blocks || []).find((b: any) => b.key === "pt");
    const inList = new Map<string, { code: string; name: string }>();
    for (const c of pt?.categories || []) for (const p of c.products || []) inList.set(keyOf(p.code), { code: p.code, name: p.name });
    const inactive = new Set((doc?.productMeta || []).filter((m: any) => m.active === false).map((m: any) => keyOf(m.code)));
    const ignored = new Map<string, any>((doc?.notProduced || []).map((n: any) => [n.key, n]));

    // Contífico: id → producto, nombre → código. Si no responde, se cruza solo por nombre y se avisa.
    let contificoOk = true;
    const byId = new Map<string, any>();
    const codeByName = new Map<string, string>();
    const byCode = new Map<string, any>();
    try {
      const products: any[] = (await this.contifico[company].getCachedProducts()) || [];
      if (!products.length) contificoOk = false;
      for (const p of products) {
        if (p?.id) byId.set(String(p.id), p);
        if (p?.codigo) byCode.set(keyOf(p.codigo), p);
        if (p?.nombre && p?.codigo) codeByName.set(normalizeString(String(p.nombre)), p.codigo);
      }
    } catch {
      contificoOk = false;
    }

    type Diff = { key: string; name: string; code: string | null; kind: string; branches: string[]; sold: number; contificoInactive: boolean };
    const diffs = new Map<string, Diff>();
    const add = (name: string, code: string | null, kind: string, branch: string | null, sold: number) => {
      const key = code ? `c:${keyOf(code)}` : `n:${normalizeString(name)}`;
      const d = diffs.get(key) || { key, name, code, kind, branches: [], sold: 0, contificoInactive: false };
      if (branch && !d.branches.includes(branch)) d.branches.push(branch);
      d.sold += sold;
      if (code && String(byCode.get(keyOf(code))?.estado || "").toUpperCase() === "I") d.contificoInactive = true;
      diffs.set(key, d);
    };
    let matched = 0;

    // 1) Lo que las islas de la empresa tienen configurado como Producción (sin suministros).
    const branches = ((await models.branches.find({ isActive: { $ne: false } }).select("name company").lean()) as any[])
      .filter((b) => (normalizeCompany(b.company) || "nicole") === company && !isCdpBranch(b.name))
      .map((b) => b.name as string);
    const objectives = branches.length
      ? ((await models.posStockObjectives
          .find({ branch: { $in: branches }, isGeneral: { $ne: true } })
          .select("branch productName contificoId")
          .lean()) as any[])
      : [];
    for (const o of objectives) {
      const prod = o.contificoId ? byId.get(String(o.contificoId)) : null;
      const code = prod?.codigo || codeByName.get(normalizeString(String(o.productName || ""))) || null;
      if (code && inList.has(keyOf(code))) {
        if (inactive.has(keyOf(code))) add(inList.get(keyOf(code))!.name, inList.get(keyOf(code))!.code, "desactivado", o.branch, 0);
        else matched += 1;
        continue;
      }
      add(String(o.productName || ""), code, code ? "falta" : "sin-codigo", o.branch, 0);
    }

    // 2) Lo vendido en pedidos de la app de los últimos 30 días (sin reposiciones internas ni delivery).
    const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    const sourceFilter = company === "sucree" ? { contificoSource: "sucree" } : { contificoSource: { $ne: "sucree" } };
    const sold = (await models.orders.aggregate([
      { $match: { ...sourceFilter, createdAt: { $gte: since }, salesChannel: { $nin: RESTOCK_CHANNELS } } },
      { $unwind: "$products" },
      { $group: { _id: "$products.contifico_id", name: { $first: "$products.name" }, qty: { $sum: "$products.quantity" } } },
      { $sort: { qty: -1 } },
      { $limit: 300 },
    ])) as any[];
    for (const s of sold) {
      const name = String(s.name || "");
      if (!s._id || /delivery|env[ií]o/i.test(name)) continue;
      const prod = byId.get(String(s._id));
      const code = prod?.codigo || null;
      if (!code || inList.has(keyOf(code))) continue;
      add(prod?.nombre || name, code, "falta", null, Number(s.qty) || 0);
    }

    const all = Array.from(diffs.values());
    const pending = all.filter((d) => !ignored.has(d.key)).sort((a, b) => b.branches.length - a.branches.length || b.sold - a.sold);
    const marked = all.filter((d) => ignored.has(d.key)).map((d) => ({ ...d, markedBy: ignored.get(d.key)?.by || "" }));
    return { company, contificoOk, branches, matched, pending, marked };
  }

  /** Revisar diferencias: marcar / desmarcar "no se produce en planta". */
  async markNotProduced(body: any, user: string) {
    const company = companyOf(body?.company);
    const key = clean(body?.key).slice(0, 120);
    if (!/^(c|n):/.test(key)) throw badRequest("Producto no válido.");
    if (body?.ignore === false) {
      await models.inventoryCatalogs.updateOne({ company }, { $pull: { notProduced: { key } } });
    } else {
      await models.inventoryCatalogs.updateOne({ company }, { $pull: { notProduced: { key } } });
      await models.inventoryCatalogs.updateOne(
        { company },
        { $push: { notProduced: { key, label: clean(body?.label).slice(0, 120), by: user, at: new Date() } } }
      );
    }
    return this.catalogDifferences(company);
  }

  /** Utensilios activos de la empresa, con su foto. */
  private async utensils(company: InventoryCompany) {
    const list = (await models.inventoryUtensils
      .find({ company, active: true })
      .sort({ createdAt: 1 })
      .select("name photo createdAt")
      .lean()) as any[];
    return list.map((u) => ({ id: String(u._id), name: u.name, photo: u.photo }));
  }

  private countView(c: any, weekOf: string, company: InventoryCompany) {
    const block = (k: InventoryBlock) => {
      const b = c?.[k] || {};
      return {
        status: b.status === "closed" ? "closed" : "open",
        items: (b.items || []).map((i: any) =>
          k === "ut"
            ? { utensilId: String(i.utensil), name: i.name, quantity: i.quantity }
            : { code: i.code, name: i.name, category: i.category, quantity: i.quantity, unit: i.unit }
        ),
        closedAt: b.closedAt || null,
        closedBy: b.closedBy || null,
        reopenedAt: b.reopenedAt || null,
        reopenedBy: b.reopenedBy || null,
      };
    };
    return {
      company,
      weekOf,
      responsible: c?.responsible || "",
      pt: block("pt"),
      pp: block("pp"),
      mp: block("mp"),
      ut: block("ut"),
    };
  }

  /** Última toma de la empresa (la vigente), o null si nunca se hizo una. */
  private async latest(company: InventoryCompany) {
    return (await models.inventoryCounts.findOne({ company }).sort({ weekOf: -1 }).lean()) as any;
  }

  /**
   * Toma que se puede editar hoy. Si la última toma es de un día anterior, ya no se edita:
   * hay que empezar una nueva con el botón. Si nunca hubo una toma, se trabaja en la de hoy.
   */
  private async editableDay(company: InventoryCompany) {
    const today = todayStr();
    const last = await this.latest(company);
    if (last && last.weekOf !== today) {
      throw badRequest(
        isCountDay(today)
          ? `La toma del ${dm(last.weekOf)} ya no se puede modificar. Empieza una nueva toma de inventario.`
          : `La toma del ${dm(last.weekOf)} ya no se puede modificar. ${NOT_COUNT_DAY}`
      );
    }
    if (!last && !isCountDay(today)) throw badRequest(NOT_COUNT_DAY);
    return today;
  }

  /** Toma vigente + utensilios + conteos de utensilios de las tomas anteriores. */
  async getWeek(companyRaw: unknown) {
    const company = companyOf(companyRaw);
    const today = todayStr();
    const [last, utensils] = await Promise.all([this.latest(company), this.utensils(company)]);
    const weekOf: string = last?.weekOf || today;
    const previous = await models.inventoryCounts
      .find({ company, weekOf: { $lt: weekOf } })
      .sort({ weekOf: -1 })
      .limit(INVENTORY_RULES.historyWeeks)
      .select("weekOf ut.items")
      .lean();
    const history = (previous as any[])
      .reverse()
      .map((c) => ({
        weekOf: c.weekOf,
        utensils: Object.fromEntries((c.ut?.items || []).map((i: any) => [String(i.utensil), i.quantity])),
      }));
    const editable = weekOf === today && (!!last || isCountDay(today));
    return {
      today,
      weekOf,
      editable,
      canStartNew: !editable && isCountDay(today),
      /** Hoy es lunes (día de toma). */
      countDay: isCountDay(today),
      /** Ya existe al menos una toma de la empresa. */
      hasCount: !!last,
      count: this.countView(last, weekOf, company),
      utensils,
      history,
    };
  }

  /** Empieza una toma nueva hoy (solo si la última es de un día anterior). */
  async startNew(body: any) {
    const company = companyOf(body?.company);
    const today = todayStr();
    const last = await this.latest(company);
    if ((!last || last.weekOf !== today) && !isCountDay(today)) throw badRequest(NOT_COUNT_DAY);
    if (!last || last.weekOf !== today) {
      await models.inventoryCounts.create({ company, weekOf: today }).catch((e: any) => {
        if (e?.code !== 11000) throw e; // otra persona la empezó al mismo tiempo
      });
    }
    return this.getWeek(company);
  }

  /** Guarda lo contado en un bloque (reemplaza la lista del bloque). */
  async saveBlock(blockRaw: unknown, body: any, user: string) {
    const company = companyOf(body?.company);
    const block = blockOf(blockRaw);
    const weekOf = await this.editableDay(company);
    const itemsIn: any[] = Array.isArray(body?.items) ? body.items : [];

    let items: any[];
    if (block === "ut") {
      const active = await models.inventoryUtensils.find({ company, active: true }).select("name").lean();
      const byId = new Map((active as any[]).map((u) => [String(u._id), u.name]));
      const seen = new Set<string>();
      items = itemsIn.map((i) => {
        const id = String(i?.utensilId || "");
        if (!byId.has(id)) throw badRequest("Hay un utensilio que ya no existe. Recarga la página.");
        if (seen.has(id)) throw badRequest("Hay un utensilio repetido.");
        seen.add(id);
        return { utensil: new Types.ObjectId(id), name: byId.get(id), quantity: quantityOf(i?.quantity, true) };
      });
    } else {
      const catalog = await this.getCatalog(company);
      const cat = catalog.blocks.find((b) => b.key === block)!;
      const byCode = new Map<string, { code: string; name: string; unit: string; category: string }>();
      for (const c of cat.categories) for (const p of c.products) byCode.set(keyOf(p.code), { ...p, category: c.name });
      const seen = new Set<string>();
      items = itemsIn.map((i) => {
        const p = byCode.get(keyOf(clean(i?.code)));
        if (!p) throw badRequest(`El producto ${clean(i?.code)} ya no está en el catálogo. Recarga la página.`);
        const unit = (catalog.units as string[]).find((u) => keyOf(u) === keyOf(clean(i?.unit))) || p.unit;
        const k = `${keyOf(p.code)}|${keyOf(unit)}`;
        if (seen.has(k)) throw badRequest(`"${p.name}" está repetido con la misma unidad.`);
        seen.add(k);
        return { code: p.code, name: p.name, category: p.category, quantity: quantityOf(i?.quantity, false), unit };
      });
    }

    const set: Record<string, unknown> = { [`${block}.items`]: items, [`${block}.updatedBy`]: user };
    const responsible = clean(body?.responsible).slice(0, 60);
    if (responsible) set.responsible = responsible;

    // Solo se escribe si el bloque no está cerrado.
    const filter = { company, weekOf, [`${block}.status`]: { $ne: "closed" } };
    try {
      const doc = await models.inventoryCounts
        .findOneAndUpdate(filter, { $set: set }, { upsert: true, new: true })
        .lean();
      return this.countView(doc, weekOf, company);
    } catch (e: any) {
      // El upsert choca con el índice único cuando la toma existe y el bloque está cerrado.
      if (e?.code === 11000) throw badRequest("Este bloque ya está cerrado y no se puede editar.");
      throw e;
    }
  }

  /** Cierra un bloque de la toma de hoy (se puede reabrir hasta la medianoche). */
  async closeBlock(blockRaw: unknown, body: any, user: string) {
    const company = companyOf(body?.company);
    const block = blockOf(blockRaw);
    const weekOf = await this.editableDay(company);
    const current = (await models.inventoryCounts.findOne({ company, weekOf }).lean()) as any;
    if (!current?.[block]?.items?.length) throw badRequest("No hay nada contado en este bloque todavía.");
    if (current[block].status === "closed") return this.countView(current, weekOf, company);
    const doc = await models.inventoryCounts
      .findOneAndUpdate(
        { company, weekOf },
        { $set: { [`${block}.status`]: "closed", [`${block}.closedAt`]: new Date(), [`${block}.closedBy`]: user } },
        { new: true }
      )
      .lean();
    return this.countView(doc, weekOf, company);
  }

  /** Reabre un bloque cerrado para corregirlo. Solo el mismo día de la toma. */
  async reopenBlock(blockRaw: unknown, body: any, user: string) {
    const company = companyOf(body?.company);
    const block = blockOf(blockRaw);
    const weekOf = await this.editableDay(company);
    const current = (await models.inventoryCounts.findOne({ company, weekOf }).lean()) as any;
    if (!current || current[block]?.status !== "closed") return this.countView(current, weekOf, company);
    const doc = await models.inventoryCounts
      .findOneAndUpdate(
        { company, weekOf },
        { $set: { [`${block}.status`]: "open", [`${block}.reopenedAt`]: new Date(), [`${block}.reopenedBy`]: user } },
        { new: true }
      )
      .lean();
    return this.countView(doc, weekOf, company);
  }

  /** Registra un utensilio nuevo con su foto (obligatoria). */
  async createUtensil(body: any, user: string) {
    const company = companyOf(body?.company);
    const name = nameOf(body?.name, "el utensilio");
    const photo = body?.photo;
    if (typeof photo !== "string" || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(photo)) {
      throw badRequest("Falta la foto del utensilio.");
    }
    if (photo.length > INVENTORY_RULES.maxPhotoChars) throw badRequest("La foto es demasiado grande. Tómala de nuevo.");

    const nameKey = keyOf(name);
    const existing = (await models.inventoryUtensils.findOne({ company, nameKey }).lean()) as any;
    if (existing?.active) throw badRequest(`Ya existe un utensilio llamado "${existing.name}".`);
    const doc = existing
      ? await models.inventoryUtensils.findByIdAndUpdate(
          existing._id,
          { $set: { name, photo, active: true, createdBy: user } },
          { new: true }
        )
      : await models.inventoryUtensils.create({ company, name, nameKey, photo, createdBy: user });
    return { id: String(doc!._id), name: doc!.name, photo: doc!.photo };
  }
}

export const inventoryService = new InventoryService();
