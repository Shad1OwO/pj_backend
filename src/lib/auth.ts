/**
 * Authentication helpers.
 *
 * The auth state is carried in an httpOnly cookie named `auth_token`,
 * containing a signed JWT. We expose helpers to set/clear the cookie and to
 * resolve the current user from the Cookie header. Routes call `requireUser`
 * and return 401 when authentication is missing.
 */
import { queries } from "../db";
import { signJwt, verifyJwt } from "./jwt";

export const AUTH_COOKIE = "auth_token";
const SEVEN_DAYS = 60 * 60 * 24 * 7;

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
 * Extract the JWT from the Cookie header, verify it, and return the user.
 * Returns null if there's no cookie, the token is invalid/expired, or the
 * user no longer exists.
 */
export async function resolveUser(
  cookieHeader: string | null | undefined,
): Promise<AuthUser | null> {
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

/** Throws UnauthorizedError (-> 401) if no valid session. */
export async function requireUser(
  cookieHeader: string | null | undefined,
): Promise<AuthUser> {
  const user = await resolveUser(cookieHeader);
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
