/**
 * Private Google Drive audio streaming proxy.
 *
 * Why this exists: an HTML5 <audio> element cannot send an Authorization
 * header, and the Drive file must stay PRIVATE. So:
 *   1. Frontend signs in with Firebase Auth (Google) and POSTs the ID token
 *      to /api/session. If the email is on the allowlist, we set a signed
 *      httpOnly cookie (no token in any URL, nothing for logs to leak).
 *   2. The audio element loads /api/audio same-origin; the cookie rides
 *      along automatically on every range request.
 *   3. This function exchanges a stored OAuth refresh token (Secret Manager)
 *      for a Drive access token, forwards the browser's Range header to
 *      Drive `files.get?alt=media`, and streams the 206 response back.
 *      The 600MB book is never downloaded whole, by browser or server.
 *
 * Required env / secrets (see firebase-functions/.env.example + README):
 *   ALLOWED_EMAILS, GOOGLE_DRIVE_AUDIO_FILE_ID, GOOGLE_CLIENT_ID,
 *   GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, STREAM_COOKIE_SECRET
 */
import { createHmac, timingSafeEqual } from 'crypto';
import { Readable } from 'stream';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';

initializeApp();

const COOKIE_NAME = 'audiobook_session';
const COOKIE_MAX_AGE_SEC = 12 * 60 * 60; // 12h — covers a long listening day

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

function allowedEmails(): string[] {
  return env('ALLOWED_EMAILS')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

// ---------- Signed session cookie ----------
function sign(payload: string): string {
  return createHmac('sha256', env('STREAM_COOKIE_SECRET')).update(payload).digest('base64url');
}

function makeSessionCookie(email: string): string {
  const payload = Buffer.from(
    JSON.stringify({ email, exp: Math.floor(Date.now() / 1000) + COOKIE_MAX_AGE_SEC }),
  ).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function verifySessionCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  const match = cookieHeader
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${COOKIE_NAME}=`));
  if (!match) return null;
  const value = match.slice(COOKIE_NAME.length + 1);
  const [payload, signature] = value.split('.');
  if (!payload || !signature) return null;
  const expected = sign(payload);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      email: string;
      exp: number;
    };
    if (data.exp < Math.floor(Date.now() / 1000)) return null;
    if (!allowedEmails().includes(data.email.toLowerCase())) return null;
    return data.email;
  } catch {
    return null;
  }
}

// ---------- Google OAuth access token (cached in memory) ----------
let cachedToken: { value: string; expiresAtMs: number } | null = null;

async function driveAccessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAtMs > Date.now() + 60_000) {
    return cachedToken.value;
  }
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env('GOOGLE_CLIENT_ID'),
      client_secret: env('GOOGLE_CLIENT_SECRET'),
      refresh_token: env('GOOGLE_REFRESH_TOKEN'),
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) {
    logger.error('OAuth token refresh failed', { status: res.status });
    throw new Error('Google authentication expired or revoked');
  }
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cachedToken = { value: data.access_token, expiresAtMs: Date.now() + data.expires_in * 1000 };
  return data.access_token;
}

// ---------- HTTP handlers ----------
export const api = onRequest(
  {
    region: 'asia-south1', // Mumbai — change if you deploy elsewhere
    memory: '512MiB',
    timeoutSeconds: 3600, // long streams; range chunks return far sooner
    secrets: [
      'GOOGLE_CLIENT_SECRET',
      'GOOGLE_REFRESH_TOKEN',
      'STREAM_COOKIE_SECRET',
    ],
  },
  async (req, res) => {
    const path = req.path.replace(/^\/api/, '') || '/';
    try {
      if (path === '/health') {
        res.json({ ok: true });
        return;
      }

      if (path === '/session' && req.method === 'POST') {
        const authHeader = req.get('authorization') ?? '';
        const idToken = authHeader.replace(/^Bearer\s+/i, '');
        if (!idToken) {
          res.status(401).json({ error: 'Missing ID token' });
          return;
        }
        let email: string | undefined;
        try {
          const decoded = await getAuth().verifyIdToken(idToken);
          email = decoded.email;
        } catch {
          res.status(401).json({ error: 'Invalid or expired sign-in' });
          return;
        }
        if (!email || !allowedEmails().includes(email.toLowerCase())) {
          res.status(403).json({ error: 'This account is not allowed' });
          return;
        }
        res.setHeader(
          'Set-Cookie',
          `${COOKIE_NAME}=${makeSessionCookie(email)}; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=${COOKIE_MAX_AGE_SEC}`,
        );
        res.json({ ok: true, email });
        return;
      }

      if (path === '/audio' && (req.method === 'GET' || req.method === 'HEAD')) {
        const email = verifySessionCookie(req.get('cookie'));
        if (!email) {
          res.status(401).json({ error: 'Session expired — sign in again' });
          return;
        }
        // Optional per-user file selection from Settings; the session cookie
        // (allowlisted email) is still required, and the ID is format-checked.
        const requested = typeof req.query.fileId === 'string' ? req.query.fileId : '';
        const fileId = /^[\w-]{10,}$/.test(requested)
          ? requested
          : env('GOOGLE_DRIVE_AUDIO_FILE_ID');
        const token = await driveAccessToken();
        const range = req.get('range');
        const driveRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
          {
            method: req.method,
            headers: {
              Authorization: `Bearer ${token}`,
              ...(range ? { Range: range } : {}),
            },
          },
        );
        if (driveRes.status === 403) {
          res.status(403).json({
            error:
              'Drive permission denied — the account that granted the refresh token cannot read this file',
          });
          return;
        }
        if (driveRes.status === 404) {
          res.status(404).json({ error: 'Audio file not found — check the file ID' });
          return;
        }
        if (!driveRes.ok && driveRes.status !== 206) {
          logger.error('Drive stream failed', { status: driveRes.status });
          res.status(502).json({ error: 'Audio streaming failed upstream' });
          return;
        }
        // Forward the headers the browser needs for range playback/seeking.
        for (const header of [
          'content-type',
          'content-length',
          'content-range',
          'accept-ranges',
        ]) {
          const value = driveRes.headers.get(header);
          if (value) res.setHeader(header, value);
        }
        res.setHeader('Cache-Control', 'private, no-store');
        res.status(driveRes.status);
        if (req.method === 'HEAD' || !driveRes.body) {
          res.end();
          return;
        }
        Readable.fromWeb(driveRes.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res);
        return;
      }

      res.status(404).json({ error: 'Not found' });
    } catch (err) {
      logger.error('api error', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Server error — check function logs' });
      } else {
        res.end();
      }
    }
  },
);
