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

/** Hosts we are willing to fetch images from: explicit allow-list plus our own S3. */
const ALLOWED_IMAGE_HOSTS: string[] = (() => {
  const hosts = new Set<string>();
  const add = (value: string) => {
    try {
      const parsed = new URL(value);
      if (parsed.hostname) hosts.add(parsed.hostname.toLowerCase());
    } catch {
      if (/^[a-z0-9.-]+$/i.test(value)) hosts.add(value.toLowerCase());
    }
  };
  (process.env.IMAGE_PROXY_ALLOWED_HOSTS || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean)
    .forEach(add);
  const s3Base = process.env.S3_PUBLIC_URL || process.env.S3_ENDPOINT || "";
  if (s3Base) add(s3Base);
  return Array.from(hosts);
})();

// The allow-list is the real control; this only stops an allow-listed parent domain from
// covering loopback. Admin-configured LAN names (e.g. "nas.local") stay fetchable.
function isLocalHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname.endsWith(".localhost");
}

function isIpHostname(hostname: string): boolean {
  return /^[0-9.]+$/.test(hostname) || hostname.includes(":") || hostname.startsWith("[");
}

/**
 * Returns a URL only if it is an absolute http(s) URL on an allow-listed host.
 * Fails closed: with no allow-list configured, nothing is fetchable.
 */
export function resolveAllowedImageUrl(raw: unknown): URL | null {
  if (typeof raw !== "string" || ALLOWED_IMAGE_HOSTS.length === 0) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    const hostname = url.hostname.toLowerCase();
    if (!hostname || isLocalHostname(hostname) || isIpHostname(hostname)) return null;
    const allowed = ALLOWED_IMAGE_HOSTS.find((h) => hostname === h || hostname.endsWith(`.${h}`));
    return allowed ? url : null;
  } catch {
    return null;
  }
}

const MAX_REMOTE_IMAGE_BYTES = 25 * 1024 * 1024;

/**
 * Fetches an image from an allow-listed host. No redirects (they could point anywhere), a timeout,
 * a size cap, and the response must be an image, so non-image internal responses are never stored.
 */
export async function fetchAllowedImage(raw: unknown): Promise<{ buffer: Buffer; mime: string } | null> {
  const url = resolveAllowedImageUrl(raw);
  if (!url) return null;
  try {
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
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
