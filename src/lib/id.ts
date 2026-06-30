/**
 * ID generators.
 *
 * - Users use full `crypto.randomUUID()` (collisions irrelevant, not user-facing).
 * - Media uses short, URL-friendly IDs (nanoid) since they appear in share links.
 */
import { customAlphabet } from "nanoid";

// Exclude ambiguous characters (0/O, 1/l/I) for readable share URLs.
const mediaId = customAlphabet(
  "23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ",
  12,
);

export const newUserId = (): string => crypto.randomUUID();
export const newMediaId = (): string => mediaId();
