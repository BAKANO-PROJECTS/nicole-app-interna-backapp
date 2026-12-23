import bcrypt from "bcryptjs";
import crypto from "crypto";
import { models } from "../models";
import { IUser } from "../models/user.model";
import { generateToken, SESSION_TTL, TOKEN_TTL } from "../utils/jwt.handle";
import type { JwtPayload } from "../types/AuthRequest";
import { EmailService } from "./email.service";

const FRONTEND_URL = process.env.FRONTEND_URL || "https://app.nicole.com.ec";

export class UserService {
  /**
   * Login user
   */
  async loginUser({ email, password }: Pick<IUser, "email" | "password">) {
    const user = await models.users.findOne({ email }).select("+password");
    if (!user) throw new Error("USER_NOT_FOUND");

    const passwordHash = user.password;
    const isCorrect = await bcrypt.compare(password!, passwordHash!);

    if (!isCorrect) throw new Error("PASSWORD_INCORRECT");

    const token = await generateToken(user);

    const userObj = user.toObject();
    delete userObj.password;

    const data = {
      token,
      user: userObj,
    };

    return data;
  }

  /** Solo recibe el JWT verificado por authMiddleware. No acepta datos del cuerpo. */
  async renewSession(claims: JwtPayload | undefined, token: string): Promise<string | null> {
    if (!claims || typeof claims !== "object") return null;
    const { kind, id, iat, exp, sessionStart = iat } = claims;
    // Los JWT de la app anteriores a la renovación no tenían kind ni sessionStart.
    const legacy = kind === undefined && claims.sessionStart === undefined;
    if (!legacy && (kind !== "app-session" || claims.sessionStart === undefined)) return null;
    if (typeof id !== "string" || !/^[a-f0-9]{24}$/i.test(id)) return null;
    if (!iat || !exp || !sessionStart || ![iat, exp, sessionStart].every(Number.isSafeInteger)) return null;
    const deadline = sessionStart + SESSION_TTL;
    if (sessionStart > iat || exp <= iat || exp > iat + TOKEN_TTL || exp > deadline) return null;

    const user = await models.users.findById(id)
      .select("name email role contificoSource updatedAt")
      .lean<IUser & { updatedAt?: Date }>();
    if (!user || user.role !== claims.role || user.email !== claims.email ||
        (user.contificoSource || "nicole") !== claims.contificoSource) return null;
    if (user.updatedAt && Math.floor(user.updatedAt.getTime() / 1000) > sessionStart) return null;

    // La consulta puede tardar. Comprobar otra vez el vencimiento antes de firmar.
    const now = Math.floor(Date.now() / 1000);
    if (iat > now || now >= exp) return null;
    if (now - iat < TOKEN_TTL / 2) return token;
    return generateToken(user, sessionStart);
  }

  /**
   * Create a new user with hashed password
   */
  async createUser(data: Partial<IUser>) {
    const { password, ...rest } = data;
    const hashedPassword = await bcrypt.hash(password || "123456", 10);

    const newUser = await models.users.create({
      ...rest,
      password: hashedPassword,
    });

    const userObj = newUser.toObject();
    delete userObj.password;

    return userObj;
  }

  /**
   * Find user by email
   */
  async findByEmail(email: string) {
    return await models.users.findOne({ email }).select('-password').lean();
  }

  /**
   * Find user by id
   */
  async findById(id: string) {
    return await models.users.findById(id).select('-password').lean();
  }

  /**
   * Get all users
   */
  async findAll(roleFilter?: string[]) {
    const query = roleFilter && roleFilter.length > 0
      ? { role: { $in: roleFilter } }
      : {};
    return await models.users.find(query).select('-password').lean();
  }

  /**
   * Update user
   */
  async updateUser(id: string, data: Partial<IUser>) {
    const { password, ...rest } = data;
    const updateData: any = { ...rest };

    if (password && password.trim() !== "") {
      updateData.password = await bcrypt.hash(password, 10);
    }

    const updatedUser = await models.users.findByIdAndUpdate(
      id,
      { $set: updateData },
      { new: true }
    );

    if (!updatedUser) throw new Error("USER_NOT_FOUND");

    const userObj = updatedUser.toObject();
    delete userObj.password;
    return userObj;
  }

  /**
   * Delete user
   */
  async deleteUser(id: string) {
    const result = await models.users.findByIdAndDelete(id);
    if (!result) throw new Error("USER_NOT_FOUND");
    return true;
  }

  /**
   * Solicita reset de contraseña: genera token (1h), lo guarda hasheado
   * y envía el email con el link. No revela si el email existe.
   */
  async requestPasswordReset(email: string) {
    const user = await models.users.findOne({ email: email.toLowerCase().trim() });
    if (!user) return; // Silencioso: no revelar existencia de cuentas

    const rawToken = crypto.randomBytes(32).toString("hex");
    const hashedToken = crypto.createHash("sha256").update(rawToken).digest("hex");

    user.resetPasswordToken = hashedToken;
    user.resetPasswordExpires = new Date(Date.now() + 60 * 60 * 1000); // 1 hora
    await user.save();

    const resetUrl = `${FRONTEND_URL}/reset-password?token=${rawToken}`;
    const emailService = new EmailService();
    await emailService.sendPasswordResetEmail(user.email, user.name, resetUrl);
  }

  /**
   * Restablece la contraseña con un token válido y no expirado.
   */
  async resetPassword(token: string, newPassword: string) {
    if (!token || !newPassword || newPassword.length < 8) {
      throw new Error("INVALID_RESET_REQUEST");
    }

    const hashedToken = crypto.createHash("sha256").update(token).digest("hex");

    const user = await models.users
      .findOne({
        resetPasswordToken: hashedToken,
        resetPasswordExpires: { $gt: new Date() },
      })
      .select("+resetPasswordToken +resetPasswordExpires");

    if (!user) throw new Error("INVALID_OR_EXPIRED_TOKEN");

    user.password = await bcrypt.hash(newPassword, 10);
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    await user.save();

    return true;
  }

  /**
   * Seed initial users if they don't exist
   */
  async seedInitialUsers() {
    const usersToSeed = [
      {
        email: "ventas@nicole.com.ec",
        password: "Nicole2020!",
        name: "Ventas",
        role: "SALES_MANAGER",
      },
      {
        email: "produccion@nicole.com.ec",
        password: "Nicole2020!",
        name: "Producción",
        role: "production",
      },
      {
        email: "retailmanager@nicole.com.ec",
        password: "Nicole2020!",
        name: "Retail Manager",
        role: "RetailManager",
      },
      {
        email: "compras@nicole.com.ec",
        password: "Nicole2020!",
        name: "Supply Chain Manager",
        role: "SUPPLY_CHAIN_MANAGER",
      },
      {
        email: "cocina@nicole.com.ec",
        password: "Nicole2020!",
        name: "Pantalla Cocina",
        role: "KITCHEN_DISPLAY",
      },
      {
        email: "bodega@nicole.com.ec",
        password: "Nicole2020!",
        name: "Receptor de Bodega",
        role: "WAREHOUSE_RECEIVER",
      },
    ];


    for (const userData of usersToSeed) {
      const exists = await this.findByEmail(userData.email);
      if (!exists) {
        await this.createUser(userData as IUser);
        console.log(`✅ Seeded user: ${userData.email}`);
      }
    }

    // Example instructions for Sales Manager:
    // User ventas@nicole.com.ec can now create SALES_REP users via the Management API.

  }
}
