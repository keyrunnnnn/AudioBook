# Personal Audiobook PWA

A premium, single-book audiobook player (React + TypeScript + Tailwind, PWA)
that streams one private ~20-hour audiobook with HTTP range requests — the
file is **never downloaded whole** to the phone and **never made public**.
Spotify-style synchronized reading (word-level highlight) is powered by an
offline WhisperX forced-alignment pipeline.

> **Current status (honest):** Phase 1 (listenable player) code is complete;
> tests + build pass locally, the Cloudflare Pages Function compiles with
> wrangler and was smoke-tested locally, and LAN range streaming was verified
> against the Vite dev server. Three ways to listen, in order of effort:
> **(A) LAN mode** — MP3 on your PC, phone streams over WiFi, zero
> credentials, works today. **(B) Cloudflare Pages** — proper private Drive
> streaming on a `*.pages.dev` link; you self-deploy later when ready (no
> API token needed from you now). **(C) Firebase** — alternative backend,
> kept intact. Synced text needs the Phase 2 pipeline run on a GPU; until
> then the Reading tab says sync is unavailable. Nothing untested is claimed
> working — see the testing checklist at the bottom.

Verified book files in Drive (15 Dec 2026): `Belonging-A-Journey-of-Love-A.mp3`
(~575 MiB) and `Belonging - Sonia Gandhi.epub` (~34 MiB). Note: the text file
is an **EPUB, not a PDF** — the pipeline supports both.


> **New route (15 Dec 2026): GitHub + Vercel + Cloudflare R2** — Nevil chose
> this. App on Vercel, private audio + transcript in an R2 bucket, signed
> streaming via `api/stream.ts`. Full step-by-step: **SETUP-VERCEL-R2.md**.
> The Muse hosted player cannot stream Drive audio (artifact CSP blocks
> Drive fetch — verified on phone); the server-side Muse player works and
> remains the zero-setup option.

## Architecture (and why)

```
Cloudflare route (primary):
Phone PWA ──Google Identity Services sign-in──▶ POST /api/session
          ──Pages Function verifies ID token vs Google JWKS + email
            allowlist──▶ signed httpOnly cookie (12h)
Phone PWA ──<audio src="/api/audio"> + cookie + Range──▶ Pages Function
Pages Function ──OAuth refresh token (Pages secret)──▶ Drive API alt=media
Pages Function ◀── 206 Partial Content ── streams bytes straight through
```

- An HTML5 `<audio>` element **cannot send an Authorization header**, and a
  normal Drive sharing URL is **not** a streaming URL. Hence the backend
  range-proxy: it holds the only credential (a refresh token in backend
  secrets), checks the signed session cookie against an email allowlist, and
  forwards range requests so seeking in a 20-hour file is instant.
- No file IDs, tokens, or secrets in frontend JS. The frontend only has the
  public Google client ID (and, on the Firebase route, public Firebase web
  config).
- `public/_routes.json` limits Pages Function invocation to `/api/*`, so
  static assets/PWA shell never consume function requests.
- Transcript is loaded progressively in 10-minute JSON chunks and rendered in
  a small window around the active sentence — the full text of a 20-hour book
  is never in the DOM.
- Service worker caches only the app shell. **Audio is never precached or
  stored** in browser cache/localStorage (only tiny position metadata).
- If Drive API quotas ever hurt reliability, the fallback is moving the MP3 to
  Google Cloud Storage or Cloudflare R2 (private bucket + signed URLs) and
  pointing `VITE_STREAM_URL` there — the player code doesn't change.

## Phase 1 — listen ASAP

### Option A: LAN mode (no credentials, phone streams from your PC) ⭐ fastest

Your normal workflow: `npm run dev` on the PC, phone on the same WiFi.

1. Download the MP3 **once to your PC** (from Drive) and put it at
   `public/book.mp3` in this project. It is gitignored (`public/*.mp3`) —
   never commit or zip it.
2. Create `.env.local`:
   ```bash
   VITE_STREAM_URL=/book.mp3
   VITE_AUDIOBOOK_TITLE=Belonging — A Journey of Love
   # leave VITE_GOOGLE_CLIENT_ID and VITE_FIREBASE_* empty/absent
   ```
   With a direct-file stream URL and no Google client ID, the player loads
   `/book.mp3` with **no sign-in/session gating at all**.
3. Run and open on the phone (same WiFi):
   ```bash
   npm install
   npm run dev -- --host
   ```
   Vite prints a `Network: http://<PC-LAN-IP>:5173/` URL — open exactly that
   on the phone. (Find the IP with `ipconfig` on Windows / `ifconfig` on
   macOS/Linux if needed; allow Node through the Windows firewall prompt.)

