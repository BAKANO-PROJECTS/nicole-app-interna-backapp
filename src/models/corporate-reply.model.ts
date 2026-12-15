import { Schema, model } from "mongoose";

const schema = new Schema({
  // Hash del Message-ID. El índice nativo garantiza un solo registro por correo.
  _id: { type: String, required: true },
  company: { type: String, required: true },
  email: { type: String, required: true },
  subject: { type: String, default: "" },
  body: { type: String, required: true },
  receivedAt: { type: Date, required: true },
  createdAt: { type: Date, required: true },
  notified: { type: Boolean, default: false },
}, { versionKey: false });

schema.index({ email: 1, receivedAt: -1, createdAt: -1 });
export const CorporateReply = model("CorporateReply", schema);
