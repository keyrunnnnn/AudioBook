export interface Chapter {
  title: string;
  /** Start position in seconds from the beginning of the audio. */
  startSec: number;
  /** End position in seconds; if omitted, next chapter start (or duration) is used. */
  endSec?: number;
}

export interface ChaptersFile {
  /** True when this is the shipped placeholder structure, not real chapter data. */
  placeholder?: boolean;
  chapters: Chapter[];
}

/** Index of the chapter containing `timeSec`, or -1 when there are no chapters. */
export function chapterIndexAt(chapters: Chapter[], timeSec: number): number {
  if (chapters.length === 0) return -1;
  let lo = 0;
  let hi = chapters.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (chapters[mid].startSec <= timeSec) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

export function chapterEndSec(
  chapters: Chapter[],
  index: number,
  durationSec: number,
): number {
  const ch = chapters[index];
  if (!ch) return durationSec;
  if (typeof ch.endSec === 'number') return ch.endSec;
  const next = chapters[index + 1];
  return next ? next.startSec : durationSec;
}

export async function loadChapters(url = '/chapters.json'): Promise<ChaptersFile> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Chapters unavailable (HTTP ${res.status})`);
  const data = (await res.json()) as ChaptersFile;
  const chapters = [...(data.chapters ?? [])].sort((a, b) => a.startSec - b.startSec);
  return { placeholder: data.placeholder, chapters };
}