**Range/seek:** verified locally (15 Dec 2026) — Vite's static file serving
answers `Range: bytes=1000-1999` with `206 Partial Content`,
`Content-Range`, and `Accept-Ranges: bytes`, so seeking/streaming a 575 MiB
file over LAN does **not** download it whole. One quirk: suffix ranges
(`bytes=-500`) are answered from byte 0 by Vite's sirv — browsers normally
use open-ended ranges for MP3 playback, so this shouldn't affect listening,
but it is a known limitation of the dev server, not the player.

**Honest LAN caveats:**
- `http://<LAN-IP>` is **not a secure context** on the phone → service
  worker registration and PWA install will not work there, and Media Session
  (lock-screen controls/metadata) may be unavailable or limited depending on
  the browser. Background playback depends on the phone browser — test it;
  don't assume lock-screen controls.
- Resume/Continue Listening, speed, sleep timer, seek, chapters all work
  (localStorage, no secure context needed).
- Your PC must stay on and awake, phone on the same WiFi. Anyone on that
  WiFi who knows the IP:port could open the page — use it on your own
  network only, and stop the dev server when done.
- Position is saved under the same source id as Drive mode, so your place
  carries over when you later switch to Cloudflare/Firebase streaming.

### Option B: local file on the phone (quick player test)

```bash
npm install
npm run dev -- --host
```

Open the app → Settings → "Play a local audio file" → pick any MP3 already
on the phone. Player, speed, sleep timer, resume, seek work immediately.

### Option C: Cloudflare Pages (private Drive streaming, self-deploy later)

No Firebase, no Blaze plan. You deploy it yourself with wrangler when ready —
nothing is needed from you before then.

**C1. Google Cloud (one-time, ~15 min)**

1. <https://console.cloud.google.com> → create/select a project.
2. APIs & Services → Library → enable **Google Drive API**.
3. OAuth consent screen → External → app name anything → add **your own
   email as a Test user** (keep it in Testing; no Google verification needed
   for personal use). Scope: `https://www.googleapis.com/auth/drive.readonly`
   (minimum permission — read-only, only files the granting account can
   already access).
4. Credentials → Create OAuth client ID → **Web application**:
   - Authorized JavaScript origins: `http://localhost:5173` now, and add
     `https://<your-project>.pages.dev` after the first deploy (step C2.4) —
     Google Identity Services sign-in only works from listed origins.
   - Authorized redirect URI: `https://developers.google.com/oauthplayground`
   - Note the **Client ID** and **Client secret**.
5. Refresh token: <https://developers.google.com/oauthplayground> → gear
   icon → tick "Use your own OAuth credentials" → paste Client ID/secret →
   Step 1 scope `https://www.googleapis.com/auth/drive.readonly` → Authorize
   with **the Google account that can access the audiobook file** (the folder
   is shared/owned by another account — the granting account needs at least
   Viewer access; do **not** make the file public) → Step 2 "Exchange
   authorization code for tokens" → copy the **refresh token**.
6. Audio file ID: Drive → right-click MP3 → Share → Copy link; the ID is
   between `/d/` and `/view`. (Same for the EPUB if wanted.)

**C2. Cloudflare deploy (one-time, ~10 min)**

1. Free Cloudflare account → `npx wrangler login` on your PC.
2. Fill in config (no secrets in files):
   - `.env.local`: `VITE_GOOGLE_CLIENT_ID=<client id>`,
     `VITE_STREAM_URL=/api/audio`, title/language.
   - `wrangler.toml` `[vars]`: `GOOGLE_CLIENT_ID` (same value),
     `ALLOWED_EMAILS` (your email), `GOOGLE_DRIVE_AUDIO_FILE_ID`.
     Optionally change `name` — it becomes `https://<name>.pages.dev`.
3. Create the project and set the three secrets (you'll be prompted to paste
   each value; they never go in chat or in files):
   ```bash
   npx wrangler pages project create personal-audiobook --production-branch main
   npx wrangler pages secret put GOOGLE_CLIENT_SECRET --project-name personal-audiobook
   npx wrangler pages secret put GOOGLE_REFRESH_TOKEN --project-name personal-audiobook
   npx wrangler pages secret put STREAM_COOKIE_SECRET --project-name personal-audiobook
   # STREAM_COOKIE_SECRET = any long random string you invent
   ```
4. Deploy, then add the exact `https://<name>.pages.dev` origin to the
   Google OAuth client (C1.4) and wait a few minutes for it to take effect:
   ```bash
   npm run deploy:cf     # = npm run build && npx wrangler pages deploy
   ```
