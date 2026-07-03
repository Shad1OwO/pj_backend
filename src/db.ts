/**
 * SQLite database layer (Bun's built-in `bun:sqlite`).
 *
 * Owns the single Database instance and the schema. All queries go through
 * prepared statements in this module so the SQL lives in one place and the
 * rest of the app calls typed helper functions.
 */
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { env } from "./env";

// --- Types -----------------------------------------------------------------

export interface UserRecord {
  id: string;
  email: string;
  password_hash: string;
  display_name: string; // user-chosen public name; '' means none set
  api_token_hash: string | null; // SHA-256 hash of the ShareX API token (nullable)
  created_at: number;
}

export interface MediaRecord {
  id: string;
  user_id: string;
  stored_filename: string;
  original_filename: string;
  mime_type: string;
  size: number;
  width: number | null;
  height: number | null;
  is_video: number; // stored as 0/1 (SQLite has no native bool)
  title: string;
  description: string;
  show_size: number; // 0/1
  show_timestamp: number; // 0/1
  show_uploader: number; // 0/1
  scrape_version: number;
  created_at: number;
  updated_at: number;
}

// --- Connection ------------------------------------------------------------

/** Ensure the parent directory for the sqlite file exists before we open it. */
mkdirSync(dirname(env.DATABASE_PATH), { recursive: true });

/** A single shared connection. `bun:sqlite` is synchronous and fast on one connection. */
export const db = new Database(env.DATABASE_PATH, { create: true });

// Use WAL for better concurrent read performance (safe to ignore if it fails).
db.exec("PRAGMA journal_mode = WAL;");

// --- Schema ----------------------------------------------------------------

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    display_name  TEXT NOT NULL DEFAULT '',
    api_token_hash TEXT,
    created_at    INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS media (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stored_filename  TEXT NOT NULL,
    original_filename TEXT NOT NULL,
    mime_type        TEXT NOT NULL,
    size             INTEGER NOT NULL,
    width            INTEGER,
    height           INTEGER,
    is_video         INTEGER NOT NULL DEFAULT 0,
    title            TEXT NOT NULL,
    description      TEXT NOT NULL DEFAULT '',
    show_size        INTEGER NOT NULL DEFAULT 0,
    show_timestamp   INTEGER NOT NULL DEFAULT 0,
    show_uploader    INTEGER NOT NULL DEFAULT 0,
    scrape_version   INTEGER NOT NULL DEFAULT 1,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_media_user ON media(user_id);
`);

// --- Idempotent migrations for pre-existing databases ----------------------
// SQLite has no ADD COLUMN IF NOT EXISTS; guard each with a column check so the
// server boots cleanly whether the DB is fresh or from an earlier schema.
// NOTE: PRAGMA statements don't support bound parameters, so the (hardcoded,
// trusted) table name is interpolated directly.
function columnExists(table: "users" | "media", column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{
    name: string;
  }>;
  return rows.some((r) => r.name === column);
}

if (!columnExists("users", "display_name")) {
  db.exec(`ALTER TABLE users ADD COLUMN display_name TEXT NOT NULL DEFAULT '';`);
}
if (!columnExists("users", "api_token_hash")) {
  db.exec(`ALTER TABLE users ADD COLUMN api_token_hash TEXT;`);
}
for (const [table, column] of [
  ["media", "show_size"],
  ["media", "show_timestamp"],
  ["media", "show_uploader"],
] as const) {
  if (!columnExists(table, column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0;`);
  }
}

// --- Prepared statements ---------------------------------------------------

const stmts = {
  insertUser: db.prepare<
    UserRecord,
    {
      $id: string;
      $email: string;
      $password_hash: string;
      $display_name: string;
      $created_at: number;
    }
  >(
    `INSERT INTO users (id, email, password_hash, display_name, created_at)
     VALUES ($id, $email, $password_hash, $display_name, $created_at)
     RETURNING *`,
  ),
  getUserByEmail: db.prepare<UserRecord, { $email: string }>(
    `SELECT * FROM users WHERE email = $email LIMIT 1`,
  ),
  getUserById: db.prepare<UserRecord, { $id: string }>(
    `SELECT * FROM users WHERE id = $id LIMIT 1`,
  ),
  updateUserDisplayName: db.prepare<
    UserRecord,
    { $display_name: string; $id: string }
  >(
    `UPDATE users SET display_name = $display_name WHERE id = $id RETURNING *`,
  ),

  insertMedia: db.prepare<
    MediaRecord,
    {
      $id: string;
      $user_id: string;
      $stored_filename: string;
      $original_filename: string;
      $mime_type: string;
      $size: number;
      $width: number | null;
      $height: number | null;
      $is_video: number;
      $title: string;
      $description: string;
      $show_size: number;
      $show_timestamp: number;
      $show_uploader: number;
      $created_at: number;
      $updated_at: number;
    }
  >(
    `INSERT INTO media
       (id, user_id, stored_filename, original_filename, mime_type, size,
        width, height, is_video, title, description,
        show_size, show_timestamp, show_uploader, scrape_version,
        created_at, updated_at)
     VALUES
       ($id, $user_id, $stored_filename, $original_filename, $mime_type, $size,
        $width, $height, $is_video, $title, $description,
        $show_size, $show_timestamp, $show_uploader, 1,
        $created_at, $updated_at)
     RETURNING *`,
  ),
  getMediaById: db.prepare<MediaRecord, { $id: string }>(
    `SELECT * FROM media WHERE id = $id LIMIT 1`,
  ),
  listMediaByUser: db.prepare<MediaRecord, { $user_id: string }>(
    `SELECT * FROM media WHERE user_id = $user_id ORDER BY created_at DESC`,
  ),
  updateMediaMeta: db.prepare<
    MediaRecord,
    {
      $title: string;
      $description: string;
      $show_size: number;
      $show_timestamp: number;
      $show_uploader: number;
      $updated_at: number;
      $id: string;
    }
  >(
    `UPDATE media
       SET title = $title,
           description = $description,
           show_size = $show_size,
           show_timestamp = $show_timestamp,
           show_uploader = $show_uploader,
           scrape_version = scrape_version + 1,
           updated_at = $updated_at
     WHERE id = $id
     RETURNING *`,
  ),
  deleteMedia: db.prepare<void, { $id: string }>(
    `DELETE FROM media WHERE id = $id`,
  ),
};

