export type SleepMode =
  | { kind: 'off' }
  | { kind: 'minutes'; minutes: number; endsAtEpochMs: number }
  | { kind: 'chapterEnd'; chapterEndSec: number; chapterTitle: string };

export const SLEEP_MINUTE_OPTIONS = [15, 30, 45, 60] as const;

export function startMinuteTimer(minutes: number, nowMs: number = Date.now()): SleepMode {
  return { kind: 'minutes', minutes, endsAtEpochMs: nowMs + minutes * 60_000 };
}

/** True when the sleep timer should pause playback now. */
export function sleepTimerFired(
  mode: SleepMode,
  currentTimeSec: number,
  nowMs: number = Date.now(),
): boolean {
  switch (mode.kind) {
    case 'off':
      return false;
    case 'minutes':
      return nowMs >= mode.endsAtEpochMs;
    case 'chapterEnd':
      return currentTimeSec >= mode.chapterEndSec;
  }
}

/** Human countdown label, e.g. "12:34 left" or "until chapter end". */
export function sleepTimerLabel(
  mode: SleepMode,
  currentTimeSec: number,
  nowMs: number = Date.now(),
): string | null {
  switch (mode.kind) {
    case 'off':
      return null;
    case 'minutes': {
      const leftSec = Math.max(0, Math.ceil((mode.endsAtEpochMs - nowMs) / 1000));
      const m = Math.floor(leftSec / 60);
      const s = leftSec % 60;
      return `Sleep in ${m}:${String(s).padStart(2, '0')}`;
    }
    case 'chapterEnd': {
      const leftSec = Math.max(0, Math.ceil(mode.chapterEndSec - currentTimeSec));
      const m = Math.floor(leftSec / 60);
      const s = leftSec % 60;
      return `Sleep at chapter end (${m}:${String(s).padStart(2, '0')} left)`;
    }
  }
}
