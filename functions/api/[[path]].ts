/**
 * Private Google Drive audio streaming proxy — Cloudflare Pages Function.
 *
 * Same design as the Firebase version (firebase-functions/src/index.ts),
 * ported to pure Web APIs (no nodejs_compat needed):
 *   1. Frontend signs in with Google Identity Services and POSTs the Google
 *      ID token to /api/session. We verify the JWT against Google's JWKS
 *      (signature, iss, aud, exp, email_verified), check the email against
 *      ALLOWED_EMAILS, and set a signed httpOnly cookie (no token in any
 *      URL, nothing for logs to leak).
 *   2. The <audio> element loads /api/audio same-origin; the cookie rides
 *      along automatically on every range request (audio elements cannot
 *      send Authorization headers).
 *   3. This function exchanges a stored OAuth refresh token (Pages secret)
 *      for a Drive access token, forwards the browser's Range header to
 *      Drive `files.get?alt=media`, and streams the 206 response body
 *      straight through. The ~600MB book is never downloaded whole, by
 *      browser or server, and the Drive file stays private.
 *
 * Vars (wrangler.toml [vars] or Pages dashboard):
 *   GOOGLE_CLIENT_ID, ALLOWED_EMAILS, GOOGLE_DRIVE_AUDIO_FILE_ID
 * Secrets (`wrangler pages secret put <NAME>`):
 *   GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, STREAM_COOKIE_SECRET
 */

interface Env {
  GOOGLE_CLIENT_ID?: string;
  ALLOWED_EMAILS?: string;
  GOOGLE_DRIVE_AUDIO_FILE_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REFRESH_TOKEN?: string;
  STREAM_COOKIE_SECRET?: string;
}

interface PagesContext {
  request: Request;
  env: Env;
}

const COOKIE_NAME = 'audiobook_session';
const COOKIE_MAX_AGE_SEC = 12 * 60 * 60; // 12h — covers a long listening day
const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';

function json(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extraHeaders },
  });
}

