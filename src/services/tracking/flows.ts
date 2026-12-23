import { createHash } from "node:crypto";
import { hlConfigured, locationId } from "../mcp/highlevel.service";
import type { Stage } from "./types";

export const flowNames: Record<Stage, string> = {
  production: "pedido_hoy_produccion", pickup: "pedido_listo_retiro",
  route: "pedido_en_camino", thanks: "pedido_agradecimiento",
};
export const stages = Object.keys(flowNames) as Stage[];
export interface Setup { key: string; ids: Record<Stage, string>; message: string }
const offline = (message: string): Setup => ({
  key: "", ids: { production: "", pickup: "", route: "", thanks: "" }, message,
});

type Workflow = { id: string; locationId: string; name: string; status: string; version?: number; updatedAt?: string };
type Definition = {
  status: string;
  definition: {
    actions: { type: string; attributes: Record<string, unknown> }[];
    triggers: unknown[];
    settings: { allowReEntry?: boolean };
  };
};
async function read<T>(path: string): Promise<T> {
  const url = new URL("https://services.leadconnectorhq.com/workflows/" + path);
  url.searchParams.set("locationId", locationId("nicole"));
  const response = await fetch(url, {
    headers: { Version: "v4", Authorization: "Bearer " + process.env.HIGHLEVEL_PIT },
    redirect: "error", signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw new Error("CRM");
  return response.json() as Promise<T>;
}

let cached: { expires: number; setup: Setup } | undefined;
export async function discover(fresh = false): Promise<Setup> {
  if (!hlConfigured("nicole") || process.env.VERCEL_ENV !== "production") {
    return offline("El envío de WhatsApp solo está disponible en producción con el CRM de Nicole.");
  }
  if (!fresh && cached && cached.expires > Date.now()) return cached.setup;
  const setup = await inspect().catch(() => offline("No se pudo consultar el CRM. Verifica la conexión antes de activar."));
  cached = { expires: Date.now() + 30000, setup };
  return setup;
}

async function inspect(): Promise<Setup> {
  const { workflows } = await read<{ workflows: Workflow[] }>("");
  const ids = {} as Record<Stage, string>;
  const missing: string[] = [];
  const flows: Workflow[] = [];
  for (const stage of stages) {
    const matches = workflows.filter(w => w.name === flowNames[stage] && w.locationId === locationId("nicole"));
    const w = matches[0];
    if (matches.length !== 1 || w?.status !== "published" || !/^[\da-f-]{36}$/i.test(w.id)) {
      missing.push(flowNames[stage]);
      continue;
    }
    ids[stage] = w.id;
    flows.push(w);
  }
  if (missing.length) return offline("Falta un flujo publicado y único para " + missing.join(", ") + ".");
  const definitions = await Promise.all(flows.map(w => read<Definition>(w.id + "/definition")));
  const templates = new Set<string>();
  const senders = new Set<string>();
  for (const [i, { status, definition: d }] of definitions.entries()) {
    const action = d.actions[0];
    const attrs = action?.attributes;
    if (status !== "published" || d.triggers.length || d.actions.length !== 1 ||
        !d.settings.allowReEntry || action?.type !== "whatsapp_v2" ||
        !/^\d{8,25}$/.test(String(attrs?.template_id)) || !/^\d{8,25}$/.test(String(attrs?.from_phone_number))) {
      return offline("Revisa la plantilla, el remitente y el reingreso del flujo " + flows[i]!.name + ".");
    }
    templates.add(String(attrs.template_id));
    senders.add(String(attrs.from_phone_number));
  }
  if (templates.size !== 4 || senders.size !== 1) return offline("Comprueba que haya cuatro plantillas distintas y un solo remitente.");
  // La prueba y la activación se invalidan al editar cualquier flujo.
  const key = createHash("sha256").update(JSON.stringify(flows.map(w =>
    [w.locationId, w.id, w.version, w.updatedAt]).concat([[...templates], [...senders]]))).digest("hex");
  return { ids, key, message: "Cuatro flujos de Nicole conectados." };
}
