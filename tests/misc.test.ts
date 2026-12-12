import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RmsAccumulator } from '../src/core/audio';
import { classifyYtDlpError } from '../src/core/errors';
import { estimateSize, parseInfo } from '../src/core/metadata';
import { normalizeSegments } from '../src/core/pipeline';
import { normalizeSettings, SettingsStore } from '../src/core/settings';

describe('error messages (FR-16)', () => {
  it.each([
    ['ERROR: [youtube] abc: Private video. Sign in if you\'ve been granted access', 'PRIVATE'],
    ['ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate for some users.', 'AGE_RESTRICTED'],
    ['ERROR: [youtube] abc: The uploader has not made this video available in your country', 'REGION_LOCKED'],
    ['ERROR: [youtube] abc: This live event will begin in 3 hours.', 'LIVE_IN_PROGRESS'],
    ['ERROR: Unable to download API page: <urlopen error [Errno 11001] getaddrinfo failed>', 'NO_NETWORK'],
    ['ERROR: [youtube] abc: Video unavailable. This video has been removed by the uploader', 'UNAVAILABLE'],
    ['ERROR: [youtube] abc: Some new nsig extraction failure', 'EXTRACTION_FAILED'],
  ])('%s → %s', (stderr, code) => {
    expect(classifyYtDlpError(stderr).code).toBe(code);
  });

  it('extraction failures suggest updating yt-dlp', () => {
    expect(classifyYtDlpError('ERROR: weird').hint).toMatch(/update/i);
    expect(classifyYtDlpError('ERROR: weird', 'download').code).toBe('DOWNLOAD_FAILED');
  });
});

describe('metadata parsing (FR-4)', () => {
  const raw = {
    id: 'dQw4w9WgXcQ', title: 'T', duration: 213, thumbnail: 'https://i.ytimg.com/x.jpg', uploader: 'U',
    heatmap: [{ start_time: 0, end_time: 2.13, value: 1 }, { start_time: 2.13, end_time: 4.26, value: 0.4 }],
    chapters: [{ start_time: 0, end_time: 100, title: 'Intro' }],
    formats: [
      { format_id: '137', vcodec: 'avc1', acodec: 'none', height: 1080, filesize: 50e6 },
      { format_id: '313', vcodec: 'vp9', acodec: 'none', height: 2160, filesize: 300e6 },
      { format_id: '140', vcodec: 'none', acodec: 'mp4a', tbr: 128, filesize: 3e6 },
    ],
  };

  it('parses heatmap, chapters and size estimate', () => {
    const info = parseInfo(JSON.stringify(raw), 1080);
    expect(info.heatmap).toEqual([{ start: 0, end: 2.13, value: 1 }, { start: 2.13, end: 4.26, value: 0.4 }]);
    expect(info.chapters).toEqual([{ start: 0, end: 100, title: 'Intro' }]);
    expect(info.estimatedSize).toBe(53e6);
    expect(estimateSize(raw.formats, 213, 2160)).toBe(303e6);
  });

  it('handles a missing heatmap and rejects live streams / playlists', () => {
    expect(parseInfo(JSON.stringify({ ...raw, heatmap: null })).heatmap).toEqual([]);
    expect(() => parseInfo(JSON.stringify({ ...raw, live_status: 'is_live' }))).toThrow(/live/);
    expect(() => parseInfo(JSON.stringify({ _type: 'playlist', id: 'x' }))).toThrow(/Playlists/);
    expect(() => parseInfo('not json')).toThrow();
  });
});

describe('settings (FR-17, FR-18)', () => {
  it('validates untrusted values', () => {
    const s = normalizeSettings({ targetLength: 'x', downloadMode: 'evil', crossfadeDuration: 99, padding: -3, keepSource: true });
    expect(s.targetLength).toBe(60);
    expect(s.downloadMode).toBe('sections');
    expect(s.crossfadeDuration).toBe(2);
    expect(s.padding).toBe(0);
    expect(s.keepSource).toBe(true);
  });

  it('caption settings default to on and are validated', () => {
    const d = normalizeSettings({});
    expect(d).toMatchObject({ captions: true, captionSize: 'medium', captionPosition: 'bottom' });
    const s = normalizeSettings({ captions: 'no', captionSize: 'giant', captionPosition: 'top' });
    expect(s).toMatchObject({ captions: true, captionSize: 'medium', captionPosition: 'top' });
    expect(normalizeSettings({ captions: false }).captions).toBe(false);
  });

  it('sentence snapping defaults to on, ±2s, and the shift is clamped', () => {
    expect(normalizeSettings({})).toMatchObject({ snapToSentences: true, snapMaxShift: 2 });
    expect(normalizeSettings({ snapMaxShift: 30 }).snapMaxShift).toBe(5);
    expect(normalizeSettings({ snapMaxShift: 0 }).snapMaxShift).toBe(0.5);
  });

  it('persists to a JSON file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clip-settings-'));
    try {
      const file = join(dir, 'sub', 'settings.json');
      new SettingsStore(file).update({ targetLength: 90, exportMode: 'both' });
      const s = new SettingsStore(file).get();
      expect(s.targetLength).toBe(90);
      expect(s.exportMode).toBe('both');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('segment normalization (FR-8)', () => {
  it('clamps, sorts, merges overlaps and drops slivers', () => {
    const out = normalizeSegments(
      [
        { start: 50, end: 60, score: 1 },
        { start: -5, end: 10, score: 1 },
        { start: 55, end: 70, score: 1 },
        { start: 80, end: 80.2, score: 1 },
        { start: 95, end: 120, score: 1 },
      ],
      100,
    );
    expect(out).toEqual([
      { start: 0, end: 10, score: 1 },
      { start: 50, end: 70, score: 1 },
      { start: 95, end: 100, score: 1 },
    ]);
  });
});

describe('audio RMS', () => {
  it('computes per-second RMS across chunk boundaries', () => {
    const rate = 100;
    const acc = new RmsAccumulator(rate);
    const buf = Buffer.alloc(rate * 2 * 2);
    for (let i = 0; i < rate; i++) buf.writeInt16LE(16384, i * 2); // second 1: 0.5 amplitude
    // second 2: silence
    acc.push(buf.subarray(0, 37)); // odd split
    acc.push(buf.subarray(37));
    const v = acc.finish();
    expect(v).toHaveLength(2);
    expect(v[0]).toBeCloseTo(0.5, 5);
    expect(v[1]).toBe(0);
  });
});
