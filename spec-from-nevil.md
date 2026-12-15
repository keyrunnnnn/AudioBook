# Audiobook PWA App — spec from Nevil (15 Dec 2026, ~03:59 IST, WhatsApp)

Drive folder shared by Nevil: https://drive.google.com/drive/folders/1-le8NzKYdjbS4Z3TTfuR6RPVU0wZ6JBh?usp=sharing

NOTE: The message Nevil pasted starts mid-section 10 — sections 1–9 were not included. Ask him for the missing part if needed; do not invent it.

## Sleep timer options
- 15 / 30 / 45 / 60 minutes, or end of current chapter.
- When timer finishes: pause audio, update interface, allow cancellation before completion.

## 11. User interface structure
Extremely simple, three areas only:
- A. Main Player: artwork, title, chapter, progress bar, playback controls.
- B. Synchronized Reading: Spotify-inspired lyrics/text interface.
- C. Minimal Settings: playback speed, sleep timer, auto-scroll, text visibility, Google Drive connection, audio/PDF source selection.
Avoid unnecessary pages/navigation.

## 12. Error handling
User-friendly messages for: Google auth failure, Drive permission denied, invalid file ID, audio unavailable, PDF unavailable, buffering problems, network disconnection, expired authentication, unsupported audio format, range request failure, transcript sync unavailable. Never silently fail.

## 13. Technology stack
- Frontend: React, TypeScript, Tailwind CSS.
- Audio: HTML5 Audio API, Media Session API.
- Application: PWA, Service Worker.
- Google: Google OAuth, Google Drive API.
- Backend: Firebase Cloud Functions or appropriate secure backend.
- Hosting: Firebase Hosting.
- Transcript: WhisperX, forced alignment, JSON/WebVTT.
Choose suitable architecture and explain why. No private credentials/API secrets in frontend JS.

## 14. Configuration placeholders
AUDIOBOOK_TITLE, GOOGLE_DRIVE_AUDIO_FILE_ID, GOOGLE_DRIVE_PDF_FILE_ID, GOOGLE_CLIENT_ID, AUDIOBOOK_LANGUAGE (Hindi/English/other), TARGET_DEVICE (Android/iPhone/both), ACCESS_MODE (private/public). Do not invent file IDs or credentials. Easy setup process.

## 15. Performance (20-hour audiobook)
- Do not download entire audiobook; stream with range requests.
- Do not load all transcript into DOM; load segments progressively.
- Audio streaming separate from transcript loading.
- Efficient listeners, avoid re-renders, debounce position updates.
- Long-duration seeking, network interruption handling, responsive UI.

## 16. Development and testing
Test: playback, pause/resume, 5s/10s seeking, progress-bar seeking, playback speed, Drive auth, private audio access, background playback, lock-screen controls, resume after reload, PWA install, transcript scrolling, timestamp sync, chapter navigation, sleep timer, network interruption recovery. Do not mark a feature working unless implemented and tested.

## 17. Final deliverables
1. Complete working React app. 2. Responsive mobile-first UI. 3. Functional audio player. 4. Secure Google Drive integration. 5. Background playback. 6. PWA config. 7. PDF text extraction pipeline. 8. Audio-text sync pipeline. 9. Sample transcript format. 10. Firebase deployment instructions. 11. Google OAuth setup instructions. 12. Env vars documentation. 13. README with setup.

## 18. Final instructions
First briefly explain architecture, then build. No visual mockup only — actual functionality first. If external Google Cloud config is needed, explain exactly what Nevil must configure. If it cannot work until he provides actual Drive files, build integration with clearly marked placeholders. No fake audio/lyrics as production content. Do not ask him to make his private audiobook public. Premium personal audiobook app he can install on his phone for daily use with a 20-hour audiobook.

## ADDENDUM (15 Dec 2026 ~04:02 IST) — sections 5(part)–10 arrived

### 5 (partial). Lock-screen / background playback
Lock-screen controls: Play, Pause, Forward, Backward, Seek where supported. Display title, artwork, current playback info. Support Android Chrome; document iOS Safari limitations. Background playback must use a real audio element, no artificial background timers.

