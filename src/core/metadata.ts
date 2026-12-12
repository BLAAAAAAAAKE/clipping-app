// Metadata via `yt-dlp -J` (§6.2 metadata.ts, FR-4).
import { cleanTopic, parseSearch, searchArgs, TRENDING_PERIODS, type TrendingPage, type TrendingPeriod } from './discover';
import { AppError, classifyYtDlpError } from './errors';
import { run } from './proc';
import type { Chapter, HeatBucket } from './types';
import { VIDEO_ID_RE } from './urls';

export interface VideoInfo {
  videoId: string;
  title: string;
  duration: number;
  thumbnail?: string;
  uploader?: string;
  heatmap: HeatBucket[];
  chapters: Chapter[];
  liveStatus?: string;
  /** Rough size of the full download at maxRes, in bytes (0 if unknown). */
  estimatedSize: number;
}

interface RawFormat {
  format_id?: string;
  vcodec?: string;
  acodec?: string;
  height?: number | null;
  tbr?: number | null;
  filesize?: number | null;
  filesize_approx?: number | null;
}

interface RawInfo {
  id?: string;
  title?: string;
  duration?: number;
  thumbnail?: string;
  uploader?: string;
  channel?: string;
  heatmap?: Array<{ start_time: number; end_time: number; value: number }> | null;
  chapters?: Array<{ start_time: number; end_time: number; title?: string }> | null;
  live_status?: string;
  is_live?: boolean;
  formats?: RawFormat[];
  filesize_approx?: number;
  _type?: string;
}

/** Estimate bytes for "bv*[height<=maxRes]+ba/b". */
export function estimateSize(formats: RawFormat[] = [], duration: number, maxRes: number): number {
  const sizeOf = (f: RawFormat) => f.filesize ?? f.filesize_approx ?? (f.tbr ? (f.tbr * 1000 * duration) / 8 : 0);
  const hasV = (f: RawFormat) => !!f.vcodec && f.vcodec !== 'none';
  const hasA = (f: RawFormat) => !!f.acodec && f.acodec !== 'none';
  const videos = formats.filter((f) => hasV(f) && (f.height ?? 0) <= maxRes && sizeOf(f) > 0);
  const audios = formats.filter((f) => hasA(f) && !hasV(f) && sizeOf(f) > 0);
  const bestV = videos.sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.tbr ?? 0) - (a.tbr ?? 0))[0];
  const bestA = audios.sort((a, b) => (b.tbr ?? 0) - (a.tbr ?? 0))[0];
  let total = 0;
  if (bestV) total += sizeOf(bestV);
  if (bestA && bestV && !hasA(bestV)) total += sizeOf(bestA);
  return Math.round(total);
}

export function parseInfo(json: string, maxRes = 1080): VideoInfo {
  let raw: RawInfo;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new AppError('EXTRACTION_FAILED', 'yt-dlp returned unreadable data.', 'Try updating yt-dlp.');
  }
  if (raw._type === 'playlist') throw new AppError('INVALID_URL', 'Playlists aren\'t supported. Paste a link to a single video.');
  if (!raw.id || !VIDEO_ID_RE.test(raw.id)) throw new AppError('EXTRACTION_FAILED', 'yt-dlp didn\'t return a video ID.', 'Try updating yt-dlp.');
  if (raw.is_live || raw.live_status === 'is_live' || raw.live_status === 'is_upcoming' || raw.live_status === 'post_live')
    throw new AppError('LIVE_IN_PROGRESS', 'This is a live stream or premiere that hasn\'t finished yet.', 'Try again after the stream ends and YouTube processes the replay.');
  const duration = Number(raw.duration) || 0;
  if (duration <= 0) throw new AppError('EXTRACTION_FAILED', 'Couldn\'t determine the video length.', 'Try updating yt-dlp.');

  const heatmap: HeatBucket[] = (raw.heatmap ?? [])
    .filter((h) => Number.isFinite(h.start_time) && Number.isFinite(h.end_time))
    .map((h) => ({ start: h.start_time, end: h.end_time, value: Math.min(1, Math.max(0, Number(h.value) || 0)) }));
  const chapters: Chapter[] = (raw.chapters ?? []).map((c, i) => ({ start: c.start_time, end: c.end_time, title: c.title ?? `Chapter ${i + 1}` }));

  return {
    videoId: raw.id,
    title: raw.title || raw.id,
    duration,
    thumbnail: raw.thumbnail,
    uploader: raw.uploader ?? raw.channel,
    heatmap,
    chapters,
    liveStatus: raw.live_status,
    estimatedSize: estimateSize(raw.formats, duration, maxRes) || raw.filesize_approx || 0,
  };
}

export async function fetchInfo(ytdlp: string, url: string, maxRes: number, signal?: AbortSignal): Promise<VideoInfo> {
  let r;
  try {
    r = await run(ytdlp, ['-J', '--no-playlist', '--no-warnings', '--', url], { signal });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new AppError('MISSING_BINARY', 'yt-dlp was not found.', 'Reinstall the app or put yt-dlp on your PATH.');
    throw e;
  }
  if (r.code !== 0 || !r.stdout.trim()) throw classifyYtDlpError(r.stderr, 'metadata');
  return parseInfo(r.stdout, maxRes);
}

/** One page of trending videos (FR-48): yt-dlp reads the search page; nothing is downloaded. */
export async function fetchTrending(ytdlp: string, topic: string, period: TrendingPeriod, page: number, signal?: AbortSignal): Promise<TrendingPage> {
  const t = cleanTopic(topic);
  if (!t) throw new AppError('INVALID_URL', 'Type a topic to search for.');
  if (!TRENDING_PERIODS.includes(period)) throw new AppError('INVALID_URL', 'Unknown time period.');
  if (!Number.isInteger(page) || page < 0 || page > 40) throw new AppError('INVALID_URL', 'Invalid page.');
  let r;
  try {
    r = await run(ytdlp, searchArgs(t, period, page), { signal });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new AppError('MISSING_BINARY', 'yt-dlp was not found.', 'Reinstall the app or put yt-dlp on your PATH.');
    throw e;
  }
  if (r.code !== 0 || !r.stdout.trim()) throw classifyYtDlpError(r.stderr, 'metadata');
  return parseSearch(r.stdout);
}
