// Trending tab (FR-48..FR-52): search address, yt-dlp arguments, parsing a real flat search result,
// filtering, merging pages, view counts and the settings it adds.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cleanTopic, DEFAULT_TOPICS, formatViews, mergePages, normalizeTopics, PAGE_SIZE, parseSearch, searchArgs, searchFilter, searchUrl,
  type TrendingVideo,
} from '../src/core/discover';
import { defaultSettings, normalizeSettings } from '../src/core/settings';

// A real `yt-dlp -J --flat-playlist` result for "podcast", this week, by views (descriptions removed),
// plus one finished live stream from a "gaming" search.
const fixture = readFileSync(join(__dirname, 'fixtures', 'yt-search-flat.json'), 'utf8');

describe('search address and arguments', () => {
  it('builds the same filter value YouTube uses for "this week, videos, by view count"', () => {
    expect(searchFilter('week')).toBe('CAMSBAgDEAE');
  });

  it('only the upload-date number changes between periods', () => {
    const bytes = (p: 'today' | 'week' | 'month') => [...atob(searchFilter(p))].map((c) => c.charCodeAt(0));
    expect(bytes('today')).toEqual([8, 3, 18, 4, 8, 2, 16, 1]);
    expect(bytes('week')).toEqual([8, 3, 18, 4, 8, 3, 16, 1]);
    expect(bytes('month')).toEqual([8, 3, 18, 4, 8, 4, 16, 1]);
  });

  it('encodes the topic safely in the URL', () => {
    const u = new URL(searchUrl('rock & roll?', 'week'));
    expect(u.origin + u.pathname).toBe('https://www.youtube.com/results');
    expect(u.searchParams.get('search_query')).toBe('rock & roll?');
    expect(u.searchParams.get('sp')).toBe('CAMSBAgDEAE');
  });

  it('asks for 12 items per page, list only, with the URL after "--"', () => {
    expect(searchArgs('podcast', 'week', 0).slice(0, 6)).toEqual(['-J', '--flat-playlist', '--no-warnings', '--playlist-items', '1-12', '--']);
    expect(searchArgs('podcast', 'week', 1)[4]).toBe('13-24');
    expect(searchArgs('podcast', 'week', 2)[4]).toBe('25-36');
    // A topic that looks like an option can't become one: it's inside the URL, after "--".
    const args = searchArgs('--exec calc', 'week', 0);
    expect(args.filter((a) => a.startsWith('--exec'))).toEqual([]);
    expect(args.at(-1)).toContain('search_query=--exec+calc');
  });

  it('cleans topics: trims, collapses spaces, caps the length, rejects empty', () => {
    expect(cleanTopic('  rocket   league ')).toBe('rocket league');
    expect(cleanTopic('x'.repeat(60))).toHaveLength(40);
    expect(cleanTopic('   ')).toBeNull();
    expect(cleanTopic(42)).toBeNull();
  });
});

describe('parsing a real search result', () => {
  const page = parseSearch(fixture);

  it('keeps the real videos and drops the "Podcasts" shelf link', () => {
    const raw = JSON.parse(fixture).entries as Array<{ id?: string }>;
    expect(raw[0].id).toBeUndefined(); // the shelf link has no video ID
    expect(page.videos).toHaveLength(12);
    for (const v of page.videos) {
      expect(v.id).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(v.url).toBe(`https://www.youtube.com/watch?v=${v.id}`);
      expect(v.thumbnail).toBe(`https://i.ytimg.com/vi/${v.id}/mqdefault.jpg`);
      expect(v.duration).toBeGreaterThanOrEqual(60);
    }
    expect(page.hasMore).toBe(true);
  });

  it('reads title, channel, length and views', () => {
    expect(page.videos.find((v) => v.id === '4Unch--PmW0')).toMatchObject({
      title: "Billionaire's WARNING: The AI Bubble Is A Massive Lie! | Steve Eisman",
      channel: 'The Diary Of A CEO and Steve Eisman',
      duration: 5639,
      wasLive: false,
    });
    expect(page.videos[0].views).toBeGreaterThan(1000);
  });

  it('marks finished live streams', () => {
    expect(page.videos.filter((v) => v.wasLive)).toHaveLength(1);
  });
});

