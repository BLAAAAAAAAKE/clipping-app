// File naming helpers (FR-13, FR-21, FR-22, NFR-6). Pure.
import type { Segment } from './types';

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** Make a title safe to use as a file/folder name on Windows, macOS and Linux. */
export function sanitizeFileName(name: string, maxLength = 80): string {
  let s = (name ?? '')
    .normalize('NFKC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, ' ')
    .replace(/[\s_]+/g, '_')
    .replace(/^[_.\s-]+|[_.\s]+$/g, '');
  if (s.length > maxLength) s = s.slice(0, maxLength).replace(/[_.\s]+$/g, '');
  if (!s || RESERVED.test(s)) s = `video${s ? '_' + s : ''}`;
  return s;
}

/** 754.2 → "00-12-34" (file-name safe). */
export function fileTimestamp(seconds: number): string {
  const t = Math.max(0, Math.floor(seconds));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return [h, m, s].map((n) => String(n).padStart(2, '0')).join('-');
}

/** 754.2 → "12:34", 3754 → "1:02:34". */
export function formatTime(seconds: number, decimals = 0): string {
  const neg = seconds < 0;
  const t = Math.abs(seconds);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sRaw = t % 60;
  const s = decimals > 0 ? sRaw.toFixed(decimals).padStart(3 + decimals, '0') : String(Math.floor(sRaw)).padStart(2, '0');
  const body = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
  return neg ? `-${body}` : body;
}

export function videoFolderName(title: string, videoId: string): string {
  return `${sanitizeFileName(title, 60)}_${videoId}`;
}

export function highlightFileName(title: string, target: number, vertical = false): string {
  return `${sanitizeFileName(title)}_highlights_${Math.round(target)}s${vertical ? '_vertical' : ''}.mp4`;
}

export function fullVideoFileName(title: string): string {
  return `${sanitizeFileName(title)}_full.mp4`;
}

export function clipFileName(index: number, seg: Pick<Segment, 'start' | 'end'>, vertical = false): string {
  const n = String(index + 1).padStart(2, '0');
  return `clip_${n}_${fileTimestamp(seg.start)}_to_${fileTimestamp(Math.ceil(seg.end))}${vertical ? '_vertical' : ''}.mp4`;
}
