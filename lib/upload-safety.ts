import path from "path";
import { keyFromS3Url } from "./s3";

/**
 * Guards for user-supplied asset URLs. Attachment/image URLs are stored as free-form strings, so
 * anything that turns one into a filesystem path, an S3 key, or an outbound request must go
 * through these helpers.
 */

const UPLOADS_ROOT = path.join(process.cwd(), "public", "uploads");
const SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}$/;
const LOCAL_UPLOAD = /^\/uploads\/([^/?#]+)\/([^/?#]+)$/;

function safeSegment(value: string): boolean {
  return SEGMENT.test(value) && value !== "." && value !== "..";
}

/**
 * Resolves a `/uploads/<owner>/<file>` URL to an absolute path inside public/uploads.
 * Returns null for anything else (traversal, encoded separators, nested dirs, wrong owner).
 */
export function localUploadPath(url: unknown, ownerId?: string): string | null {
  if (typeof url !== "string") return null;
  const match = url.match(LOCAL_UPLOAD);
  if (!match) return null;
  const [, owner, file] = match;
  if (!safeSegment(owner) || !safeSegment(file)) return null;
  if (ownerId !== undefined && owner !== ownerId) return null;
  const resolved = path.resolve(UPLOADS_ROOT, owner, file);
  if (!resolved.startsWith(UPLOADS_ROOT + path.sep)) return null;
  return resolved;
}

/** S3 key for a URL, only if the object lives under the owner's prefix. */
export function ownedS3Key(url: unknown, ownerId: string): string | null {
  if (typeof url !== "string" || !ownerId) return null;
  const key = keyFromS3Url(url);
  if (!key) return null;
  const [owner, ...rest] = key.split("/");
  if (owner !== ownerId || rest.length !== 1 || !safeSegment(rest[0])) return null;
  return key;
}

/**
 * Origins we are willing to fetch images from: IMAGE_PROXY_ALLOWED_HOSTS plus our own S3.
 * Keyed by hostname; the value is the server-configured origin that requests are actually sent to.
 * Bare hostnames in IMAGE_PROXY_ALLOWED_HOSTS default to https.
 */
const ALLOWED_IMAGE_ORIGINS: ReadonlyMap<string, string> = (() => {
  const origins = new Map<string, string>();
  const add = (value: string) => {
    const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    try {
      const parsed = new URL(withScheme);
      const hostname = parsed.hostname.toLowerCase();
      if (hostname && !origins.has(hostname)) origins.set(hostname, parsed.origin);
    } catch {
      // ignore malformed config entries
    }
  };
  (process.env.IMAGE_PROXY_ALLOWED_HOSTS || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean)
    .forEach(add);
  const s3Base = process.env.S3_PUBLIC_URL || process.env.S3_ENDPOINT || "";
  if (s3Base) add(s3Base);
  return origins;
})();

/**
 * Maps a user-supplied URL onto an allow-listed origin. The returned string's scheme, host and port
 * come only from server config; the user contributes just the path and query, appended to the
 * configured origin (so a path like "//evil.com" can't change the host). Fails closed: with no
 * allow-list configured, nothing is fetchable.
 */
export function resolveAllowedImageUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || ALLOWED_IMAGE_ORIGINS.size === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  const origin = ALLOWED_IMAGE_ORIGINS.get(parsed.hostname.toLowerCase());
  if (!origin) return null;
  return `${origin}${parsed.pathname}${parsed.search}`;
}

const MAX_REMOTE_IMAGE_BYTES = 25 * 1024 * 1024;

/**
 * Fetches an image from an allow-listed origin. No redirects (they could point anywhere), a timeout,
 * a size cap, and the response must be an image, so non-image internal responses are never stored.
 */
export async function fetchAllowedImage(raw: unknown): Promise<{ buffer: Buffer; mime: string } | null> {
  const target = resolveAllowedImageUrl(raw);
  if (!target) return null;
  try {
    const res = await fetch(target, { redirect: "error", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const mime = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!mime.startsWith("image/")) return null;
    const declared = Number(res.headers.get("content-length") || 0);
    if (declared > MAX_REMOTE_IMAGE_BYTES) return null;
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > MAX_REMOTE_IMAGE_BYTES) return null;
    return { buffer, mime };
  } catch {
    return null;
  }
}
