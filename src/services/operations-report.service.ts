import { Resend } from "resend";
import { models } from "../models";
import { POSRestockService } from "./pos-restock.service";
import { ContificoService } from "./contifico.service";
import { normalizeString } from "../utils/string.utils";
import { buildContificoCategoryMaps, CategoryMaps, resolveProduct } from "../utils/contifico-categorias.util";
import { receptionDayOf, receptionCandidatesQuery } from "../utils/reception-day.util";
import { masterListService, usesMasterList } from "./master-list.service";
import { companyOfBranch } from "../utils/branch-company";

const FROM_ADDRESS = process.env.EMAIL_FROM || "Nicole Pastry Arts <app@nicole.com.ec>";

export interface OperationsProductRow {
  name: string;
  categoria: string | null; // tal cual Contífico (subcategorías de "Producto Venta")
  codigo: string | null; // código de Contífico: ordena Detalle del Día
  inicial: number | null; // con cuánto empezó el día (cierre anterior)
  recibido: number; // solo lo confirmado por la isla en Recepción Masiva
  recibidoOk: number; // confirmado en Recepción Masiva (el OK)
  recibidoSinOk: number; // despachado por producción pero SIN el OK de la isla
  // Todo lo que salió vendido: isla + combo o fuera de isla
  vendido: number | null;
  ventas: { isla: number; fueraIsla: number };
  bajas: number;
  deberiaQuedar: number | null; // inicial + recibido - vendido - bajas
  quedo: number | null; // lo que contó el cierre (stockFinal)
  // quedo - deberiaQuedar: negativo = FALTA producto (perdido o vendido sin
  // factura); positivo = SOBRA (recepción sin registrar o error de conteo)
  descuadre: number | null;
  ventaCierre: number | null; // venta implícita del cierre (dato de apoyo)
  pedidoFinal: number;
  pedidoAnterior: number | null; // pedido en el cierre de la jornada anterior
  motivosIncompleto: string[]; // con motivos no se calcula ni entra en totales
  // Lista maestra (P4b): solo para mostrar y ordenar; `name` sigue siendo la llave (notas, Excel, correo)
  supply?: boolean; // suministro de la isla: no entra en la cuenta
  masterName?: string;
  masterCategory?: string;
  masterCategoryIndex?: number;
  masterPosition?: number;
  masterInList?: boolean;
}

export interface OperationsBranchReport {
  branch: string;
  salesAvailable: boolean;
  hasClosing: boolean;
  /** Unidades despachadas por producción que la isla NO confirmó (sin OK). */
  sinOkTotal: number;
  totals: { vendido: number; ventaCierre: number; bajas: number; recibido: number; descuadre: number };
  products: OperationsProductRow[];
  losses: Array<{ productName: string; quantity: number; reason: string; category: string; masterName?: string; masterCategory?: string }>;
  /** Lista maestra (P4b): true = los productos traen nombre, categoría y orden de la lista de Ricardo. */
  master?: boolean;
  notasCredito: {
    contifico: Array<{ fecha: string; numero: string; total: number; cliente: string | null }>;
    cajera: Array<{ fecha: string; factura: string; monto: number; motivo: string }>;
  };
}

/**
 * Reporte del Jefe de Operaciones: por día y sucursal cruza la venta real de
 * Contífico con los datos internos (cierres, bajas, recepciones) y calcula
 * qué no cuadra. También dispara las alertas por correo (Resend) cuando una
 * sucursal envía su cierre.
 */
export class OperationsReportService {
  private posRestock = new POSRestockService();
  private resend = new Resend(process.env.RESEND_API_KEY);
  private contifico = new ContificoService("nicole");