5. Open the pages.dev URL on your phone → Settings → **Sign in with Google**
   (allowlisted email) → press play. Install via the install prompt /
   "Add to Home Screen".

Notes:
- Dashboard/Git deploy also works: build command `npm run build`, output
  directory `dist`, then set the same vars + secrets in Pages project
  settings. Beware: `wrangler pages deploy` overwrites dashboard vars with
  `wrangler.toml` `[vars]` — keep one source of truth.
- Local function test before deploying: copy `.dev.vars.example` to
  `.dev.vars`, fill it, then `npm run pages:dev` (serves `dist/` + function
  on port 8788). `.dev.vars` is gitignored.
- **Free-tier honesty:** Pages static hosting is free; `/api/*` requests
  count as Workers/Pages Functions requests (free tier is generous for one
  listener — each range chunk/seek is one request, static assets don't
  count thanks to `_routes.json`). Streaming is body pass-through, so CPU
  per request is tiny (JWT/cookie checks only). Audio bytes pass through
  Cloudflare; personal use should be fine, but check current Cloudflare
  terms/limits yourself — this isn't a guarantee, and heavy use may need
  the Workers Paid plan.
- **Cloudflare Access (optional extra lock):** you can additionally put the
  pages.dev site behind Access (email one-time-code allowlist) in the
  Cloudflare dashboard. Caveat: when an Access session expires mid-listen,
  range requests start failing until you re-authenticate in the browser,
  which breaks background playback; installed-PWA cookie storage can also
  differ from the browser's. The app's own Google sign-in + allowlist is the
  primary lock — treat Access as optional and test expiry behaviour.
- Session cookie lasts 12h; after that, sign in again in Settings (position
  is saved). On iOS, the installed PWA may need its own sign-in separate
  from Safari.

### Option D: Firebase (alternative backend, kept intact)

Same player, Firebase Auth + Cloud Function proxy (`firebase-functions/`)
instead of GIS + Pages Function. Google Cloud steps are C1 above, plus:
authorized redirect URI for Firebase Auth is handled by Firebase.

1. <https://console.firebase.google.com> → Add project (same Google Cloud
   project) → Authentication → enable **Google** → add a Web app → copy
   config into `.env.local` (`VITE_FIREBASE_*`, leave
   `VITE_GOOGLE_CLIENT_ID` empty).
2. Upgrade to **Blaze** (required for Cloud Functions; set a budget alert).
3. Deploy:
   ```bash
   npm install -g firebase-tools
   firebase login
   firebase use --add
   cp firebase-functions/.env.example firebase-functions/.env.<your-project-id>
   #   fill ALLOWED_EMAILS, GOOGLE_DRIVE_AUDIO_FILE_ID, GOOGLE_CLIENT_ID, ...
   firebase functions:secrets:set GOOGLE_CLIENT_SECRET
   firebase functions:secrets:set GOOGLE_REFRESH_TOKEN
   firebase functions:secrets:set STREAM_COOKIE_SECRET
   npm run build
   firebase deploy
   ```
   Region is `asia-south1` (Mumbai) in `firebase-functions/src/index.ts` and
   `firebase.json` — change both together if needed.

### Environment variables

Frontend (`.env.local`, public): `VITE_AUDIOBOOK_TITLE`,
`VITE_AUDIOBOOK_AUTHOR`, `VITE_AUDIOBOOK_LANGUAGE` (en/hi — unconfirmed,
configurable), `VITE_STREAM_URL`, `VITE_SESSION_URL`,
`VITE_GOOGLE_CLIENT_ID` (Cloudflare route), `VITE_FIREBASE_*` (Firebase
route). See `.env.example`.

Cloudflare backend: vars `GOOGLE_CLIENT_ID`, `ALLOWED_EMAILS`,
`GOOGLE_DRIVE_AUDIO_FILE_ID` (wrangler.toml/dashboard); secrets
`GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `STREAM_COOKIE_SECRET`
(`wrangler pages secret put`, or `.dev.vars` locally).

Firebase backend: `firebase-functions/.env.<project>` + Secret Manager, see
`firebase-functions/.env.example`.

## Phase 2 — synchronized reading pipeline

```bash
# 1. Extract book text (EPUB primary; PDF also supported)
python3 scripts/extract_text.py "Belonging - Sonia Gandhi.epub" --out data/book.json
cp data/book.json public/book-text.json   # enables unsynchronized reading mode

# 2. Forced alignment on a GPU machine (NOT yet run — see script header
#    for compute estimates; ~1–3 h on a decent NVIDIA GPU for 20 h audio)
pip install whisperx
python3 scripts/align_whisperx.py \
  --audio "Belonging-A-Journey-of-Love-A.mp3" \
  --book data/book.json --language en \
  --out-dir public/transcript --vtt data/transcript.vtt

