/**
 * GET /api/chapters — real chapter markers from the PRIVATE R2 bucket.
 *
 * Chapter titles/times are book-specific, so they never ship in the repo
 * or bundle. Upload private/chapters.json to the bucket as `chapters.json`
 * (R2_CHAPTERS_KEY) with rclone; served after the same optional
 * APP_PASSWORD check as /api/stream. Format: { placeholder: false,
 * chapters: [{ startSec, endSec, title }] }.
 */
import { isAuthed, jsonError, r2Config, r2PresignedUrl } from './_r2.js';


export async function GET(req: Request): Promise<Response> {
  const cfg = r2Config();
  if (!cfg) return jsonError(503, 'R2 is not configured yet (see SETUP-VERCEL-R2.md).');
  if (process.env.VERCEL_ENV === 'production' && !cfg.appPassword) {
    return jsonError(503, 'APP_PASSWORD must be configured in production.');
  }
  if (!isAuthed(req, cfg.appPassword, cfg.cookieSecret)) {
    return jsonError(401, 'Password required. Open Settings in the player and enter the app password.');
  }
  let upstream: Response;
  try {
    upstream = await fetch(r2PresignedUrl(cfg, cfg.chaptersKey));
  } catch {
    return jsonError(502, 'Could not reach R2 storage for chapters.');
  }
  if (upstream.status === 404) {
    return jsonError(
      404,
      'Chapters not available yet — upload chapters.json to the R2 bucket (see SETUP-VERCEL-R2.md).',
    );
  }
  if (!upstream.ok) return jsonError(502, `R2 returned HTTP ${upstream.status} for chapters.`);
  return new Response(upstream.body, {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'private, max-age=3600',
    },
  });
}
