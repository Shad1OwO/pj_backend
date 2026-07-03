/**
 * Media routes: upload / list / public-get / patch / delete.
 *
 * Multipart note (Elysia 1.4.x on Bun): for `multipart/form-data`, fields from
 * `request.formData()` are grouped; a single file field arrives as a native
 * `File` (subclass of `Blob`) at `body.file`. We read bytes via
 * `await file.arrayBuffer()` and metadata via `file.name` / `file.type` / `file.size`.
 */
import { Elysia } from "elysia";
import { mkdir, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { env } from "../env";
import { queries } from "../db";
import { newMediaId } from "../lib/id";
import { requireUser } from "../lib/auth";
import { toOwnerDTO, toPublicDTO } from "../lib/media";
import { detectDimensions } from "../lib/dimensions";

// --- Validation rules ------------------------------------------------------

const MAX_BYTES = 25 * 1024 * 1024; // 25 MB upload cap

/** Allowed MIME types mapped to whether they are treated as video for OG. */
const ALLOWED: Record<string, boolean> = {
  "image/png": false,
  "image/jpeg": false,
  "image/gif": false, // GIFs render inline as images in Discord OG
  "image/webp": false,
  "image/avif": false,
  "image/bmp": false,
  "image/svg+xml": false,
  "image/x-icon": false,
  "image/tiff": false,
  "video/mp4": true,
  "video/webm": true,
  "video/ogg": true,
  "video/quicktime": true,
};

/**
 * Magic-byte signatures used to confirm the actual content of a file, so a
 * renamed non-media file can't sneak past the MIME check. We verify the first
 * few bytes match one of these known media headers.
 */
const SIGNATURES: Array<{ offset: number; bytes: number[]; mime: string }> = [
  { offset: 0, bytes: [0x89, 0x50, 0x4e, 0x47], mime: "image/png" }, // ‰PNG
  { offset: 0, bytes: [0xff, 0xd8, 0xff], mime: "image/jpeg" }, // ÿØÿ
  { offset: 0, bytes: [0x47, 0x49, 0x46, 0x38], mime: "image/gif" }, // GIF8
  { offset: 0, bytes: [0x42, 0x4d], mime: "image/bmp" }, // BM
  // WebP / AVIF share the RIFF/ftyp box; we accept any RIFF file as WebP-ish.
  { offset: 0, bytes: [0x52, 0x49, 0x46, 0x46], mime: "image/webp" }, // RIFF
  { offset: 0, bytes: [0x00, 0x00, 0x00], mime: "image/avif" }, // AVIF/HEIC box (loose)
  { offset: 0, bytes: [0x00, 0x00, 0x01, 0x00], mime: "image/x-icon" }, // .ico
  { offset: 0, bytes: [0x49, 0x49, 0x2a, 0x00], mime: "image/tiff" }, // II*
  { offset: 0, bytes: [0x4d, 0x4d, 0x00, 0x2a], mime: "image/tiff" }, // MM*
  // MP4: ISO base media 'ftyp' at offset 4
  { offset: 4, bytes: [0x66, 0x74, 0x79, 0x70], mime: "video/mp4" }, // ftyp
  // WebM: EBML header
  { offset: 0, bytes: [0x1a, 0x45, 0xdf, 0xa3], mime: "video/webm" },
  // OGG
  { offset: 0, bytes: [0x4f, 0x67, 0x67, 0x53], mime: "video/ogg" }, // OggS
  // QuickTime/MOV
  { offset: 4, bytes: [0x6d, 0x6f, 0x6f, 0x76], mime: "video/quicktime" }, // moov
  { offset: 4, bytes: [0x71, 0x74, 0x20, 0x20], mime: "video/quicktime" }, // qt
];

class ValidationError extends Error {
  code = "VALIDATION" as const;
  status = 400 as const;
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

/** Detect the true MIME type of a file from its magic bytes. */
function detectMime(bytes: Uint8Array): string | null {
  for (const sig of SIGNATURES) {
    if (bytes.length < sig.offset + sig.bytes.length) continue;
    const matches = sig.bytes.every(
      (b, i) => bytes[sig.offset + i] === b,
    );
    if (matches) return sig.mime;
  }
  return null;
}

/** A validated upload: the file object, its raw bytes, and its sniffed MIME. */
interface ValidatedFile {
  file: File;
  bytes: Uint8Array;
  /** True MIME determined from magic bytes (never trusts the client). */
  mime: string;
}

/**
 * Extract and validate the uploaded file from the multipart body.
 *
 * We do NOT trust the client-declared content type; Bun may also sniff it. We
 * read the bytes and verify the actual magic-byte signature against the
 * allowlist, then return the sniffed MIME for storage.
 */
async function takeFile(body: unknown): Promise<ValidatedFile> {
  const file = (body as { file?: unknown }).file;
  if (!file || !(file instanceof Blob)) {
    throw new ValidationError("No file uploaded. Send a 'file' field.");
  }
  if (file.size === 0) {
    throw new ValidationError("Uploaded file is empty.");
  }
  if (file.size > MAX_BYTES) {
    throw new ValidationError(`File is too large (max ${MAX_BYTES / 1024 / 1024} MB).`);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const detected = detectMime(bytes);
  if (!detected || !(detected in ALLOWED)) {
    throw new ValidationError(
      "Unsupported or unrecognized file type. Allowed: PNG, JPEG, GIF, WebP, BMP, MP4, WebM, OGG, MOV.",
    );
  }
  return { file: file as File, bytes, mime: detected };
}

function takeString(body: unknown, key: string, max: number): string {
  const v = (body as Record<string, unknown>)[key];
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") {
    throw new ValidationError(`Field '${key}' must be a string.`);
  }
  const trimmed = v.trim().slice(0, max);
  return trimmed;
}

/** Coerce a body field into a boolean (accepts bool, "true"/"false", 0/1). */
function takeBool(body: unknown, key: string): boolean {
  const v = (body as Record<string, unknown>)[key];
  if (v === undefined || v === null) return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") return v.toLowerCase() === "true" || v === "1";
  return false;
}

/** Build a safe stored filename: <id>.<ext> — never trust the client's name. */
function safeStoredFilename(id: string, originalName: string, mime: string): string {
  const extFromName = originalName.includes(".")
    ? originalName.split(".").pop()!.toLowerCase()
    : "";
  // Prefer the extension from the original name when it's sane, else map by MIME.
  const extByMime: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/avif": "avif",
    "image/bmp": "bmp",
    "image/svg+xml": "svg",
    "image/x-icon": "ico",
    "image/tiff": "tif",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/ogg": "ogv",
    "video/quicktime": "mov",
  };
  const ext = /^[a-z0-9]{2,5}$/.test(extFromName) ? extFromName : extByMime[mime] ?? "bin";
  return `${id}.${ext}`;
}

// --- Routes ----------------------------------------------------------------

export const mediaRoutes = new Elysia({ prefix: "/api/media" })
  // Upload (auth required)
  .post("/", async ({ body, request, set }) => {
    const user = await requireUser(
      request.headers.get("cookie"),
      request.headers.get("authorization"),
    );
    const { file, bytes, mime } = await takeFile(body);
    const title = takeString(body, "title", 200);
    const description = takeString(body, "description", 2000);
    const showSize = takeBool(body, "showSize");
    const showTimestamp = takeBool(body, "showTimestamp");
    const showUploader = takeBool(body, "showUploader");

    const id = newMediaId();
    const storedFilename = safeStoredFilename(id, file.name, mime);

    // Persist file to disk BEFORE inserting the DB row, so a DB row never
    // points at a missing file. If the write fails, we bail before insert.
    await mkdir(env.UPLOAD_DIR, { recursive: true });
    await writeFile(join(env.UPLOAD_DIR, storedFilename), bytes);

    const isVideo = ALLOWED[mime] === true;
    // Best-effort dimension detection from magic bytes (images only). Returns
    // null for video/unknown formats; the embed still renders without them.
    const dims = isVideo ? null : detectDimensions(bytes, mime);
    const created = queries.createMedia({
      id,
      userId: user.id,
      storedFilename,
      originalFilename: file.name || storedFilename,
      mimeType: mime,
      size: file.size,
      width: dims ? dims.width : null,
      height: dims ? dims.height : null,
      isVideo,
      title: title || "Untitled",
      description,
      showSize,
      showTimestamp,
      showUploader,
      createdAt: Date.now(),
    });

    set.status = 201;
    return { media: toOwnerDTO(created, queries.findUserById(user.id)) };
  })
  // List own uploads (auth required)
  .get("/", async ({ request }) => {
    const user = await requireUser(
      request.headers.get("cookie"),
      request.headers.get("authorization"),
    );
    const rows = queries.listMediaByUser(user.id);
    const owner = queries.findUserById(user.id);
    return { media: rows.map((r) => toOwnerDTO(r, owner)) };
  })
  // Public metadata for a media item — used by Next.js generateMetadata.
  .get("/:id", async ({ params, set }) => {
    const row = queries.findMediaById(params.id as string);
    if (!row) {
      set.status = 404;
      return { error: "Not found" };
    }
    // Only look up the uploader if the media opted into showing it.
    const uploader =
      row.show_uploader === 1 ? queries.findUserById(row.user_id) : null;
    return { media: toPublicDTO(row, uploader) };
  })
  // Edit title/description/toggles (owner only)
  .patch("/:id", async ({ params, body, request, set }) => {
    const user = await requireUser(
      request.headers.get("cookie"),
      request.headers.get("authorization"),
    );
    const row = queries.findMediaById(params.id as string);
    if (!row) {
      set.status = 404;
      return { error: "Not found" };
    }
    if (row.user_id !== user.id) {
      set.status = 403;
      return { error: "You don't have permission to edit this." };
    }
    const title = takeString(body, "title", 200);
    const description = takeString(body, "description", 2000);
    const updated = queries.updateMediaMeta(row.id, {
      // title may be edited to empty -> keep previous title rather than blank.
      title: title || row.title,
      description,
      showSize: takeBool(body, "showSize"),
      showTimestamp: takeBool(body, "showTimestamp"),
      showUploader: takeBool(body, "showUploader"),
    });
    if (!updated) {
      set.status = 404;
      return { error: "Not found" };
    }
    return { media: toOwnerDTO(updated, queries.findUserById(user.id)) };
  })
  // Delete (owner only) — removes file + row
  .delete("/:id", async ({ params, request, set }) => {
    const user = await requireUser(
      request.headers.get("cookie"),
      request.headers.get("authorization"),
    );
    const row = queries.findMediaById(params.id as string);
    if (!row) {
      set.status = 404;
      return { error: "Not found" };
    }
    if (row.user_id !== user.id) {
      set.status = 403;
      return { error: "You don't have permission to delete this." };
    }
    queries.deleteMedia(row.id);
    try {
      await unlink(join(env.UPLOAD_DIR, row.stored_filename));
    } catch {
      // File may already be gone; not fatal.
    }
    return { ok: true };
  });
