// URL validation (FR-1..FR-3, NFR-6). Pure — no network.

export const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export type ParsedUrl =
  | { ok: true; videoId: string; url: string }
  | { ok: false; error: string };

const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
const SHORT_HOSTS = new Set(['youtu.be', 'www.youtu.be']);
const CHANNEL_PREFIXES = ['/channel/', '/c/', '/user/', '/@'];

const fail = (error: string): ParsedUrl => ({ ok: false, error });

export function canonicalUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export function parseYouTubeUrl(raw: string): ParsedUrl {
  const input = (raw ?? '').trim();
  if (!input) return fail('Paste a YouTube video URL.');
  if (/\s/.test(input)) return fail('That doesn\'t look like a URL (it contains spaces).');

  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return fail('That doesn\'t look like a valid URL.');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return fail('Only http(s) YouTube links are supported.');

  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  let id: string | null = null;

  if (SHORT_HOSTS.has(host)) {
    id = path.split('/')[1] ?? null;
  } else if (YT_HOSTS.has(host)) {
    if (path === '/watch' || path === '/watch/') {
      id = u.searchParams.get('v');
      if (!id && u.searchParams.get('list')) return fail('Playlists aren\'t supported. Paste a link to a single video.');
    } else if (path.startsWith('/shorts/') || path.startsWith('/live/')) {
      id = path.split('/')[2] ?? null;
    } else if (path === '/playlist' || path.startsWith('/playlist/')) {
      return fail('Playlists aren\'t supported. Paste a link to a single video.');
    } else if (CHANNEL_PREFIXES.some((p) => path.startsWith(p))) {
      return fail('That\'s a channel link. Paste a link to a single video.');
    } else {
      return fail('Unsupported YouTube link. Use a watch, youtu.be, shorts, or live link.');
    }
  } else {
    return fail('Only YouTube links are supported.');
  }

  if (!id) return fail('The link is missing a video ID.');
  if (!VIDEO_ID_RE.test(id)) return fail('The video ID in that link is invalid.');
  return { ok: true, videoId: id, url: canonicalUrl(id) };
}

export interface BatchItem {
  videoId: string;
  url: string;
}

/**
 * Parse a pasted list of URLs (one per line, or separated by spaces/commas) for batch mode.
 * Duplicates (same video ID) are dropped; invalid entries are reported, not fatal.
 */
export function parseBatchInput(text: string): { items: BatchItem[]; invalid: Array<{ input: string; error: string }>; duplicates: number } {
  const items: BatchItem[] = [];
  const invalid: Array<{ input: string; error: string }> = [];
  const seen = new Set<string>();
  let duplicates = 0;
  for (const line of (text ?? '').split(/[\r\n,]+/)) {
    const words = line.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    // Words that look like links are parsed individually; a line with no link-like words at all
    // (e.g. a stray note) is reported once as a whole rather than word by word.
    const links = words.filter((w) => /[./]/.test(w));
    if (links.length === 0) {
      invalid.push({ input: line.trim(), error: 'Not a link.' });
      continue;
    }
    for (const token of links) {
      const r = parseYouTubeUrl(token);
      if (!r.ok) invalid.push({ input: token, error: r.error });
      else if (seen.has(r.videoId)) duplicates++;
      else {
        seen.add(r.videoId);
        items.push({ videoId: r.videoId, url: r.url });
      }
    }
  }
  return { items, invalid, duplicates };
}
