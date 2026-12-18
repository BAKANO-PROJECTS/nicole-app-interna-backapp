import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { models } from "../../models";
import { inventoryMovementService as inventory } from "../inventory-movement.service";
import { normalizeString } from "../../utils/string.utils";
import { INVENTORY_COMPANIES, InventoryCompany } from "../../config/inventory.config";

const schema = {
  marca: z.enum(["nicole", "sucree", "todas"]).default("todas"),
  desde: z.string().date().optional().describe("Fecha de la toma inicial (AAAA-MM-DD). Sin fecha, el último periodo con dos tomas."),
  hasta: z.string().date().optional().describe("Fecha de la toma siguiente. Si se especifica, se valida contra la fecha real."),
  abierta: z.boolean().default(false).describe("Usa la toma más reciente hasta ahora, sin inventar un conteo final."),
  producto: z.string().trim().min(1).max(120).optional().describe("Nombre parcial, código o código de torta entera."),
  categoria: z.string().trim().min(1).max(100).optional(),
  filtro: z.enum(["todos", "faltantes", "sobrantes", "diferencias", "sin_recibir", "con_nota"]).default("todos"),
  diario: z.boolean().default(false).describe("Incluye producción, salidas y saldo por día de cada producto."),
  pagina: z.number().int().min(1).max(10000).default(1),
  limite: z.number().int().min(1).max(40).default(20).describe("Productos por página y por marca. Los totales incluyen todas las páginas."),
};
type Params = z.infer<z.ZodObject<typeof schema>>;
type Movement = Extract<Awaited<ReturnType<typeof inventory.getMovement>>, { empty: false }>;
type Note = { code: string; comment: string };
const round = (n: number) => Math.round(n * 1000) / 1000;
const sum = (ns: number[]) => round(ns.reduce((a, b) => a + b, 0));
const ec = (date: Date | null) => date ? new Date(+date - 18000000).toISOString().slice(0, 19) + "-05:00" : null;

export function movementReport(d: Movement, notes: Note[], args: Params) {
  const comments = new Map(notes.map(n => [normalizeString(n.code), n.comment]));
  const rows = d.categories.flatMap(c => c.products.map(p => {
    const produccion = sum(p.produced), a_islas = sum(p.toIslands), a_pedidos = sum(p.toOrders);
    const esperado = round(p.start + produccion - a_islas - a_pedidos);
    const diferencia = d.open || p.counted === null ? null : round(p.counted - esperado);
    const enviado_marcado = p.islandsReceivedSent;
    const recibido = p.islandsReceived;
    const no_llego = Math.max(0, round(enviado_marcado - recibido));
    const nota = comments.get(normalizeString(p.code));
    return {
      categoria: c.name, codigo: p.code, producto: p.name, unidad: p.unit, en_catalogo: p.inCatalog,
      enteros: p.wholeCakeCodes, inicial: p.start, produccion, a_islas, a_pedidos,
      enviado_marcado, recibido, no_llego, esperado, contado: d.open ? null : p.counted, diferencia, nota,
      source: p,
    };
  }));
  const q = normalizeString(args.producto || "");
  const category = normalizeString(args.categoria || "");
  const filtered = rows.filter(r => {
    if (q && ![r.codigo, r.producto, ...r.enteros].some(v => normalizeString(v).includes(q))) return false;
    if (category && !normalizeString(r.categoria).includes(category)) return false;
    switch (args.filtro) {
      case "faltantes": return (r.diferencia ?? 0) < 0;
      case "sobrantes": return (r.diferencia ?? 0) > 0;
      case "diferencias": return !!r.diferencia;
      case "sin_recibir": return r.no_llego > 0;
      case "con_nota": return !!r.nota;
      default: return true;
    }
  });
  function totals(group: typeof rows) {
    const total = (key: "inicial" | "produccion" | "a_islas" | "a_pedidos" | "recibido" | "no_llego" | "esperado" | "enviado_marcado") =>
      sum(group.map(r => r[key]));
    return {
      productos: group.length, inicial: total("inicial"), produccion: total("produccion"), a_islas: total("a_islas"),
      a_pedidos: total("a_pedidos"), enviado_marcado: total("enviado_marcado"), recibido: total("recibido"),
      no_llego: total("no_llego"), esperado: total("esperado"),
      contado: d.open ? null : sum(group.map(r => r.contado ?? 0)),
      faltan: d.open ? null : sum(group.map(r => Math.max(0, -(r.diferencia ?? 0)))),
      sobran: d.open ? null : sum(group.map(r => Math.max(0, r.diferencia ?? 0))),
      diferencia: d.open ? null : sum(group.map(r => r.diferencia ?? 0)),
    };
  }
  const size = args.diario ? Math.min(args.limite, Math.max(1, Math.floor(100 / d.days.length))) : args.limite;
  const offset = (args.pagina - 1) * size;
  const productos = filtered.slice(offset, offset + size).map(({ source, ...row }) => {
    if (!args.diario) return row;
    let saldo = row.inicial;
    const dias = d.days.map((fecha, i) => {
      const produccion = source.produced[i], a_islas = source.toIslands[i], a_pedidos = source.toOrders[i];
      saldo = round(saldo + produccion - a_islas - a_pedidos);
      return { fecha, produccion, a_islas, a_pedidos, saldo };
    });
    return { ...row, dias };
  });
  return {
    marca: d.company, periodo: { desde: d.from, hasta: d.to, abierto: d.open,
      inicio_ec: ec(d.startAt), fin_ec: ec(d.endAt), bloque_inicial_cerrado: d.startClosed, bloque_final_cerrado: d.endClosed,
      responsable_inicio: d.responsibleFrom, responsable_fin: d.responsibleTo || null },
    avisos: [
      ...(d.open ? ["Periodo abierto. Aún no hay conteo final ni diferencias."] : []),
      ...(!d.startClosed || d.endClosed === false ? ["Para un bloque sin cierre se usa la hora de creación de la toma."] : []),
      ...(d.unmatched.lines ? ["Hay despachos sin correspondencia en el catálogo. No se restan del saldo."] : []),
    ],
    totales: totals(filtered),
    por_unidad: [...new Set(filtered.map(p => p.unidad))].map(unidad =>
      ({ unidad, ...totals(filtered.filter(r => r.unidad === unidad)) })),
    periodo_completo: { enteros_convertidos: d.wholeCakes.cakes, porciones: d.wholeCakes.portions,
      sin_vincular: { lineas: d.unmatched.lines, unidades: d.unmatched.units, ejemplos: d.unmatched.names } },
    pagina: args.pagina, limite: size, siguiente: offset + size < filtered.length ? args.pagina + 1 : null,
    productos,
  };
}

