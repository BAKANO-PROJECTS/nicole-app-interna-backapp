"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.allocateDispatch = allocateDispatch;
const code_key_1 = require("./code-key");
function allocateDispatch(orders, items, acc) {
    // pedido → (producto → cantidad de este envío)
    const plan = new Map();
    const planned = (o, p) => plan.get(o)?.get(p) || 0;
    const add = (o, p, qty) => {
        if (!plan.has(o))
            plan.set(o, new Map());
        const m = plan.get(o);
        m.set(p, (m.get(p) || 0) + qty);
    };
    const results = [];
    for (const item of items) {
        const quantity = Math.max(0, Math.round(Number(item.quantity) || 0));
        const code = (0, code_key_1.codeKey)(item.code);
        const company = (0, code_key_1.codeKey)(item.company);
        let left = quantity;
        let last = null;
        for (const order of orders) {
            const all = acc.productsOf(order);
            let products;
            if (code) {
                if (company && (0, code_key_1.codeKey)(acc.companyOf(order)) !== company)
                    continue;
                products = all.filter((p) => (0, code_key_1.codeKey)(acc.codeOf(order, p)) === code);
            }
            else {
                const first = all.find((p) => acc.nameOf(p) === item.name);
                products = first === undefined ? [] : [first];
            }
            for (const product of products) {
                last = { order, product };
                if (left <= 0)
                    continue;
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
