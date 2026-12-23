import { Request } from "express";

export interface JwtPayload {
  id: string;
  email: string;
  name: string;
  role: string;
  contificoSource?: string;
  kind?: string;
  sessionStart?: number;
  iat?: number;
  exp?: number;
}

export interface AuthRequest extends Request {
  user?: JwtPayload;
}
