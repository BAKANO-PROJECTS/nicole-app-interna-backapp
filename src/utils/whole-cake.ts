import { codeKey } from "./code-key";

/**
 * Regla ÚNICA de tortas enteras → porciones (revisión de Diego, #91 y #97): la usan el Movimiento de
 * inventario, el Ingreso de producción (tablet) y la toma. Función pura, con tests en tests/whole-cake.test.ts.
 *
 * - La ficha de Ajustes manda: un producto marcado "es entero" con rendimiento rinde N porciones de su porción.
 * - Si no hay ficha con rendimiento, vale la tabla fija de siempre (WHOLE_CAKE_PORTIONS) hasta que Ricardo los cargue.
 * - Un entero solo se convierte (y solo se oculta de la tablet y la toma) si su porción ESTÁ en la lista: si no,
 *   se trata como un producto más, para que no quede en el limbo sin forma de registrarlo.
 */
export interface WholeLink {
  whole: string;
  portion: string; // "" = marcado "es entero" sin rendimiento
  portions: number;
}

export interface PortionWhole {
  whole: string;
  portions: number;
}

export function buildWholeLinks(
  table: Record<string, { portion: string; portions: number }>,
  productMeta: Array<{ code?: string; whole?: boolean; yieldPortions?: number; yieldPortionCode?: string }> | undefined
): WholeLink[] {
  const byKey = new Map<string, WholeLink>();
  for (const [code, c] of Object.entries(table || {})) byKey.set(codeKey(code), { whole: code, portion: c.portion, portions: c.portions });
  for (const m of productMeta || []) {
    if (!m?.whole || !m.code) continue;
    if (m.yieldPortions && m.yieldPortionCode) byKey.set(codeKey(m.code), { whole: m.code, portion: m.yieldPortionCode, portions: Number(m.yieldPortions) });
    else if (!byKey.has(codeKey(m.code))) byKey.set(codeKey(m.code), { whole: m.code, portion: "", portions: 0 });
  }
  return [...byKey.values()];
}

/** Reglas de conversión para una lista de productos (los códigos de Producto terminado). */
export function wholeRules(links: WholeLink[], listCodes: Iterable<string>) {
  const inList = new Set([...listCodes].map(codeKey));
  const usable = new Map<string, WholeLink>();
  const byPortion = new Map<string, PortionWhole[]>();
  for (const l of links) {
    if (!l.portion || !(l.portions > 0) || !inList.has(codeKey(l.portion))) continue;
    usable.set(codeKey(l.whole), l);
    const pk = codeKey(l.portion);
    byPortion.set(pk, [...(byPortion.get(pk) || []), { whole: l.whole, portions: l.portions }]);
  }
  return {
    /** Si el código es un entero que se convierte: su porción y cuántas porciones vale cada uno. */
    convert(code: string | null | undefined): { portion: string; factor: number } | null {
      const l = code ? usable.get(codeKey(code)) : undefined;
      return l ? { portion: l.portion, factor: l.portions } : null;
    },
    /** ¿Se oculta de la tablet y la toma? Solo si se puede registrar en su porción. */
    hides(code: string | null | undefined): boolean {
      return !!code && usable.has(codeKey(code));
    },
    /** Todos los enteros que se registran en esta porción (puede haber más de uno). */
    wholesOf(portionCode: string | null | undefined): PortionWhole[] {
      return portionCode ? byPortion.get(codeKey(portionCode)) || [] : [];
    },
  };
}
