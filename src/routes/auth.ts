/**
 * Authentication routes: register / login / logout / me.
 *
 * Passwords are hashed with `Bun.password` (argon2id by default).
 * Sessions are JWT cookies, not server-side session storage.
 */
import { Elysia } from "elysia";
import { queries } from "../db";
import { newUserId } from "../lib/id";
import {
  AUTH_COOKIE,
  clearAuthCookie,
  resolveUser,
  setAuthCookie,
} from "../lib/auth";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function assertValidCredentials(email: unknown, password: unknown): { email: string; password: string } {
  if (typeof email !== "string" || !EMAIL_RE.test(email)) {
    throw new BadInput("A valid email is required.");
  }
  if (typeof password !== "string" || password.length < 8) {
    throw new BadInput("Password must be at least 8 characters.");
  }
  return { email: email.toLowerCase().trim(), password };
}

/** 400 error with a `.status` field the global onError handler maps to HTTP 400. */
class BadInput extends Error {
  code = "BAD_INPUT" as const;
  status = 400 as const;
  constructor(message: string) {
    super(message);
    this.name = "BadInput";
  }
}

export const authRoutes = new Elysia({ prefix: "/api/auth" })
  .post("/register", async ({ body, set }) => {
    const { email, password } = assertValidCredentials(
      (body as { email?: unknown }).email,
      (body as { password?: unknown }).password,
    );
    if (queries.findUserByEmail(email)) {
      throw new BadInput("An account with that email already exists.");
    }
    const passwordHash = await Bun.password.hash(password);
    const user = queries.createUser({
      id: newUserId(),
      email,
      passwordHash,
      createdAt: Date.now(),
    });
    await setAuthCookie(set, user.id, user.email);
    set.status = 201;
    return { user: { id: user.id, email: user.email } };
  })
  .post("/login", async ({ body, set }) => {
    const { email, password } = assertValidCredentials(
      (body as { email?: unknown }).email,
      (body as { password?: unknown }).password,
    );
    const user = queries.findUserByEmail(email);
    // Always run a verify to avoid user-enumeration timing signals; if the
    // user doesn't exist, verify against a throwaway hash.
    const ok = user
      ? await Bun.password.verify(password, user.password_hash)
      : await Bun.password.verify(password, "$argon2id$v=19$m=65536,t=2,p=1$ZHVtbXk$YmFkZHVtbXk");
    if (!user || !ok) {
      set.status = 401;
      return { error: "Invalid email or password." };
    }
    await setAuthCookie(set, user.id, user.email);
    return { user: { id: user.id, email: user.email } };
  })
  .post("/logout", async ({ set }) => {
    await clearAuthCookie(set);
    return { ok: true };
  })
  .get("/me", async ({ request, set }) => {
    const user = await resolveUser(request.headers.get("cookie"));
    if (!user) {
      set.status = 401;
      return { user: null };
    }
    return { user };
  });

// Ensure the cookie name is exported for any consumer that needs to clear it.
export { AUTH_COOKIE };
