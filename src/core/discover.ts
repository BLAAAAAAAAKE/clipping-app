// Trending videos (FR-48..FR-52). YouTube removed its Trending page in 2025, so "trending" here means
// the most-viewed videos uploaded in a recent period for a topic, read from YouTube's search page by
// yt-dlp in "flat" mode (list only, nothing is downloaded). The pure parts (search address,
// arguments, parsing, merging pages) live here and use no Node modules, so the app's window can use
// them too. The function that actually runs yt-dlp is fetchTrending in metadata.ts.
import { AppError } from './errors';
import { VIDEO_ID_RE } from './urls';

export type TrendingPeriod = 'today' | 'week' | 'month';
export const TRENDING_PERIODS: readonly TrendingPeriod[] = ['today', 'week', 'month'];
export const PERIOD_LABELS: Record<TrendingPeriod, string> = { today: 'Today', week: 'This week', month: 'This month' };

export const DEFAULT_TOPICS = ['Podcast', 'Gaming', 'Sports', 'News', 'Music', 'Comedy', 'Tech'];
export const PAGE_SIZE = 12;
export const MAX_TOPIC_LENGTH = 40;
/** Videos shorter than this are left out: Shorts are already short and rarely have "Most replayed" data. */
export const MIN_DURATION = 60;

/**
 * YouTube's search filter (the `sp=` value) is a tiny protobuf message, base64-encoded:
 *   field 1 (sort)    = 3 → by view count
 *   field 2 (filters) = { field 1 (upload date) = 2 today / 3 this week / 4 this month,
 *                         field 2 (type) = 1 → videos only }
 * Building it from those numbers documents what each part means instead of copying a magic string.
 * "This week" gives "CAMSBAgDEAE", the value YouTube's own filter menu produces.
 */
export function searchFilter(period: TrendingPeriod): string {
  const uploadDate = { today: 2, week: 3, month: 4 }[period];
  const bytes = [0x08, 0x03, 0x12, 0x04, 0x08, uploadDate, 0x10, 0x01];
  return btoa(String.fromCharCode(...bytes)).replace(/=+$/, '');
}

/** Clean up a topic typed by the user. Returns null if nothing usable is left. */
export function cleanTopic(topic: unknown): string | null {
  if (typeof topic !== 'string') return null;
  const t = topic.replace(/\s+/g, ' ').trim().slice(0, MAX_TOPIC_LENGTH).trim();
  return t || null;
}

export function searchUrl(topic: string, period: TrendingPeriod): string {
  const u = new URL('https://www.youtube.com/results');
  u.searchParams.set('search_query', topic);
  u.searchParams.set('sp', searchFilter(period));
  return u.toString();
}

/** yt-dlp arguments for one page (page 0 = items 1–12, page 1 = 13–24, …). */
export function searchArgs(topic: string, period: TrendingPeriod, page: number): string[] {
  const first = page * PAGE_SIZE + 1;
  return ['-J', '--flat-playlist', '--no-warnings', '--playlist-items', `${first}-${first + PAGE_SIZE - 1}`, '--', searchUrl(topic, period)];
}

export interface TrendingVideo {
  id: string;
  url: string;
  title: string;
  channel: string;
  /** Seconds; null if YouTube didn't say. */
  duration: number | null;
  views: number | null;
  thumbnail: string;
  /** A finished live stream (often hours long). */
  wasLive: boolean;
}

export interface TrendingPage {
  videos: TrendingVideo[];
  /** False when YouTube returned fewer results than a full page: there's nothing more to load. */
  hasMore: boolean;
}

interface RawEntry {
  id?: string;
  url?: string;
  ie_key?: string;
  title?: string;
  channel?: string;
  uploader?: string;
  duration?: number | null;
  view_count?: number | null;
  live_status?: string | null;
}

/**
 * Turn yt-dlp's flat search JSON into videos worth showing. Skipped: anything that isn't a normal
 * video (shelf links like "Podcasts", channels, playlists, Shorts), streams that are live or
 * upcoming, and videos under a minute.
 */
export function parseSearch(json: string): TrendingPage {
  let data: { entries?: RawEntry[] };
  try {
    data = JSON.parse(json);
  } catch {
    throw new AppError('EXTRACTION_FAILED', 'yt-dlp returned unreadable search results.', 'Try updating yt-dlp (Settings → Update yt-dlp).');
  }
  const entries = Array.isArray(data.entries) ? data.entries : [];
  const videos: TrendingVideo[] = [];
  for (const e of entries) {
    if (!e || typeof e.id !== 'string' || !VIDEO_ID_RE.test(e.id)) continue;
    if (e.url && !/^https:\/\/www\.youtube\.com\/watch\?v=/.test(e.url)) continue; // e.g. /shorts/…
    if (e.live_status === 'is_live' || e.live_status === 'is_upcoming' || e.live_status === 'post_live') continue;
    const duration = typeof e.duration === 'number' && e.duration > 0 ? e.duration : null;
    if (duration !== null && duration < MIN_DURATION) continue;
    videos.push({
      id: e.id,
      url: `https://www.youtube.com/watch?v=${e.id}`,
      title: (e.title ?? '').trim() || e.id,
      channel: (e.channel ?? e.uploader ?? '').trim(),
      duration,
      views: typeof e.view_count === 'number' ? e.view_count : null,
      // Built from the ID (not taken from the JSON) so the app only ever loads images from i.ytimg.com.
      thumbnail: `https://i.ytimg.com/vi/${e.id}/mqdefault.jpg`,
      wasLive: e.live_status === 'was_live',
    });
  }
  return { videos, hasMore: entries.length >= PAGE_SIZE };
}

/** Add a newly loaded page to what's already shown, skipping videos already in the list. */
export function mergePages(shown: TrendingVideo[], next: TrendingVideo[]): TrendingVideo[] {
  const seen = new Set(shown.map((v) => v.id));
  return [...shown, ...next.filter((v) => !seen.has(v.id) && seen.add(v.id))];
}

/** 3633031 → "3.6M views". */
export function formatViews(n: number | null): string {
  if (n === null) return '';
  if (n >= 1e9) return `${(n / 1e9).toFixed(1).replace(/\.0$/, '')}B views`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M views`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K views`;
  return `${n} view${n === 1 ? '' : 's'}`;
}

/** Validate a topic list from settings or IPC: trimmed, no duplicates (ignoring case), 1–12 items. */
export function normalizeTopics(v: unknown, fallback: string[] = DEFAULT_TOPICS): string[] {
  if (!Array.isArray(v)) return [...fallback];
  const out: string[] = [];
  for (const t of v) {
    const c = cleanTopic(t);
    if (c && !out.some((o) => o.toLowerCase() === c.toLowerCase())) out.push(c);
    if (out.length === 12) break;
  }
  return out.length ? out : [...fallback];
}
