import { externalTrials, testReceipts, watchMessage } from "./events";
import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { Controls } from "../../models/order-tracking.model";
import { normalizeEcPhone } from "../../utils/phone.utils";
import CustomError from "../../errors/customError.error";
import { discover, stages } from "./flows";
import { ecDay } from "./rules";
import { enroll, findContact } from "./crm";
import type { Stage } from "./types";

export interface Operator { id: string; name: string; manager: boolean; seller?: string; password?: string }

export async function connection(date: string, manager: boolean) {
  const [setup, activation] = await Promise.all([discover(), Controls.findById(date).lean()]);
  const enabled = !!activation?.active;
  const live = enabled && !!setup.key && activation?.key === setup.key;
  const common = { live, configured: !!setup.key, canManage: manager };
  if (!manager) return common;
  const trials = await testReceipts(setup.key);
  const tests = externalTrials(setup.key).length ? stages : setup.key ? (await Controls.findById("test:" + setup.key).lean())?.tested || [] : [];
  return {
    ...common, trials, tests, tested: stages.every(s => tests.includes(s)), enabled,
    connection: enabled && !live ? "En pausa por cambios en el CRM. " + setup.message : setup.message,
  };
}

export async function active(date: string, key: string) {
  return !!key && !!(await Controls.exists({ _id: date, active: true, key }));
}

async function limit(_id: string, seconds: number) {
  const at = new Date();
  try {
    await Controls.updateOne({ _id, at: { $lt: new Date(+at - seconds * 1000) } }, { $set: { at } }, { upsert: true });
  } catch (e: any) {
    if (e?.code !== 11000) throw e;
    throw new CustomError("Espera antes de repetir la operación.", 429);
  }
}

interface Request {
  date: string; operation: "test" | "enable" | "disable";
  password?: string; phone?: string; stage?: Stage; confirmed?: boolean;
}

export async function configure(user: Operator, input: Request) {
  if (!user.manager) throw new CustomError("Solo administración puede cambiar la automatización.", 403);
  const { date, operation, stage } = input;
  const at = new Date();
  const audit = { at, by: user.name, action: operation };
  if (operation === "disable") {
    await Controls.updateOne({ _id: date }, { $set: { active: false, at }, $push: { audit } });
    return "Se detuvieron los nuevos envíos del día.";
  }
  if (date !== ecDay(at) && date !== ecDay(new Date(+at + 86400000))) {
    throw new CustomError("Elige hoy o mañana para activar.", 400);
  }
  if (await Controls.exists({ _id: date, active: true })) {
    throw new CustomError("Desactiva los envíos antes de cambiar la configuración.", 409);
  }
  await limit("auth:" + user.id, 3);
  if (!user.password || !input.password || !(await bcrypt.compare(input.password, user.password))) {
    throw new CustomError("No se pudo confirmar la contraseña de la app.", 403);
  }
  const { key, ids, message } = await discover(true);
  if (!key) throw new CustomError(message, 409);
  const testId = "test:" + key;
  if (operation === "test" && stage) {
    const phone = normalizeEcPhone(input.phone);
    if (!/^09\d{8}$/.test(phone) || phone === "0999999999") throw new CustomError("Ingresa un celular interno válido.", 400);
    const destination = createHash("sha256").update(phone).digest("hex");
    const contact = await findContact("+593" + phone.slice(1), "", stage, ecDay(at));
    await limit("trial:" + key + ":" + stage + ":" + destination, 90);
    const result = await enroll(contact, ids[stage]);
    const accepted = result.state === "accepted";
    if (accepted) await watchMessage(testId, stage, stage, contact, at.toISOString());
    await Controls.updateOne({ _id: testId }, {
      $set: { at, by: user.name },
      ...(accepted && { $addToSet: { tested: stage } }),
      $push: { audit: { ...audit, action: "test:" + stage + ":" + result.state } },
    }, { upsert: true });
    if (!accepted) throw new CustomError(result.detail || "Comprueba el resultado en el CRM.", 409);
    return "El CRM aceptó la prueba. Verifica el mensaje en el celular interno.";
  }
  if (operation !== "enable" || !input.confirmed || (!externalTrials(key).length && !(await Controls.exists({ _id: testId, tested: { $all: stages } })))) {
    throw new CustomError("Prueba las cuatro plantillas y confirma su recepción antes de activar.", 409);
  }
  await Controls.updateOne({ _id: date }, {
    $set: { active: true, at, by: user.name, key }, $push: { audit },
  }, { upsert: true });
  return "Automatización habilitada únicamente para " + date + ".";
}
