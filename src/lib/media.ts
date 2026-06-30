/**
 * Helpers for turning a `MediaRecord` (raw DB row) into the JSON shape
 * returned to API clients. Centralizes the absolute file URL construction so
 * the same logic serves the public meta endpoint and the owner list.
 */
import { env } from "../env";
import type { MediaRecord } from "../db";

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
  /** Absolute URL to the raw file — used as og:image / og:video src. */
  fileUrl: string;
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

export function toPublicDTO(m: MediaRecord): MediaPublicDTO {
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
    fileUrl: fileUrlFor(m.stored_filename),
    scrapeVersion: m.scrape_version,
    createdAt: m.created_at,
    updatedAt: m.updated_at,
  };
}

export function toOwnerDTO(m: MediaRecord): MediaOwnerDTO {
  return {
    ...toPublicDTO(m),
    userId: m.user_id,
    storedFilename: m.stored_filename,
  };
}

export function fileUrlFor(storedFilename: string): string {
  return `${env.PUBLIC_BASE_URL}/u/${storedFilename}`;
}