  /** Lista de días YYYY-MM-DD entre from y to (inclusive). */
  private daysBetween(from: string, to: string): string[] {
    const days: string[] = [];
    const cursor = new Date(`${from}T00:00:00.000Z`);
    const end = new Date(`${to}T00:00:00.000Z`);
    while (cursor <= end) {
      days.push(cursor.toISOString().split("T")[0]);
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return days;
  }

  /**
   * Reporte de un día o de un rango desde–hasta (máx. 31 días).
   * En rango: inicial = primer día, quedó = último día, y recibido/vendido/
   * bajas se acumulan. Cada día de Contífico usa la caché en Mongo.
   */
  async getReport(fromStr: string, toStr?: string) {
    const from = fromStr;
    const to = toStr && toStr >= fromStr ? toStr : fromStr;
    const days = this.daysBetween(from, to).slice(0, 31);
    const realTo = days[days.length - 1];

    const activeBranches = (await models.branches
      .find({ isActive: true })
      .sort({ sortOrder: 1 })
      .lean()) as any[];

    const dayStart = new Date(`${from}T00:00:00.000Z`);
    const dayEnd = new Date(`${realTo}T23:59:59.999Z`);

    const [leftovers, lossesDocs, categoryMaps, ...dispatchMaps] = await Promise.all([
      this.posRestock.getLeftovers({ from, to: realTo }),
      models.posLosses.find({ date: { $gte: dayStart, $lte: dayEnd } }).lean() as Promise<any[]>,
      buildContificoCategoryMaps(this.contifico),
      ...days.map((d) => this.getDispatchByDay(d)),
    ]);

    // Unir los despachos de todos los días del rango
    const dispatchMap = new Map<string, { ok: number; sinOk: number }>();
    for (const dm of dispatchMaps as Map<string, { ok: number; sinOk: number }>[]) {
      for (const [key, v] of dm) {
        const entry = dispatchMap.get(key) || { ok: 0, sinOk: 0 };
        entry.ok += v.ok;
        entry.sinOk += v.sinOk;
        dispatchMap.set(key, entry);
      }
    }

    // Sucursales en paralelo: las ventas del día se bajan una sola vez (getDaySalesByPos deduplica).
    const reports = await Promise.all(
      activeBranches.map((b) => this.buildBranchRange(b.name, days, leftovers, lossesDocs, categoryMaps, dispatchMap))
    );
    const branches = reports.filter((r) => r.salesAvailable || r.products.length > 0);

    return {
      date: from,
      from,
      to: realTo,
      branches,
      missingClosings: leftovers.missing.filter((m: any) =>
        branches.some(b => normalizeString(b.branch) === normalizeString(m.branch))
      ),
    };
  }

  /**
   * Lista maestra (P4b): a cada producto (y baja) le pone nombre, categoría y orden de la lista de Ricardo de la
   * empresa de la isla. Solo para mostrar y ordenar: `name`/`productName` siguen siendo la llave (notas, Excel,
   * correo, cruces). Si la empresa no tiene lista o algo falla, devuelve false y el reporte queda como antes.
   */
  private async applyMasterList(branch: string, products: OperationsProductRow[], losses: any[]): Promise<boolean> {
    try {
      if (!(await usesMasterList(branch))) return false;
      const company = await companyOfBranch(branch);
      const index = await masterListService.getIndex(company);
      for (const p of products) {
        if (p.supply) continue;
        // En Nicole el código ya viene de Contífico de Nicole; en Sucrée se resuelve con su propio Contífico.
        const r = index.resolve({ code: company === "nicole" ? p.codigo : null, name: p.name });
        Object.assign(p, {
          masterName: r.name,
          masterCategory: r.category,
          masterCategoryIndex: r.categoryIndex,
          masterPosition: r.position,
          masterInList: r.inList,
        });
      }
      for (const l of losses) {
        const r = index.resolve({ name: l.productName });
        Object.assign(l, { masterName: r.name, masterCategory: r.category });
      }
      return true;
    } catch (err) {
      console.warn(`Operaciones: no se pudo aplicar la lista maestra en ${branch}; sale como antes.`, err);
      return false;
    }
  }

  /**
   * Lo despachado a cada sucursal en el día, enlazado al flujo real:
   * producción despacha (reportedAt) y la isla da el OK en Recepción Masiva
   * (receivedAt). Lo confirmado cuenta como OK; lo despachado sin confirmar
   * cuenta aparte (sinOk) para que igual conste y el jefe lo vea.
   * Clave: `${sucursal normalizada}|${producto normalizado}`.
   */
  private async getDispatchByDay(dateStr: string): Promise<Map<string, { ok: number; sinOk: number }>> {
    // Reposición: cuenta en el cierre siguiente al que la pidió (receptionDayOf)
    const orders = (await models.orders
      .find(receptionCandidatesQuery(dateStr, dateStr), { dispatches: 1, salesChannel: 1, orderDate: 1 })
      .lean()) as any[];

    const map = new Map<string, { ok: number; sinOk: number }>();
    const bump = (branch: string, product: string, field: "ok" | "sinOk", qty: number) => {
      if (!qty) return;
      const key = `${normalizeString(branch)}|${normalizeString(product)}`;
      const entry = map.get(key) || { ok: 0, sinOk: 0 };
      entry[field] += qty;
      map.set(key, entry);
    };

    for (const order of orders) {
      for (const dispatch of order.dispatches || []) {
        const dest = String(dispatch.destination || "");
        if (!dest) continue;

        const confirmed = dispatch.receptionStatus !== "PENDING" && dispatch.receivedAt;
        if (confirmed) {
          if (receptionDayOf(order, dispatch.receivedAt) !== dateStr) continue;
          for (const item of dispatch.items || []) {
            bump(dest, item.name || "", "ok", item.quantityReceived ?? item.quantitySent ?? 0);
          }
        } else {
          if (!dispatch.reportedAt || receptionDayOf(order, dispatch.reportedAt) !== dateStr) continue;
          for (const item of dispatch.items || []) {
            bump(dest, item.name || "", "sinOk", item.quantitySent ?? 0);
          }
        }
      }
    }
    return map;
  }

  private async buildBranchRange(
    branch: string,
    days: string[],
    leftovers: any,
    lossesDocs: any[],
    categoryMaps: CategoryMaps,
    dispatchMap: Map<string, { ok: number; sinOk: number }>
  ): Promise<OperationsBranchReport> {
    // Venta de la isla en Contífico acumulada en el rango (caché Mongo por día).
    let salesAvailable = false;
    const salesTotals: Record<string, number> = {};
    const notasContifico: OperationsBranchReport["notasCredito"]["contifico"] = [];
    const add = (acc: Record<string, number>, products: Record<string, number>) => {
      for (const [name, qty] of Object.entries(products)) acc[name] = (acc[name] || 0) + qty;
    };
    for (const day of days) {
      const daySales = await this.posRestock.getDailySales(branch, day, true);
      if (!daySales.available) continue;
      salesAvailable = true;
      add(salesTotals, daySales.products);
      notasContifico.push(...daySales.notasCredito.map((n) => ({ ...n, fecha: day })));
    }
    const sales = { available: salesAvailable, products: salesTotals };
    const firstDay = days[0];
    const lastDay = days[days.length - 1];
    const bKey = normalizeString(branch);
    // Orden 8: un renglón por código de Contífico (sin código, por nombre normalizado).
    // Se aplica al leer: los cierres guardados no se reescriben.
    const pk = (name: string) => {
      const c = categoryMaps.codeByName.get(normalizeString(name));
      return c ? `#${c}` : normalizeString(name);
    };
    const dispMine = new Map<string, { ok: number; sinOk: number }>();
    for (const [k, v] of dispatchMap) {
      const i = k.indexOf("|");
      if (k.slice(0, i) !== bKey) continue;
      const key = pk(k.slice(i + 1));
      const e = dispMine.get(key) || { ok: 0, sinOk: 0 };
      e.ok += v.ok;
      e.sinOk += v.sinOk;
      dispMine.set(key, e);
    }
    const addN = (a: number | null, b: number | null | undefined) => (b === null || b === undefined ? a : (a ?? 0) + b);

    const cierresNotas = (await models.posDailyEntries
      .find({
        branch: new RegExp(`^${branch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"),
        date: { $gte: new Date(`${firstDay}T00:00:00.000Z`), $lte: new Date(`${lastDay}T23:59:59.999Z`) },
      })
      .select("date notasCreditoCajera")
      .lean()) as any[];
    const notasCajera = cierresNotas.flatMap((e) =>
      (e.notasCreditoCajera || []).map((n: any) => ({
        fecha: new Date(e.date).toISOString().split("T")[0],
        factura: n.factura,
        monto: n.monto,
        motivo: n.motivo,
      }))
    );

    // Suministros manuales (isGeneral): llegan por despacho pero no se venden
    // en caja — sin esto aparecían como "faltantes" gigantes falsos.
    const objectives = (await models.posStockObjectives
      .find({ branch: new RegExp(`^${branch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") })
      .select("productName isGeneral")
      .lean()) as any[];
    const suministros = new Set(
      objectives.filter((o) => o.isGeneral).map((o) => pk(o.productName))
    );

    const rows = (leftovers.rows as any[]).filter((r) => normalizeString(r.branch) === bKey);
    const losses = lossesDocs
      .filter((l) => normalizeString(l.branch) === bKey)
      .map((l) => ({
        productName: l.productName,
        quantity: l.quantity,
        reason: l.reason,
        category: l.category,
        categoria: categoryMaps.byName.get(normalizeString(l.productName)) || null,
      }));

    const byName = new Map<string, OperationsProductRow>();
    const getRow = (name: string): OperationsProductRow => {
      const key = pk(name);
      let row = byName.get(key);
      if (!row) {
        const disp = dispMine.get(key) || { ok: 0, sinOk: 0 };
        const prod = resolveProduct(categoryMaps, name);
        row = {
          name: prod.nombre,
          categoria: prod.categoria,
          codigo: prod.codigo,
          inicial: null,
          recibido: disp.ok,
          recibidoOk: disp.ok,
          recibidoSinOk: disp.sinOk,
          vendido: sales.available ? 0 : null,
          ventas: { isla: 0, fueraIsla: 0 },
          bajas: 0,
          deberiaQuedar: null,
          quedo: null,
          descuadre: null,
          ventaCierre: null,
          pedidoFinal: 0,
          pedidoAnterior: null,
          motivosIncompleto: [],
        };
        byName.set(key, row);
      }
      return row;
    };

    if (sales.available) {
      // Dos productos de la isla con el mismo código reciben la misma venta: se toma una sola vez
      for (const [name, qty] of Object.entries(sales.products)) {
        const row = getRow(name);
        row.ventas.isla = Math.max(row.ventas.isla, qty);
      }
    }
    for (const r of rows) {
      const row = getRow(r.productName);
      // Rango: inicial del primer día, quedó del último, bajas acumuladas
      // Varios nombres del mismo código el mismo día se suman
      if (r.date === firstDay) row.inicial = addN(row.inicial, r.stockInicial);
      if (r.date === lastDay) {
        row.quedo = addN(row.quedo, r.stockFinalReportado);
        row.pedidoFinal += r.pedidoFinal || 0;
      }
      if (r.pedidoAnterior !== null && r.pedidoAnterior !== undefined) {
        row.pedidoAnterior = (row.pedidoAnterior ?? 0) + r.pedidoAnterior;
      }
      row.bajas += r.bajas || 0;
      // Venta en combo o fuera de isla: la escribe la isla en el cierre
      row.ventas.fueraIsla += r.ventaFueraIsla || 0;
      if (r.ventaImplicita !== null && r.ventaImplicita !== undefined) {
        row.ventaCierre = (row.ventaCierre || 0) + r.ventaImplicita;
      }
    }
    // Días sin cierre de la sucursal: el stock inicial y el pedido salen del cierre
    // del día anterior, así se ven aunque la sucursal aún no envíe el de hoy.
    const openings = ((leftovers.openings as any[]) || []).filter((o) => normalizeString(o.branch) === bKey);
    for (const o of openings) {
      const row = getRow(o.productName);
      if (o.date === firstDay) row.inicial = addN(row.inicial, o.stockInicial);
      row.pedidoAnterior = (row.pedidoAnterior ?? 0) + (o.pedidoAnterior || 0);
    }
    // Para explicar qué falta: ¿hubo cierre el día anterior al rango y el último día del rango?
    const primerDia = rows.find((r) => r.date === firstDay);
    const cierreAnterior = primerDia
      ? Boolean(primerDia.cierreAnterior)
      : openings.some((o) => o.date === firstDay);
    const cierreDelDia = rows.some((r) => r.date === lastDay);
    // Inventario inicial cargado por Operaciones para el primer día: es el "empezó",
    // aunque la sucursal todavía no haya hecho el cierre de ese día.
    const initialItems = await this.posRestock.initialItemsFor(branch, firstDay);
    const initialByKey = new Map<string, { name: string; qty: number }>();
    for (const it of initialItems) {
      const e = initialByKey.get(pk(it.productName)) || { name: it.productName, qty: 0 };
      e.qty += it.quantity;
      initialByKey.set(pk(it.productName), e);
    }
    for (const { name, qty } of initialByKey.values()) getRow(name).inicial = qty;

    for (const [key, row] of byName) {
      // Vendido = isla (Contífico; 0 si ese día aún no hay ventas) + combo o fuera de isla.
      const v = row.ventas;
      row.vendido = (sales.available ? v.isla : 0) + v.fueraIsla;
      // Los suministros no se venden en caja: sin cuenta de diferencia
      if (suministros.has(key)) {
        row.supply = true;
        row.vendido = null;
        if (!row.categoria) row.categoria = "Suministro";
        continue;
      }
      // Regla de Operaciones (31/10/2026):
      //   Debería quedar = Empezó + Recibido − (isla + combo o fuera de isla) − Bajas
      //   Quedó (isla)   = lo que la sucursal cuenta en la reposición del día (cierre)
      //   Diferencia     = Quedó − Debería quedar  (negativo = falta producto · positivo = sobra)
      // Regla de Gerencia (09/11/2026): si falta un dato no se calcula ni se asume.
      const motivos: string[] = [];
      if (!sales.available) motivos.push("Sin venta de Contífico");
      if (row.inicial === null) {
        motivos.push(cierreAnterior ? "No está en el cierre del día anterior" : "Falta el cierre del día anterior");
      }
      if (row.recibidoSinOk > 0) motivos.push("Falta OK de recepción");
      if ((row.pedidoAnterior ?? 0) > 0 && row.recibidoOk + row.recibidoSinOk === 0) {
        motivos.push("Falta registro de despacho de CDP");
      }
      // Debería quedar en vivo (11/11/2026): no necesita el cierre. Se calcula con
      // la venta de Contífico del momento y lo que la isla haya ingresado hasta
      // ahora (combo/fuera de isla y bajas llegan con el cierre; antes cuentan 0).
      // Si falta cualquier otro dato, sigue sin calcularse.
      if (motivos.length === 0) {
        row.deberiaQuedar = row.inicial! + row.recibido - row.vendido - row.bajas;
      }
      if (row.quedo === null) {
        motivos.push(cierreDelDia ? "El cierre no trae cuánto quedó" : "Falta el cierre de este día");
      }
      row.motivosIncompleto = motivos;
      if (motivos.length > 0) continue;

      // Diferencia: solo con el cierre (lo que la isla contó que quedó)
      row.descuadre = row.quedo! - row.deberiaQuedar!;
    }

    const products = Array.from(byName.values()).sort((a, b) => {
      const da = Math.abs(a.descuadre ?? 0), db = Math.abs(b.descuadre ?? 0);
      if (da !== db) return db - da; // lo que no cuadra, primero
      return (b.vendido ?? 0) - (a.vendido ?? 0);
    });

    const totals = products.reduce(
      (acc, p) => {
        if (p.motivosIncompleto.length > 0) return acc;
        acc.vendido += p.vendido ?? 0;
        acc.ventaCierre += p.ventaCierre ?? 0;
        acc.bajas += p.bajas;
        acc.recibido += p.recibido;
        acc.descuadre += p.descuadre ?? 0;
        return acc;
      },
      { vendido: 0, ventaCierre: 0, bajas: 0, recibido: 0, descuadre: 0 }
    );

    const sinOkTotal = products.reduce((s, p) => s + p.recibidoSinOk, 0);
    const master = await this.applyMasterList(branch, products, losses);
    return {
      branch, salesAvailable: sales.available, hasClosing: rows.length > 0, sinOkTotal, totals, products, losses, master,
      notasCredito: { contifico: notasContifico, cajera: notasCajera },
    };
  }

  /**
   * Alerta por correo a los Jefes de Operaciones cuando una sucursal envía su
   * cierre: venta Contífico vs cierre, bajas con motivos y descuadres.
   * Nunca bloquea el cierre: cualquier error solo se loguea.
   */
  async sendClosingAlert(branch: string, dateStr: string, submittedBy: string): Promise<void> {
    try {
      const recipients = (await models.users
        .find({ role: "OPERATIONS_MANAGER", isActive: { $ne: false } })
        .select("email")
        .lean()) as any[];
      const to = Array.from(new Set(recipients.map((u) => String(u.email || "").toLowerCase()).filter(Boolean)));
      if (to.length === 0) return;

      const [leftovers, lossesDocs, categoryMaps, dispatchMap] = await Promise.all([
        this.posRestock.getLeftovers({ from: dateStr, to: dateStr, branch }),
        models.posLosses.find({ branch, date: new Date(`${dateStr}T00:00:00.000Z`) }).lean() as Promise<any[]>,
        buildContificoCategoryMaps(this.contifico),
        this.getDispatchByDay(dateStr),
      ]);
      const report = await this.buildBranchRange(branch, [dateStr], leftovers, lossesDocs, categoryMaps, dispatchMap);

      const descuadres = report.products.filter((p) => (p.descuadre ?? 0) !== 0);
      const incompletos = report.products.filter((p) => p.motivosIncompleto.length > 0);
      const fecha = dateStr.split("-").reverse().join("/");
      const totalExcedentes = report.products.reduce((s, p) => s + ((p.descuadre ?? 0) > 0 ? p.descuadre! : 0), 0);
      const totalFaltantes = report.products.reduce((s, p) => s + ((p.descuadre ?? 0) < 0 ? -p.descuadre! : 0), 0);
      const partesAsunto = [
        ...(descuadres.length > 0 ? [`${descuadres.length} producto(s) no cuadran`] : []),
        ...(incompletos.length > 0 ? [`${incompletos.length} con información incompleta`] : []),
      ];
      const asunto = partesAsunto.length > 0
        ? `⚠️ Cierre ${branch} ${fecha}: ${partesAsunto.join(" · ")}`
        : `✅ Cierre ${branch} ${fecha}: todo cuadra`;

      const td = `padding:6px 8px;border-bottom:1px solid #f1f5f9;`;
      const recibidoCell = (p: OperationsProductRow) => {
        if (!p.recibido && !p.recibidoSinOk) return "";
        const sinOk = p.recibidoSinOk > 0
          ? ` <span style="color:#d97706;font-size:10px;font-weight:bold;">⚠ ${p.recibidoSinOk} sin OK</span>`
          : "";
        return `${p.recibido}${sinOk}`;
      };
      const fila = (p: OperationsProductRow) => `
        <tr>
          <td style="${td}">${p.masterName || p.name}${(p.masterCategory || p.categoria) ? ` <span style="font-size:10px;color:#7c3aed;">(${p.masterCategory || p.categoria}${p.masterName && p.codigo ? ` · ${p.codigo}` : ""})</span>` : ""}</td>
          <td align="center" style="${td}">${p.inicial ?? "—"}</td>
          <td align="center" style="${td}">${p.pedidoAnterior ?? "—"}</td>
          <td align="center" style="${td}">${recibidoCell(p)}</td>
          <td align="center" style="${td}">${p.vendido ?? "—"}</td>
          <td align="center" style="${td}">${p.bajas || ""}</td>
          <td align="center" style="${td}">${p.deberiaQuedar ?? "—"}</td>
          <td align="center" style="${td}">${p.quedo ?? "—"}</td>
          <td align="center" style="${td}font-weight:bold;color:${(p.descuadre ?? 0) !== 0 ? "#dc2626" : "#16a34a"};">${p.descuadre === null ? "—" : (p.descuadre > 0 ? `+${p.descuadre}` : p.descuadre)}</td>
        </tr>`;

      const bajasHtml = report.losses.length
        ? `<p style="margin:16px 0 6px;font-weight:bold;color:#991b1b;">Bajas reportadas (${report.losses.reduce((s, l) => s + l.quantity, 0)} unids):</p>
           <ul style="margin:0;padding-left:18px;color:#374151;font-size:13px;">
             ${report.losses.map((l) => `<li><strong>${l.quantity}×</strong> ${l.masterName || l.productName} — ${l.reason}</li>`).join("")}
           </ul>`
        : `<p style="margin:16px 0 0;color:#16a34a;font-size:13px;">Sin bajas reportadas.</p>`;

      const { contifico: ncContifico, cajera: ncCajera } = report.notasCredito;
      const notasCreditoHtml = ncContifico.length || ncCajera.length
        ? `<p style="margin:16px 0 6px;font-weight:bold;color:#374151;">Notas de crédito (no se restan de lo vendido):</p>
           ${ncContifico.length ? `<p style="margin:4px 0;color:#6b7280;font-size:12px;">Contífico</p>
           <ul style="margin:0;padding-left:18px;color:#374151;font-size:13px;">
             ${ncContifico.map((n) => `<li>${n.numero} · $${n.total.toFixed(2)}${n.cliente ? ` · ${n.cliente}` : ""}</li>`).join("")}
           </ul>` : ""}
           ${ncCajera.length ? `<p style="margin:8px 0 4px;color:#6b7280;font-size:12px;">Reportadas por la cajera</p>
           <ul style="margin:0;padding-left:18px;color:#374151;font-size:13px;">
             ${ncCajera.map((n) => `<li>Factura ${n.factura} · $${n.monto.toFixed(2)} · ${n.motivo}</li>`).join("")}
           </ul>` : ""}`
        : "";

      const incompletosHtml = incompletos.length
        ? `<p style="margin:16px 0 6px;font-weight:bold;color:#92400e;">Información incompleta, no se calculó (${incompletos.length}):</p>
           <ul style="margin:0;padding-left:18px;color:#374151;font-size:13px;">
             ${incompletos.map((p) => `<li><strong>${p.name}</strong> — ${p.motivosIncompleto.join("; ")}</li>`).join("")}
           </ul>`
        : "";

      const html = `
<div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;background:#ffffff;border-radius:14px;border:1px solid #e5e7eb;padding:28px;">
  <h2 style="margin:0 0 4px;color:#7c3aed;">Cierre de ${branch} — ${fecha}</h2>
  <p style="margin:0 0 16px;color:#6b7280;font-size:13px;">Enviado por <strong>${submittedBy}</strong> · Alertas de Operaciones · Nicole Pastry Arts</p>
  <table width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;border-collapse:collapse;">
    <tr style="background:#f8fafc;color:#475569;">
      <th align="left" style="padding:8px 8px;">Producto</th>
      <th style="padding:8px 8px;">Stock inicial</th>
      <th style="padding:8px 8px;" title="Pedido en el cierre de la jornada anterior">Pedido</th>
      <th style="padding:8px 8px;">Recibido</th>
      <th style="padding:8px 8px;" title="Isla + combo o fuera de isla">Vendido</th>
      <th style="padding:8px 8px;">Bajas</th>
      <th style="padding:8px 8px;">Debería quedar</th>
      <th style="padding:8px 8px;">Quedó (isla)</th>
      <th style="padding:8px 8px;">Diferencia</th>
    </tr>
    ${(descuadres.length > 0 ? descuadres : report.products.filter((p) => p.motivosIncompleto.length === 0).slice(0, 15)).map(fila).join("")}
  </table>
  <p style="margin:14px 0 0;color:#374151;font-size:13px;">
    Totales: vendido <strong>${report.totals.vendido}</strong> · bajas <strong>${report.totals.bajas}</strong> ·
    excedentes <strong style="color:#16a34a;">${totalExcedentes > 0 ? `+${totalExcedentes}` : 0}</strong> ·
    faltantes <strong style="color:${totalFaltantes > 0 ? "#dc2626" : "#16a34a"};">${totalFaltantes > 0 ? `−${totalFaltantes}` : 0}</strong>
  </p>
  ${incompletosHtml}
  ${bajasHtml}
  ${report.sinOkTotal > 0 ? `
  <p style="margin:14px 0 0;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:8px 12px;color:#92400e;font-size:12px;">
    ⚠ <strong>${report.sinOkTotal} unidades</strong> fueron despachadas por producción pero la isla
    <strong>no dio el OK</strong> en Recepción Masiva. No se cuentan y esos productos salen como información incompleta.
  </p>` : ""}
  ${notasCreditoHtml}
  <p style="margin:18px 0 0;font-size:12px;color:#9ca3af;">Detalle completo en app.nicole.com.ec → Reporte de Operaciones.</p>
</div>`;

      const { error } = await this.resend.emails.send({ from: FROM_ADDRESS, to, subject: asunto, html });
      if (error) console.error("❌ [OPS] Error enviando alerta de cierre:", error);
      else console.log(`📧 [OPS] Alerta de cierre de ${branch} (${fecha}) enviada a: ${to.join(", ")}`);
    } catch (err: any) {
      console.error(`❌ [OPS] No se pudo enviar la alerta de cierre de ${branch}:`, err?.message || err);
    }
  }
}
