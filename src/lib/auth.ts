/**
 * Authentication helpers.
 *
 * The auth state is carried in an httpOnly cookie named `auth_token`,
 * containing a signed JWT. We expose helpers to set/clear the cookie and to
 * resolve the current user from the Cookie header. Routes call `requireUser`
 * and return 401 when authentication is missing.
 */
import { queries } from "../db";
import type { UserRecord } from "../db";
import { signJwt, verifyJwt } from "./jwt";

export const AUTH_COOKIE = "auth_token";
const SEVEN_DAYS = 60 * 60 * 24 * 7;

/** SHA-256 of a string, returned as lowercase hex. Uses the global WebCrypto. */
export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  const bytes = new Uint8Array(digest);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Resolve a user from an `Authorization: Bearer <token>` header, if present.
 * Returns null when the header is absent/malformed or the token is unknown.
 */
async function resolveUserFromBearer(
  authHeader: string | null | undefined,
): Promise<UserRecord | null> {
  if (!authHeader || !authHeader.toLowerCase().startsWith("bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  return queries.findUserByTokenHash(tokenHash);
}

export type AuthUser = {
  id: string;
  email: string;
};

/**
 * Structural shape for "something that holds a cookie jar". Elysia's route
 * `set` object satisfies this (its `cookie` may be `undefined` initially), so
 * we initialize it lazily and assign without fighting the framework's heavy
 * generic inference.
 */
type CookieSetter = {
  cookie?: Record<string, unknown>;
};

function bakeCookie(set: CookieSetter, value: string, maxAge: number): void {
  if (!set.cookie) set.cookie = {};
  set.cookie[AUTH_COOKIE] = {
    value,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge,
  };
}

export async function setAuthCookie(
  set: CookieSetter,
  userId: string,
  email: string,
): Promise<void> {
  const token = await signJwt({ sub: userId, email });
  bakeCookie(set, token, SEVEN_DAYS);
}

export async function clearAuthCookie(set: CookieSetter): Promise<void> {
  bakeCookie(set, "", 0);
}

/**
 * Resolve the current user from request headers. Supports TWO auth methods:
 *   1. `Authorization: Bearer <token>` — used by ShareX (desktop app, no cookie)
 *   2. `Cookie: auth_token=<jwt>` — used by the browser frontend
 * Bearer is checked first. Returns null if neither resolves to a user.
 */
export async function resolveUser(
  cookieHeader: string | null | undefined,
  authHeader?: string | null | undefined,
): Promise<AuthUser | null> {
  // 1. Bearer token (ShareX)
  const bearerUser = await resolveUserFromBearer(authHeader ?? null);
  if (bearerUser) {
    return { id: bearerUser.id, email: bearerUser.email };
  }

  // 2. Session cookie (browser)
  if (!cookieHeader) return null;
  const match = cookieHeader
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${AUTH_COOKIE}=`));
  if (!match) return null;
  const token = decodeURIComponent(match.slice(AUTH_COOKIE.length + 1));
  const payload = await verifyJwt(token);
  if (!payload) return null;
  const user = queries.findUserById(payload.sub);
  if (!user) return null;
  return { id: user.id, email: user.email };
}

/** Throws UnauthorizedError (-> 401) if no valid session or token. */
export async function requireUser(
  cookieHeader: string | null | undefined,
  authHeader?: string | null | undefined,
): Promise<AuthUser> {
  const user = await resolveUser(cookieHeader, authHeader);
  if (!user) {
    throw new UnauthorizedError();
  }
  return user;
}

/**
 * 401 error. Elysia's error handler keys off `.code`, so we set a stable code;
 * the global onError in index.ts maps it to a 401 JSON body.
 */
export class UnauthorizedError extends Error {
  code = "UNAUTHORIZED" as const;
  status = 401 as const;
  constructor(message = "Unauthorized") {
    super(message);
    this.name = "UnauthorizedError";
  }
}
