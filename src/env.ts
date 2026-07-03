/**
 * Centralized environment configuration.
 *
 * Read once at startup; validated/typed here so the rest of the app can
 * import a single `env` object instead of touching `process.env` directly.
 *
 * Copy `.env.example` to `.env` and adjust for your environment.
 * In production, set these as real environment variables on the host.
 */
function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) {
    throw new Error(
      `Missing required environment variable: ${name}. ` +
        `Copy .env.example to .env and fill it in.`,
    );
  }
  return value;
}

/** Absolute (or scheme+host) base URL used to build public file URLs for OG tags. */
export const PUBLIC_BASE_URL = (
  process.env.PUBLIC_BASE_URL ?? "http://localhost:3001"
).replace(/\/+$/, "");

/**
 * Absolute (scheme + host) base URL of the FRONTEND, used to build the
 * shareable /v/{id}?v={n} embed links returned by the API (so ShareX can copy
 * the embed URL to the clipboard). Defaults to the Next.js dev port.
 * In production this is your Vercel URL, e.g. https://your-app.vercel.app
 */
export const PUBLIC_SITE_URL = (
  process.env.PUBLIC_SITE_URL ?? "http://localhost:3000"
).replace(/\/+$/, "");

export const env = {
  PORT: Number(process.env.PORT ?? 3001),
  /** Shared secret for signing JWTs. MUST be set; throw loudly if missing. */
  JWT_SECRET: required("JWT_SECRET", "dev-insecure-secret-change-me"),
  /** Frontend origin allowed to call the API with credentials (CORS). */
  CORS_ORIGIN: process.env.CORS_ORIGIN ?? "http://localhost:3000",
  /** Folder where uploaded files are stored on disk. */
  UPLOAD_DIR: process.env.UPLOAD_DIR ?? "./uploads",
  /** SQLite database file path. */
  DATABASE_PATH: process.env.DATABASE_PATH ?? "./data/app.sqlite",
  PUBLIC_BASE_URL,
  PUBLIC_SITE_URL,
} as const;

export type Env = typeof env;