function allowedEmails(env: Env): string[] {
  return (env.ALLOWED_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

// ---------- base64url helpers ----------
function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- Signed session cookie (same format as the Firebase version) ----------
async function hmacSign(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return base64UrlEncode(new Uint8Array(signature));
}

async function makeSessionCookie(env: Env, email: string): Promise<string> {
  const payload = base64UrlEncode(
    new TextEncoder().encode(
      JSON.stringify({ email, exp: Math.floor(Date.now() / 1000) + COOKIE_MAX_AGE_SEC }),
    ),
  );
  return `${payload}.${await hmacSign(env.STREAM_COOKIE_SECRET ?? '', payload)}`;
}

async function verifySessionCookie(env: Env, cookieHeader: string | null): Promise<string | null> {
  if (!cookieHeader || !env.STREAM_COOKIE_SECRET) return null;
  const match = cookieHeader
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${COOKIE_NAME}=`));
  if (!match) return null;
  const value = match.slice(COOKIE_NAME.length + 1);
  const [payload, signature] = value.split('.');
  if (!payload || !signature) return null;
  const expected = await hmacSign(env.STREAM_COOKIE_SECRET, payload);
  if (!timingSafeEqual(signature, expected)) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(base64UrlDecode(payload))) as {
      email: string;
      exp: number;
    };
    if (data.exp < Math.floor(Date.now() / 1000)) return null;
    if (!allowedEmails(env).includes(data.email.toLowerCase())) return null;
    return data.email;
  } catch {
    return null;
  }
}

// ---------- Google ID token verification (JWKS, WebCrypto) ----------
interface Jwk {
  kid: string;
  kty: string;
  alg?: string;
  n: string;
  e: string;
}

let jwksCache: { keys: Jwk[]; expiresAtMs: number } | null = null;

async function googleJwks(): Promise<Jwk[]> {
  if (jwksCache && jwksCache.expiresAtMs > Date.now()) return jwksCache.keys;
  const res = await fetch(GOOGLE_JWKS_URL);
  if (!res.ok) throw new Error('Could not fetch Google signing keys');
  const data = (await res.json()) as { keys: Jwk[] };
  // Respect Google's Cache-Control max-age when present; default 1h.
  const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '')?.[1] ?? 3600);
  jwksCache = { keys: data.keys, expiresAtMs: Date.now() + maxAge * 1000 };
  return data.keys;
}

interface IdTokenClaims {
  iss: string;
  aud: string;
  exp: number;
  iat?: number;
  email?: string;
  email_verified?: boolean | string;
}

async function verifyGoogleIdToken(env: Env, idToken: string): Promise<IdTokenClaims | null> {
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, signatureB64] = parts;
  let header: { kid?: string; alg?: string };
  let claims: IdTokenClaims;
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64)));
    claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadB64)));
  } catch {
    return null;
  }
  if (header.alg !== 'RS256' || !header.kid) return null;

  const jwk = (await googleJwks()).find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    base64UrlDecode(signatureB64),
    new TextEncoder().encode(`${headerB64}.${payloadB64}`),
  );
  if (!valid) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (claims.iss !== 'accounts.google.com' && claims.iss !== 'https://accounts.google.com') return null;
  if (!env.GOOGLE_CLIENT_ID || claims.aud !== env.GOOGLE_CLIENT_ID) return null;
  if (claims.exp < nowSec) return null;
  if (claims.email_verified !== true && claims.email_verified !== 'true') return null;
  if (!claims.email) return null;
  return claims;
}

// ---------- Google OAuth access token (cached in module scope) ----------
let cachedToken: { value: string; expiresAtMs: number } | null = null;

async function driveAccessToken(env: Env, forceRefresh = false): Promise<string> {
  if (!forceRefresh && cachedToken && cachedToken.expiresAtMs > Date.now() + 60_000) {
    return cachedToken.value;
  }
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID ?? '',
      client_secret: env.GOOGLE_CLIENT_SECRET ?? '',
      refresh_token: env.GOOGLE_REFRESH_TOKEN ?? '',
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) {
    console.error('OAuth token refresh failed', res.status);
    throw new Error('Google authentication expired or revoked');
  }
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cachedToken = { value: data.access_token, expiresAtMs: Date.now() + data.expires_in * 1000 };
  return data.access_token;
}

// ---------- Route handlers ----------
async function handleSession(request: Request, env: Env): Promise<Response> {
  if (!env.GOOGLE_CLIENT_ID || !env.STREAM_COOKIE_SECRET || allowedEmails(env).length === 0) {
    return json({ error: 'Server not configured — see README (Cloudflare setup)' }, 500);
  }
  // Accept the ID token as a Bearer header (our frontend) or JSON {credential}.
  let idToken = (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!idToken) {
    try {
      const body = (await request.json()) as { credential?: string; idToken?: string };
      idToken = body.credential ?? body.idToken ?? '';
    } catch {
      /* fall through to 401 */
    }
  }
  if (!idToken) return json({ error: 'Missing ID token' }, 401);

  let claims: IdTokenClaims | null;
  try {
    claims = await verifyGoogleIdToken(env, idToken);
  } catch (err) {
    console.error('ID token verification error', err);
    return json({ error: 'Sign-in verification failed — try again' }, 502);
  }
  if (!claims?.email) return json({ error: 'Invalid or expired sign-in' }, 401);
  if (!allowedEmails(env).includes(claims.email.toLowerCase())) {
    return json({ error: 'This account is not allowed' }, 403);
  }
  const cookie = await makeSessionCookie(env, claims.email);
  return json({ ok: true, email: claims.email }, 200, {
    'Set-Cookie': `${COOKIE_NAME}=${cookie}; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=${COOKIE_MAX_AGE_SEC}`,
  });
}

async function handleAudio(request: Request, env: Env): Promise<Response> {
  const email = await verifySessionCookie(env, request.headers.get('cookie'));
  if (!email) return json({ error: 'Session expired — sign in again' }, 401);
  if (!env.GOOGLE_DRIVE_AUDIO_FILE_ID && !new URL(request.url).searchParams.get('fileId')) {
    return json({ error: 'Server not configured — GOOGLE_DRIVE_AUDIO_FILE_ID is missing' }, 500);
  }
  if (!env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REFRESH_TOKEN) {
    return json({ error: 'Server not configured — Drive secrets are missing (see README)' }, 500);
  }

  // Optional per-user file selection from Settings; the session cookie
  // (allowlisted email) is still required, and the ID is format-checked.
  const requested = new URL(request.url).searchParams.get('fileId') ?? '';
  const fileId = /^[\w-]{10,}$/.test(requested) ? requested : (env.GOOGLE_DRIVE_AUDIO_FILE_ID ?? '');

  const range = request.headers.get('range');
  const fetchFromDrive = async (forceRefresh: boolean): Promise<Response> => {
    const token = await driveAccessToken(env, forceRefresh);
    return fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      {
        method: request.method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(range ? { Range: range } : {}),
        },
      },
    );
  };

  let driveRes: Response;
  try {
    driveRes = await fetchFromDrive(false);
    if (driveRes.status === 401) {
      // Cached access token may have been revoked early — refresh once.
      driveRes = await fetchFromDrive(true);
    }
  } catch (err) {
    console.error('Drive stream error', err);
    return json({ error: 'Audio streaming failed — Google authentication may have expired' }, 502);
  }

  if (driveRes.status === 403) {
    return json(
      {
        error:
          'Drive permission denied — the account that granted the refresh token cannot read this file',
      },
      403,
    );
  }
  if (driveRes.status === 404) {
    return json({ error: 'Audio file not found — check the file ID' }, 404);
  }
  if (!driveRes.ok && driveRes.status !== 206 && driveRes.status !== 416) {
    console.error('Drive stream failed', driveRes.status);
    return json({ error: 'Audio streaming failed upstream' }, 502);
  }

  // Forward the headers the browser needs for range playback/seeking, and
  // stream the body straight through (no buffering of the whole file).
  const headers = new Headers();
  for (const header of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const value = driveRes.headers.get(header);
    if (value) headers.set(header, value);
  }
  headers.set('Cache-Control', 'private, no-store');
  return new Response(request.method === 'HEAD' ? null : driveRes.body, {
    status: driveRes.status,
    headers,
  });
}

export async function onRequest(context: PagesContext): Promise<Response> {
  const { request, env } = context;
  const path = new URL(request.url).pathname.replace(/^\/api/, '') || '/';
  try {
    if (path === '/health') return json({ ok: true });
    if (path === '/session' && request.method === 'POST') return handleSession(request, env);
    if (path === '/audio' && (request.method === 'GET' || request.method === 'HEAD')) {
      return handleAudio(request, env);
    }
    return json({ error: 'Not found' }, 404);
  } catch (err) {
    console.error('api error', err);
    return json({ error: 'Server error — check Pages Function logs' }, 500);
  }
}