### 6. PWA application
Installable PWA: Web App Manifest, Service Worker, app icons, install prompt, standalone display, mobile-first, full-screen. Installable on home screen. NEVER precache the ~1 GB audiobook; do not store entire audiobook in local storage/browser cache.

### 7. Spotify-style synchronized text (most important premium feature)
PDF has complete audiobook text; text must sync with actual spoken audio, like Spotify lyrics.
- PDF processing: extract text, preserve paragraphs/chapter headings/sentence order, clean line breaks, fix obvious extraction artifacts without changing meaning.
- Sync: forced-alignment pipeline — WhisperX, Hindi-compatible alignment models, word-level timestamps, WebVTT/JSON storage. No fake timestamps; do not replace original audio with generated speech. Split 20h recording into chunks, convert chunk-relative to global timestamps, handle overlap (no duplicated/missing words).
- Lyrics UI: ~4 lines at a time; current word + sentence highlighting; smooth auto-scroll; fade previous/upcoming lines; opacity transitions; active line near center.
- Interaction: tap sentence to jump to timestamp; tap chapter heading to navigate; pause/resume while reading; toggle auto-scroll; hide/show text.
- Accuracy: if not yet synchronized, show extracted text in reading mode and clearly say sync unavailable. Never pretend unsynchronized text is synchronized.

### 8. Chapter navigation
Extract chapter headings/markers from PDF, chapter list, jump to chapter, show current chapter. If reliable chapter timestamps unavailable, interface to add them later.

### 9. Resume playback
Save last position, speed, current chapter, sync position (localStorage/IndexedDB, small metadata only). On reopen show "Continue Listening", restore position. Save periodically + on pause/page-hidden; not on every timeupdate.

### 10. Sleep timer (heading; options already in main spec above)

## ADDENDUM 2 (15 Dec 2026 ~04:02 IST) — sections 1–5 arrived (spec now complete)

### 1. Project overview
Complete, functional, production-ready, mobile-first Personal Audiobook Web App for ONE specific audiobook in his private Google Drive: ~20 hours, ~1 GB, must play online without downloading whole file to phone. PDF text synced with audio, Spotify live-lyrics style. NOT a music platform, NOT a general library, NOT multi-user/social. Dedicated personal player, actual functional app, not static UI prototype.

### 2. Design direction
Premium, minimalist, cinematic. Inspiration: Spotify synced lyrics, Apple Music controls, premium reading apps, modern dark-mode players. Deep charcoal or dark forest background, warm ivory text, muted gold accent, elegant typography, smooth transitions, subtle gradients, minimal clutter, premium spacing, large mobile touch targets. Calm/immersive for long sessions. Mobile first.

### 3. Main audio player
Cover artwork, title, current chapter, total duration, current time, remaining time. Controls: Play, Pause, Prev 10s, Forward 10s, Prev 5s, Forward 5s, interactive seek bar, playback speed (0.75/1/1.25/1.5/1.75/2x), volume where supported, chapter navigation. All controls on the real audio element; do not simulate playback.

### 4. Google Drive integration
Private Drive; no uploading 1 GB to frontend, no downloading to phone. Drive API + Google OAuth: connect account, select audiobook file + PDF, secure private access, no public sharing, no tokens exposed in frontend, secure backend auth, minimum permissions.
Streaming critical: HTTP Range Requests, 206 partial, Content-Range/Accept-Ranges/Content-Length, efficient seeking, buffering, reconnection, never load whole 1 GB into memory. If direct Drive streaming unreliable, secure backend streaming proxy via Drive API. If Drive API limits prevent reliable streaming, explain and offer optional GCS/Cloudflare R2. A normal Drive sharing URL is NOT automatically a valid direct streaming URL — do not pretend otherwise.

### 5. Background audio playback (start)
Listen while minimizing browser, WhatsApp/Instagram/other apps, locked screen. HTML5 Audio + Media Session + PWA config; lock-screen controls where supported. (Rest of section 5 already in Addendum 1.)
