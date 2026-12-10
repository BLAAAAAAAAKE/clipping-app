// Downloads via yt-dlp (§6.2 downloader.ts, FR-9). Sections mode or full-video mode; progress + cancel.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { classifyYtDlpError, cancelledError } from './errors';
import { run } from './proc';
import type { Segment } from './types';

/** Format selector capped at maxRes; prefers H.264/AAC so a kept source plays everywhere. */
export function formatSelector(maxRes: number): string {
  const h = `[height<=${maxRes}]`;
  return `bv*${h}[vcodec^=avc1]+ba[ext=m4a]/bv*${h}+ba/b${h}/b`;
}

const PCT_RE = /\[download\]\s+(\d+(?:\.\d+)?)%/g;
const TIME_RE = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/g;

/** Extract the latest progress percent from yt-dlp/ffmpeg output. `expected` = seconds, for ffmpeg time= lines. */
export function parseDownloadPercent(text: string, expected?: number): number | null {
  const pcts = [...text.matchAll(PCT_RE)];
  if (pcts.length) return Math.min(100, Number(pcts[pcts.length - 1][1]));
  if (expected && expected > 0) {
    const times = [...text.matchAll(TIME_RE)];
    if (times.length) {
      const [, h, m, s] = times[times.length - 1];
      return Math.min(100, ((Number(h) * 3600 + Number(m) * 60 + Number(s)) / expected) * 100);
    }
  }
  return null;
}

function findOutput(dir: string, prefix: string): string | null {
  const f = readdirSync(dir).find((n) => n.startsWith(prefix + '.') && !/\.(part|ytdl|temp|tmp)$/i.test(n) && !/\.f\d+\./.test(n));
  return f ? join(dir, f) : null;
}

const secs = (n: number) => (Math.round(n * 1000) / 1000).toString();

export function sectionArgs(url: string, seg: Segment, outTemplate: string, ffmpegPath: string, maxRes: number): string[] {
  return [
    '-f', formatSelector(maxRes),
    '--download-sections', `*${secs(seg.start)}-${secs(seg.end)}`,
    '--force-keyframes-at-cuts',
    '--merge-output-format', 'mp4',
    '--ffmpeg-location', ffmpegPath,
    '--no-playlist', '--no-warnings', '--newline', '--no-mtime', '--no-part',
    '-o', outTemplate,
    '--', url,
  ];
}

export function fullArgs(url: string, outTemplate: string, ffmpegPath: string, maxRes: number): string[] {
  return [
    '-f', formatSelector(maxRes),
    '--merge-output-format', 'mp4',
    '--ffmpeg-location', ffmpegPath,
    '--no-playlist', '--no-warnings', '--newline', '--no-mtime',
    '-o', outTemplate,
    '--', url,
  ];
}

export interface DlContext {
  ytdlp: string;
  ffmpeg: string;
  url: string;
  tmpDir: string;
  maxRes: number;
  signal?: AbortSignal;
}

async function ytdlpDownload(ctx: DlContext, args: string[], prefix: string, onPct: (p: number) => void, expected?: number): Promise<string> {
  let buf = '';
  const onData = (s: string) => {
    buf = (buf + s).slice(-4000);
    const p = parseDownloadPercent(s, expected);
    if (p !== null) onPct(p);
  };
  const r = await run(ctx.ytdlp, args, { signal: ctx.signal, onStdout: onData, onStderr: onData });
  if (ctx.signal?.aborted) throw cancelledError();
  const out = findOutput(ctx.tmpDir, prefix);
  if (r.code !== 0 || !out) throw classifyYtDlpError(r.stderr + '\n' + buf, 'download');
  return out;
}

/** Sections mode: download only the selected ranges (a few in parallel). Returns one file per segment. */
export async function downloadSections(
  ctx: DlContext,
  segments: Segment[],
  onProgress: (done: number, total: number, percent: number) => void,
  concurrency = 3,
): Promise<string[]> {
  const results: string[] = new Array(segments.length);
  const pct = new Array(segments.length).fill(0);
  let done = 0;
  let next = 0;
  const report = () => onProgress(done, segments.length, pct.reduce((a, b) => a + b, 0) / segments.length);
  const worker = async () => {
    while (next < segments.length) {
      const i = next++;
      const seg = segments[i];
      const prefix = `section_${String(i).padStart(3, '0')}`;
      results[i] = await ytdlpDownload(
        ctx,
        sectionArgs(ctx.url, seg, join(ctx.tmpDir, `${prefix}.%(ext)s`), ctx.ffmpeg, ctx.maxRes),
        prefix,
        (p) => {
          pct[i] = Math.max(pct[i], p);
          report();
        },
        seg.end - seg.start,
      );
      pct[i] = 100;
      done++;
      report();
    }
  };
  report();
  await Promise.all(Array.from({ length: Math.min(concurrency, segments.length) }, worker));
  return results;
}

/** Full mode: download the whole video once. */
export async function downloadFull(ctx: DlContext, onPercent: (p: number) => void): Promise<string> {
  // DASH downloads video then audio; map the two passes onto 0–90% and 90–100%.
  let pass = 0;
  let last = 0;
  return ytdlpDownload(ctx, fullArgs(ctx.url, join(ctx.tmpDir, 'full.%(ext)s'), ctx.ffmpeg, ctx.maxRes), 'full', (p) => {
    if (p + 20 < last) pass++;
    last = p;
    onPercent(pass === 0 ? p * 0.9 : 90 + Math.min(p, 100) * 0.1);
  });
}

/** Audio only, for the audio-energy fallback (§5.3.2). */
export async function downloadAudio(ctx: DlContext, onPercent: (p: number) => void): Promise<string> {
  const args = ['-f', 'ba/b', '--ffmpeg-location', ctx.ffmpeg, '--no-playlist', '--no-warnings', '--newline', '--no-mtime', '-o', join(ctx.tmpDir, 'audio.%(ext)s'), '--', ctx.url];
  return ytdlpDownload(ctx, args, 'audio', onPercent);
}
