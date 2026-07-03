/**
 * Best-effort image dimension detection from magic bytes.
 *
 * Parses the header of common formats WITHOUT a heavy image dependency. Returns
 * {width,height} when the format is understood, otherwise null (the caller
 * stores null and the embed still works — dimensions are only a nicety for the
 * Discord card aspect ratio).
 *
 * Supported: PNG, GIF, JPEG, BMP, WebP (VP8/VP8L/VP8X), AVIF/HEIC (ISOBMFF).
 */
export interface Dimensions {
  width: number;
  height: number;
}

/** Big-endian unsigned 32-bit read at an offset. */
function u32be(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] << 24) |
    (bytes[offset + 1] << 16) |
    (bytes[offset + 2] << 8) |
    bytes[offset + 3]
  ) >>> 0;
}

/** Little-endian unsigned 16-bit read at an offset. */
function u16le(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

/** Big-endian unsigned 16-bit read at an offset. */
function u16be(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function fromPng(b: Uint8Array): Dimensions | null {
  // PNG IHDR: width/height are big-endian u32 at bytes 16 and 20.
  if (b.length < 24) return null;
  return { width: u32be(b, 16), height: u32be(b, 20) };
}

function fromGif(b: Uint8Array): Dimensions | null {
  // GIF logical screen size: little-endian u16 at bytes 6 and 8.
  if (b.length < 10) return null;
  return { width: u16le(b, 6), height: u16le(b, 8) };
}

function fromBmp(b: Uint8Array): Dimensions | null {
  // BMP DIB header width/height are little-endian i32 at offset 18 and 22.
  if (b.length < 26) return null;
  const width = u16le(b, 18) | (b[20] << 16);
  const height = u16le(b, 22) | (b[24] << 16);
  return { width: width >>> 0, height: Math.abs(height) >>> 0 };
}

/**
 * JPEG: dimensions live in a Start-Of-Frame marker (0xFFC0–0xFFCF, excluding
 * 0xFFC4/0xFFC8/0xFFCC). We walk the markers from offset 2.
 */
function fromJpeg(b: Uint8Array): Dimensions | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 8 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    // Standalone markers (no length payload) — skip.
    if (marker === 0xd8 || marker === 0xd9) return null;
    const len = u16be(b, i + 2);

    // SOF markers carry height (u16) then width (u16) after a 1-byte precision.
    const isSof =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isSof) {
      const height = u16be(b, i + 5);
      const width = u16be(b, i + 7);
      return { width, height };
    }
    i += 2 + len;
  }
  return null;
}

/**
 * WebP: RIFF container. 'VP8 ' (lossy), 'VP8L' (lossless), 'VP8X' (extended).
 * Each stores dimensions slightly differently.
 */
function fromWebp(b: Uint8Array): Dimensions | null {
  // RIFF....WEBP
  if (b.length < 30) return null;
  if (b[0] !== 0x52 || b[8] !== 0x57) return null; // 'R', 'W'
  const fourcc =
    String.fromCharCode(b[12], b[13], b[14], b[15]);

  if (fourcc === "VP8 ") {
    // lossy: width/height are little-endian u16 at offset 26 and 28 (14-bit)
    const width = u16le(b, 26) & 0x3fff;
    const height = u16le(b, 28) & 0x3fff;
    return { width, height };
  }
  if (fourcc === "VP8L") {
    // lossless: 1 signature byte, then 14 bits width-1, 14 bits height-1
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return { width, height };
  }
  if (fourcc === "VP8X") {
    // extended: canvas size as 24-bit little-endian (width-1, height-1)
    const width = (b[24] | (b[25] << 8) | (b[26] << 16)) + 1;
    const height = (b[27] | (b[28] << 8) | (b[29] << 16)) + 1;
    return { width, height };
  }
  return null;
}

/**
 * AVIF/HEIC: ISO Base Media File Format. Walk top-level boxes to find 'ispe'
 * (image spatial extents) inside 'iprp/ipco'. ispe stores width/height as
 * big-endian u32 after version+flags.
 */
function fromIsobmff(b: Uint8Array): Dimensions | null {
  if (b.length < 16) return null;
  if (b[4] !== 0x66 || b[5] !== 0x74 || b[6] !== 0x79 || b[7] !== 0x70) {
    return null; // 'ftyp' marker required at offset 4
  }
  let i = 0;
  while (i + 8 < b.length) {
    const size = u32be(b, i);
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
    if (type === "ispe" && i + 20 < b.length) {
      // ispe: 4 size + 4 type + 1 version + 3 flags + 4 width + 4 height
      const width = u32be(b, i + 12);
      const height = u32be(b, i + 16);
      if (width > 0 && height > 0) return { width, height };
    }
    if (size < 8) break; // malformed/unknown box; stop to avoid infinite loop
    i += size;
  }
  return null;
}

/**
 * Detect dimensions for a given MIME type. Only attempts parsing for formats
 * we understand; returns null otherwise (caller stores null).
 */
export function detectDimensions(
  bytes: Uint8Array,
  mime: string,
): Dimensions | null {
  try {
    switch (mime) {
      case "image/png":
        return fromPng(bytes);
      case "image/gif":
        return fromGif(bytes);
      case "image/bmp":
        return fromBmp(bytes);
      case "image/jpeg":
        return fromJpeg(bytes);
      case "image/webp":
        return fromWebp(bytes);
      case "image/avif":
        return fromIsobmff(bytes);
      default:
        return null;
    }
  } catch {
    return null;
  }
}
