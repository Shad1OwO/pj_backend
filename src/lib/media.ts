/**
 * Helpers for turning a `MediaRecord` (raw DB row) into the JSON shape
 * returned to API clients. Centralizes the absolute file URL construction so
 * the same logic serves the public meta endpoint and the owner list.
 */
import { env } from "../env";
import type { MediaRecord, UserRecord } from "../db";
export interface MediaPublicDTO {
  id: string;
  title: string;
  description: string;
  originalFilename: string;
  mimeType: string;
  isVideo: boolean;
  width: number | null;
  height: number | null;
  size: number;
  showSize: boolean;
  showTimestamp: boolean;
  showUploader: boolean;
  /**
   * Public uploader label, included ONLY when the media's show_uploader flag
   * is on. Resolves to display_name, falling back to a masked email.
   * Null/undefined when show_uploader is off (no leak).
   */
  uploaderName: string | null;
  /** Absolute URL to the raw file — used as og:image / og:video src. */
  fileUrl: string;
  /**
   * Shareable embed URL (frontend /v/{id}?v={n}) to paste in Discord. Returned
   * by the API so non-browser clients (ShareX) can copy it to the clipboard.
   */
  shareUrl: string;
  /** Bumped on every edit so the share URL forces Discord to re-scrape. */
  scrapeVersion: number;
  createdAt: number;
  updatedAt: number;
}

export interface MediaOwnerDTO extends MediaPublicDTO {
  /** Only included for the authenticated owner (dashboard/edit). */
  userId: string;
  storedFilename: string;
}

/** Mask an email like alice@example.com -> ali***@example.com. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return email;
  const head = local.slice(0, Math.min(3, Math.ceil(local.length / 2)));
  return `${head}***@${domain}`;
}

/** Resolve the public uploader label for a media's uploader user. */
function uploaderLabel(user: UserRecord | null): string | null {
  if (!user) return null;
  return user.display_name.trim() || maskEmail(user.email);
}

export function toPublicDTO(
  m: MediaRecord,
  uploader?: UserRecord | null,
): MediaPublicDTO {
  return {
    id: m.id,
    title: m.title,
    description: m.description,
    originalFilename: m.original_filename,
    mimeType: m.mime_type,
    isVideo: m.is_video === 1,
    width: m.width,
    height: m.height,
    size: m.size,
    showSize: m.show_size === 1,
    showTimestamp: m.show_timestamp === 1,
    showUploader: m.show_uploader === 1,
    // Only expose the uploader label when the flag is on.
    uploaderName: m.show_uploader === 1 ? uploaderLabel(uploader ?? null) : null,
    fileUrl: fileUrlFor(m.stored_filename),
    shareUrl: shareUrlFor(m.id, m.scrape_version),
    scrapeVersion: m.scrape_version,
    createdAt: m.created_at,
    updatedAt: m.updated_at,
  };
}

export function toOwnerDTO(
  m: MediaRecord,
  uploader?: UserRecord | null,
): MediaOwnerDTO {
  return {
    ...toPublicDTO(m, uploader),
    userId: m.user_id,
    storedFilename: m.stored_filename,
  };
}

export function fileUrlFor(storedFilename: string): string {
  return `${env.PUBLIC_BASE_URL}/u/${storedFilename}`;
}

/** Build the shareable embed URL (frontend host + /v/{id}?v={n}). */
export function shareUrlFor(id: string, scrapeVersion: number): string {
  return `${env.PUBLIC_SITE_URL}/v/${id}?v=${scrapeVersion}`;
}
