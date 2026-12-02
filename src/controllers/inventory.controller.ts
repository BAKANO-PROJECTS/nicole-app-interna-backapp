import { Request, Response } from "express";
import { HttpStatusCode } from "axios";
import { inventoryService } from "../services/inventory.service";
import { masterSwitchService } from "../services/master-list.service";
import { INVENTORY_COUNT_ROLES, INVENTORY_SETTINGS_ROLES } from "../config/inventory.config";

const roleOf = (req: Request) => String((req as any).user?.role || "").toUpperCase();
const userOf = (req: Request) => (req as any).user?.name || (req as any).user?.email || "app";

const COUNT_DENIED = "Solo Producción y el Jefe de Operaciones pueden tomar el inventario.";
const SETTINGS_DENIED = "Solo el Jefe de Operaciones puede cambiar los ajustes del inventario.";

function guard(req: Request, res: Response, roles: string[], message: string): boolean {
  if (roles.includes(roleOf(req))) return true;
  res.status(HttpStatusCode.Forbidden).send({ message });
  return false;
}

function fail(res: Response, error: any, fallback: string) {
  // 400 = dato inválido; 409 = otra persona guardó antes; 503 = Contífico no responde (lista maestra, 30/11/2026)
  if (error?.status === 400 || error?.status === 409 || error?.status === 503) {
    res.status(error.status).send({ message: error.message });
    return;
  }
  console.error(fallback, error);
  res.status(HttpStatusCode.InternalServerError).send({ message: fallback });
}

/** GET /api/inventory/catalog?company=nicole */
export async function getInventoryCatalog(req: Request, res: Response): Promise<void> {
  if (!guard(req, res, INVENTORY_COUNT_ROLES, COUNT_DENIED)) return;
  try {
    const data = await inventoryService.getCatalog(req.query.company);
    res.status(HttpStatusCode.Ok).send({ data });
  } catch (error) {
    fail(res, error, "No se pudo cargar el catálogo del inventario.");
  }
}

/** GET /api/inventory/contifico-products?company=nicole&q=fraisier[&fresh=1] — buscador de Ajustes */
export async function searchInventoryContificoProducts(req: Request, res: Response): Promise<void> {
  if (!guard(req, res, INVENTORY_SETTINGS_ROLES, SETTINGS_DENIED)) return;
  try {
    const data = await inventoryService.searchContificoProducts(req.query.company, req.query.q, req.query.fresh === "1");
    res.status(HttpStatusCode.Ok).send({ data });
  } catch (error) {
    fail(res, error, "No se pudo buscar en Contífico.");
  }
}

/** GET /api/inventory/catalog/differences?company=nicole — Revisar diferencias (lista maestra P1e, solo lectura) */
export async function getCatalogDifferences(req: Request, res: Response): Promise<void> {
  if (!guard(req, res, INVENTORY_SETTINGS_ROLES, SETTINGS_DENIED)) return;
  try {
    const data = await inventoryService.catalogDifferences(req.query.company);
    res.status(HttpStatusCode.Ok).send({ data });
  } catch (error) {
    fail(res, error, "No se pudieron revisar las diferencias.");
  }
}

/** PUT /api/inventory/catalog/differences/mark { company, key, label, ignore } — "No se produce en planta" */
export async function markCatalogDifference(req: Request, res: Response): Promise<void> {
  if (!guard(req, res, INVENTORY_SETTINGS_ROLES, SETTINGS_DENIED)) return;
  try {
    const data = await inventoryService.markNotProduced(req.body, userOf(req));
    res.status(HttpStatusCode.Ok).send({ data });
  } catch (error) {
    fail(res, error, "No se pudo guardar la marca.");
  }
}

/** PUT /api/inventory/catalog  { company, blocks, units } */
export async function saveInventoryCatalog(req: Request, res: Response): Promise<void> {
  if (!guard(req, res, INVENTORY_SETTINGS_ROLES, SETTINGS_DENIED)) return;
  try {
    const data = await inventoryService.saveCatalog(req.body, userOf(req));
    res.status(HttpStatusCode.Ok).send({ message: "Ajustes guardados.", data });
  } catch (error) {
    fail(res, error, "No se pudieron guardar los ajustes del inventario.");
  }
}

