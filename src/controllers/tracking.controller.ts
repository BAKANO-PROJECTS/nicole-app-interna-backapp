import { createHash, timingSafeEqual } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { z } from "zod";
import type { AuthRequest } from "../types/AuthRequest";
import { models } from "../models";
import { board, record } from "../services/tracking/board";
import { configure, type Operator } from "../services/tracking/control";
import { ecDay } from "../services/tracking/rules";
import { runTracking } from "../services/tracking/worker";
import CustomError from "../errors/customError.error";

const day = z.string().date();
const patch = z.object({
  date: day,
  action: z.enum(["ready", "depart", "delivered", "pause", "resume", "manual1", "manual2", "manual3", "retry"]),
}).strict();
const setup = z.object({
  date: day,
  operation: z.enum(["enable", "disable", "test"]),
  stage: z.enum(["production", "pickup", "route", "thanks"]).optional(),
  confirmed: z.boolean().optional(), phone: z.string().max(25).optional(), password: z.string().max(256).optional(),
}).strict();

export async function operator(req: AuthRequest, res: Response, next: NextFunction) {
  const u = req.user;
  if (!u?.email || !/^[a-f\d]{24}$/i.test(u.id) || (u.kind && u.kind !== "app-session")) {
    res.status(403).send({ message: "Inicia sesión en la app." });
    return;
  }
  const query = models.users.findOne({ _id: u.id, email: u.email });
  if (req.path === "/setup") query.select("+password");
  const user = await query.lean();
  const manager = user && ["admin", "superadmin", "SALES_MANAGER"].includes(user.role);
  if (!user || user.contificoSource === "sucree" || (!manager && !["sales", "SALES_REP"].includes(user.role))) {
    res.status(403).send({ message: "Sin acceso al seguimiento de Nicole." });
    return;
  }
  res.locals.operator = {
    id: u.id, name: user.name, manager: !!manager, seller: manager ? undefined : user.name, password: user.password,
  } satisfies Operator;
  next();
}

export async function list(req: Request, res: Response) {
  const parsed = day.safeParse(req.query.date ?? ecDay(new Date()));
  if (!parsed.success) throw new CustomError("Fecha no válida.", 400);
  res.send(await board(parsed.data, res.locals.operator));
}

function checkEnvironment() {
  if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== "production") {
    throw new CustomError("El seguimiento está en modo de consulta en esta versión.", 403);
  }
}

export async function update(req: Request, res: Response) {
  checkEnvironment();
  const parsed = patch.safeParse(req.body);
  const id = String(req.params.id);
  if (!parsed.success || !/^[a-f\d]{24}$/i.test(id)) throw new CustomError("Acción o pedido no válido.", 400);
  const { date, action } = parsed.data;
  await record(date, id, action, res.locals.operator);
  res.send(await board(date, res.locals.operator));
}

export async function settings(req: Request, res: Response) {
  checkEnvironment();
  const parsed = setup.safeParse(req.body);
  if (!parsed.success) throw new CustomError("Revisa la configuración solicitada.", 400);
  res.send({ message: await configure(res.locals.operator, parsed.data) });
}

export async function cron(req: Request, res: Response) {
  const hash = (v: string) => createHash("sha256").update(v).digest();
  const secret = process.env.CRON_SECRET;
  if (!secret || !timingSafeEqual(hash(req.get("authorization") || ""), hash("Bearer " + secret))) {
    res.sendStatus(401);
    return;
  }
  res.send(await runTracking());
}
