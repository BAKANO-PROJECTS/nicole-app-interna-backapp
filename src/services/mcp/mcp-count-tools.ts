import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { INVENTORY_BLOCKS, INVENTORY_MOVEMENT_START, WHOLE_CAKE_PORTIONS, InventoryBlock, InventoryCompany } from "../../config/inventory.config";
import { models } from "../../models";
import type { IInventoryCount } from "../../models/inventory-count.model";
import type { IInventoryCatalog } from "../../models/inventory-catalog.model";
import { codeKey } from "../../utils/code-key";
import { buildWholeLinks, wholeRules } from "../../utils/whole-cake";

const marca = z.enum(["nicole", "sucree"]);
const fecha = z.string().date().describe("Fecha de la toma en Ecuador (AAAA-MM-DD)");
const pagina = {
  pagina: z.number().int().positive().default(1),
  limite: z.number().int().min(1).max(100).default(50),
};
const filtros = {
  marca, ...pagina,
  bloque: z.enum(["pt", "pp", "mp", "ut"]).optional().describe("pt terminado, pp en proceso, mp materia prima e insumos, ut utensilios"),
  codigo: z.string().trim().min(1).max(100).optional().describe("Código exacto o id de utensilio"),
  nombre: z.string().trim().min(1).max(100).optional().describe("Parte del nombre, sin distinguir tildes ni mayúsculas"),
};
const esquema = z.object(filtros);
type Filtros = z.infer<typeof esquema>;
type Base = { bloque: InventoryBlock; codigo: string; nombre: string; categoria: string; unidad: string };
type Linea = Base & { cantidad: number };
const texto = (s: string) => codeKey(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const json = (data: unknown) => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
const error = (mensaje: string) => ({ ...json({ error: mensaje }), isError: true });

function filtrar(row: Base, f: Filtros) {
  return (!f.bloque || row.bloque === f.bloque)
    && (!f.codigo || codeKey(row.codigo) === codeKey(f.codigo))
    && (!f.nombre || texto(row.nombre).includes(texto(f.nombre)));
}

function paginar<T>(filas: T[], { pagina, limite }: Pick<Filtros, "pagina" | "limite">) {
  const inicio = (pagina - 1) * limite;
  return { total: filas.length, pagina, limite, hay_mas: inicio + limite < filas.length, filas: filas.slice(inicio, inicio + limite) };
}

function estados(c: IInventoryCount) {
  return Object.fromEntries(INVENTORY_BLOCKS.map(b => [b, c[b]?.status ?? null]));
}

// Solo los campos de la toma física. Nunca se lee la ficha con foto del utensilio.
async function toma(company: InventoryCompany, weekOf?: string): Promise<IInventoryCount | null> {
  return models.inventoryCounts.findOne({ company, ...(weekOf ? { weekOf } : {}) })
    .sort({ weekOf: -1 })
    .select("weekOf pt.status pt.items pp.status pp.items mp.status mp.items ut.status ut.items")
    .lean<IInventoryCount | null>();
}

function lineas(c: IInventoryCount): Linea[] {
  const filas: Linea[] = [];
  for (const bloque of INVENTORY_BLOCKS) {
    if (bloque === "ut") {
      for (const u of c.ut?.items ?? []) filas.push({
        bloque, codigo: String(u.utensil), nombre: u.name, categoria: "Utensilios", unidad: "unid.", cantidad: u.quantity,
      });
    } else {
      for (const p of c[bloque]?.items ?? []) filas.push({
        bloque, codigo: p.code, nombre: p.name, categoria: p.category, unidad: p.unit, cantidad: p.quantity,
      });
    }
  }
  return filas;
}

function comparar(a: IInventoryCount, b: IInventoryCount, f: Filtros) {
  const pares = new Map<string, { inicial?: Linea; final?: Linea }>();
  for (const [lado, doc] of [["inicial", a], ["final", b]] as const) {
    for (const item of lineas(doc)) {
      // Un mismo código puede contarse a la vez en kg, gramos y bolsas.
      const clave = JSON.stringify([item.bloque, codeKey(item.codigo), codeKey(item.unidad)]);
      const par = pares.get(clave) ?? {};
      par[lado] = item;
      pares.set(clave, par);
    }
  }
  return Array.from(pares.values()).flatMap(({ inicial, final }) => {
    if (!(inicial && filtrar(inicial, f)) && !(final && filtrar(final, f))) return [];
    const { bloque, codigo, nombre, unidad, categoria } = (final ?? inicial)!;
    return [{
      bloque, codigo, nombre, unidad, categoria,
      nombre_anterior: inicial && inicial.nombre !== nombre ? inicial.nombre : undefined,
      inicial: inicial?.cantidad ?? null, final: final?.cantidad ?? null,
      diferencia: inicial && final ? Math.round((final.cantidad - inicial.cantidad) * 1000) / 1000 : null,
    }];
  });
}

async function catalogo(f: Filtros & { solo_conversiones: boolean; cantidad_enteros: number }) {
  // getCatalog inicializa el catálogo en Mongo si falta. Aquí se consulta únicamente lo guardado.
  const company = f.marca;
  const doc = await models.inventoryCatalogs.findOne({ company }).select("blocks units productMeta").lean<IInventoryCatalog | null>();
  const meta = new Map((doc?.productMeta ?? []).map(m => [codeKey(m.code), m]));
  const lista = (doc?.blocks ?? []).flatMap(b => b.categories.flatMap(c => c.products.map(p => ({
    bloque: b.key, codigo: p.code, nombre: p.name, categoria: c.name, unidad: p.unit,
  }))));
  const pt = new Map(lista.filter(p => p.bloque === "pt").map(p => [codeKey(p.codigo), p]));
  const links = buildWholeLinks(WHOLE_CAKE_PORTIONS[company], doc?.productMeta);
  const rules = wholeRules(links, pt.keys());
  const enteros = new Set(links.map(l => codeKey(l.whole)));
  const filas: (Base & { activo: boolean; entero?: boolean; conversion?: unknown; enteros?: unknown[]; ficha?: unknown })[] = [];
  for (const p of lista) {
    if (!filtrar(p, f)) continue;
    if (p.bloque !== "pt") {
      if (!f.solo_conversiones) filas.push({ ...p, activo: true });
      continue;
    }
    const m = meta.get(codeKey(p.codigo));
    const r = rules.convert(p.codigo);
    const inversas = rules.wholesOf(p.codigo);
    if (f.solo_conversiones && !r && !inversas.length) continue;
    filas.push({
      ...p, activo: m?.active !== false, entero: enteros.has(codeKey(p.codigo)),
      ficha: m ? { entero: !!m.whole, codigo_porcion: m.yieldPortionCode ?? null, rendimiento: m.yieldPortions ?? null } : null,
      conversion: r ? {
        codigo_porcion: r.portion, nombre_porcion: pt.get(codeKey(r.portion))?.nombre,
        porciones_por_entero: r.factor, total_porciones: r.factor * f.cantidad_enteros,
        origen: m?.whole && m.yieldPortions && m.yieldPortionCode ? "ficha" : "tabla",
      } : null,
      enteros: inversas.map(w => ({
        codigo: w.whole, nombre: pt.get(codeKey(w.whole))?.nombre ?? null, porciones_por_entero: w.portions,
      })),
    });
  }
  if (!f.solo_conversiones && (!f.bloque || f.bloque === "ut")) {
    const utensilios = await models.inventoryUtensils.find({ company }).select("_id name active").sort({ name: 1, _id: 1 })
      .lean<Array<{ _id: unknown; name: string; active: boolean }>>();
    for (const u of utensilios) {
      const row: Base = { bloque: "ut", codigo: String(u._id), nombre: u.name, unidad: "unid.", categoria: "Utensilios" };
      if (filtrar(row, f)) filas.push({ ...row, activo: u.active !== false });
    }
  }
  return json({ marca: company, catalogo_guardado: !!doc, unidades: doc?.units ?? [], cantidad_enteros: f.cantidad_enteros, ...paginar(filas, f) });
}

export function registerCountTools(server: McpServer) {
  // Igual que el resto del MCP, evita que TypeScript expanda todos los tipos del SDK en cada registro.
  const registrar = (server as any).registerTool.bind(server);
  function tool<S extends z.ZodRawShape>(name: string, title: string, description: string, inputSchema: S,
    cb: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>) {
    registrar(name, { title, description, inputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }, cb);
  }

  tool("listar_tomas_inventario", "Tomas físicas y períodos de movimiento",
    "Fechas de las tomas y estado de cada bloque. El período de movimiento empieza en esa toma y termina en la siguiente. El último queda abierto aunque pt esté cerrado.",
    { marca, ...pagina, desde: fecha.optional(), hasta: fecha.optional() },
    async f => {
      if (f.desde && f.hasta && f.desde > f.hasta) return error("Desde debe ser anterior o igual a hasta.");
      const docs = await models.inventoryCounts.find({ company: f.marca }).sort({ weekOf: -1 })
        .select("weekOf pt.status pp.status mp.status ut.status").lean<IInventoryCount[]>();
      // Misma regla que getPeriods, también para el histórico. Filtrar después de enlazar los extremos.
      const filas = docs.map((c, i) => ({
        fecha: c.weekOf, bloques: estados(c),
        periodo_movimiento: c.weekOf < INVENTORY_MOVEMENT_START ? null : {
          inicio: c.weekOf, fin: docs[i - 1]?.weekOf ?? null, abierto: i === 0,
        },
      })).filter(c => (!f.desde || c.fecha >= f.desde) && (!f.hasta || c.fecha <= f.hasta));
      return json({ marca: f.marca, ...paginar(filas, f) });
    });

  tool("toma_inventario", "Detalle de una toma de inventario",
    "Cantidades físicas de producto terminado, en proceso, materia prima, insumos y utensilios. Sin fecha devuelve la toma más reciente. Incluye ceros registrados.",
    { ...filtros, fecha: fecha.optional() }, async f => {
      const c = await toma(f.marca, f.fecha);
      if (!c) return error("No se encontró la toma solicitada.");
      return json({ marca: f.marca, fecha: c.weekOf, bloques: estados(c), ...paginar(lineas(c).filter(x => filtrar(x, f)), f) });
    });

  tool("comparar_tomas_inventario", "Comparar dos conteos físicos",
    "Resta final menos inicial por bloque, código y unidad, sin calcular movimientos ni saldos teóricos. Una cantidad ausente deja la diferencia en null.",
    { ...filtros, desde: fecha, hasta: fecha }, async f => {
      if (f.desde >= f.hasta) return error("Selecciona dos fechas de toma en orden creciente.");
      const [a, b] = await Promise.all([toma(f.marca, f.desde), toma(f.marca, f.hasta)]);
      if (!a || !b) return error("No hay toma para " + (!a ? f.desde : f.hasta));
      return json({ marca: f.marca, desde: f.desde, hasta: f.hasta, bloques_iniciales: estados(a), bloques_finales: estados(b),
        ...paginar(comparar(a, b, f), f) });
    });

  tool("catalogo_inventario", "Catálogo y rendimientos de la lista maestra",
    "Productos y utensilios activos e inactivos. En pt muestra ficha y conversión vigente de entero a porciones, y los enteros asociados a cada porción. solo_conversiones devuelve ambos lados de las relaciones aplicables.",
    { ...filtros, solo_conversiones: z.boolean().default(false), cantidad_enteros: z.number().int().min(1).max(1000000).default(1) }, catalogo);
}
