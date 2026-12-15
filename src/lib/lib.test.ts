import { describe, expect, it } from 'vitest';
import { formatTime } from './format';
import { sleepTimerFired, startMinuteTimer } from './sleepTimer';
import { activeSegmentIndex, activeWordIndex, chunkIndexAt } from './transcript';
import { chapterEndSec, chapterIndexAt } from './chapters';

describe('formatTime', () => {
  it('formats under an hour', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(65)).toBe('1:05');
    expect(formatTime(599)).toBe('9:59');
  });
  it('formats a 20-hour audiobook position', () => {
    expect(formatTime(20 * 3600)).toBe('20:00:00');
    expect(formatTime(12 * 3600 + 34 * 60 + 56)).toBe('12:34:56');
  });
  it('handles invalid input', () => {
    expect(formatTime(Number.NaN)).toBe('0:00');
    expect(formatTime(-5)).toBe('0:00');
  });
});

describe('sleep timer', () => {
  it('minute timer fires only after the deadline', () => {
    const mode = startMinuteTimer(15, 1_000_000);
    expect(sleepTimerFired(mode, 0, 1_000_000 + 14 * 60_000)).toBe(false);
    expect(sleepTimerFired(mode, 0, 1_000_000 + 15 * 60_000)).toBe(true);
  });
  it('chapter-end timer fires at chapter end', () => {
    const mode = { kind: 'chapterEnd', chapterEndSec: 3600, chapterTitle: 'Ch 1' } as const;
    expect(sleepTimerFired(mode, 3599)).toBe(false);
    expect(sleepTimerFired(mode, 3600)).toBe(true);
  });
  it('off never fires', () => {
    expect(sleepTimerFired({ kind: 'off' }, 999999)).toBe(false);
  });
});

describe('transcript binary search', () => {
  const segments = [
    { start: 0, end: 5, text: 'a' },
    { start: 5, end: 10, text: 'b' },
    { start: 10, end: 15, text: 'c' },
  ];
  it('finds active segment', () => {
    expect(activeSegmentIndex(segments, 0)).toBe(0);
    expect(activeSegmentIndex(segments, 7)).toBe(1);
    expect(activeSegmentIndex(segments, 15)).toBe(2);
    expect(activeSegmentIndex(segments, 999)).toBe(2);
  });
  it('returns -1 before first segment', () => {
    expect(activeSegmentIndex([{ start: 10, end: 12, text: 'x' }], 3)).toBe(-1);
    expect(activeSegmentIndex([], 3)).toBe(-1);
  });
  it('finds active word within a segment', () => {
    const seg = { start: 10, end: 14, text: 'one two three',
      words: [ { start: 10, end: 11, text: 'one' }, { start: 11, end: 12, text: 'two' }, { start: 12, end: 14, text: 'three' } ] };
    expect(activeWordIndex(seg, 9)).toBe(-1);
    expect(activeWordIndex(seg, 10.5)).toBe(0);
    expect(activeWordIndex(seg, 11)).toBe(1);
    expect(activeWordIndex(seg, 99)).toBe(2);
    expect(activeWordIndex({ start: 0, end: 1, text: 'x' }, 0.5)).toBe(-1);
  });
  it('finds covering chunk', () => {
    const chunks = [
      { start: 0, end: 600, url: '/a.json' },
      { start: 600, end: 1200, url: '/b.json' },
    ];
    expect(chunkIndexAt(chunks, 0)).toBe(0);
    expect(chunkIndexAt(chunks, 600)).toBe(1);
    expect(chunkIndexAt(chunks, 99999)).toBe(1);
  });
});

describe('chapters', () => {
  const chapters = [
    { title: 'One', startSec: 0 },
    { title: 'Two', startSec: 3600 },
    { title: 'Three', startSec: 7200, endSec: 9000 },
  ];
  it('finds current chapter', () => {
    expect(chapterIndexAt(chapters, 0)).toBe(0);
    expect(chapterIndexAt(chapters, 3599)).toBe(0);
    expect(chapterIndexAt(chapters, 3600)).toBe(1);
    expect(chapterIndexAt(chapters, 80000)).toBe(2);
    expect(chapterIndexAt([], 10)).toBe(-1);
  });
  it('computes chapter end', () => {
    expect(chapterEndSec(chapters, 0, 10000)).toBe(3600);
    expect(chapterEndSec(chapters, 2, 10000)).toBe(9000);
    expect(chapterEndSec([{ title: 'Only', startSec: 0 }], 0, 72000)).toBe(72000);
  });
});
