import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import SyncReading from './components/SyncReading';
import { config, directFileMode, driveConfigured, gisConfigured, noSignInMode, r2Mode } from './lib/config';
import { exchangeIdToken, renderGoogleSignInButton, signInWithGoogle } from './lib/auth';
import { ErrorMessages, mediaErrorMessage } from './lib/errors';
import { clamp, formatTime } from './lib/format';
import {
  chapterEndSec,
  chapterIndexAt,
  loadChapters,
  type Chapter,
} from './lib/chapters';
import {
  SLEEP_MINUTE_OPTIONS,
  sleepTimerFired,
  sleepTimerLabel,
  startMinuteTimer,
  type SleepMode,
} from './lib/sleepTimer';
import { TranscriptLoader, type TranscriptSegment } from './lib/transcript';
import {
  loadPosition,
  loadProgress,
  loadSettings,
  savePosition,
  saveSettings,
  type PlayerSettings,
} from './lib/storage';

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
type View = 'player' | 'reading' | 'settings';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
}

export default function App() {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [view, setView] = useState<View>('player');
  const [settings, setSettings] = useState<PlayerSettings>(loadSettings);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [scrubbing, setScrubbing] = useState<number | null>(null);
  const [sleep, setSleep] = useState<SleepMode>({ kind: 'off' });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [chaptersPlaceholder, setChaptersPlaceholder] = useState(false);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);
  const [localFileName, setLocalFileName] = useState<string | null>(null);
  const [signedInEmail, setSignedInEmail] = useState<string | null>(null);
  const gisButtonRef = useRef<HTMLDivElement>(null);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [showChapters, setShowChapters] = useState(false);
  const [volume, setVolume] = useState(1);
  const [appPassword, setAppPassword] = useState('');
  const [bookText, setBookText] = useState<{ title: string; paragraphs: string[] }[] | null>(null);
  const [driveAudioFileId, setDriveAudioFileId] = useState(
    () => localStorage.getItem('audiobook.driveAudioFileId') ?? '',
  );
  const [driveTextFileId, setDriveTextFileId] = useState(
    () => localStorage.getItem('audiobook.driveTextFileId') ?? '',
  );
  const [continueAt, setContinueAt] = useState<number | null>(() => {
    const saved = loadProgress('drive');
    return saved.seconds > 5 ? saved.seconds : null;
  });

  const sourceId = settings.source === 'local' ? `local:${localFileName ?? 'none'}` : 'drive';
  const sourceIdRef = useRef(sourceId);
  sourceIdRef.current = sourceId;
  const transcriptLoader = useMemo(() => new TranscriptLoader(config.transcriptUrl), []);
  const lastSavedRef = useRef(0);
  const restoredForRef = useRef<string | null>(null);
  const streamRetriedRef = useRef(false);

  const chapterIdx = chapterIndexAt(chapters, currentTime);
  const chapter = chapterIdx >= 0 ? chapters[chapterIdx] : undefined;

  const updateSettings = useCallback((patch: Partial<PlayerSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveSettings(next);
      return next;
    });
  }, []);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 4000);
  }, []);

  // ---- Chapters + transcript manifest (independent of audio loading) ----
  const refreshChapters = useCallback(() => {
    // R2 route: real chapters live in the private bucket (chapters.json),
    // served by /api/chapters after the password check. Other routes use
    // the shipped public/chapters.json.
    loadChapters(r2Mode ? '/api/chapters' : '/chapters.json')
      .then((data) => {
        setChapters(data.chapters);
        setChaptersPlaceholder(Boolean(data.placeholder));
      })
      .catch(() => {
        if (r2Mode) {
          // Locked (401) or not uploaded yet: fall back to placeholder so
          // the player still works; refreshChapters runs again on unlock.
          loadChapters('/chapters.json')
            .then((data) => {
              setChapters(data.chapters);
              setChaptersPlaceholder(Boolean(data.placeholder));
            })
            .catch(() => setChapters([]));
        } else {
          setChapters([]);
        }
      });
  }, []);
  useEffect(() => { refreshChapters(); }, [refreshChapters]);

  // Extracted (unsynchronized) book text fallback, if the pipeline produced it.
  useEffect(() => {
    fetch('/book-text.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.chapters) setBookText(data.chapters);
      })
      .catch(() => undefined);
  }, []);

  // Load transcript chunk around the current position (progressive).
  const chunkAnchor = Math.floor(currentTime / 300); // re-check every 5 min of playback
  useEffect(() => {
    let cancelled = false;
    transcriptLoader
      .segmentsAround(currentTime)
      .then((segs) => {
        if (!cancelled) {
          setSegments(segs);
          setTranscriptError(null);
        }
      })
      .catch((err: Error) => {
        if (!cancelled) setTranscriptError(err.message || ErrorMessages.transcriptUnavailable);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chunkAnchor, transcriptLoader]);

  // ---- Online/offline + install prompt ----
  useEffect(() => {
    const onOnline = () => {
      setOnline(true);
      showNotice('Back online.');
    };
    const onOffline = () => {
      setOnline(false);
      setError(ErrorMessages.networkOffline);
    };
    const onInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('beforeinstallprompt', onInstall);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('beforeinstallprompt', onInstall);
    };
  }, [showNotice]);

  // ---- Playback core ----
  const seekTo = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const target = clamp(seconds, 0, Number.isFinite(audio.duration) ? audio.duration : seconds);
    audio.currentTime = target;
    setCurrentTime(target);
  }, []);

  const togglePlay = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!audio.src) {
      if (noSignInMode) {
        // LAN file or Vercel+R2 (/api/stream): no Google sign-in needed.
        audio.src = config.streamUrl;
      } else {
        setError(
          settings.source === 'drive' && !signedInEmail
            ? 'Sign in with Google in Settings first, then press play.'
            : ErrorMessages.audioUnavailable,
        );
        return;
      }
    }
    if (audio.paused) {
      try {
        await audio.play();
        setError(null);
      } catch {
        setError(ErrorMessages.audioUnavailable);
      }
    } else {
      audio.pause();
    }
  }, [settings.source, signedInEmail]);

  // Speed applies immediately and persists.
  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = settings.speed;
  }, [settings.speed]);

  // 500ms tick: sleep timer check + position save (debounced, low re-render cost).
  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      const audio = audioRef.current;
      if (!audio) return;
      setCurrentTime(audio.currentTime);
      if (sleepTimerFired(sleep, audio.currentTime)) {
        audio.pause();
        setSleep({ kind: 'off' });
        showNotice('Sleep timer finished — playback paused.');
      }
      if (audio.currentTime - lastSavedRef.current >= 5) {
        lastSavedRef.current = audio.currentTime;
        savePosition(sourceIdRef.current, audio.currentTime, {
          chapterTitle: chapter?.title,
          speed: settings.speed,
        });
      }
    }, 500);
    return () => window.clearInterval(id);
  }, [playing, sleep, showNotice, chapter, settings.speed]);

  // Save position when tab is hidden/closed (resume after reload).
  useEffect(() => {
    const save = () => {
      const audio = audioRef.current;
      if (audio && audio.currentTime > 0) savePosition(sourceIdRef.current, audio.currentTime);
    };
    document.addEventListener('visibilitychange', save);
    window.addEventListener('pagehide', save);
    return () => {
      document.removeEventListener('visibilitychange', save);
      window.removeEventListener('pagehide', save);
    };
  }, []);

  // Media Session: lock-screen / notification controls + background playback.
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: chapter?.title ? `${chapter.title}` : config.title,
      artist: config.author || config.title,
      album: config.title,
      artwork: [{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
    });
    navigator.mediaSession.setActionHandler('play', () => void togglePlay());
    navigator.mediaSession.setActionHandler('pause', () => audioRef.current?.pause());
    navigator.mediaSession.setActionHandler('seekbackward', (d) =>
      seekTo((audioRef.current?.currentTime ?? 0) - (d.seekOffset ?? 10)),
    );
    navigator.mediaSession.setActionHandler('seekforward', (d) =>
      seekTo((audioRef.current?.currentTime ?? 0) + (d.seekOffset ?? 10)),
    );
    navigator.mediaSession.setActionHandler('seekto', (d) => {
      if (d.seekTime !== undefined) seekTo(d.seekTime);
    });
    navigator.mediaSession.setActionHandler('previoustrack', () => {
      if (chapterIdx > 0) seekTo(chapters[chapterIdx - 1].startSec);
    });
    navigator.mediaSession.setActionHandler('nexttrack', () => {
      if (chapterIdx >= 0 && chapterIdx < chapters.length - 1)
        seekTo(chapters[chapterIdx + 1].startSec);
    });
  }, [chapter, chapterIdx, chapters, seekTo, togglePlay]);

  useEffect(() => {
    if ('mediaSession' in navigator) {
      navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
    }
  }, [playing]);

  const handleLoadedMetadata = () => {
    const audio = audioRef.current;
    if (!audio) return;
    setDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
    audio.playbackRate = settings.speed;
    // Resume after reload — once per source.
    if (restoredForRef.current !== sourceId) {
      restoredForRef.current = sourceId;
      const saved = loadPosition(sourceId);
      if (saved > 5 && saved < audio.duration - 10) {
        audio.currentTime = saved;
        setCurrentTime(saved);
        showNotice(`Resumed at ${formatTime(saved)}`);
      }
    }
  };

  const handleLocalFile = (file: File | undefined) => {
    const audio = audioRef.current;
    if (!file || !audio) return;
    if (!file.type.startsWith('audio/') && !/\.(mp3|m4a|aac|ogg|opus|wav)$/i.test(file.name)) {
      setError(ErrorMessages.unsupportedFormat);
      return;
    }
    if (audio.src.startsWith('blob:')) URL.revokeObjectURL(audio.src);
    audio.src = URL.createObjectURL(file);
    setLocalFileName(file.name);
    restoredForRef.current = null;
    updateSettings({ source: 'local' });
    setError(null);
    showNotice(`Local file loaded: ${file.name}`);
  };

  const connectDriveAudio = (email: string) => {
    const audio = audioRef.current;
    if (!audio) return;
    setSignedInEmail(email);
    const selected = driveAudioFileId.trim();
    audio.src = selected
      ? `${config.streamUrl}?fileId=${encodeURIComponent(selected)}`
      : config.streamUrl;
    restoredForRef.current = null;
    updateSettings({ source: 'drive' });
    setError(null);
    showNotice(`Connected to Google Drive as ${email}`);
  };

  // Firebase route (popup sign-in).
  const useDriveSource = async () => {
    try {
      connectDriveAudio(await signInWithGoogle());
    } catch (err) {
      setError(err instanceof Error ? err.message : ErrorMessages.authFailed);
    }
  };

  // Cloudflare route: Google Identity Services credential -> session cookie.
  const handleGisCredential = async (credential: string) => {
    try {
      connectDriveAudio(await exchangeIdToken(credential));
    } catch (err) {
      setError(err instanceof Error ? err.message : ErrorMessages.authFailed);
    }
  };

  // Render the official GIS button whenever Settings is opened (Cloudflare route).
  useEffect(() => {
    if (view !== 'settings' || !gisConfigured || signedInEmail || !gisButtonRef.current) return;
    renderGoogleSignInButton(gisButtonRef.current, (credential) => {
      void handleGisCredential(credential);
    }).catch((err: unknown) => {
      setError(err instanceof Error ? err.message : ErrorMessages.authFailed);
    });
    // handleGisCredential is stable enough for this personal app; re-render on
    // view/sign-in changes only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, signedInEmail]);

  // LAN/direct-file mode: load the static file immediately, no auth gating.
  useEffect(() => {
    const audio = audioRef.current;
    if (noSignInMode && audio && !audio.src) {
      audio.src = config.streamUrl;
      updateSettings({ source: 'drive' });
    }
    // Run once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submitAppPassword = async () => {
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: appPassword }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Password galat hai.');
      setAppPassword('');
      setError(null);
      showNotice('Unlock ho gaya — ab Play dabao.');
      refreshChapters();
      const audio = audioRef.current;
      if (audio) { audio.src = config.streamUrl; audio.load(); }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password check fail ho gaya.');
    }
  };

  const setSleepMinutes = (minutes: number) => {
    setSleep(startMinuteTimer(minutes));
    showNotice(`Sleep timer: ${minutes} minutes`);
  };

  const setSleepChapterEnd = () => {
    if (chapterIdx < 0 || !chapter) {
      setError('Chapter data is not available yet, so end-of-chapter sleep cannot be set.');
      return;
    }
    setSleep({
      kind: 'chapterEnd',
      chapterEndSec: chapterEndSec(chapters, chapterIdx, duration),
      chapterTitle: chapter.title,
    });
    showNotice(`Sleep timer: end of “${chapter.title}”`);
  };

  const displayTime = scrubbing ?? currentTime;
  const progress = duration > 0 ? (displayTime / duration) * 100 : 0;
  const sleepLabel = sleepTimerLabel(sleep, currentTime);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.code === 'Space') {
        e.preventDefault();
        void togglePlay();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        seekTo((audioRef.current?.currentTime ?? 0) - 10);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        seekTo((audioRef.current?.currentTime ?? 0) + 10);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlay, seekTo]);

  return (
    <div className="mx-auto flex h-dvh w-full max-w-md flex-col overflow-hidden bg-ink text-white">
      <audio
        ref={audioRef}
        preload="metadata"
        onPlay={() => { setPlaying(true); streamRetriedRef.current = false; }}
        onPause={() => {
          setPlaying(false);
          const audio = audioRef.current;
          if (audio) savePosition(sourceIdRef.current, audio.currentTime);
        }}
        onLoadedMetadata={handleLoadedMetadata}
        onDurationChange={handleLoadedMetadata}
        onWaiting={() => setBuffering(true)}
        onPlaying={() => setBuffering(false)}
        onCanPlay={() => setBuffering(false)}
        onStalled={() => setBuffering(true)}
        onError={() => {
          setBuffering(false);
          const audio = audioRef.current;
          // R2 redirect mode: the presigned URL expires after ~12h, after
          // which seeks/loads fail. Reload /api/stream once (fresh signed
          // URL) and resume at the saved position before giving up.
          if (r2Mode && audio && !streamRetriedRef.current) {
            streamRetriedRef.current = true;
            const pos = audio.currentTime || loadPosition(sourceIdRef.current);
            audio.src = `${config.streamUrl}?r=${Date.now()}`;
            audio.load();
            const restore = () => {
              if (pos > 5 && pos < audio.duration - 10) audio.currentTime = pos;
              void audio.play().catch(() => undefined);
              audio.removeEventListener('loadedmetadata', restore);
            };
            audio.addEventListener('loadedmetadata', restore);
            showNotice('Stream refresh kiya — wahi se resume ho raha hai…');
            return;
          }
          setError(mediaErrorMessage(audio?.error ?? null));
        }}
        onEnded={() => {
          setPlaying(false);
          showNotice('Finished. Well listened!');
        }}
      />

      {/* Header */}
      <header className="flex items-center justify-between gap-3 px-5 pb-2 pt-4">
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-serif text-base font-semibold leading-tight">{config.title}</h1>
          {config.author && <p className="truncate text-xs text-white/50">{config.author}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2 text-xs">
          {!online && <span className="whitespace-nowrap rounded-full bg-red-500/20 px-2.5 py-1 text-red-300">Offline</span>}
          {sleepLabel && (
            <button
              onClick={() => setSleep({ kind: 'off' })}
              className="whitespace-nowrap rounded-full bg-accent/20 px-2.5 py-1 text-accent"
              title="Tap to cancel sleep timer"
            >
              🌙 {sleepLabel} ✕
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="mx-5 mb-2 flex items-start justify-between gap-3 rounded-xl bg-red-500/15 px-4 py-2.5 text-sm text-red-200">
          <span>{error}</span>
          <button className="shrink-0 font-bold" onClick={() => setError(null)} aria-label="Dismiss">
            ✕
          </button>
        </div>
      )}
      {notice && (
        <div className="mx-5 mb-2 rounded-xl bg-white/10 px-4 py-2 text-sm text-white/85">{notice}</div>
      )}

      {/* Main areas */}
      <main className="flex-1 overflow-hidden">
        {view === 'player' && (
          <section className="flex h-full flex-col justify-between overflow-y-auto px-5 pb-3 pt-1">
            {continueAt !== null && !playing && (
              <button
                onClick={() => {
                  setContinueAt(null);
                  if (audioRef.current?.src) {
                    seekTo(continueAt);
                    void togglePlay();
                  } else {
                    showNotice(
                      `Position saved at ${formatTime(continueAt)} — connect Drive or pick the local file, playback resumes there.`,
                    );
                  }
                }}
                className="mt-3 w-full rounded-2xl bg-accent px-4 py-3 text-left text-sm font-bold text-white shadow-[0_0_24px_rgba(155,114,242,0.3)]"
              >
                ▶ Continue Listening · {formatTime(continueAt)}
                <span className="block text-xs font-semibold opacity-70">
                  {loadProgress('drive').chapterTitle ?? config.title}
                </span>
              </button>
            )}
            {installPrompt && (
              <button
                onClick={() => void installPrompt.prompt()}
                className="mt-3 w-full rounded-2xl bg-white/10 px-4 py-3 text-sm font-semibold text-accent"
              >
                Install this app on your home screen
              </button>
            )}
            <div className="mx-auto mt-2 flex aspect-square w-full max-w-[165px] shrink-0 items-center justify-center rounded-3xl bg-gradient-to-br from-[#231d3d] via-[#151526] to-[#0c0c16] ring-1 ring-[#9b72f2]/45 shadow-[0_0_32px_rgba(155,114,242,0.18)]">
              <span className="font-serif px-4 text-center text-xl font-semibold leading-tight text-[#f3efe4] drop-shadow">
                {config.title}
              </span>
            </div>
            <div className="mt-2 text-center">
              <p className="font-serif truncate text-base font-medium text-[#f3efe4]">
                {chapter && !chaptersPlaceholder ? chapter.title : config.title}
              </p>
              {buffering && <p className="mt-0.5 text-xs text-accent">{ErrorMessages.buffering}</p>}
            </div>

            <div className="mt-2">
              <input
                type="range"
                min={0}
                max={duration || 0}
                step={1}
                value={displayTime}
                disabled={duration === 0}
                onChange={(e) => setScrubbing(Number(e.target.value))}
                onPointerUp={() => {
                  if (scrubbing !== null) seekTo(scrubbing);
                  setScrubbing(null);
                }}
                onTouchEnd={() => {
                  if (scrubbing !== null) seekTo(scrubbing);
                  setScrubbing(null);
                }}
                onPointerCancel={() => {
                  if (scrubbing !== null) seekTo(scrubbing);
                  setScrubbing(null);
                }}
                onMouseUp={() => {
                  if (scrubbing !== null) seekTo(scrubbing);
                  setScrubbing(null);
                }}
                onKeyUp={() => {
                  if (scrubbing !== null) seekTo(scrubbing);
                  setScrubbing(null);
                }}
                className="w-full"
                aria-label="Seek"
                style={{
                  background: `linear-gradient(to right, #9b72f2 ${progress}%, #232336 ${progress}%)`,
                }}
              />
              <div className="mt-1 flex justify-between text-xs tabular-nums text-white/60">
                <span>{formatTime(displayTime)}</span>
                <span>
                  -{formatTime(Math.max(0, duration - displayTime))} · {formatTime(duration)}
                </span>
              </div>
            </div>

            <div className="mt-4 flex items-center justify-center gap-3">
              {!chaptersPlaceholder && chapters.length > 1 && (
                <button
                  className="glass-btn min-h-11 rounded-full px-3 py-2 text-xs font-semibold disabled:opacity-35"
                  disabled={chapterIdx <= 0}
                  onClick={() => seekTo(chapters[chapterIdx - 1].startSec)}
                  aria-label="Previous chapter"
                >
                  ⏮ Ch
                </button>
              )}
              <button
                className="glass-btn min-h-11 rounded-full px-4 py-2 text-xs font-semibold"
                onClick={() => seekTo(currentTime - 10)}
              >
                −10s
              </button>
              <button
                onClick={() => void togglePlay()}
                className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-accent text-2xl text-white shadow-[0_0_28px_rgba(155,114,242,0.4)] transition active:scale-95"
                aria-label={playing ? 'Pause' : 'Play'}
              >
                {playing ? '⏸' : '▶'}
              </button>
              <button
                className="glass-btn min-h-11 rounded-full px-4 py-2 text-xs font-semibold"
                onClick={() => seekTo(currentTime + 10)}
              >
                +10s
              </button>
              {!chaptersPlaceholder && chapters.length > 1 && (
                <button
                  className="glass-btn min-h-11 rounded-full px-3 py-2 text-xs font-semibold disabled:opacity-35"
                  disabled={chapterIdx < 0 || chapterIdx >= chapters.length - 1}
                  onClick={() => seekTo(chapters[chapterIdx + 1].startSec)}
                  aria-label="Next chapter"
                >
                  Ch ⏭
                </button>
              )}
            </div>
            <div className="mt-3 flex items-center justify-center gap-2">
              <button
                className="glass-btn min-h-11 rounded-full px-3 py-1.5 text-xs font-medium text-white/80"
                onClick={() => seekTo(currentTime - 30)}
              >
                −30s
              </button>
              <button
                className="glass-btn min-h-11 rounded-full px-3 py-1.5 text-xs font-medium text-white/80"
                onClick={() => seekTo(currentTime - 5)}
              >
                −5s
              </button>
              <button
                className="glass-btn min-h-11 rounded-full px-3 py-1.5 text-xs font-medium text-white/80"
                onClick={() => seekTo(currentTime + 5)}
              >
                +5s
              </button>
              <button
                className="glass-btn min-h-11 rounded-full px-3 py-1.5 text-xs font-medium text-white/80"
                onClick={() => seekTo(currentTime + 30)}
              >
                +30s
              </button>
              <button
                onClick={() => {
                  const next = SPEEDS[(SPEEDS.indexOf(settings.speed) + 1) % SPEEDS.length];
                  updateSettings({ speed: next });
                }}
                className="glass-btn min-h-11 rounded-full px-3 py-1.5 font-mono text-xs font-semibold text-accent"
                title="Tap to change playback speed"
              >
                {settings.speed}×
              </button>
              {!chaptersPlaceholder && chapters.length > 1 && (
                <button
                  className="glass-btn min-h-10 rounded-full px-3 py-1.5 text-xs font-semibold text-accent"
                  onClick={() => setShowChapters((v) => !v)}
                >
                  ☰
                </button>
              )}
            </div>

            {showChapters && (
              <div className="mt-4 max-h-56 overflow-y-auto rounded-2xl bg-panel p-2">
                {chapters.length === 0 && (
                  <p className="px-3 py-2 text-sm text-white/50">
                    No chapter timestamps yet. Add them in public/chapters.json after running the
                    alignment pipeline (see README).
                  </p>
                )}
                {chapters.map((ch, i) => (
                  <button
                    key={`${ch.startSec}-${i}`}
                    onClick={() => {
                      seekTo(ch.startSec);
                      setShowChapters(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-sm ${
                      i === chapterIdx ? 'bg-accent/20 text-accent' : 'text-white/80 hover:bg-white/5'
                    }`}
                  >
                    <span>{ch.title}</span>
                    <span className="tabular-nums text-xs text-white/40">
                      {formatTime(ch.startSec)}
                    </span>
                  </button>
                ))}
                {chaptersPlaceholder && (
                  <p className="px-3 py-2 text-xs text-white/40">
                    Placeholder chapter data — real headings/times come from the EPUB/PDF +
                    alignment pipeline.
                  </p>
                )}
              </div>
            )}

            <div className="mt-3 flex items-center gap-3 px-2">
              <span className="text-xs text-white/50">🔊</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={volume}
                aria-label="Volume"
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setVolume(v);
                  if (audioRef.current) audioRef.current.volume = v;
                }}
                className="w-full"
              />
            </div>
          </section>
        )}

        {view === 'reading' && (
          <div className="flex h-full flex-col overflow-hidden">
            {/* Compact glassy mini-bar at top; 75-80% screen stays for live narration */}
            <div className="mx-4 mt-1 mb-1 flex items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.06] px-3 py-2 backdrop-blur-md">
              <div className="flex items-center gap-1.5">
                <button
                  className="glass-btn min-h-10 rounded-full px-3 py-1.5 text-xs font-medium text-white/85"
                  onClick={() => seekTo(currentTime - 30)}
                >
                  −30s
                </button>
                <button
                  className="glass-btn min-h-10 rounded-full px-3 py-1.5 text-xs font-medium text-white/85"
                  onClick={() => seekTo(currentTime - 10)}
                >
                  −10s
                </button>
              </div>
              <button
                onClick={() => void togglePlay()}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-base text-white shadow-md transition active:scale-95"
                aria-label={playing ? 'Pause' : 'Play'}
              >
                {playing ? '⏸' : '▶'}
              </button>
              <div className="flex items-center gap-1.5">
                <button
                  className="glass-btn min-h-10 rounded-full px-3 py-1.5 text-xs font-medium text-white/85"
                  onClick={() => seekTo(currentTime + 10)}
                >
                  +10s
                </button>
                <button
                  className="glass-btn min-h-10 rounded-full px-3 py-1.5 text-xs font-medium text-white/85"
                  onClick={() => seekTo(currentTime + 30)}
                >
                  +30s
                </button>
              </div>
            </div>
            <div className="min-h-0 flex-1">
              {settings.showText ? (
                <SyncReading
                  segments={segments}
                  currentTime={currentTime}
                  autoScroll={settings.autoScroll}
                  unavailableMessage={transcriptError}
                  bookText={bookText}
                  onSeek={seekTo}
                />
              ) : (
                <div className="flex h-full items-center justify-center px-8 text-center text-sm text-white/50">
                  Text is hidden. Turn it on in Settings.
                </div>
              )}
            </div>
          </div>
        )}

        {view === 'settings' && (
          <section className="no-scrollbar h-full space-y-6 overflow-y-auto px-6 pb-8 pt-2">
            <div>
              <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-white/50">Source</h2>
              <div className="space-y-2">
                {r2Mode ? (
                  <div className="w-full rounded-xl bg-white/10 px-4 py-3 text-left text-sm font-semibold">
                    ✓ Private stream (Cloudflare R2)
                    <span className="block text-xs font-normal text-white/50">
                      Audio private bucket se stream hoti hai — download nahi hoti.
                    </span>
                    <span className="mt-3 flex gap-2">
                      <input
                        type="password"
                        value={appPassword}
                        onChange={(e) => setAppPassword(e.target.value)}
                        placeholder="App password (agar set hai)"
                        className="min-w-0 flex-1 rounded-xl bg-black/30 px-3 py-2.5 text-sm text-white placeholder:text-white/30"
                      />
                      <button
                        onClick={() => void submitAppPassword()}
                        className="rounded-xl bg-accent px-4 py-2.5 text-sm font-bold text-white"
                      >
                        Unlock
                      </button>
                    </span>
                  </div>
                ) : directFileMode ? (
                  <div className="w-full rounded-xl bg-white/10 px-4 py-3 text-left text-sm font-semibold">
                    ✓ LAN file ({config.streamUrl})
                    <span className="block text-xs font-normal text-white/50">
                      Streaming from your PC on this WiFi — no sign-in needed.
                    </span>
                  </div>
                ) : gisConfigured && !signedInEmail ? (
                  <div className="w-full rounded-xl bg-white/10 px-4 py-3">
                    <p className="mb-2 text-sm font-semibold">
                      Connect Google Drive (private streaming)
                    </p>
                    <div ref={gisButtonRef} />
                  </div>
                ) : (
                  <button
                    onClick={() => void useDriveSource()}
                    className="w-full rounded-xl bg-white/10 px-4 py-3 text-left text-sm font-semibold"
                  >
                    {signedInEmail
                      ? `✓ Google Drive (${signedInEmail})`
                      : 'Connect Google Drive (private streaming)'}
                    {!driveConfigured && (
                      <span className="block text-xs font-normal text-white/50">
                        Not configured yet — finish README setup first.
                      </span>
                    )}
                  </button>
                )}
                <label className="block w-full cursor-pointer rounded-xl bg-white/10 px-4 py-3 text-sm font-semibold">
                  {localFileName ? `✓ Local file: ${localFileName}` : 'Play a local audio file (testing)'}
                  <input
                    type="file"
                    accept="audio/*,.mp3,.m4a,.aac,.ogg,.opus"
                    className="hidden"
                    onChange={(e) => handleLocalFile(e.target.files?.[0])}
                  />
                </label>
                <label className="block text-xs text-white/50">
                  Drive audio file ID (optional — overrides server default)
                  <input
                    value={driveAudioFileId}
                    onChange={(e) => {
                      setDriveAudioFileId(e.target.value);
                      localStorage.setItem('audiobook.driveAudioFileId', e.target.value);
                    }}
                    placeholder="Paste file ID from Drive file details"
                    className="mt-1 w-full rounded-xl bg-white/10 px-3 py-2.5 text-sm text-white placeholder:text-white/30"
                  />
                </label>
                <label className="block text-xs text-white/50">
                  Drive text file ID — EPUB/PDF (used by the offline pipeline)
                  <input
                    value={driveTextFileId}
                    onChange={(e) => {
                      setDriveTextFileId(e.target.value);
                      localStorage.setItem('audiobook.driveTextFileId', e.target.value);
                    }}
                    placeholder="Paste file ID from Drive file details"
                    className="mt-1 w-full rounded-xl bg-white/10 px-3 py-2.5 text-sm text-white placeholder:text-white/30"
                  />
                </label>
                <p className="text-xs leading-relaxed text-white/40">
                  Book text source (EPUB/PDF) is processed offline by the pipeline in
                  <code> scripts/</code> into synchronized transcript chunks — see README.
                </p>
              </div>
            </div>

            <div>
              <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-white/50">
                Sleep timer
              </h2>
              <div className="flex flex-wrap gap-2">
                {SLEEP_MINUTE_OPTIONS.map((m) => (
                  <button
                    key={m}
                    onClick={() => setSleepMinutes(m)}
                    className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
                      sleep.kind === 'minutes' && sleep.minutes === m
                        ? 'bg-accent text-white'
                        : 'bg-white/10 text-white/70'
                    }`}
                  >
                    {m} min
                  </button>
                ))}
                <button
                  onClick={setSleepChapterEnd}
                  className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
                    sleep.kind === 'chapterEnd' ? 'bg-accent text-white' : 'bg-white/10 text-white/70'
                  }`}
                >
                  End of chapter
                </button>
                {sleep.kind !== 'off' && (
                  <button
                    onClick={() => setSleep({ kind: 'off' })}
                    className="rounded-full bg-red-500/20 px-3 py-1.5 text-xs font-semibold text-red-200"
                  >
                    Cancel timer
                  </button>
                )}
              </div>
              {sleepLabel && <p className="mt-2 text-xs text-accent">🌙 {sleepLabel}</p>}
            </div>

            <div>
              <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-white/50">
                Playback speed
              </h2>
              <div className="flex flex-wrap gap-2">
                {SPEEDS.map((s) => (
                  <button
                    key={s}
                    onClick={() => updateSettings({ speed: s })}
                    className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
                      settings.speed === s ? 'bg-accent text-white' : 'bg-white/10 text-white/70'
                    }`}
                  >
                    {s}×
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-3">
              <h2 className="text-sm font-bold uppercase tracking-wide text-white/50">Reading</h2>
              <label className="flex items-center justify-between text-sm">
                Auto-scroll text
                <input
                  type="checkbox"
                  checked={settings.autoScroll}
                  onChange={(e) => updateSettings({ autoScroll: e.target.checked })}
                  className="h-5 w-5 accent-amber-400"
                />
              </label>
              <label className="flex items-center justify-between text-sm">
                Show synchronized text
                <input
                  type="checkbox"
                  checked={settings.showText}
                  onChange={(e) => updateSettings({ showText: e.target.checked })}
                  className="h-5 w-5 accent-amber-400"
                />
              </label>
            </div>

            {installPrompt && (
              <button
                onClick={() => void installPrompt.prompt()}
                className="w-full rounded-xl bg-accent px-4 py-3 text-sm font-bold text-white"
              >
                Install app on this phone
              </button>
            )}
            <p className="text-xs leading-relaxed text-white/40">
              Position, speed and settings are saved on this device automatically. Audio streams
              in ranges — the full book is never downloaded.
            </p>
          </section>
        )}
      </main>

      {/* Bottom nav — the only navigation: 3 areas */}
      <nav className="grid grid-cols-3 border-t border-white/10 bg-panel pb-[env(safe-area-inset-bottom)]">
        {(
          [
            ['player', '▶ Player'],
            ['reading', 'Aa Reading'],
            ['settings', '⚙ Settings'],
          ] as [View, string][]
        ).map(([v, label]) => (
          <button
            key={v}
            onClick={() => setView(v)}
            className={`py-3.5 text-sm font-semibold ${
              view === v ? 'text-accent' : 'text-white/50'
            }`}
          >
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}
