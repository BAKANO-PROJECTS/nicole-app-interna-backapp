/**
 * Lectura de la foto de una factura de proveedor (Bodega, paso 1 del Nuevo ingreso).
 *
 * Claude (misma clave y forma de llamada que el Asistente de ventas) lee el emisor, el número,
 * la fecha, el total a pagar y las líneas, y relaciona cada línea con una materia prima del
 * catálogo pasando la cantidad y el precio a la unidad del back (g / ml / u, sin IVA).
 * Nada se guarda aquí: bodega revisa y corrige todo antes de crear la ficha.
 * Sin ANTHROPIC_API_KEY responde 503 y la pantalla ofrece ingresar la factura a mano.
 */
import Anthropic from "@anthropic-ai/sdk";
import { ProviderModel } from "../models/provider.model";
import { RawMaterialModel } from "../models/raw-material.model";
import { BODEGA_RULES } from "./bodega.service";

// Leer una factura es extracción simple: Sonnet por defecto; se cambia sin desplegar con BODEGA_INVOICE_MODEL.
const MODEL = process.env.BODEGA_INVOICE_MODEL || "claude-sonnet-5-5";
const TIMEOUT_MS = 50_000; // Vercel corta a los 60 s

const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
export const invoiceReaderConfigured = () => !!process.env.ANTHROPIC_API_KEY;

const newClaude = () =>
  new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
    defaultHeaders: process.env.ANTHROPIC_WORKSPACE_ID ? { "anthropic-workspace-id": process.env.ANTHROPIC_WORKSPACE_ID } : undefined,
  });

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["legible", "ruc_emisor", "razon_social", "numero_factura", "fecha_emision", "total_a_pagar", "lineas"],
  properties: {
    legible: { type: "boolean" },
    ruc_emisor: { type: "string" },
    razon_social: { type: "string" },
    numero_factura: { type: "string" },
    fecha_emision: { type: "string" },
    total_a_pagar: { type: "number" },
    lineas: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["descripcion", "cantidad_factura", "unidad_factura", "precio_unitario_sin_iva", "material_id", "cantidad_en_unidad_material", "costo_por_unidad_material"],
        properties: {
          descripcion: { type: "string" },
          cantidad_factura: { type: "number" },
          unidad_factura: { type: "string" },
          precio_unitario_sin_iva: { type: "number" },
          material_id: { type: "string" },
          cantidad_en_unidad_material: { type: "number" },
          costo_por_unidad_material: { type: "number" },
        },
      },
    },
  },
};

const SYSTEM = `Lees fotos de facturas de proveedores de una pastelería en Ecuador (SRI).
Extrae exactamente lo que está impreso; si algo no se ve, deja "" o 0. No inventes.
- ruc_emisor: RUC de 13 dígitos del proveedor que emite la factura (no el del cliente).
- numero_factura: formato 001-001-000000000.
- fecha_emision: AAAA-MM-DD.
- total_a_pagar: el VALOR TOTAL de la factura, con IVA.
- lineas: un elemento por producto. precio_unitario_sin_iva es el precio unitario antes de IVA.
Para cada línea elige del <catalogo> la materia prima que sea el mismo producto (id|nombre|unidad). Si ninguna corresponde con seguridad, material_id = "".
Si eliges una, convierte a la unidad de esa materia prima (g, ml o u):
- cantidad_en_unidad_material: por ejemplo 2 kg → 2000 (g); 1 galón no se adivina: usa la presentación impresa; "caja x 12" → 12 (u).
- costo_por_unidad_material: USD sin IVA por g, ml o u (por ejemplo $9 el kg → 0.009).
Si material_id = "", deja 0 en esas dos.
legible = false si la foto no es una factura o no se puede leer.`;

const digits = (s: string) => String(s || "").replace(/\D/g, "");
const norm = (s: string) =>
  String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export async function readInvoicePhoto(photo: unknown) {
  if (!invoiceReaderConfigured()) throw fail("La lectura automática no está activada. Ingresa la factura a mano.", 503);
  if (typeof photo !== "string" || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(photo)) throw fail("La foto de la factura no es válida.");
  if (photo.length > BODEGA_RULES.maxInvoicePhotoChars) throw fail("La foto de la factura es demasiado grande. Tómala de nuevo.");

  const [providers, materials] = await Promise.all([
    ProviderModel.find({}, { name: 1, ruc: 1, creditDays: 1 }).lean(),
    RawMaterialModel.find({}, { name: 1, unit: 1 }).lean(),
  ]);
  const catalog = materials.map((m: any) => `${m._id}|${m.name}|${m.unit}`).join("\n");

  let parsed: any;
  try {
    const response = await newClaude().beta.messages.create(
      {
        model: MODEL,
        max_tokens: 8000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
        system: SYSTEM,
        messages: [
          {
            role: "user",
            content: [
              { type: "image", source: { type: "base64", media_type: "image/jpeg", data: photo.split(",")[1] } },
              { type: "text", text: `<catalogo>\n${catalog}\n</catalogo>\nLee esta factura.` },
            ],
          },
        ],
      } as any,
      { timeout: TIMEOUT_MS, maxRetries: 0 }
    );
    if ((response as any).stop_reason === "refusal") throw fail("No se pudo leer la factura. Ingrésala a mano.", 422);
    const text = (response as any).content.map((b: any) => (b.type === "text" ? b.text : "")).join("");
    parsed = JSON.parse(text);
  } catch (e: any) {
    if (e?.status === 422) throw e;
    console.error("❌ Bodega, lectura de factura:", e?.message || e);
    throw fail("No se pudo leer la factura. Inténtalo de nuevo o ingrésala a mano.", 502);
  }
  if (!parsed?.legible) throw fail("La foto no se lee bien. Tómala de nuevo con buena luz o ingrésala a mano.", 422);

  // Proveedor: primero por RUC, después por nombre.
  const ruc = digits(parsed.ruc_emisor);
  const name = norm(parsed.razon_social);
  const prov: any =
    (ruc && providers.find((p: any) => digits(p.ruc) === ruc)) ||
    (name && providers.find((p: any) => norm(p.name) === name)) ||
    (name && providers.find((p: any) => norm(p.name).includes(name) || name.includes(norm(p.name)))) ||
    null;

  const byId = new Map(materials.map((m: any) => [String(m._id), m]));
  const lines = (parsed.lineas || []).map((l: any) => {
    const m: any = l.material_id ? byId.get(String(l.material_id)) : null;
    return {
      description: String(l.descripcion || ""),
      invoiceText: `${l.cantidad_factura || 0} ${l.unidad_factura || ""}`.trim(),
      rawMaterial: m ? String(m._id) : null,
      name: m ? m.name : null,
      unit: m ? m.unit : null,
      quantity: m && l.cantidad_en_unidad_material > 0 ? l.cantidad_en_unidad_material : 0,
      unitCost: m && l.costo_por_unidad_material > 0 ? l.costo_por_unidad_material : 0,
    };
  });

  return {
    provider: prov
      ? { id: String(prov._id), name: prov.name, ruc: prov.ruc || ruc, creditDays: Number(prov.creditDays) || 0, found: true }
      : { id: null, name: String(parsed.razon_social || ""), ruc, creditDays: null, found: false },
    invoiceRef: String(parsed.numero_factura || ""),
    invoiceDate: /^\d{4}-\d{2}-\d{2}$/.test(parsed.fecha_emision || "") ? parsed.fecha_emision : "",
    invoiceTotal: Number(parsed.total_a_pagar) > 0 ? Math.round(Number(parsed.total_a_pagar) * 100) / 100 : 0,
    lines,
  };
}
