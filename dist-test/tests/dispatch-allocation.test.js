"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const dispatch_allocation_1 = require("../src/utils/dispatch-allocation");
const acc = {
    productsOf: (o) => o.products,
    nameOf: (p) => p.name,
    orderedOf: (p) => p.quantity,
    sentOf: (_o, p) => p.sent || 0,
    codeOf: (_o, p) => p.code ?? null,
    companyOf: (o) => o.company,
};
/** Resultado legible: "pedido:producto=cantidad". */
const flat = (plan) => [...plan].flatMap(([o, m]) => [...m].map(([p, q]) => `${o.id}:${p.name}=${q}`)).sort();
(0, node_test_1.test)("sin código: igual que antes (primer producto con ese nombre, por ronda, excedente al último)", () => {
    const r1 = { id: "r1", company: "nicole", products: [{ name: "Tiramisu porcion", quantity: 5 }, { name: "Tiramisu porcion", quantity: 9 }] };
    const r2 = { id: "r2", company: "nicole", products: [{ name: "Tiramisu porcion", quantity: 3, sent: 1 }] };
    const { plan, results } = (0, dispatch_allocation_1.allocateDispatch)([r1, r2], [{ name: "Tiramisu porcion", quantity: 9 }], acc);
    // r1 solo usa su PRIMER "Tiramisu porcion" (5); r2 tiene 2 pendientes; el excedente (2) va al último que coincidió.
    strict_1.default.deepEqual(flat(plan), ["r1:Tiramisu porcion=5", "r2:Tiramisu porcion=4"]);
    strict_1.default.deepEqual(results, [{ item: "Tiramisu porcion", requested: 9, distributed: 9, excess: 2, remaining: 0 }]);
});
(0, node_test_1.test)("con código y dos nombres para el mismo código en un pedido: reparte entre los dos", () => {
    const r1 = { id: "r1", company: "nicole", products: [
            { name: "Tiramisu isla", quantity: 5, code: "CAKP-012" },
            { name: "Tiramisú SM", quantity: 3, code: "cakp-012 " },
            { name: "Croissant", quantity: 4, code: "PAN-002" },
        ] };
    const { plan, results } = (0, dispatch_allocation_1.allocateDispatch)([r1], [{ name: "Tiramisu porcion", code: "CAKP-012", quantity: 7 }], acc);
    strict_1.default.deepEqual(flat(plan), ["r1:Tiramisu isla=5", "r1:Tiramisú SM=2"]);
    strict_1.default.equal(results[0].remaining, 0);
    strict_1.default.equal(results[0].excess, 0);
});
(0, node_test_1.test)("código que no está en ningún pedido: no reparte nada y queda pendiente", () => {
    const r1 = { id: "r1", company: "nicole", products: [{ name: "Croissant", quantity: 4, code: "PAN-002" }] };
    const { plan, results } = (0, dispatch_allocation_1.allocateDispatch)([r1], [{ name: "Fraisier", code: "CAKE-018", quantity: 3 }], acc);
    strict_1.default.equal(plan.size, 0);
    strict_1.default.deepEqual(results, [{ item: "Fraisier", requested: 3, distributed: 0, excess: 0, remaining: 3 }]);
});
(0, node_test_1.test)("con empresa: el mismo código en Nicole y Sucrée no se mezcla", () => {
    const nicole = { id: "n", company: "nicole", products: [{ name: "Brownie", quantity: 4, code: "HEL-001" }] };
    const sucree = { id: "s", company: "sucree", products: [{ name: "Brownie Sucrée", quantity: 4, code: "HEL-001" }] };
    const { plan } = (0, dispatch_allocation_1.allocateDispatch)([nicole, sucree], [{ name: "Brownie", code: "HEL-001", company: "sucree", quantity: 3 }], acc);
    strict_1.default.deepEqual(flat(plan), ["s:Brownie Sucrée=3"]);
    // Sin empresa (pantalla vieja): se comporta como antes, por código en cualquier pedido.
    const sinEmpresa = (0, dispatch_allocation_1.allocateDispatch)([nicole, sucree], [{ name: "Brownie", code: "HEL-001", quantity: 6 }], acc);
    strict_1.default.deepEqual(flat(sinEmpresa.plan), ["n:Brownie=4", "s:Brownie Sucrée=2"]);
});
(0, node_test_1.test)("con código: respeta lo ya enviado y manda el excedente al último producto que coincidió", () => {
    const r1 = { id: "r1", company: "nicole", products: [{ name: "Tiramisu isla", quantity: 5, sent: 5, code: "CAKP-012" }] };
    const r2 = { id: "r2", company: "nicole", products: [{ name: "Tiramisu SM", quantity: 3, code: "CAKP-012" }] };
    const { plan, results } = (0, dispatch_allocation_1.allocateDispatch)([r1, r2], [{ name: "Tiramisu porcion", code: "CAKP-012", quantity: 5 }], acc);
    strict_1.default.deepEqual(flat(plan), ["r2:Tiramisu SM=5"]);
    strict_1.default.deepEqual(results[0], { item: "Tiramisu porcion", requested: 5, distributed: 5, excess: 2, remaining: 0 });
});
(0, node_test_1.test)("cantidades raras: negativas o con decimales se redondean y nunca restan", () => {
    const r1 = { id: "r1", company: "nicole", products: [{ name: "Croissant", quantity: 4 }] };
    const neg = (0, dispatch_allocation_1.allocateDispatch)([r1], [{ name: "Croissant", quantity: -3 }], acc);
    strict_1.default.equal(neg.plan.size, 0);
    const dec = (0, dispatch_allocation_1.allocateDispatch)([r1], [{ name: "Croissant", quantity: 2.6 }], acc);
    strict_1.default.deepEqual(flat(dec.plan), ["r1:Croissant=3"]);
});
