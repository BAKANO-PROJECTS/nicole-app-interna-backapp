import { Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { HttpStatusCode } from "axios";
import { AuthRequest, JwtPayload } from "../types/AuthRequest";
import { JWT_SECRET } from "../utils/jwt.handle";

export function sessionInvalid(res: Response, message = "Token inválido o expirado."): void {
  res.set("Cache-Control", "no-store")
    .status(HttpStatusCode.Unauthorized)
    .send({ code: "SESSION_INVALID", message });
}

export function authMiddleware(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): void {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    sessionInvalid(res, "Acceso denegado. Se requiere token de autenticación.");
    return;
  }

  const token = authHeader.split(" ")[1];
  try {
    req.user = jwt.verify(token, JWT_SECRET) as JwtPayload;
  } catch {
    sessionInvalid(res);
    return;
  }
  next();
}
