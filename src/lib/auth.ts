import { config, firebaseConfigured, gisConfigured } from './config';
import { ErrorMessages } from './errors';

/**
 * Google sign-in, then exchange the ID token for an httpOnly session cookie
 * set by the backend function. The cookie is what authorizes the <audio>
 * element's range requests (audio elements cannot send Authorization
 * headers, and tokens in URLs would leak into logs).
 *
 * Two routes, same /api/session contract:
 *  - Cloudflare (primary): Google Identity Services button in Settings ->
 *    credential (Google ID token) -> POST /api/session -> Pages Function
 *    verifies it against Google's JWKS.
 *  - Firebase (alternative): Firebase Auth popup -> Firebase ID token ->
 *    POST /api/session -> Cloud Function verifies via Firebase Admin.
 */

/** POST an ID token to the backend; resolves with the signed-in email. */
export async function exchangeIdToken(idToken: string): Promise<string> {
  const res = await fetch(config.sessionUrl, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (res.status === 403) throw new Error(ErrorMessages.permissionDenied);
  if (!res.ok) throw new Error(ErrorMessages.authFailed);
  const data = (await res.json().catch(() => ({}))) as { email?: string };
  return data.email ?? 'Signed in';
}

/** Firebase route (popup). GIS route uses the rendered button below. */
export async function signInWithGoogle(): Promise<string> {
  if (!firebaseConfigured) throw new Error(ErrorMessages.notConfigured);
  const [{ initializeApp, getApps }, { getAuth, GoogleAuthProvider, signInWithPopup }] =
    await Promise.all([import('firebase/app'), import('firebase/auth')]);
  const app = getApps()[0] ?? initializeApp(config.firebase);
  const auth = getAuth(app);
  let credential;
  try {
    credential = await signInWithPopup(auth, new GoogleAuthProvider());
  } catch {
    throw new Error(ErrorMessages.authFailed);
  }
  const idToken = await credential.user.getIdToken();
  await exchangeIdToken(idToken);
  return credential.user.email ?? 'Signed in';
}

// ---------- Google Identity Services (Cloudflare route) ----------
interface GisCredentialResponse {
  credential: string;
}

interface GoogleAccountsId {
  initialize: (options: {
    client_id: string;
    callback: (response: GisCredentialResponse) => void;
    auto_select?: boolean;
    cancel_on_tap_outside?: boolean;
  }) => void;
  renderButton: (
    parent: HTMLElement,
    options: { theme?: string; size?: string; text?: string; shape?: string; width?: number },
  ) => void;
}

declare global {
  interface Window {
    google?: { accounts: { id: GoogleAccountsId } };
  }
}

let gisScriptPromise: Promise<void> | null = null;
let gisCallback: ((credential: string) => void) | null = null;
let gisInitialized = false;

function loadGisScript(): Promise<void> {
  if (window.google?.accounts?.id) return Promise.resolve();
  gisScriptPromise ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(ErrorMessages.authFailed));
    document.head.appendChild(script);
  });
  return gisScriptPromise;
}

/**
 * Render the official "Sign in with Google" button into `parent`.
 * onCredential receives the Google ID token to exchange via exchangeIdToken.
 * (One Tap prompt() is deliberately not used — it can be silently suppressed;
 * the rendered button always works on tap.)
 */
export async function renderGoogleSignInButton(
  parent: HTMLElement,
  onCredential: (credential: string) => void,
): Promise<void> {
  if (!gisConfigured) throw new Error(ErrorMessages.notConfigured);
  await loadGisScript();
  const id = window.google?.accounts?.id;
  if (!id) throw new Error(ErrorMessages.authFailed);
  gisCallback = onCredential;
  if (!gisInitialized) {
    id.initialize({
      client_id: config.googleClientId,
      callback: (response) => gisCallback?.(response.credential),
      auto_select: false,
      cancel_on_tap_outside: true,
    });
    gisInitialized = true;
  }
  parent.innerHTML = '';
  id.renderButton(parent, {
    theme: 'filled_black',
    size: 'large',
    text: 'signin_with',
    shape: 'pill',
    width: Math.min(parent.clientWidth || 320, 400),
  });
}
