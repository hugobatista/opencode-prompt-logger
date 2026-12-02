import { createHash } from "node:crypto"
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib"

/** How the bytes on the wire were encoded. */
export type BodyEncoding = "identity" | "gzip" | "deflate" | "br" | "zstd" | "unknown"

export type CapturedBody = {
  /** The bytes kept in the log (possibly a prefix when the body is huge). */
  readonly bytes: Buffer
  readonly encoding: BodyEncoding
  readonly contentType: string | null
  /** Length of the complete body before any capture cap. */
  readonly bodyBytes: number
  /** Length after decompression, when it could be decoded. */
  readonly decodedBytes: number | null
  readonly truncated: boolean
  /** SHA-256 of the complete body. */
  readonly hash: string
  /** Decoded UTF-8 text, when the body is text. */
  readonly text: string | null
  /** Base64 of the kept bytes, when the body is not valid UTF-8. */
  readonly base64: string | null
}

export type CapturedBodyBytes = Omit<CapturedBody, "decodedBytes" | "text" | "base64">

/** A single body is capped so one request cannot exhaust the server memory. */
export const MAX_BODY_BYTES = 32 * 1024 * 1024

/** A decompressed body is capped too: a small gzip stream can expand hugely. */
export const MAX_DECODED_BYTES = 64 * 1024 * 1024

function hasMagic(bytes: Buffer, magic: readonly number[]): boolean {
  if (bytes.length < magic.length) return false
  for (let index = 0; index < magic.length; index += 1) {
    if (bytes[index] !== magic[index]) return false
  }
  return true
}

function normalizeEncoding(header: string | null, bytes: Buffer): BodyEncoding {
  const value = header?.toLowerCase().trim()
  // The body in the wild is often gzip even when a proxy or SDK did not
  // forward the header; trust the magic bytes first.
  if (hasMagic(bytes, [0x1f, 0x8b])) return "gzip"
  if (hasMagic(bytes, [0x28, 0xb5, 0x2f, 0xfd])) return "zstd"
  if (value === "gzip" || value === "x-gzip") return "gzip"
  if (value === "deflate") return "deflate"
  if (value === "br" || value === "brotli") return "br"
  if (value === "zstd") return "zstd"
  if (value === "identity" || value === undefined || value === "") return "identity"
  return "unknown"
}

function zstdDecompress(bytes: Buffer): Buffer | null {
  const bun = globalThis as typeof globalThis & {
    Bun?: { zstdDecompressSync?: (input: Uint8Array) => Uint8Array }
  }
  const decompress = bun.Bun?.zstdDecompressSync
  if (decompress === undefined) return null
  return Buffer.from(decompress(bytes))
}

function decompress(bytes: Buffer, encoding: BodyEncoding): Buffer | null {
  const options = { maxOutputLength: MAX_DECODED_BYTES }
  switch (encoding) {
    case "identity":
      return bytes
    case "gzip":
      return gunzipSync(bytes, options)
    case "deflate":
      return inflateSync(bytes, options)
    case "br":
      return brotliDecompressSync(bytes, options)
    case "zstd":
      return zstdDecompress(bytes)
    default:
      return null
  }
}

function decodeUtf8(bytes: Buffer): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

/**
 * Read the request body as bytes, detect compression, and keep a lossless
 * representation. Decoding the bytes with `Request.text()` destroyed gzip
 * bodies: every 0x8b became U+FFFD and the payload was no longer recoverable.
 *
 * The returned `bytes` are the raw wire bytes (a prefix only when the body
 * exceeds the cap); `text` is the decoded logical body for text/JSON payloads.
 */
export type DecodedBody = {
  readonly text: string | null
  readonly base64: string | null
  readonly decodedBytes: number | null
}

/** Decode bytes that were stored in a v2 body blob. */
export function decodeStoredBody(bytes: Buffer, encoding: BodyEncoding): DecodedBody {
  let decoded: Buffer | null = null
  try {
    decoded = decompress(bytes, encoding)
  } catch {
    decoded = null
  }
  if (decoded === null) {
    return { text: null, base64: bytes.toString("base64"), decodedBytes: null }
  }
  const text = decodeUtf8(decoded)
  return {
    text,
    base64: text === null ? decoded.toString("base64") : null,
    decodedBytes: decoded.length,
  }
}

/** Keep the longest prefix of `text` that fits in `maxBytes` of UTF-8. */
export function sliceUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ""
  const bytes = Buffer.from(text, "utf8")
  if (bytes.length <= maxBytes) return text
  let end = maxBytes
  // Do not cut in the middle of a multi-byte sequence.
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1
  return bytes.subarray(0, end).toString("utf8")
}

export async function captureBody(request: Request): Promise<CapturedBody> {
  const captured = await captureBodyBytes(request)
  const decoded = decodeStoredBody(captured.bytes, captured.encoding)
  return {
    ...captured,
    decodedBytes: decoded.decodedBytes,
    text: decoded.text,
    base64: decoded.base64,
  }
}

/**
 * Read the request body as raw wire bytes, without decompressing or encoding
 * it. The v2 writer stores the bytes as a blob and decodes only when a viewer
 * opens the record, so the model-request path does not pay for a body it will
 * not render.
 */
export async function captureBodyBytes(request: Request): Promise<CapturedBodyBytes> {
  let complete: Buffer
  try {
    const clone = request.clone()
    // A Request normally exposes arrayBuffer; the text fallback keeps small
    // test doubles and older runtimes working.
    if (typeof clone.arrayBuffer === "function") {
      complete = Buffer.from(await clone.arrayBuffer())
    } else {
      complete = Buffer.from(await clone.text(), "utf8")
    }
  } catch (error) {
    throw new Error(`unreadable request body: ${error instanceof Error ? error.message : String(error)}`)
  }

  const encoding = normalizeEncoding(request.headers.get("content-encoding"), complete)
  const truncated = complete.length > MAX_BODY_BYTES
  const bytes = truncated ? complete.subarray(0, MAX_BODY_BYTES) : complete
  const hash = createHash("sha256").update(complete).digest("hex")

  return {
    bytes,
    encoding,
    contentType: request.headers.get("content-type"),
    bodyBytes: complete.length,
    truncated,
    hash,
  }
}
