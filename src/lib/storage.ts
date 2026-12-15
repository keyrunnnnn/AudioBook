export interface PlayerSettings {
  speed: number;
  autoScroll: boolean;
  showText: boolean;
  source: 'drive' | 'local';
}

const SETTINGS_KEY = 'audiobook.settings.v1';
const positionKey = (sourceId: string) => `audiobook.position.v1.${sourceId}`;

export function loadSettings(): PlayerSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { speed: 1, autoScroll: true, showText: true, source: 'drive', ...JSON.parse(raw) };
  } catch {
    /* corrupted storage — fall through to defaults */
  }
  return { speed: 1, autoScroll: true, showText: true, source: 'drive' };
}

export function saveSettings(settings: PlayerSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* storage full/blocked — settings simply won't persist */
  }
}

export interface SavedProgress {
  seconds: number;
  chapterTitle?: string;
  speed?: number;
  savedAt?: number;
}

/** Small metadata only — never audio/transcript data in localStorage. */
export function loadProgress(sourceId: string): SavedProgress {
  try {
    const raw = localStorage.getItem(positionKey(sourceId));
    if (!raw) return { seconds: 0 };
    const parsed = JSON.parse(raw) as SavedProgress | number;
    if (typeof parsed === 'number') return { seconds: parsed };
    return { ...parsed, seconds: Number.isFinite(parsed.seconds) ? parsed.seconds : 0 };
  } catch {
    return { seconds: 0 };
  }
}

export function loadPosition(sourceId: string): number {
  return loadProgress(sourceId).seconds;
}

export function savePosition(
  sourceId: string,
  seconds: number,
  extra: Omit<SavedProgress, 'seconds' | 'savedAt'> = {},
): void {
  try {
    const progress: SavedProgress = {
      seconds: Math.floor(seconds),
      ...extra,
      savedAt: Date.now(),
    };
    localStorage.setItem(positionKey(sourceId), JSON.stringify(progress));
  } catch {
    /* ignore */
  }
}
