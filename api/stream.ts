/**
 * GET /api/stream — private audiobook streaming from Cloudflare R2.
 *
 * STREAM_MODE=redirect (default): 307 to a presigned R2 URL (12h default).
 *   The browser then range-streams directly from R2 — seeking works, Vercel
 *   bandwidth stays near zero. Tradeoff: the signed URL is visible to the
 *   listener himself (his own book) until it expires.
 * STREAM_MODE=proxy: bytes stream through this function with Range forwarded.
 *   R2 URL never visible; audio bandwidth + function duration count on Vercel.
 *
 * APP_PASSWORD (optional): requires the /api/login cookie.
 */
import { capRangeHeader, isAuthed, jsonError, r2Config, r2PresignedUrl } from './_r2.js';

// Node runtime is the default for standalone api/ functions (node:crypto
// in _r2.ts needs it); maxDuration is set in vercel.json `functions`.

export async function GET(req: Request): Promise<Response> {
  const cfg = r2Config();
  if (!cfg) {
    return jsonError(
      503,
      'R2 streaming is not configured yet. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET in Vercel env vars (see SETUP-VERCEL-R2.md).',
    );
  }
  if (process.env.VERCEL_ENV === 'production' && !cfg.appPassword) {
    return jsonError(503, 'APP_PASSWORD must be configured in production.');
  }
  if (!isAuthed(req, cfg.appPassword, cfg.cookieSecret)) {
    return jsonError(401, 'Password required. Open Settings in the player and enter the app password.');
  }

  const signedUrl = r2PresignedUrl(cfg, cfg.objectKey);

  if (cfg.streamMode === 'redirect') {
    // 307 preserves method + Range header on the follow-up request to R2.
    return new Response(null, {
      status: 307,
      headers: { Location: signedUrl, 'Cache-Control': 'no-store' },
    });
  }

  // Cap every proxied response (see capRangeHeader): an open-ended browser
  // Range must never pull the whole book through this function.
  const range = capRangeHeader(req.headers.get('range')) || 'bytes=0-1048575';
  let upstream: Response;
  try {
    upstream = await fetch(signedUrl, { headers: { Range: range }, signal: req.signal });
  } catch {
    return jsonError(502, 'Could not reach R2 storage. Check the bucket/object key and try again.');
  }
  if (!upstream.ok || !upstream.body) {
    return jsonError(
      upstream.status === 404 ? 404 : 502,
      upstream.status === 404
        ? 'Audio file not found in the R2 bucket. Check R2_BUCKET / R2_OBJECT_KEY and that the upload finished.'
        : `R2 returned HTTP ${upstream.status}. Check the R2 API token permissions.`,
    );
  }
  const headers = new Headers();
  for (const name of ['content-range', 'accept-ranges', 'content-length']) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set('Content-Type', upstream.headers.get('content-type') || 'audio/mpeg');
  headers.set('Content-Disposition', 'inline');
  headers.set('Cache-Control', 'private, no-store');
  if (!headers.has('accept-ranges')) headers.set('Accept-Ranges', 'bytes');
  return new Response(upstream.body, { status: upstream.status, headers });
}

export async function HEAD(req: Request): Promise<Response> {
  const res = await GET(req);
  if (res.status === 307) {
    return new Response(null, {
      status: 200,
      headers: { 'Accept-Ranges': 'bytes', 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' },
    });
  }
  await res.body?.cancel();
  if (!res.ok) return res;
  return new Response(null, { status: res.status, headers: res.headers });
}
