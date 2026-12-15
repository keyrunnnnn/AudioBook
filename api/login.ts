/**
 * /api/login — optional APP_PASSWORD gate for the Vercel+R2 route.
 * GET  -> { passwordRequired, authed }
 * POST { password } -> sets signed httpOnly cookie (30 days) when correct.
 * When APP_PASSWORD is unset the gate is disabled and everything is open
 * (only do that if the Vercel URL itself stays private to you).
 */
import {
  clearLoginFailures,
  isAuthed,
  jsonError,
  loginRateLimited,
  makeAuthCookie,
  passwordMatches,
  recordLoginFailure,
  r2Config,
} from './_r2.js';


function clientKey(req: Request): string {
  const fwd = req.headers.get('x-forwarded-for');
  return (fwd ? fwd.split(',')[0].trim() : '') || req.headers.get('x-real-ip') || 'unknown';
}

export async function GET(req: Request): Promise<Response> {
  const cfg = r2Config();
  const password = cfg?.appPassword ?? process.env.APP_PASSWORD ?? '';
  return Response.json(
    { passwordRequired: Boolean(password), authed: isAuthed(req, password, process.env.COOKIE_SECRET ?? '') },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function POST(req: Request): Promise<Response> {
  const password = process.env.APP_PASSWORD ?? '';
  if (!password) return Response.json({ ok: true, passwordRequired: false });
  let given = '';
  try {
    const body = (await req.json()) as { password?: unknown };
    given = typeof body.password === 'string' ? body.password : '';
  } catch {
    return jsonError(400, 'Send JSON: { "password": "..." }');
  }
  const key = clientKey(req);
  if (loginRateLimited(key)) {
    return jsonError(429, 'Too many wrong attempts. Wait 15 minutes and try again.');
  }
  if (!passwordMatches(given, password)) {
    recordLoginFailure(key);
    // Small delay slows online guessing (best-effort; see _r2.ts note).
    await new Promise((resolve) => setTimeout(resolve, 500));
    return jsonError(401, 'Wrong password.');
  }
  clearLoginFailures(key);
  return new Response(JSON.stringify({ ok: true }), {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Set-Cookie': makeAuthCookie(password, process.env.COOKIE_SECRET ?? ''),
    },
  });
}
