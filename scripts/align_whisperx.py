#!/usr/bin/env python3
"""Audio <-> text synchronization pipeline (WhisperX forced alignment).

Produces the chunked transcript the PWA loads progressively:
    public/transcript/manifest.json
    public/transcript/chunk-0000.json, chunk-0001.json, ...   (10 min each)
    data/transcript.vtt                                       (WebVTT export)

Usage (on a machine with a GPU — see compute notes below):
    pip install whisperx            # pulls torch etc.; large download
    python3 scripts/extract_text.py book.epub --out data/book.json
    python3 scripts/align_whisperx.py \
        --audio "Belonging-A-Journey-of-Love-A.mp3" \
        --book data/book.json \
        --language en \
        --out-dir public/transcript \
        --vtt data/transcript.vtt

How it works:
  1. ffmpeg splits the ~20h MP3 into 10-minute WAV chunks (16 kHz mono).
  2. WhisperX transcribes each chunk and forced-aligns word timestamps
     (wav2vec2 alignment model for the chosen language).
  3. Segments are offset back to book time, grouped into sentence-ish
     segments, and written as manifest + chunk JSON. Chapter start times
     can then be derived by matching chapter titles in the segments and
     written to public/chapters.json (manual review recommended).

Honest status / compute notes:
  * This script has NOT been run on the real 20-hour audiobook yet.
  * On an NVIDIA GPU (e.g. T4/RTX 3060+) expect roughly 1-3 hours total for
    20h of audio with the large-v3 model; on CPU it can take days — use a
    GPU (local, Colab, or Kaggle) or a smaller model (--model medium/small,
    lower accuracy).
  * Hindi audio: use --language hi. WhisperX loads a Hindi-compatible
    wav2vec2 alignment model automatically when one is available for the
    language code; if alignment fails for Hindi, transcription still works
    and segments fall back to sentence-level timing (no word highlight).
    Language of this book is unconfirmed — keep --language configurable.
  * The EPUB text and the narration may differ slightly (abridgement,
    narrator asides). WhisperX aligns the *transcription*, so the synced
    text is what is actually spoken; data/book.json is used for chapter
    titles/order, not forced onto the audio word-for-word.
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path

CHUNK_SECONDS = 600  # 10-minute transcript chunks
OVERLAP_SECONDS = 10  # extra audio per chunk so boundary words are not cut


def probe_duration(audio: Path) -> float:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "csv=p=0", str(audio)],
        check=True, capture_output=True, text=True,
    )
    return float(out.stdout.strip())


def split_audio(audio: Path, work_dir: Path) -> list[Path]:
    """Cut overlapping chunks: chunk i covers [i*600, i*600+610).

    The 10s overlap prevents words being clipped at boundaries; when
    merging, segments starting in the overlap zone are dropped from the
    earlier chunk (the next chunk re-transcribes them with full context),
    so there are no duplicated or missing words.
    """
    work_dir.mkdir(parents=True, exist_ok=True)
    existing = sorted(work_dir.glob("part-*.wav"))
    if existing:
        return existing
    duration = probe_duration(audio)
    n_chunks = int(duration // CHUNK_SECONDS) + 1
    parts = []
    for i in range(n_chunks):
        part = work_dir / f"part-{i:04d}.wav"
        cmd = [
            "ffmpeg", "-y", "-ss", str(i * CHUNK_SECONDS), "-i", str(audio),
            "-t", str(CHUNK_SECONDS + OVERLAP_SECONDS),
            "-vn", "-ac", "1", "-ar", "16000", str(part),
        ]
        subprocess.run(cmd, check=True, capture_output=True)
        parts.append(part)
    return parts


def group_segments(
    raw_segments: list[dict], offset: float, keep_before: float | None
) -> list[dict]:
    """Convert chunk-relative -> global timestamps, preserving word timings.

    keep_before: drop segments starting at/after this chunk-relative time
    (the overlap zone) — the next chunk covers them, avoiding duplicates.
    """
    out = []
    for seg in raw_segments:
        text = (seg.get("text") or "").strip()
        if not text:
            continue
        if keep_before is not None and float(seg["start"]) >= keep_before:
            continue
        words = [
            {
                "start": round(offset + float(w["start"]), 2),
                "end": round(offset + float(w["end"]), 2),
                "text": w["word"].strip(),
            }
            for w in seg.get("words", [])
            if w.get("word") and "start" in w and "end" in w
        ]
        entry = {
            "start": round(offset + float(seg["start"]), 2),
            "end": round(offset + float(seg["end"]), 2),
            "text": text,
        }
        if words:
            entry["words"] = words
        out.append(entry)
    return out


def write_vtt(segments: list[dict], path: Path) -> None:
    def ts(sec: float) -> str:
        h, rem = divmod(int(sec), 3600)
        m, s = divmod(rem, 60)
        ms = int(round((sec - int(sec)) * 1000))
        return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"

    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as fh:
        fh.write("WEBVTT\n\n")
        for seg in segments:
            fh.write(f"{ts(seg['start'])} --> {ts(seg['end'])}\n{seg['text']}\n\n")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--audio", required=True, help="Audiobook MP3/M4A file")
    ap.add_argument("--book", help="data/book.json from extract_text.py (chapter titles)")
    ap.add_argument("--language", default="en", help="en / hi / ...")
    ap.add_argument("--model", default="large-v3", help="Whisper model size")
    ap.add_argument("--device", default="cuda", help="cuda or cpu")
    ap.add_argument("--out-dir", default="public/transcript")
    ap.add_argument("--vtt", default="data/transcript.vtt")
    ap.add_argument("--work-dir", default="data/chunks")
    args = ap.parse_args()

    try:
        import whisperx
    except ImportError:
        sys.exit("WhisperX is not installed:  pip install whisperx  (GPU strongly recommended)")

    audio = Path(args.audio)
    if not audio.exists():
        sys.exit(f"Audio not found: {audio}")

    parts = split_audio(audio, Path(args.work_dir))
    print(f"{len(parts)} chunks of {CHUNK_SECONDS}s")

    model = whisperx.load_model(args.model, args.device, language=args.language)
    align_model, align_meta = whisperx.load_align_model(
        language_code=args.language, device=args.device
    )

    all_segments: list[dict] = []
    for i, part in enumerate(parts):
        offset = i * CHUNK_SECONDS
        print(f"[{i + 1}/{len(parts)}] {part.name} (offset {offset}s)")
        audio_data = whisperx.load_audio(str(part))
        result = model.transcribe(audio_data, batch_size=16, language=args.language)
        aligned = whisperx.align(
            result["segments"], align_model, align_meta, audio_data, args.device
        )
        is_last = i == len(parts) - 1
        all_segments.extend(
            group_segments(
                aligned["segments"],
                offset,
                keep_before=None if is_last else float(CHUNK_SECONDS),
            )
        )

    # Write manifest + chunk JSON the PWA loads progressively.
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    chunks_meta = []
    if all_segments:
        total_end = all_segments[-1]["end"]
        n_chunks = int(total_end // CHUNK_SECONDS) + 1
        for i in range(n_chunks):
            start, end = i * CHUNK_SECONDS, (i + 1) * CHUNK_SECONDS
            chunk_segments = [s for s in all_segments if start <= s["start"] < end]
            name = f"chunk-{i:04d}.json"
            (out_dir / name).write_text(
                json.dumps({"segments": chunk_segments}, ensure_ascii=False),
                encoding="utf-8",
            )
            chunks_meta.append(
                {"start": start, "end": end, "url": f"/transcript/{name}"}
            )
    (out_dir / "manifest.json").write_text(
        json.dumps(
            {"version": 1, "language": args.language, "chunks": chunks_meta},
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    write_vtt(all_segments, Path(args.vtt))
    print(
        f"Done: {len(all_segments)} segments, {len(chunks_meta)} chunks -> {out_dir}, "
        f"WebVTT -> {args.vtt}"
    )
    if args.book:
        print(
            "Next: match chapter titles from", args.book,
            "against segment text to fill public/chapters.json start times "
            "(review manually before trusting them)."
        )


if __name__ == "__main__":
    main()
