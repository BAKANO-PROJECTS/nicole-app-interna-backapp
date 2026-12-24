import { test } from "node:test";
import assert from "node:assert/strict";
import { orderSearch } from "../src/utils/order-search";

function matches(term: string, row: Record<string, string>) {
  return orderSearch(term).some(clause => {
    const parts = (clause.$and || [clause]) as Record<string, RegExp>[];
    return parts.every(part => Object.entries(part).every(([field, regex]) =>
      field in row && regex.test(row[field])));
  });
}

test("comprador web distinto del destinatario, sin mezclar nombres", () => {
  const row = { customerName: "Luis Díaz", "webOrder.buyer.name": "María Ana López",
    "webOrder.buyer.phone": "0991234567", "webOrder.code": "NP-TEST" };
  for (const query of ["maria lopez", " Ana  López ", "Luis Diaz", "+593 99 123 4567", "np-test"])
    assert.ok(matches(query, row), query);
  for (const query of ["Luis López", ".*", "Luis (", "0991234568"]) assert.ok(!matches(query, row));
});
test("venta con link, destinatario y facturación", () => {
  const row = { "clientLink.buyer.name": "Luisa", "clientLink.buyer.phone": "0992222222",
    customerPhone: "0993333333", "invoiceData.ruc": "1234567890", "invoiceData.email": "test@example.org" };
  for (const query of ["Luisa", "0992222222", "0993333333", "1234567890", "test@example.org"])
    assert.ok(matches(query, row), query);
});