describe('filtering', () => {
  const entry = (over: Record<string, unknown>) => ({ ie_key: 'Youtube', id: 'abcdefghijk', url: 'https://www.youtube.com/watch?v=abcdefghijk', title: 'T', duration: 600, view_count: 5, ...over });
  const parse = (...entries: unknown[]) => parseSearch(JSON.stringify({ entries }));

  it.each([
    ['a Short (under a minute)', { duration: 45 }],
    ['a /shorts/ link', { url: 'https://www.youtube.com/shorts/abcdefghijk' }],
    ['a stream that is live now', { live_status: 'is_live' }],
    ['an upcoming premiere', { live_status: 'is_upcoming' }],
    ['a stream still being processed', { live_status: 'post_live' }],
    ['a channel', { id: 'UCIh7PDUAP226Pa_NtjN9Jqw', url: 'https://www.youtube.com/channel/UCIh7PDUAP226Pa_NtjN9Jqw' }],
    ['a playlist', { id: 'PLabcdefghijklmnop', url: 'https://www.youtube.com/playlist?list=PLabcdefghijklmnop' }],
    ['an entry with no ID', { id: undefined }],
  ])('skips %s', (_name, over) => {
    expect(parse(entry(over)).videos).toEqual([]);
  });

  it('keeps a video with unknown length or views, and fills in a missing title', () => {
    const [v] = parse(entry({ duration: null, view_count: null, title: '  ' })).videos;
    expect(v).toMatchObject({ duration: null, views: null, title: 'abcdefghijk' });
  });

  it('a short page means there is nothing more to load', () => {
    expect(parse(entry({})).hasMore).toBe(false);
    expect(parse(...Array.from({ length: PAGE_SIZE }, () => entry({}))).hasMore).toBe(true);
  });

  it('unreadable output gives an "update yt-dlp" error', () => {
    expect(() => parseSearch('<html>')).toThrow(/unreadable/);
    expect(parseSearch('{}')).toEqual({ videos: [], hasMore: false });
  });
});

describe('pages and display', () => {
  const v = (id: string) => ({ id, url: '', title: id, channel: '', duration: 100, views: 1, thumbnail: '', wasLive: false }) as TrendingVideo;

  it('"More" adds only videos not already shown (YouTube pages overlap)', () => {
    // Seen for real: 7OZBC90_4nA was on both page 1 and page 2 of the same search.
    expect(mergePages([v('a'), v('b')], [v('b'), v('c'), v('c')]).map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });

  it.each([
    [null, ''], [1, '1 view'], [999, '999 views'], [1_500, '2K views'], [3_633_031, '3.6M views'], [12_000_000, '12M views'], [2_100_000_000, '2.1B views'],
  ])('formats %s as %j', (n, s) => {
    expect(formatViews(n)).toBe(s);
  });
});

describe('trending settings', () => {
  it('defaults: the seven topics, this week, the first topic', () => {
    const d = defaultSettings();
    expect(d.trendingTopics).toEqual(DEFAULT_TOPICS);
    expect(d.trendingPeriod).toBe('week');
    expect(d.lastTrendingTopic).toBe('Podcast');
  });

  it('cleans the topic list: trims, removes duplicates (any case), max 12, falls back when empty', () => {
    expect(normalizeTopics([' Chess ', 'chess', '', 'Cooking', 7])).toEqual(['Chess', 'Cooking']);
    expect(normalizeTopics(Array.from({ length: 20 }, (_, i) => `t${i}`))).toHaveLength(12);
    expect(normalizeTopics([' ', ''])).toEqual(DEFAULT_TOPICS);
    expect(normalizeTopics('Chess')).toEqual(DEFAULT_TOPICS);
  });

  it('rejects bad values from a settings file', () => {
    const s = normalizeSettings({ trendingTopics: ['Chess'], trendingPeriod: 'decade', lastTrendingTopic: '   ' });
    expect(s.trendingTopics).toEqual(['Chess']);
    expect(s.trendingPeriod).toBe('week');
    expect(s.lastTrendingTopic).toBe('Podcast');
  });
});
