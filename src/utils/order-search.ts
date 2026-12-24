import { phoneSearchRegex } from "./phone.utils";

function literal(term: string) {
  return term.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");
}

// Cada parte del nombre debe pertenecer a la misma persona, aunque se omita un segundo nombre.
export function orderSearch(input: string): Record<string, unknown>[] {
  const term = input.trim();
  const exact = new RegExp(literal(term), "i");
  const fields = ["customerName", "webOrder.buyer.name", "clientLink.buyer.name", "invoiceData.businessName"];
  const words = term.split(/\s+/);
  const names = words.length <= 8 ? words.map(word => new RegExp(
    literal(word.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase())
      .replace(/[aeioun]/g, c => ({ a: "[aá]", e: "[eé]", i: "[ií]", o: "[oó]", u: "[uúü]", n: "[nñ]" }[c]!)), "i"
  )) : [exact];
  const clauses: Record<string, unknown>[] = fields.map(field => names.length === 1
    ? { [field]: names[0] }
    : { $and: names.map(pattern => ({ [field]: pattern })) });
  for (const field of ["invoiceData.ruc", "invoiceData.email", "webOrder.customerEmail",
    "webOrder.customerIdNumber", "webOrder.code"]) clauses.push({ [field]: exact });
  const phone = phoneSearchRegex(term);
  if (phone) {
    for (const field of ["customerPhone", "webOrder.buyer.phone", "clientLink.buyer.phone", "invoiceData.phone"])
      clauses.push({ [field]: phone });
  }
  return clauses;
}
