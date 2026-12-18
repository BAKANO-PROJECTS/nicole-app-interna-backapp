import { createHmac } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const input = z.object({
  estado: z.enum(["todos", "entregado", "en_transito", "rechazado", "queja", "sin_confirmar", "baja"])
    .default("todos").describe("Filtra el detalle. Para consultar los rebotes usa rechazado."),
  pagina: z.number().int().min(1).max(10000).default(1),
  limite: z.number().int().min(1).max(50).default(10),
});

const endpoint = "https://nicole-tienda-backapp.vercel.app/api/reyes/informe";

export function registerCampaignTools(server: McpServer, request = fetch) {
  const register = (server as any).registerTool.bind(server);
  register("campana_correos", {
    title: "Nicole · Registro de correos de Navidad",
    description: "Consulta la campaña regalos18 «Esta Navidad, te regalamos una porción de tarta vasca» de Nicole. " +
      "Devuelve el último corte de Resend, objetivo, estado y motivo de pausa, entregas, pendientes, rechazos, quejas " +
      "y bajas por campaña, resumen por grupo y registros paginados con enlace a Resend. El filtro solo afecta el detalle. " +
      "No incluye pruebas, facturas ni Sucrée. No envía ni reactiva correos.",
    inputSchema: input.shape,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async (args: unknown) => {
    const key = process.env.WEB_ORDERS_API_KEY?.trim();
    const error = (text: string) => ({ isError: true, content: [{ type: "text", text }] });
    if (!key) return error("La conexión de lectura con la tienda de Nicole no está configurada.");
    const parsed = input.safeParse(args);
    if (!parsed.success) return error("Revisa el estado, la página y el límite del informe.");
    const payload = JSON.stringify({ ts: Date.now(), ...parsed.data });
    const signature = createHmac("sha256", key).update("nicole:campaign-report:v1:" + payload).digest("hex");
    try {
      const response = await request(endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(12000),
        headers: { "content-type": "application/json", "x-report-signature": signature },
        body: JSON.stringify({ payload }),
      });
      if (response.status === 404) return error("La tienda no encontró el registro de regalos18.");
      if (!response.ok) return error("No se pudo consultar el registro de Nicole (HTTP " + response.status + ").");
      const report = await response.json();
      if (report?.campana !== "regalos18" || !Array.isArray(report.registros)) {
        return error("El informe de la tienda no corresponde a la campaña solicitada.");
      }
      return { content: [{ type: "text", text: JSON.stringify(report, null, 2) }] };
    } catch {
      return error("La tienda no respondió con un informe válido. Vuelve a consultar en unos segundos.");
    }
  });
}
