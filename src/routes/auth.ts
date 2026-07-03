/**
 * Authentication routes: register / login / logout / me / patch me.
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
  sha256Hex,
} from "../lib/auth";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_DISPLAY_NAME = 40;

function assertValidCredentials(
  email: unknown,
  password: unknown,
): { email: string; password: string } {
  if (typeof email !== "string" || !EMAIL_RE.test(email)) {
    throw new BadInput("A valid email is required.");
  }
  if (typeof password !== "string" || password.length < 8) {
    throw new BadInput("Password must be at least 8 characters.");
  }
  return { email: email.toLowerCase().trim(), password };
}

/** Normalize an optional display name (trim + length cap). */
function takeDisplayName(v: unknown): string {
  if (typeof v !== "string") return "";
  return v.trim().slice(0, MAX_DISPLAY_NAME);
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
    const displayName = takeDisplayName((body as { displayName?: unknown }).displayName);
    if (queries.findUserByEmail(email)) {
      throw new BadInput("An account with that email already exists.");
    }
    const passwordHash = await Bun.password.hash(password);
    const user = queries.createUser({
      id: newUserId(),
      email,
      passwordHash,
      displayName,
      createdAt: Date.now(),
    });
    await setAuthCookie(set, user.id, user.email);
    set.status = 201;
    return { user: { id: user.id, email: user.email, displayName: user.display_name } };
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
    return { user: { id: user.id, email: user.email, displayName: user.display_name } };
  })
  .post("/logout", async ({ set }) => {
    await clearAuthCookie(set);
    return { ok: true };
  })
  .get("/me", async ({ request, set }) => {
    const session = await resolveUser(request.headers.get("cookie"));
    if (!session) {
      set.status = 401;
      return { user: null };
    }
    const user = queries.findUserById(session.id);
    if (!user) {
      set.status = 401;
      return { user: null };
    }
    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
      },
    };
  })
  // Update the current user's display name (auth required)
  .patch("/me", async ({ body, request, set }) => {
    const session = await resolveUser(request.headers.get("cookie"));
    if (!session) {
      set.status = 401;
      return { error: "Unauthorized" };
    }
    const displayName = takeDisplayName((body as { displayName?: unknown }).displayName);
    const updated = queries.updateUserDisplayName(session.id, displayName);
    if (!updated) {
      set.status = 404;
      return { error: "Not found" };
    }
    return {
      user: {
        id: updated.id,
        email: updated.email,
        displayName: updated.display_name,
      },
    };
  })
  // --- ShareX API token management (cookie-auth: browser only) ---
  // Generate (or regenerate) an API token. The raw token is returned ONCE; we
  // store only its SHA-256 hash, so it can never be shown again.
  .post("/token", async ({ request, set }) => {
    const session = await resolveUser(request.headers.get("cookie"));
    if (!session) {
      set.status = 401;
      return { error: "Unauthorized" };
    }
    // 32 random bytes -> base64url, prefixed for readability.
    const raw = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
    const token = `ncz_${raw}`;
    const hash = await sha256Hex(token);
    queries.setApiTokenHash(session.id, hash);
    set.status = 201;
    return { token };
  })
  // Whether a token currently exists (never returns the value).
  .get("/token", async ({ request, set }) => {
    const session = await resolveUser(request.headers.get("cookie"));
    if (!session) {
      set.status = 401;
      return { error: "Unauthorized" };
    }
    const user = queries.findUserById(session.id);
    return { hasToken: !!user?.api_token_hash };
  })
  // Revoke the current token.
  .delete("/token", async ({ request, set }) => {
    const session = await resolveUser(request.headers.get("cookie"));
    if (!session) {
      set.status = 401;
      return { error: "Unauthorized" };
    }
    queries.clearApiTokenHash(session.id);
    return { ok: true };
  });

// Ensure the cookie name is exported for any consumer that needs to clear it.
export { AUTH_COOKIE };
