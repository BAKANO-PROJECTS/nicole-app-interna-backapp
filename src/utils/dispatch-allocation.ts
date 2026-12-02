import { codeKey } from "./code-key";

/**
 * Reparto de un despacho de reposición entre los pedidos de la isla (Resumen de Producción).
 * Función pura: no lee ni guarda nada, para poder probarla sin base de datos.
 *
 * Reglas (las mismas de siempre, más el código de la lista maestra):
 * - Los pedidos llegan ya ordenados por ronda ("Primera Entrega" primero).
 * - Sin código: en cada pedido, el PRIMER producto con ese nombre exacto (igual que antes de la lista maestra).
 * - Con código: en cada pedido, TODOS los productos con ese código (una isla puede tener dos nombres para el
 *   mismo código). Si el envío trae empresa, solo cuentan los pedidos de esa empresa: Nicole y Sucrée son
 *   cuentas de Contífico distintas y podrían repetir un código.
 * - A cada producto le toca hasta lo que falta enviar (pedido − lo ya enviado − lo de este mismo envío).
 * - Lo que sobra se suma al último producto que coincidió (excedente). Si nada coincide, queda pendiente.
 */
export interface DispatchRequestItem {
  name: string;
  quantity: number;
  code?: string | null;
  company?: string | null;
}

export interface DispatchAccessors<O, P> {
  productsOf: (order: O) => P[];
  nameOf: (product: P) => string;
  orderedOf: (product: P) => number;
  /** Lo ya enviado de ese producto en despachos anteriores. */
  sentOf: (order: O, product: P) => number;
  /** Código de Contífico del producto (o null si no se pudo resolver). */
  codeOf: (order: O, product: P) => string | null;
  /** Empresa del pedido ("nicole" | "sucree"). */
  companyOf: (order: O) => string;
}

export interface DispatchResult {
  item: string;
  requested: number;
  distributed: number;
  excess: number;
  remaining: number;
}

export function allocateDispatch<O, P>(orders: O[], items: DispatchRequestItem[], acc: DispatchAccessors<O, P>) {
  // pedido → (producto → cantidad de este envío)
  const plan = new Map<O, Map<P, number>>();
  const planned = (o: O, p: P) => plan.get(o)?.get(p) || 0;
  const add = (o: O, p: P, qty: number) => {
    if (!plan.has(o)) plan.set(o, new Map());
    const m = plan.get(o)!;
    m.set(p, (m.get(p) || 0) + qty);
  };

  const results: DispatchResult[] = [];
  for (const item of items) {
    const quantity = Math.max(0, Math.round(Number(item.quantity) || 0));
    const code = codeKey(item.code);
    const company = codeKey(item.company);
    let left = quantity;
    let last: { order: O; product: P } | null = null;

    for (const order of orders) {
      const all = acc.productsOf(order);
      let products: P[];
      if (code) {
        if (company && codeKey(acc.companyOf(order)) !== company) continue;
        products = all.filter((p) => codeKey(acc.codeOf(order, p)) === code);
      } else {
        const first = all.find((p) => acc.nameOf(p) === item.name);
        products = first === undefined ? [] : [first];
      }
      for (const product of products) {
        last = { order, product };
        if (left <= 0) continue;
        const already = acc.sentOf(order, product) + planned(order, product);
        const take = Math.min(Math.max(0, acc.orderedOf(product) - already), left);
        if (take > 0) {
          add(order, product, take);
          left -= take;
        }
      }
    }

    let excess = 0;
    if (left > 0 && last) {
      add(last.order, last.product, left);
      excess = left;
      left = 0;
    }
    results.push({ item: item.name || String(item.code || ""), requested: quantity, distributed: quantity - left, excess, remaining: left });
  }
  return { plan, results };
}
