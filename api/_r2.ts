/**
 * Shared helpers for the Vercel + Cloudflare R2 route.
 *
 * Audio + transcript live in a PRIVATE R2 bucket (no public access, no
 * r2.dev URL). These serverless functions are the only way in: they sign
 * S3 requests with the R2 API token (env vars, server-side only) and either
 * redirect the browser to a short-lived presigned URL (STREAM_MODE=redirect,
 * default — browser range-streams straight from R2, Vercel bandwidth ~zero)
 * or proxy the bytes through the function (STREAM_MODE=proxy — R2 URL never
 * visible, but audio bandwidth counts against Vercel).
 *
 * Optional APP_PASSWORD gate: when set, /api/stream and /api/transcript
 * require a signed httpOnly cookie issued by POST /api/login.
 */
import { createHmac, createHash, scryptSync, timingSafeEqual } from 'node:crypto';

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  objectKey: string;
  transcriptKey: string;
  chaptersKey: string;
  streamMode: 'redirect' | 'proxy';
  presignTtlSec: number;
  appPassword: string;
  cookieSecret: string;
}

export function r2Config(): R2Config | null {
  const accountId = process.env.R2_ACCOUNT_ID ?? '';
  const accessKeyId = process.env.R2_ACCESS_KEY_ID ?? '';
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY ?? '';
  const bucket = process.env.R2_BUCKET ?? '';
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return null;
  const ttl = Number(process.env.PRESIGN_TTL_SEC ?? 12 * 3600);
  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    objectKey: process.env.R2_OBJECT_KEY || 'book.mp3',
    transcriptKey: process.env.R2_TRANSCRIPT_KEY || 'transcript.json',
    chaptersKey: process.env.R2_CHAPTERS_KEY || 'chapters.json',
    streamMode: process.env.STREAM_MODE === 'proxy' ? 'proxy' : 'redirect',
    // SigV4 presigned URLs max out at 7 days; 12h default covers a long
    // listening day without handing out a long-lived link.
    presignTtlSec: Math.min(Math.max(Number.isFinite(ttl) ? ttl : 12 * 3600, 300), 7 * 24 * 3600),
    appPassword: process.env.APP_PASSWORD ?? '',
    // Optional separate cookie-signing secret (recommended). Without it the
    // key is scrypt-derived from APP_PASSWORD (see cookieSigningKey).
    cookieSecret: process.env.COOKIE_SECRET ?? '',
  };
}

const sha256Hex = (data: string) => createHash('sha256').update(data).digest('hex');
const hmac = (key: Buffer | string, data: string) =>
  createHmac('sha256', key).update(data).digest();

/** RFC3986 encoding as AWS SigV4 requires (encodeURIComponent + extras). */
export function awsEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

