/**
 * GET /api/transcript — synced text from the PRIVATE R2 bucket.
 *
 * The book text never ships in the GitHub repo or the JS bundle. Upload
 * private/transcript-hour1.json to the bucket as `transcript.json`
 * (R2_TRANSCRIPT_KEY) with rclone; this route serves it after the same
 * optional APP_PASSWORD check as /api/stream. Format accepted by the
 * frontend loader: { segments: [{ start, end, text, kind?, words? }] }
 * (the hour-1 file's extra fields are ignored). Beyond the synced range
 * the UI honestly says sync is not ready yet.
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
    upstream = await fetch(r2PresignedUrl(cfg, cfg.transcriptKey));
  } catch {
    return jsonError(502, 'Could not reach R2 storage for the transcript.');
  }
  if (upstream.status === 404) {
    return jsonError(
      404,
      'Transcript sync is not available yet — upload transcript.json to the R2 bucket (see SETUP-VERCEL-R2.md).',
    );
  }
  if (!upstream.ok) return jsonError(502, `R2 returned HTTP ${upstream.status} for the transcript.`);
  return new Response(upstream.body, {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'private, max-age=3600',
    },
  });
}
