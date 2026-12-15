export interface TranscriptWord {
  start: number;
  end: number;
  text: string;
}

export interface TranscriptSegment {
  /** Start time in seconds. */
  start: number;
  /** End time in seconds. */
  end: number;
  text: string;
  /** 'chapter' segments render as tappable chapter headings. */
  kind?: 'sentence' | 'chapter';
  /** Optional word-level timestamps (WhisperX forced alignment).
   *  When present the UI highlights the current word; otherwise the
   *  whole sentence is highlighted. */
  words?: TranscriptWord[];
}

/** Index of the word active at `timeSec` within a segment, or -1. */
export function activeWordIndex(segment: TranscriptSegment, timeSec: number): number {
  if (!segment.words || segment.words.length === 0) return -1;
  let lo = 0;
  let hi = segment.words.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segment.words[mid].start <= timeSec) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

export interface TranscriptChunkRef {
  start: number;
  end: number;
  /** URL (relative to site root) of a JSON file: { segments: TranscriptSegment[] } */
  url: string;
}

export interface TranscriptManifest {
  version: 1;
  language?: string;
  /** True only for the docs/ schema sample — never ship sample text as content. */
  sample?: boolean;
  chunks: TranscriptChunkRef[];
}

/**
 * Binary search: index of the segment active at `timeSec`
 * (last segment whose start <= timeSec), or -1 if before the first.
 */
export function activeSegmentIndex(segments: TranscriptSegment[], timeSec: number): number {
  let lo = 0;
  let hi = segments.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segments[mid].start <= timeSec) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** Which manifest chunk covers `timeSec` (or the nearest following chunk). */
export function chunkIndexAt(chunks: TranscriptChunkRef[], timeSec: number): number {
  for (let i = 0; i < chunks.length; i++) {
    if (timeSec < chunks[i].end) return i;
  }
  return chunks.length - 1;
}

/**
 * Progressive transcript loader: fetches the manifest once, then only the
 * chunk(s) around the current playback position. A 20-hour book's full
 * transcript is never downloaded or rendered at once.
 */
export class TranscriptLoader {
  private manifest: TranscriptManifest | null = null;
  private cache = new Map<number, TranscriptSegment[]>();
  private inflight = new Map<number, Promise<TranscriptSegment[]>>();

  constructor(private manifestUrl = '/transcript/manifest.json') {}

  async loadManifest(): Promise<TranscriptManifest> {
    if (this.manifest) return this.manifest;
    const res = await fetch(this.manifestUrl);
    if (!res.ok) {
      // Private routes return a friendly { error } JSON (e.g. /api/transcript
      // 404 until transcript.json is uploaded to R2, 401 until password set).
      const detail = await res
        .json()
        .then((d: { error?: string }) => d.error)
        .catch(() => undefined);
      throw new Error(
        detail ??
          (res.status === 404
            ? 'Transcript sync is not available yet — no transcript has been generated for this book.'
            : `Transcript manifest failed to load (HTTP ${res.status}).`),
      );
    }
    const data = (await res.json()) as TranscriptManifest & {
      segments?: TranscriptSegment[];
      range?: { start?: number; end?: number };
    };
    if (Array.isArray(data.segments)) {
      // Single-file transcript (Vercel+R2 private route): the whole synced
      // range arrives as one chunk. Beyond its end the UI must honestly say
      // sync is not ready — segmentsAround returns [] there (see below).
      const segments = [...data.segments].sort((a, b) => a.start - b.start);
      const start = data.range?.start ?? segments[0]?.start ?? 0;
      const end = data.range?.end ?? segments[segments.length - 1]?.end ?? 0;
      this.cache.set(0, segments);
      this.manifest = {
        version: 1,
        language: data.language,
        chunks: [{ start, end, url: this.manifestUrl }],
      };
      return this.manifest;
    }
    this.manifest = data;
    return this.manifest;
  }

  private async loadChunk(index: number): Promise<TranscriptSegment[]> {
    const cached = this.cache.get(index);
    if (cached) return cached;
    const pending = this.inflight.get(index);
    if (pending) return pending;
    const manifest = await this.loadManifest();
    const ref = manifest.chunks[index];
    if (!ref) return [];
    const promise = (async () => {
      const res = await fetch(ref.url);
      if (!res.ok) throw new Error(`Transcript chunk failed to load (HTTP ${res.status}).`);
      const data = (await res.json()) as { segments: TranscriptSegment[] };
      const segments = [...data.segments].sort((a, b) => a.start - b.start);
      this.cache.set(index, segments);
      // Keep memory bounded on very long books: retain at most 4 chunks.
      if (this.cache.size > 4) {
        const oldest = [...this.cache.keys()].find((k) => k !== index);
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      return segments;
    })();
    this.inflight.set(index, promise);
    try {
      return await promise;
    } finally {
      this.inflight.delete(index);
    }
  }

  /** Segments around `timeSec` (current chunk, plus next chunk prefetched). */
  async segmentsAround(timeSec: number): Promise<TranscriptSegment[]> {
    const manifest = await this.loadManifest();
    if (manifest.chunks.length === 0) return [];
    // Past the last synced chunk: honest empty (UI shows not-synced yet),
    // never pretend the last chunk covers the rest of the book.
    const last = manifest.chunks[manifest.chunks.length - 1];
    if (timeSec >= last.end) return [];
    const idx = chunkIndexAt(manifest.chunks, timeSec);
    const current = await this.loadChunk(idx);
    if (idx + 1 < manifest.chunks.length) {
      // Prefetch next chunk in the background; failure surfaces when reached.
      void this.loadChunk(idx + 1).catch(() => undefined);
    }
    return current;
  }
}
