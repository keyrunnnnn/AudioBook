/**
 * Frontend configuration. Only PUBLIC values belong here (VITE_* vars are
 * shipped in the JS bundle). File IDs, refresh tokens and secrets live ONLY
 * in the backend function — never in frontend code.
 */
export const config = {
  title: import.meta.env.VITE_AUDIOBOOK_TITLE || 'My Audiobook',
  author: import.meta.env.VITE_AUDIOBOOK_AUTHOR || '',
  language: import.meta.env.VITE_AUDIOBOOK_LANGUAGE || 'en',
  /**
   * Same-origin streaming path served by the backend proxy (Cloudflare Pages
   * Function or Firebase Hosting rewrite). LAN mode: set to a direct file
   * such as '/book.mp3' (file in public/, gitignored) and leave the Google
   * client ID empty — the player then plays it with no sign-in at all.
   */
  streamUrl: import.meta.env.VITE_STREAM_URL || '/api/audio',
  sessionUrl: import.meta.env.VITE_SESSION_URL || '/api/session',
  /**
   * Synced-text source. Default: progressive chunk manifest in public/.
   * Vercel+R2 route: '/api/transcript' (single private JSON from the R2
   * bucket — book text never ships in the repo/bundle).
   */
  transcriptUrl: import.meta.env.VITE_TRANSCRIPT_URL || '/transcript/manifest.json',
  /** Google Identity Services client ID (Cloudflare route). Public value. */
  googleClientId: import.meta.env.VITE_GOOGLE_CLIENT_ID || '',
  firebase: {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY || '',
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '',
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || '',
    appId: import.meta.env.VITE_FIREBASE_APP_ID || '',
  },
};

/** Cloudflare route: GIS sign-in button + Pages Function session cookie. */
export const gisConfigured = Boolean(config.googleClientId);

export const firebaseConfigured = Boolean(
  config.firebase.apiKey && config.firebase.authDomain && config.firebase.projectId,
);

/**
 * Direct-file (LAN) mode: stream URL points at a static audio file instead of
 * the /api proxy, and no Google sign-in is configured. No auth gating — the
 * file is served by your own PC on your own WiFi.
 */
export const directFileMode =
  !gisConfigured &&
  !firebaseConfigured &&
  /\.(mp3|m4a|aac|ogg|opus|wav)(\?|$)/i.test(config.streamUrl);

/**
 * Vercel+R2 route: stream URL is the same-origin /api/stream function
 * (presigned-redirect or proxy to the private R2 bucket). No Google
 * sign-in; optional APP_PASSWORD is entered in Settings.
 */
export const r2Mode =
  !gisConfigured && !firebaseConfigured && config.streamUrl.startsWith('/api/stream');

/** Source plays with no Google sign-in (LAN file or Vercel+R2). */
export const noSignInMode = directFileMode || r2Mode;

/** Any private-Drive streaming route configured (GIS or Firebase)? */
export const driveConfigured = gisConfigured || firebaseConfigured;
