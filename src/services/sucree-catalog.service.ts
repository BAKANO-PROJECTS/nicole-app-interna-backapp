import { normalizeString } from "../utils/string.utils";

const key = (value: string) => normalizeString(value).replace(/\s+/g, " ");

// Vitrina de Sucrée y catálogo activo de su cuenta de Contífico, contrastados el 18/12/2026.
// Solo se incluyen nombres distintos entre sistemas. El precio no identifica un producto.
const aliases: Array<[string, string, string]> = [
  ["Caja mini degustación", "Ev-008", "Caja mini"],
  ["Caja Sucrée · Elige 5 favoritos", "Ev-009", "Pack x5"],
  ["Sucrée Essentiel", "Ev-010", "Canasta esencial"],
  ["👑 Sucrée Royale", "Ev-011", "Canasta royal"],
  ["Sucrée Royale", "Ev-011", "Canasta royal"],
  ["Barra Dubai", "Pfruta-011", "Barra Chocolate Dubai"],
  ["Esfera navidad", "Pfruta-009", "Esfera de Navidad"],
  ["Copo nieve", "Pfruta-010", "Copo de Nieve"],
  ["Kit casa jengibre", "Roll-011", "Casa de Jengibre"],
  ["Panettone Doble Chocolate", "Pai-002", "Panettone Chocolate"],
  ["Panettone pistachos y chocolate", "Pai-012", "Panettone de Pistachos"],
  ["NY Roll Chocolate Blanco y Arroz Crocante", "Roll-002", "Ny Galak"],
  ["NY Roll Ferrero Rocher", "Roll-003", "Ny Ferrero"],
  ["NY Roll de Pistacho", "Roll-001", "Ny Pistacho"],
  ["Tarta Tiramisú", "Tar-001", "Tiramisu"],
  ["Tarta Pistachos", "Tar-002", "Pistacho y Frambuesa"],
  ["Tarta de Fruta", "Tart-003", "Tarta de frutas"],
  ["Bomb Nido y Nutella", "Bomb-001", "Nido y Nutella"],
  ["Croissant Dubái", "Croi-001", "Dubai"],
  ["Croissant Almendra", "Croi-002", "Croissant de Almendras"],
  ["Flan Parisino Vainilla", "Fla-001", "Parisino de Vainilla"],
  ["Flan Parisino Vainilla y Praliné de Pistacho", "Flan-002", "Parisino de Pistacho"],
];

const byName = new Map(aliases.map(([web, code, name]) => [key(web), { code: key(code), name: key(name) }]));

/** Solo para el catálogo de Sucrée. Un código duplicado, inactivo o reasignado requiere revisión. */
export function sucreeContificoId(name: string, catalog: any[]): string | undefined {
  const expected = byName.get(key(name));
  if (!expected) return;
  const matches = catalog.filter((item) =>
    item?.estado === "A" && key(String(item.codigo ?? "")) === expected.code
  );
  if (matches.length !== 1) return;
  const product = matches[0];
  if (key(String(product.nombre ?? "")) !== expected.name) return;
  if (typeof product.id === "string") return product.id.trim() || undefined;
}

export function sucreeProductId(name: string, catalog: any[]): string | undefined {
  const exact = catalog.filter(p => p?.estado === "A" && key(p.nombre || "") === key(name));
  if (exact.length) return exact.length === 1 ? exact[0].id : undefined;
  return sucreeContificoId(name, catalog);
}