// --- Public query helpers --------------------------------------------------

export const queries = {
  createUser(args: {
    id: string;
    email: string;
    passwordHash: string;
    displayName: string;
    createdAt: number;
  }): UserRecord {
    return stmts.insertUser.get({
      $id: args.id,
      $email: args.email,
      $password_hash: args.passwordHash,
      $display_name: args.displayName,
      $created_at: args.createdAt,
    })!;
  },

  findUserByEmail(email: string): UserRecord | null {
    return stmts.getUserByEmail.get({ $email: email }) ?? null;
  },

  findUserById(id: string): UserRecord | null {
    return stmts.getUserById.get({ $id: id }) ?? null;
  },

  updateUserDisplayName(id: string, displayName: string): UserRecord | null {
    return stmts.updateUserDisplayName.get({
      $id: id,
      $display_name: displayName,
    }) ?? null;
  },

  /** Set (or replace) the ShareX API token hash for a user. */
  setApiTokenHash(id: string, tokenHash: string): UserRecord | null {
    return db
      .prepare<UserRecord, { $id: string; $token_hash: string }>(
        `UPDATE users SET api_token_hash = $token_hash WHERE id = $id RETURNING *`,
      )
      .get({ $id: id, $token_hash: tokenHash }) ?? null;
  },

  /** Revoke the ShareX API token for a user. */
  clearApiTokenHash(id: string): void {
    db.prepare(`UPDATE users SET api_token_hash = NULL WHERE id = $id`).run({
      $id: id,
    });
  },

  /** Look up a user by their API token hash (for Bearer auth). */
  findUserByTokenHash(tokenHash: string): UserRecord | null {
    return (
      (db
        .prepare<UserRecord, { $token_hash: string }>(
          `SELECT * FROM users WHERE api_token_hash = $token_hash LIMIT 1`,
        )
        .get({ $token_hash: tokenHash }) as UserRecord | null) ?? null
    );
  },

  createMedia(args: {
    id: string;
    userId: string;
    storedFilename: string;
    originalFilename: string;
    mimeType: string;
    size: number;
    width: number | null;
    height: number | null;
    isVideo: boolean;
    title: string;
    description: string;
    showSize: boolean;
    showTimestamp: boolean;
    showUploader: boolean;
    createdAt: number;
  }): MediaRecord {
    return stmts.insertMedia.get({
      $id: args.id,
      $user_id: args.userId,
      $stored_filename: args.storedFilename,
      $original_filename: args.originalFilename,
      $mime_type: args.mimeType,
      $size: args.size,
      $width: args.width,
      $height: args.height,
      $is_video: args.isVideo ? 1 : 0,
      $title: args.title,
      $description: args.description,
      $show_size: args.showSize ? 1 : 0,
      $show_timestamp: args.showTimestamp ? 1 : 0,
      $show_uploader: args.showUploader ? 1 : 0,
      $created_at: args.createdAt,
      $updated_at: args.createdAt,
    })!;
  },

  findMediaById(id: string): MediaRecord | null {
    return stmts.getMediaById.get({ $id: id }) ?? null;
  },

  listMediaByUser(userId: string): MediaRecord[] {
    return stmts.listMediaByUser.all({ $user_id: userId });
  },

  /** Updates title/description/toggles and bumps scrape_version atomically. */
  updateMediaMeta(
    id: string,
    fields: {
      title: string;
      description: string;
      showSize: boolean;
      showTimestamp: boolean;
      showUploader: boolean;
    },
  ): MediaRecord | null {
    return stmts.updateMediaMeta.get({
      $id: id,
      $title: fields.title,
      $description: fields.description,
      $show_size: fields.showSize ? 1 : 0,
      $show_timestamp: fields.showTimestamp ? 1 : 0,
      $show_uploader: fields.showUploader ? 1 : 0,
      $updated_at: Date.now(),
    }) ?? null;
  },

  deleteMedia(id: string): void {
    stmts.deleteMedia.run({ $id: id });
  },
};
