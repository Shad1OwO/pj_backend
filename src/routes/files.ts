/**
 * Public raw file serving: GET /u/:name
 *
 * This is the URL referenced by og:image / og:video in the frontend's OG tags.
 * Supports HTTP Range requests so embedded videos seek and stream properly.
 * Responds with the correct Content-Type, Content-Length, and long cache headers.
 */
import { Elysia } from "elysia";
import { join } from "node:path";
import { env } from "../env";

// Only allow stored filenames matching our id.ext pattern — prevents path
// traversal via crafted `name` values.
const SAFE_NAME = /^[A-Za-z0-9_-]{1,64}\.[a-z0-9]{2,5}$/;

// Cap a single range response to this many bytes, to limit abuse from huge
// multipart-bytes range requests. Video players re-request the next chunk.
const MAX_RANGE_BYTES = 8 * 1024 * 1024; // 8 MB

/** Parse a single-range `Range: bytes=start-end` header. Returns null if invalid. */
function parseRange(header: string | null, total: number): { start: number; end: number } | null {
  if (!header) return null;
  const m = header.match(/^bytes=(\d*)-(\d*)$/);
  if (!m) return null;
  const startRaw = m[1];
  const endRaw = m[2];

  let start: number;
  let end: number;
  if (startRaw === "" && endRaw === "") return null; // unsatisfiable
  if (startRaw === "") {
    // suffix range: bytes=-N -> last N bytes
    const suffix = parseInt(endRaw, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = parseInt(startRaw, 10);
    if (!Number.isFinite(start) || start < 0 || start >= total) return null;
    end = endRaw === "" ? total - 1 : parseInt(endRaw, 10);
    if (!Number.isFinite(end) || end < start) return null;
    end = Math.min(end, total - 1);
  }

  // Cap the range size; clients can request subsequent ranges.
  if (end - start + 1 > MAX_RANGE_BYTES) {
    end = start + MAX_RANGE_BYTES - 1;
  }
  return { start, end };
}

export const fileRoutes = new Elysia({ prefix: "/u" }).get(
  "/:name",
  ({ params, request, set }) => {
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

    const contentType = file.type;
    set.headers["content-type"] = contentType;
    set.headers["accept-ranges"] = "bytes";
    set.headers["cache-control"] = "public, max-age=31536000, immutable";

    const range = parseRange(request.headers.get("range"), Number(file.size));
    if (!range) {
      // Full file response.
      set.headers["content-length"] = String(file.size);
      return file;
    }

    // Partial content (206) with the requested byte slice.
    set.status = 206;
    set.headers["content-length"] = String(range.end - range.start + 1);
    set.headers["content-range"] = `bytes ${range.start}-${range.end}/${file.size}`;
    return file.slice(range.start, range.end + 1);
  },
);
