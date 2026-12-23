import { sign, verify } from "jsonwebtoken";

export const JWT_SECRET = process.env.JWT_SECRET || "token.01010101";

export const TOKEN_TTL = 12 * 60 * 60;
export const SESSION_TTL = 24 * 60 * 60;

const generateToken = async (user: any, originalStart?: number) => {
  const iat = Math.floor(Date.now() / 1000);
  const sessionStart = originalStart ?? iat;
  const jwt = sign(
    {
      kind: "app-session",
      sessionStart,
      iat,
      exp: Math.min(iat + TOKEN_TTL, sessionStart + SESSION_TTL),
      id: user._id || user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      contificoSource: user.contificoSource || 'nicole'
    },
    JWT_SECRET,
  );
  return jwt;
};

const verifyToken = async (jwt: string) => {
  const isOk = verify(jwt, JWT_SECRET);
  return isOk;
};

export { generateToken, verifyToken };
