// Speech-to-text with whisper.cpp, run locally (FR-25, FR-26). No cloud APIs: the audio never
// leaves the machine. All arguments are passed as arrays (NFR-6).
//
// For each piece of video we:
//   1. ask ffmpeg for just that time range as 16 kHz mono 16-bit WAV (the format whisper expects),
//   2. run whisper-cli on it, writing a JSON file with per-token timestamps,
//   3. parse that JSON and shift its times so they are in source-video time (see captions.ts).
import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import type { WhisperPaths } from './binaries';
import { mergeTranscripts, parseWhisperJson } from './captions';
import { AppError, cancelledError } from './errors';
import { run } from './proc';
import type { InputClip } from './renderer';
import type { Transcript } from './types';

const t = (n: number) => (Math.round(n * 1000) / 1000).toFixed(3);

/** ffmpeg: cut [start, start+duration] of a media file to a 16 kHz mono WAV. */
export function extractAudioArgs(clip: InputClip, wavOut: string): string[] {
  return [
    '-hide_banner', '-nostdin', '-n', '-loglevel', 'error',
    '-ss', t(clip.start), '-t', t(clip.duration), '-i', clip.path,
    '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le',
    wavOut,
  ];
}

/** whisper-cli: transcribe a WAV to `<outBase>.json` (full JSON = per-token timestamps). */
export function whisperArgs(model: string, wav: string, outBase: string, threads: number): string[] {
  return [
    '-m', model,
    '-f', wav,
    '-l', 'en',
    '-t', String(threads),
    '-ojf', // --output-json-full: includes each token's start/end time
    '-of', outBase, // output path without the .json extension
    '-sns', // suppress non-speech tokens like "[Music]"
    '-np', // no extra console output...
    '-pp', // ...except progress lines, which we read for the progress bar
  ];
}

/** "whisper_print_progress_callback: progress = 45%" → 45 (the last one in the chunk), or null. */
export function parseWhisperProgress(chunk: string): number | null {
  const m = [...chunk.matchAll(/progress\s*=\s*(\d+)%/g)];
  return m.length ? Math.min(100, Number(m[m.length - 1][1])) : null;
}

/** Leave one core free so the app stays responsive; whisper gains little past 8 threads. */
const threads = () => Math.max(1, Math.min(8, availableParallelism() - 1));

export interface TranscribeItem {
  /** Where to read audio from (a downloaded section file, or a range of the full video). */
  clip: InputClip;
  /** Source-video time of the clip's first second, added to every timestamp. */
  srcStart: number;
}

export interface TranscribeContext {
  ffmpeg: string;
  whisper: WhisperPaths;
  /** The job's temp folder; WAV and JSON files are written here and deleted with it. */
  workDir: string;
  signal: AbortSignal;
}

export async function transcribeOne(ctx: TranscribeContext, item: TranscribeItem, name: string, onPct: (p: number) => void = () => {}): Promise<Transcript> {
  const wav = join(ctx.workDir, `${name}.wav`);
  const outBase = join(ctx.workDir, name);

  const a = await run(ctx.ffmpeg, extractAudioArgs(item.clip, wav), { signal: ctx.signal });
  if (a.code !== 0) throw new AppError('PROCESSING_FAILED', 'Couldn\'t extract audio for captions.', undefined, a.stderr.slice(-1000));

  // On Linux the whisper .so libraries sit next to whisper-cli; tell the loader to look there.
  const env = process.platform === 'linux' ? { LD_LIBRARY_PATH: [dirname(ctx.whisper.cli), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') } : undefined;
  const w = await run(ctx.whisper.cli, whisperArgs(ctx.whisper.model, wav, outBase, threads()), {
    signal: ctx.signal,
    env,
    onStderr: (s) => {
      const p = parseWhisperProgress(s);
      if (p !== null) onPct(p);
    },
    onStdout: (s) => {
      const p = parseWhisperProgress(s);
      if (p !== null) onPct(p);
    },
  });
  if (w.code !== 0) {
    const last = w.stderr.trim().split(/\r?\n/).slice(-2).join(' ');
    throw new AppError('PROCESSING_FAILED', 'Transcription failed.', last || 'Try turning captions off.', w.stderr.slice(-2000));
  }
  const json = await readFile(`${outBase}.json`, 'utf8').catch(() => {
    throw new AppError('PROCESSING_FAILED', 'Transcription produced no output.', 'Try turning captions off.');
  });
  return parseWhisperJson(json, item.srcStart);
}

/** Transcribe several pieces one after another and merge them into one source-time Transcript. */
export async function transcribeAll(
  ctx: TranscribeContext,
  items: TranscribeItem[],
  onProgress: (done: number, total: number, percent: number) => void = () => {},
): Promise<Transcript> {
  return mergeTranscripts(await transcribeEach(ctx, items, onProgress));
}

/** Transcribe several pieces one after another; one source-time Transcript per piece. */
export async function transcribeEach(
  ctx: TranscribeContext,
  items: TranscribeItem[],
  onProgress: (done: number, total: number, percent: number) => void = () => {},
): Promise<Transcript[]> {
  const parts: Transcript[] = [];
  // Weight each piece by its length so the overall percentage moves smoothly.
  const total = items.reduce((s, i) => s + i.clip.duration, 0) || 1;
  let doneSec = 0;
  for (const [i, item] of items.entries()) {
    if (ctx.signal.aborted) throw cancelledError();
    onProgress(i, items.length, (doneSec / total) * 100);
    parts.push(
      await transcribeOne(ctx, item, `speech_${String(i).padStart(2, '0')}`, (p) =>
        onProgress(i, items.length, ((doneSec + (p / 100) * item.clip.duration) / total) * 100),
      ),
    );
    doneSec += item.clip.duration;
  }
  onProgress(items.length, items.length, 100);
  return parts;
}
