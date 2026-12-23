const aliases: Record<string, string[]> = {
  alejandra: ["ale", "aleja"], alejandro: ["ale", "alejo"], susana: ["susi", "susy"],
  roxana: ["roxy", "roxi"], veronica: ["veronika", "vero"], monica: ["mony", "moni"],
  elsa: ["elsita"], andrea: ["andre"], mariafernanda: ["mafer"], fernanda: ["fer"],
};

const words = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
  .split(/[^a-z]+/).filter(w => w.length > 1 && !["sr", "sra", "dr", "dra", "od", "de", "del", "la"].includes(w));

export function matchesName(buyer: string, first: string, last = "") {
  const names = words(buyer);
  const crm = words(first + " " + last);
  if (!names.length || !crm.length || !words(first).length && !/^(od|dra?|sra?)\.$/i.test(first)) return false;
  if (names[0] === crm[0] || names.join("") === crm.join("")) return true;
  if (names.length > 1 && crm.includes(names[0]!) && names.slice(1).some(n => crm.includes(n))) return true;
  const given = names.slice(0, names.length >= 3 ? 2 : 1);
  return given.includes(crm[0]!) || [...given, given.join("")].some(n => aliases[n]?.includes(crm[0]!));
}

export function provesOrder(body: string, inbound: boolean, buyer: string, link?: string, code?: string) {
  if (link && /^[a-f0-9]{32}$/.test(link) && body.includes("/pedido/" + link)) return true;
  if (code && /^[A-Z0-9-]{7,}$/i.test(code) && body.split(/[^a-zA-Z0-9-]+/).includes(code)) return true;
  const names = words(buyer);
  const text = words(body);
  return inbound && names.length >= 2 && names.every(n => text.includes(n));
}
