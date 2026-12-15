# Audiobook app — status (15 Dec 2026, ~04:11 IST)

Goal: Nevil listens on phone, no download (phone storage low), audio stays private. No public hosting of the audio — declined repeatedly, do not revisit.

## Ready
- React PWA in this folder: player, resume, speed, sleep timer, Media Session, synced-text UI, EPUB/WhisperX pipelines (alignment NOT run).
- LAN mode tested: MP3 on PC at public/book.mp3, `npm run dev -- --host`, phone same WiFi. Range 206 verified.
- Cloudflare Pages+Functions self-deploy ready (README Option C); Firebase alternative kept. Nevil cannot give Cloudflare API now — do not ask again.
- Zip: ~/workspace/your_files/audiobook-app-v1.zip
- Hosted Muse player artifact: slug `audiobook-player` (v1 = local-file mode; edit in progress adding private Drive streaming: GIS login, Client ID + File ID settings, range-fetch + MSE, origin display for OAuth setup).

## Blocked on Nevil (expected 16 Dec)
- Drive/Google login not available until tomorrow. When it arrives:
  1. Google Cloud project + Drive API enable + OAuth consent (External, himself as test user) + Web OAuth client, authorized JS origin = player origin shown in Settings.
  2. Paste Client ID + MP3 File ID into hosted player Settings, sign in, play. Verify streaming/seek/resume on his phone.
- Title/language/device still unconfirmed (defaults: Belonging — A Journey of Love / en).

## Interim listening
- Shared Drive folder preview-play in browser/app, no login, no download (limited controls).
- LAN mode at home.

## Later
- WhisperX alignment on GPU (sample chapter first), chapters.json, synced text live.
- Optional: Nevil self-deploys Cloudflare for anywhere listening + PWA install.

## Sync hour-1 DONE (15 Dec ~04:39 IST)
- Downloaded private/book.mp3 (603,202,308 B exact, 6m29s) + book.epub (35,852,858 B exact, 29s). Audio: 20.94h, 64kbps stereo 44.1kHz.
- EPUB extract: 58 sections, 3,670 paras, 187,360 words -> private/book-text.json, sentences.json (10,579 sentences).
- Kaggle PRIVATE dataset anshikaaguptaaa/audiobook-hour1-private (hour1.mp3 28.9MB), kernel anshikaaguptaaa/audiobook-sync-hour1 (private, T4). v1 PyAV clash, v2 libcublas missing, v3 COMPLETE: faster-whisper large-v3-turbo, 1,950 ASR segments, 8,539 words, 229s kernel elapsed. Queue ~1-3 min/run at night.
- private/transcript-hour1.json: 412 matched book sentences, mean confidence 0.979, 316 perfect, monotonic, 3.8s-3598.2s. Prologue 52s, Part One 171s, Chapter Two 2203s. 42 zero-confidence front-matter sentences dropped. NOT yet wired into player; private only, never public link.
- Full book: ~21 hourly chunks, ASR ~4min/hour compute; batch feasible in a few Kaggle runs.

## Vercel+R2 route prepared (15 Dec 2026)
- Nevil chose GitHub(code)+Vercel(app)+R2(private audio). Implemented: api/stream.ts (SigV4 presigned redirect default / proxy mode, Range, APP_PASSWORD cookie gate via api/login.ts), api/transcript.ts (private transcript.json from R2, book text never in repo/bundle), frontend r2Mode (VITE_STREAM_URL=/api/stream, no Google sign-in, Settings Unlock), transcript loader single-file support + honest beyond-sync message, vercel.json, SETUP-VERCEL-R2.md (rclone multipart upload; dashboard ~300MB / wrangler 315MB caps verified, book 603MB).
- Verified: npm test 16/16 (incl. SigV4 cross-checked vs independent Python impl, password cookie), build:vercel pass, local API smoke (401 gate, wrong/right password, 307 signed redirect shape). NOT verified: real R2/Vercel deploy + phone playback — needs Nevil's Cloudflare/Vercel accounts (he cannot give token; self-setup steps in SETUP-VERCEL-R2.md). First step for Nevil: Cloudflare account -> R2 bucket audiobook-private (private) -> API token.
- Server-side Muse player (belonging-player-server) verified playing in audit; phone test pending. Hosted static player CSP-blocked for Drive (root cause proven).

## DeepSeek review fixes (15 Dec 2026)
- Free DeepSeek reviewed api/_r2.ts, stream/login/transcript/chapters, vercel.json. Fixed: proxy Range capped at 4MiB/response (open-ended browser Range can no longer pull whole 603MB through Vercel; also under 4.5MB response ceiling), vercel.json functions maxDuration (stream 60/transcript+chapters 30/login 10, within Hobby 300s), no-store header scoped to /api/stream+/api/login so transcript/chapters `private, max-age=3600` caching works, login in-memory rate limit (10 fails/15min/IP) + 500ms delay, cookie signing via COOKIE_SECRET env (scrypt-derived fallback, no fast offline guessing), strict cookie parse (exactly exp.sig), frontend one-time /api/stream reload on audio error (presigned 12h expiry refresh + resume).
- Verified NOT bugs: rewrite source `/((?!api/).*)` is Vercel's documented SPA+api exclusion pattern (filesystem priority first); named GET/POST Web handlers are supported for standalone api/ functions, Node runtime is default (node:crypto OK).
- Tests: 20/20 (added range-cap, cookie-strictness/COOKIE_SECRET, rate-limit). build:vercel pass. Zip rebuilt without private/. Still NOT verified: real R2/Vercel deploy + phone playback (Nevil's accounts).