async function forCompany(marca: InventoryCompany, args: Params) {
  const { periods } = await inventory.getPeriods(marca);
  if (!periods.length) return { marca, sin_toma: true, aviso: "No hay tomas para esta marca." };
  const start = args.desde || (args.hasta ? periods.find(p => p.to === args.hasta)?.from
    : args.abierta ? periods[0].from : (periods.find(p => !p.open) || periods[0]).from);
  if (!start) return { marca, error: "No hay un periodo con ese fin. Consulta listar_tomas_inventario." };
  const data = await inventory.getMovement(marca, start);
  if (data.empty) return { marca, sin_toma: true };
  if ((args.abierta && !data.open) || (args.hasta && data.to !== args.hasta)) {
    return { marca, error: "Las fechas deben corresponder a tomas consecutivas. Consulta listar_tomas_inventario.",
      desde: data.from, hasta_real: data.to, abierto: data.open };
  }
  const notes = await models.inventoryMovementNotes.find({ company: marca, from: data.from }).select("code comment -_id").lean<Note[]>();
  return movementReport(data, notes, args);
}

export function registerMovementTools(server: McpServer) {
  (server as any).registerTool("movimiento_inventario", {
    title: "Movimiento de inventario de producto terminado",
    description: "Misma pantalla Movimiento de inventario de la app. Cruza dos tomas consecutivas con producción, despachos a islas y pedidos, recepción, conversiones, notas, faltantes y sobrantes. Usa listar_tomas_inventario para elegir fechas. Consulta diario por producto. Cada marca lleva sus propios cortes.",
    inputSchema: schema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async (args: Params) => {
    if ((args.hasta && args.abierta) || (args.desde && args.hasta && args.desde >= args.hasta)) {
      return { isError: true, content: [{ type: "text", text: "Usa una toma final posterior a la inicial o solicita el periodo abierto sin fecha final." }] };
    }
    const companies = args.marca === "todas" ? INVENTORY_COMPANIES : [args.marca];
    const marcas = await Promise.all(companies.map(async marca => {
      try { return await forCompany(marca, args); }
      catch (e: any) { return { marca, error: e?.status === 400 ? e.message : "No se pudo leer el movimiento de esta marca." }; }
    }));
    return {
      isError: marcas.every(m => "error" in m),
      content: [{ type: "text", text: JSON.stringify({
        criterio: "Esperado = inicial + producción − islas − pedidos. Diferencia = contado − esperado. No llegó solo compara recepciones ya marcadas y no se resta dos veces. Los totales aplican al filtro y todas sus páginas. Para unidades distintas consulta por_unidad.",
        marcas,
      }) }],
    };
  });
}