# 3. Fill real chapter start times into public/chapters.json
#    (match chapter titles from data/book.json against transcript segments;
#     review manually), then rebuild + redeploy.
npm run deploy:cf        # Cloudflare route
# or: npm run build && firebase deploy --only hosting
```

Hindi: use `--language hi`; WhisperX loads a Hindi-compatible alignment model
when available, otherwise segments fall back to sentence-level timing (no word
highlight). Language is unconfirmed — it stays a config value.

Transcript format: `docs/sample-transcript/` (schema sample only, clearly
marked — not book content). Segments carry optional word-level timestamps;
the UI highlights the current word when present, the sentence otherwise.
Chapter segments (`"kind": "chapter"`) render as tappable headings.

## Platform notes

- **Android Chrome (https pages.dev):** full support expected — background
  playback, Media Session lock-screen controls (play/pause/seek ±10s,
  chapter skip), PWA install. Needs on-device verification (checklist below).
- **LAN http:** not a secure context — no service worker/PWA install, Media
  Session may be limited, background playback is browser-dependent (see
  Option A caveats).
- **iOS Safari limitations:** PWA install is via Share → Add to Home Screen
  (no install prompt); background audio works for a real `<audio>` element
  but lock-screen seek controls are limited/inconsistent across iOS versions;
  volume is hardware-controlled (the in-app slider may have no effect);
  Media Session metadata support is partial; the installed PWA may need a
  separate Google sign-in (separate cookie storage) and re-sign-in after the
  12h session cookie expires. Playback/resume/sleep timer still work.
- Background playback uses the real audio element only — no artificial
  timers keeping the app "alive".

## Testing checklist (spec §16) — honest status

| Item | Status |
|---|---|
| Unit tests: time format, sleep timer, transcript/word search, chapters | ✅ `npm test` — 12 passed |
| Production build (tsc app + tsc Pages Function + Vite) | ✅ `npm run build` passes |
| Pages Function compile (wrangler 4.173.1) | ✅ `wrangler pages functions build` — compiled |
| Pages Function local smoke (wrangler pages dev, dummy secrets) | ✅ health 200; session no/bad token 401; audio no cookie 401; valid cookie reaches Drive step (502 with dummy creds); SPA fallback 200 |
| LAN range streaming (Vite dev server) | ✅ `Range` → 206 + Content-Range verified; suffix-range quirk noted |
| Firebase backend TypeScript build | ✅ previously verified (`cd firebase-functions && npm run build`) |
| Pipeline scripts syntax | ✅ `python3 -m py_compile` |
| EPUB extraction on synthetic fixture | ✅ tested locally on a generated test EPUB |
| Play/pause, ±5s/±10s/±30s seek, progress seek, speed | Implemented — needs device test |
| Resume after reload / Continue Listening | Implemented — needs device test |
| Sleep timer 15/30/45/60 + chapter end + cancel | Logic unit-tested; UI needs device test |
| GIS sign-in + Drive private range streaming (206) on pages.dev | Implemented — needs your Cloudflare/Google setup + device test |
| Background playback + lock-screen controls | Implemented — needs Android device test (https) |
| PWA install (manifest/SW/icons/prompt) | Implemented — needs device test (https; not LAN http) |
| Transcript scrolling / word sync / tap-to-seek | Implemented — needs Phase 2 transcript |
| Chapter list / jump | Implemented; real timestamps pending pipeline |
| Network interruption recovery | Error states implemented — needs device test |
| WhisperX alignment on the real 20 h book | ❌ Not run yet (needs GPU + files) |

## Project layout

```
src/App.tsx                  Player / Reading / Settings (only 3 areas)
src/components/SyncReading.tsx  Spotify-style synced text (word highlight)
src/lib/                     format, sleepTimer, chapters, transcript,
                             errors, storage, config, auth (GIS + Firebase)
functions/api/[[path]].ts    Cloudflare Pages Function: GIS session + Drive
                             range-proxy (primary backend)
firebase-functions/          Firebase Cloud Function equivalent (alternative)
wrangler.toml                Cloudflare Pages config (vars; secrets via CLI)
scripts/extract_text.py      EPUB/PDF -> chapter JSON
scripts/align_whisperx.py    WhisperX alignment -> transcript chunks + WebVTT
public/                      manifest, service worker, icons, chapters.json,
                             _routes.json/_headers/_redirects (Pages)
docs/sample-transcript/      transcript schema sample (not book content)
firebase.json                Firebase Hosting rewrites (/api/** -> function)
```
