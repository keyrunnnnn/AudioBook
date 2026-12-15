import { useEffect, useRef, useState } from 'react';
import {
  activeSegmentIndex,
  activeWordIndex,
  type TranscriptSegment,
} from '../lib/transcript';

interface Props {
  segments: TranscriptSegment[];
  currentTime: number;
  autoScroll: boolean;
  unavailableMessage: string | null;
  /** Extracted (unsynchronized) book text fallback, clearly labelled. */
  bookText: { title: string; paragraphs: string[] }[] | null;
  onSeek: (seconds: number) => void;
}

/** Segments rendered around the active one (never the whole book in DOM). */
const WINDOW = 12;

export default function SyncReading({
  segments,
  currentTime,
  autoScroll,
  unavailableMessage,
  bookText,
  onSeek,
}: Props) {
  const active = activeSegmentIndex(segments, currentTime);
  const safeActive = Math.max(0, active);
  const frozenActiveRef = useRef(safeActive);
  if (autoScroll) {
    frozenActiveRef.current = safeActive;
  } else {
    frozenActiveRef.current = Math.min(frozenActiveRef.current, Math.max(0, segments.length - 1));
  }
  const windowCenter = autoScroll ? safeActive : frozenActiveRef.current;
  const containerRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const [fontSize, setFontSize] = useState<'sm' | 'md' | 'lg'>('md');
  const [bookmarks, setBookmarks] = useState<number[]>(() => {
    try {
      const raw = localStorage.getItem('ab_bookmarks');
      return raw ? (JSON.parse(raw) as number[]) : [];
    } catch {
      return [];
    }
  });
  const toggleBookmark = (start: number) => {
    setBookmarks((prev) => {
      const next = prev.includes(start) ? prev.filter((t) => t !== start) : [...prev, start];
      try {
        localStorage.setItem('ab_bookmarks', JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };
  const sizeClass =
    fontSize === 'sm' ? 'text-[1.15rem]' : fontSize === 'lg' ? 'text-[1.65rem]' : 'text-[1.4rem]';

  useEffect(() => {
    const container = containerRef.current;
    const el = activeRef.current;
    if (!autoScroll || !container || !el) return;
    const targetTop = el.offsetTop - container.clientHeight / 2 + el.clientHeight / 2;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    container.scrollTo({ top: Math.max(0, targetTop), behavior: reduced ? 'auto' : 'smooth' });
  }, [active, autoScroll]);

  if (unavailableMessage) {
    // Honest fallback: extracted text in reading mode, sync clearly unavailable.
    return (
      <div className="sync-scroll h-full overflow-y-auto px-6 py-8">
        <div className="mx-auto max-w-xl">
          <p className="rounded-xl bg-amber-400/10 px-4 py-3 text-center text-sm text-amber-200">
            {unavailableMessage}
            {bookText ? ' Showing extracted book text below (not synchronized).' : ''}
          </p>
          {bookText?.map((chapter, ci) => (
            <section key={ci} className="mt-8">
              <h3 className="text-xl font-bold text-[#e8dcc0]">{chapter.title}</h3>
              {chapter.paragraphs.slice(0, 200).map((p, pi) => (
                <p key={pi} className="mt-3 leading-relaxed text-[#f3efe4]/75">
                  {p}
                </p>
              ))}
            </section>
          ))}
        </div>
      </div>
    );
  }
  if (segments.length === 0) {
    return (
      <div className="flex h-full items-center justify-center px-8 text-center text-sm text-white/50">
        {currentTime > 60
          ? 'Is hisse ka sync abhi taiyaar nahi hai — synced text abhi sirf pehle hisse ke liye hai.'
          : 'Loading text…'}
      </div>
    );
  }

  const from = Math.max(0, windowCenter - WINDOW);
  const to = Math.min(segments.length, windowCenter + WINDOW + 1);
  const visible = segments.slice(from, to);

  return (
    <div ref={containerRef} className="sync-scroll relative h-full overflow-y-auto px-6 py-[18dvh]">
      <div className="sticky top-0 z-10 flex justify-end pb-2">
        <button
          type="button"
          onClick={() => setFontSize((s) => (s === 'sm' ? 'md' : s === 'md' ? 'lg' : 'sm'))}
          className="glass-btn rounded-full px-3 py-1 font-mono text-xs text-white/80"
          title="Change reading font size"
        >
          Aa · {fontSize.toUpperCase()}
        </button>
      </div>
      <div className="mx-auto max-w-xl space-y-5">
        {visible.map((segment, i) => {
          const index = from + i;
          const isActive = index === safeActive;
          const distance = Math.abs(index - safeActive);
          const opacity = isActive ? 1 : Math.max(0.18, 0.65 - distance * 0.12);
          const activeWord = isActive ? activeWordIndex(segment, currentTime) : -1;

          if (segment.kind === 'chapter') {
            return (
              <button
                key={`${segment.start}-${index}`}
                ref={isActive ? activeRef : undefined}
                onClick={() => onSeek(segment.start)}
                style={{ opacity }}
                className="block w-full pt-4 text-center text-xs font-bold uppercase tracking-[0.22em] text-[#9b72f2] transition-opacity duration-500"
              >
                {segment.text}
              </button>
            );
          }
          return (
            <button
              key={`${segment.start}-${index}`}
              ref={isActive ? activeRef : undefined}
              onClick={() => onSeek(segment.start)}
              style={{ opacity }}
              className={`block w-full rounded-2xl px-4 py-3 text-center font-serif ${sizeClass} font-medium leading-snug transition-all duration-500 ${
                isActive
                  ? 'border border-[#9b72f2]/50 bg-white/[0.08] text-[#f1f0f7] shadow-[0_0_32px_rgba(155,114,242,0.25)] backdrop-blur-md'
                  : 'text-[#f1f0f7]'
              }`}
            >
              {segment.words && segment.words.length > 0
                ? segment.words.map((word, wi) => (
                    <span
                      key={wi}
                      onClick={(e) => {
                        if (typeof word.start === 'number') {
                          e.stopPropagation();
                          onSeek(word.start);
                        }
                      }}
                      className={
                        wi === activeWord
                          ? 'rounded bg-[#9b72f2]/35 text-white'
                          : wi < activeWord
                            ? 'text-[#f7f2e3]'
                            : undefined
                      }
                    >
                      {word.text}{' '}
                    </span>
                  ))
                : segment.text}
              {isActive && (
                <span
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleBookmark(segment.start);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.stopPropagation();
                      toggleBookmark(segment.start);
                    }
                  }}
                  className="ml-2 inline-block align-middle text-sm opacity-75 hover:opacity-100"
                  title={bookmarks.includes(segment.start) ? 'Remove bookmark' : 'Bookmark this line'}
                >
                  {bookmarks.includes(segment.start) ? '🔖' : '📑'}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
