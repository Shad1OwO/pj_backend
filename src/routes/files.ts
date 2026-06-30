/**
 * Public raw file serving: GET /u/:name
 *
 * This is the URL referenced by og:image / og:video in the frontend's OG tags.
 * It must respond with the correct Content-Type and a stable byte range so
 * Discord's crawler can fetch it reliably.
 */
import { Elysia } from "elysia";
import { join } from "node:path";
import { env } from "../env";

// Only allow stored filenames matching our id.ext pattern — prevents path
// traversal via crafted `name` values.
const SAFE_NAME = /^[A-Za-z0-9_-]{1,64}\.[a-z0-9]{2,5}$/;

export const fileRoutes = new Elysia({ prefix: "/u" }).get(
  "/:name",
  ({ params, set }) => {
    const name = params.name as string;
    if (!SAFE_NAME.test(name)) {
      set.status = 404;
      return "Not found";
    }
    const filePath = join(env.UPLOAD_DIR, name);
    const file = Bun.file(filePath);
    if (file.size === 0) {
      // Bun.file reports size 0 for nonexistent files.
      set.status = 404;
      return "Not found";
    }
    set.headers["content-type"] = file.type;
    set.headers["cache-control"] = "public, max-age=31536000, immutable";
    return file;
  },
);
