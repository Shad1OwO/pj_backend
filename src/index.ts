/**
 * Elysia app bootstrap.
 *
 * Wires CORS, the auth/media/file route plugins, the global error handler,
 * and a health check. Listens on the port from env (default 3001).
 */
import { Elysia } from "elysia";
import cors from "@elysia/cors";
import { mkdirSync } from "node:fs";
import { env } from "./env";
import { UnauthorizedError } from "./lib/auth";
import { authRoutes } from "./routes/auth";
import { mediaRoutes } from "./routes/media";
import { fileRoutes } from "./routes/files";

// Ensure the upload directory exists at boot (file writes also mkdir, but doing
// it here surfaces any permission problem immediately).
mkdirSync(env.UPLOAD_DIR, { recursive: true });

const app = new Elysia()
  .use(
    cors({
      origin: env.CORS_ORIGIN,
      credentials: true,
      methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type"],
    }),
  )
  .use(authRoutes)
  .use(mediaRoutes)
  .use(fileRoutes)
  .get("/health", () => ({ ok: true, time: Date.now() }))
  // Global error handler (`as: 'global'` so it applies to errors thrown inside
  // the child route plugins too, not just root-level routes). Maps our domain
  // errors to JSON and hides internal details for unexpected errors.
  .onError({ as: "global" }, ({ error, set }) => {
    if (error instanceof UnauthorizedError) {
      set.status = 401;
      return { error: error.message };
    }
    // Errors with a numeric `.status` (our BadInput / ValidationError) map to
    // that status with a JSON body.
    const anyErr = error as Error & { status?: number };
    if (typeof anyErr.status === "number") {
      set.status = anyErr.status;
      return { error: anyErr.message };
    }
    console.error("[unhandled]", error);
    set.status = 500;
    return { error: "Internal server error" };
  })
  .listen(env.PORT);

console.log(
  `🦊 Elysia backend running at ${app.server?.hostname}:${app.server?.port}`,
);
console.log(`   PUBLIC_BASE_URL = ${env.PUBLIC_BASE_URL}`);
console.log(`   CORS origin     = ${env.CORS_ORIGIN}`);

export { app };
