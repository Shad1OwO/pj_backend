/**
 * Dependency-free JWT (HS256) using the Web Crypto API.
 *
 * Bun supports `globalThis.crypto.subtle`, so we don't need jsonwebtoken.
 * Payload is `{ sub, email, iat, exp }`.
 */
import { env } from "../env";

export interface JwtPayload {
  sub: string;
  email: string;
  iat: number; // issued at (seconds)
  exp: number; // expiry (seconds)
}

const TEXT = new TextEncoder();
const DEC = new TextDecoder();

function base64UrlEncode(bytes: Uint8Array): string {
  // `Buffer` is available in Bun/Node; b64url = base64 with +/->-_, strip '='
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function base64UrlDecode(input: string): Uint8Array<ArrayBuffer> {
  const pad = input.length % 4 === 0 ? "" : "=".repeat(4 - (input.length % 4));
  const b64 = input.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const buf = Buffer.from(b64, "base64");
  // Copy into a fresh ArrayBuffer-backed Uint8Array so the result satisfies the
  // `BufferSource` type expected by crypto.subtle (TS 5.7+ typed arrays are
  // generic over ArrayBufferLike, which would otherwise include SharedArrayBuffer).
  return new Uint8Array(buf);
}

async function getKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    TEXT.encode(env.JWT_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signJwt(
  payload: Omit<JwtPayload, "iat" | "exp">,
  ttlSeconds = 60 * 60 * 24 * 7, // 7 days
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const full: JwtPayload = {
    ...payload,
    iat: now,
    exp: now + ttlSeconds,
  };
  const headerB64 = base64UrlEncode(
    TEXT.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })),
  );
  const payloadB64 = base64UrlEncode(TEXT.encode(JSON.stringify(full)));
  const signingInput = `${headerB64}.${payloadB64}`;

  const key = await getKey();
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, TEXT.encode(signingInput)),
  );
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export async function verifyJwt(token: string): Promise<JwtPayload | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const signingInput = `${parts[0]}.${parts[1]}`;
  const key = await getKey();
  let ok: boolean;
  try {
    ok = await crypto.subtle.verify(
      "HMAC",
      key,
      base64UrlDecode(parts[2]),
      TEXT.encode(signingInput),
    );
  } catch {
    return null;
  }
  if (!ok) return null;

  let payload: JwtPayload;
  try {
    payload = JSON.parse(DEC.decode(base64UrlDecode(parts[1])));
  } catch {
    return null;
  }
  if (typeof payload.exp !== "number" || Math.floor(Date.now() / 1000) >= payload.exp) {
    return null;
  }
  return payload;
}