function signingKey(secret: string, dateStamp: string, region: string): Buffer {
  const kDate = hmac('AWS4' + secret, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  return hmac(kService, 'aws4_request');
}

export interface PresignParams {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  host: string;
  /** Path starting with '/', already URL-encoded per segment. */
  path: string;
  expiresSec: number;
  now?: Date;
  extraQuery?: Record<string, string>;
}

/**
 * AWS Signature V4 presigned GET URL (query-string auth, UNSIGNED-PAYLOAD).
 * R2 is S3-compatible with region "auto".
 */
export function presignGetUrl(p: PresignParams): string {
  const now = p.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${p.region}/s3/aws4_request`;
  const query: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${p.accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(p.expiresSec),
    'X-Amz-SignedHeaders': 'host',
    ...p.extraQuery,
  };
  const canonicalQuery = Object.keys(query)
    .sort()
    .map((k) => `${awsEncode(k)}=${awsEncode(query[k])}`)
    .join('&');
  const canonicalRequest = [
    'GET',
    p.path,
    canonicalQuery,
    `host:${p.host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join('\n');
  const signature = createHmac('sha256', signingKey(p.secretAccessKey, dateStamp, p.region))
    .update(stringToSign)
    .digest('hex');
  return `https://${p.host}${p.path}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export function r2PresignedUrl(cfg: R2Config, key: string): string {
  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const path =
    '/' + [cfg.bucket, ...key.split('/')].map(awsEncode).join('/');
  return presignGetUrl({
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    region: 'auto',
    host,
    path,
    expiresSec: cfg.presignTtlSec,
  });
}

// ---------- Proxy range cap ----------

/**
 * Max bytes one proxy-mode response may carry. Browsers often ask for
 * `Range: bytes=0-` (open-ended); forwarding that verbatim would stream the
 * whole remaining 603MB book through the Vercel function (duration +
 * bandwidth limits). Cap every proxied response; the browser simply asks
 * for the next range when it needs more. 4MiB also stays under Vercel's
 * documented 4.5MB function response-body ceiling.
 */
export const PROXY_MAX_RANGE_BYTES = 4 * 1024 * 1024;

export function capRangeHeader(
  range: string | null,
  maxBytes: number = PROXY_MAX_RANGE_BYTES,
): string {
  const cap = Math.max(1, Math.floor(maxBytes));
  if (!range) return `bytes=0-${cap - 1}`;
  // Only the first range of a multi-range request is honoured.
  const first = range.split(',')[0].trim();
  const m = /^bytes=(\d*)-(\d*)$/.exec(first);
  if (!m || (m[1] === '' && m[2] === '')) return `bytes=0-${cap - 1}`;
  if (m[1] === '') {
    // Suffix range: last N bytes.
    const suffix = Math.min(Number(m[2]), cap);
    return `bytes=-${suffix}`;
  }
  const start = Number(m[1]);
  const wantedEnd = m[2] === '' ? Number.POSITIVE_INFINITY : Number(m[2]);
  const end = Math.min(wantedEnd, start + cap - 1);
  return `bytes=${start}-${end}`;
}

// ---------- Optional APP_PASSWORD gate ----------

export const AUTH_COOKIE = 'audiobook_auth';
const COOKIE_MAX_AGE_SEC = 30 * 24 * 3600;

/**
 * Cookie signing key. Prefer a separate COOKIE_SECRET env var: a captured
 * cookie then reveals nothing about APP_PASSWORD. Fallback derives the key
 * with scrypt so offline guessing against a captured cookie is slow
 * (the old plain HMAC(password) allowed fast offline brute force).
 */
function cookieSigningKey(password: string, cookieSecret: string): Buffer {
  if (cookieSecret) return createHash('sha256').update(cookieSecret).digest();
  return scryptSync(password, 'audiobook-cookie-v1', 32);
}

function cookieSignature(password: string, cookieSecret: string, exp: number): string {
  return createHmac('sha256', cookieSigningKey(password, cookieSecret))
    .update(`audiobook:${exp}`)
    .digest('base64url');
}

export function makeAuthCookie(password: string, cookieSecret = ''): string {
  const exp = Math.floor(Date.now() / 1000) + COOKIE_MAX_AGE_SEC;
  const value = `${exp}.${cookieSignature(password, cookieSecret, exp)}`;
  return `${AUTH_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE_SEC}`;
}

export function isAuthed(req: Request, password: string, cookieSecret = ''): boolean {
  if (!password) return true; // gate disabled
  const header = req.headers.get('cookie') ?? '';
  const match = header
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${AUTH_COOKIE}=`));
  if (!match) return false;
  const parts = match.slice(AUTH_COOKIE.length + 1).split('.');
  if (parts.length !== 2) return false; // strict: exactly exp.signature
  const [expStr, sig] = parts;
  if (!/^\d+$/.test(expStr) || !sig) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const expected = cookieSignature(password, cookieSecret, exp);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function passwordMatches(given: string, password: string): boolean {
  const a = Buffer.from(sha256Hex(given));
  const b = Buffer.from(sha256Hex(password));
  return timingSafeEqual(a, b);
}

// ---------- Login rate limiting (best-effort, per warm instance) ----------
// Serverless instances are ephemeral, so this only slows casual brute force
// on a warm instance; the real defence is a long APP_PASSWORD + COOKIE_SECRET.
const LOGIN_MAX_FAILURES = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const loginFailures = new Map<string, { count: number; resetAt: number }>();

export function loginRateLimited(key: string, now: number = Date.now()): boolean {
  const entry = loginFailures.get(key);
  if (!entry || entry.resetAt <= now) return false;
  return entry.count >= LOGIN_MAX_FAILURES;
}

export function recordLoginFailure(key: string, now: number = Date.now()): void {
  const entry = loginFailures.get(key);
  if (!entry || entry.resetAt <= now) {
    loginFailures.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
  // Opportunistic cleanup so the map cannot grow unbounded on a warm instance.
  if (loginFailures.size > 1000) {
    for (const [k, v] of loginFailures) if (v.resetAt <= now) loginFailures.delete(k);
  }
}

export function clearLoginFailures(key: string): void {
  loginFailures.delete(key);
}

export function jsonError(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
