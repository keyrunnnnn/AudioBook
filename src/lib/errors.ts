/** User-friendly messages for every failure mode in spec section 12. */
export const ErrorMessages = {
  authFailed:
    'Google sign-in failed. Check that this account is allowed, then try again.',
  authExpired:
    'Your Google session expired. Sign in again to continue streaming.',
  permissionDenied:
    'Drive permission denied. The signed-in Google account does not have access to this audiobook file. The file stays private — share it only with your own account, never publicly.',
  invalidFileId:
    'Invalid Drive file ID in the server configuration. Check GOOGLE_DRIVE_AUDIO_FILE_ID in the backend settings.',
  audioUnavailable:
    'Audio is unavailable right now. Check your connection and try again.',
  textUnavailable:
    'Book text (EPUB/PDF) is unavailable. Check the text source configuration.',
  buffering: 'Buffering… your connection is slower than playback right now.',
  networkOffline:
    'You are offline. Playback will resume when the connection returns — your position is saved.',
  unsupportedFormat:
    'This audio format is not supported by your browser. MP3 is recommended for maximum compatibility.',
  rangeFailed:
    'Streaming seek failed (range request error). Try pausing and playing again; if it repeats, check the backend streaming function logs.',
  transcriptUnavailable:
    'Synchronized text is not available yet — no transcript has been generated for this book.',
  notConfigured:
    'Google Drive streaming is not configured yet. Finish the setup in the README, or use a local audio file from Settings to test the player.',
} as const;

/** Map an HTMLMediaElement error to a friendly message. */
export function mediaErrorMessage(error: MediaError | null): string {
  if (!error) return ErrorMessages.audioUnavailable;
  switch (error.code) {
    case MediaError.MEDIA_ERR_ABORTED:
      return 'Playback was interrupted. Press play to continue.';
    case MediaError.MEDIA_ERR_NETWORK:
      return ErrorMessages.networkOffline;
    case MediaError.MEDIA_ERR_DECODE:
      return 'The audio could not be decoded. The file may be corrupted or in an unsupported codec.';
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return ErrorMessages.unsupportedFormat;
    default:
      return ErrorMessages.audioUnavailable;
  }
}

/** Map a backend HTTP status from the streaming function to a friendly message. */
export function streamHttpErrorMessage(status: number): string {
  if (status === 401) return ErrorMessages.authExpired;
  if (status === 403) return ErrorMessages.permissionDenied;
  if (status === 404) return ErrorMessages.invalidFileId;
  if (status === 416) return ErrorMessages.rangeFailed;
  if (status >= 500) return ErrorMessages.audioUnavailable;
  return ErrorMessages.audioUnavailable;
}