/** GET /api/inventory/week?company=nicole */
export async function getInventoryWeek(req: Request, res: Response): Promise<void> {
  if (!guard(req, res, INVENTORY_COUNT_ROLES, COUNT_DENIED)) return;
  try {
    const data = await inventoryService.getWeek(req.query.company);
    res.status(HttpStatusCode.Ok).send({ data });
  } catch (error) {
    fail(res, error, "No se pudo cargar la toma de inventario.");
  }
}

/** PUT /api/inventory/week/blocks/:block  { company, items, responsible } */
export async function saveInventoryBlock(req: Request, res: Response): Promise<void> {
  if (!guard(req, res, INVENTORY_COUNT_ROLES, COUNT_DENIED)) return;
  try {
    const data = await inventoryService.saveBlock(req.params.block, req.body, userOf(req));
    res.status(HttpStatusCode.Ok).send({ message: "Guardado.", data });
  } catch (error) {
    fail(res, error, "No se pudo guardar el conteo.");
  }
}

/** POST /api/inventory/week/blocks/:block/close  { company } */
export async function closeInventoryBlock(req: Request, res: Response): Promise<void> {
  if (!guard(req, res, INVENTORY_COUNT_ROLES, COUNT_DENIED)) return;
  try {
    const data = await inventoryService.closeBlock(req.params.block, req.body, userOf(req));
    res.status(HttpStatusCode.Ok).send({ message: "Bloque cerrado.", data });
  } catch (error) {
    fail(res, error, "No se pudo cerrar el bloque.");
  }
}

/** POST /api/inventory/week/blocks/:block/reopen  { company } — solo el mismo día de la toma */
export async function reopenInventoryBlock(req: Request, res: Response): Promise<void> {
  if (!guard(req, res, INVENTORY_COUNT_ROLES, COUNT_DENIED)) return;
  try {
    const data = await inventoryService.reopenBlock(req.params.block, req.body, userOf(req));
    res.status(HttpStatusCode.Ok).send({ message: "Bloque reabierto para corregir.", data });
  } catch (error) {
    fail(res, error, "No se pudo reabrir el bloque.");
  }
}

/** POST /api/inventory/week/new  { company } — empieza una toma nueva hoy */
export async function startInventoryCount(req: Request, res: Response): Promise<void> {
  if (!guard(req, res, INVENTORY_COUNT_ROLES, COUNT_DENIED)) return;
  try {
    const data = await inventoryService.startNew(req.body);
    res.status(HttpStatusCode.Ok).send({ message: "Nueva toma de inventario.", data });
  } catch (error) {
    fail(res, error, "No se pudo empezar la nueva toma.");
  }
}

/** POST /api/inventory/utensils  { company, name, photo } */
export async function createInventoryUtensil(req: Request, res: Response): Promise<void> {
  if (!guard(req, res, INVENTORY_COUNT_ROLES, COUNT_DENIED)) return;
  try {
    const data = await inventoryService.createUtensil(req.body, userOf(req));
    res.status(HttpStatusCode.Created).send({ message: "Utensilio agregado.", data });
  } catch (error) {
    fail(res, error, "No se pudo agregar el utensilio.");
  }
}

/** GET /api/inventory/master-switch?company=nicole — islas con la lista maestra encendida (P3c) */
export async function getMasterSwitch(req: Request, res: Response): Promise<void> {
  if (!guard(req, res, INVENTORY_SETTINGS_ROLES, SETTINGS_DENIED)) return;
  try {
    const data = await masterSwitchService.get(req.query.company);
    res.status(HttpStatusCode.Ok).send({ data });
  } catch (error) {
    fail(res, error, "No se pudo leer el interruptor de la lista maestra.");
  }
}

/** PUT /api/inventory/master-switch { company, branch, on } — enciende o apaga la lista maestra en una isla (P3c) */
export async function setMasterSwitch(req: Request, res: Response): Promise<void> {
  if (!guard(req, res, INVENTORY_SETTINGS_ROLES, SETTINGS_DENIED)) return;
  try {
    const data = await masterSwitchService.set(req.body, userOf(req));
    res.status(HttpStatusCode.Ok).send({ data });
  } catch (error) {
    fail(res, error, "No se pudo cambiar el interruptor de la lista maestra.");
  }
}
