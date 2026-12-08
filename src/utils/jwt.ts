import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import createHttpError from "http-errors";
import { env } from "../config/env.js";
import type { IJwtPayload, IRefreshTokenPayload } from "../interfaces/jwt.interface.js";

const ALGORITHM = "HS256" as const;
export const ACCESS_TOKEN_TTL = "15m";
export const REFRESH_TOKEN_TTL_DAYS = 7;

export const daysToMs = (days: number) => days * 24 * 60 * 60 * 1000;

export const generateAccessToken = (payload: { id: string }) =>
  jwt.sign({ id: payload.id }, env.JWT_SECRET, { algorithm: ALGORITHM, expiresIn: ACCESS_TOKEN_TTL });

export const generateRefreshToken = (payload: { id: string }) =>
  jwt.sign({ id: payload.id }, env.JWT_REFRESH_SECRET, {
    algorithm: ALGORITHM,
    expiresIn: `${REFRESH_TOKEN_TTL_DAYS}d`,
    jwtid: crypto.randomUUID(),
  });

function verify<T>(token: string, secret: string, message: string): T {
  try {
    const decoded = jwt.verify(token, secret, { algorithms: [ALGORITHM] });
    if (typeof decoded === "object" && typeof decoded.id === "string") return decoded as T;
  } catch {
    // fall through
  }
  throw createHttpError.Unauthorized(message);
}

export const verifyAccessToken = (token: string): IJwtPayload =>
  verify<IJwtPayload>(token, env.JWT_SECRET, "Invalid or expired access token");

export const verifyRefreshToken = (token: string): IRefreshTokenPayload =>
  verify<IRefreshTokenPayload>(token, env.JWT_REFRESH_SECRET, "Invalid or expired refresh token");

/** Refresh tokens are stored hashed so a DB leak doesn't hand out live sessions. */
export const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");
