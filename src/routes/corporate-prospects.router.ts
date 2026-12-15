import { Router } from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import { Types } from "mongoose";
import { z } from "zod";
import { authMiddleware } from "../middlewares/auth.middleware";
import { CorporateReply } from "../models/corporate-reply.model";
import { NotificationModel } from "../models/notification.model";
import { UserModel } from "../models/user.model";
import { AuthRequest } from "../types/AuthRequest";

const router = Router();
const roles = ["admin", "superadmin", "sales", "SALES_MANAGER", "SALES_REP"];
const audience = { role: { $in: roles }, contificoSource: { $ne: "sucree" } };
const hash = (value: string) => createHash("sha256").update(value).digest();

const reply = z.object({
  kind: z.literal("human_reply"),
  messageId: z.string().trim().min(1).max(500),
  company: z.string().trim().min(1).max(180).regex(/^[^\r\n]+$/),
  email: z.string().trim().max(254).email().toLowerCase(),
  subject: z.string().trim().max(500),
  body: z.string().trim().min(1).max(6000),
  receivedAt: z.string().datetime({ offset: true }).transform(value => new Date(value)),
}).strict();

// El agente filtra cabeceras y elimina citas antes de entregar texto plano.
function excluded({ email, subject, body }: z.infer<typeof reply>) {
  return /^(mailer-daemon|postmaster|no-?reply)@/i.test(email)
    || /(automatic reply|auto.?reply|respuesta autom[aá]tica|fuera de (la )?oficina|out of office|undeliverable|delivery status notification|mail delivery failed)/i.test(subject)
    || /^(?:re:\s*)?(?:baja|unsubscribe|eliminar|no (?:me |nos )?contacten|no (?:deseo|quiero) recibir|darme de baja)\b/im.test(subject + "\n" + body);
}

router.post("/replies", async (req, res) => {
  const secret = process.env.CORPORATE_INGEST_TOKEN;
  if (!secret || secret.length < 32 || !timingSafeEqual(hash(req.get("authorization") || ""), hash("Bearer " + secret))) {
    res.sendStatus(401);
    return;
  }
  const parsed = reply.safeParse(req.body);
  if (!parsed.success || excluded(parsed.data)) {
    res.sendStatus(422);
    return;
  }
  if (req.get("X-Dry-Run") === "1") {
    res.json({ ok: true, dryRun: true });
    return;
  }
  const { messageId, kind, ...fields } = parsed.data;
  const _id = hash(messageId).toString("hex");
  try {
    const result = await CorporateReply.updateOne({ _id }, {
      $setOnInsert: { ...fields, createdAt: new Date() },
    }, { upsert: true });
    const pending = await CorporateReply.findOne({ _id, notified: false }).select("company").lean();
    if (pending) {
      const recipients = await UserModel.find(audience).select("_id").lean();
      // Un ID estable permite reintentar avisos parciales sin repetirlos ni marcarlos como nuevos.
      if (recipients.length) {
        await NotificationModel.bulkWrite(recipients.map(({ _id: user }) => ({
          updateOne: {
            filter: { _id: new Types.ObjectId(hash(_id + ":" + user).subarray(0, 12)) },
            update: { $setOnInsert: {
              user, type: "CORPORATE_REPLY", title: "Respuesta corporativa",
              message: pending.company + " respondió al equipo de eventos.",
              createdAt: new Date(), updatedAt: new Date(), readAt: null,
            } },
            upsert: true,
            timestamps: false,
          },
        })));
      }
      await CorporateReply.updateOne({ _id }, { $set: { notified: true } });
    }
    res.status(result.upsertedCount ? 201 : 200).json({ ok: true });
  } catch {
    res.status(503).json({ message: "No se pudo registrar la respuesta. Reintenta la entrega." });
  }
});

const listing = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  q: z.string().trim().max(100).default(""),
});

router.get("/", authMiddleware, async (req: AuthRequest, res) => {
  res.set("Cache-Control", "private, no-store");
  const user = req.user;
  if (!user || !roles.includes(user.role) || user.contificoSource === "sucree"
    || !Types.ObjectId.isValid(user.id) || !await UserModel.exists({ _id: user.id, email: user.email, ...audience })) {
    res.sendStatus(403);
    return;
  }
  const parsed = listing.safeParse(req.query);
  if (!parsed.success) {
    res.sendStatus(400);
    return;
  }
  const { page, limit, q } = parsed.data;
  const search = new RegExp(q.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&"), "i");
  const [result] = await CorporateReply.aggregate([
    { $sort: { email: 1, receivedAt: -1, createdAt: -1 } },
    { $group: { _id: "$email", latest: { $first: "$$ROOT" } } },
    { $replaceWith: "$latest" },
    { $project: { notified: 0 } },
    ...(q ? [{ $match: { $or: [{ company: search }, { email: search }] } }] : []),
    { $facet: {
      count: [{ $count: "total" }],
      items: [{ $sort: { createdAt: -1, _id: -1 } }, { $skip: (page - 1) * limit }, { $limit: limit }],
    } },
  ]);
  res.json({ items: result.items, total: result.count[0]?.total ?? 0 });
});

export default router;
