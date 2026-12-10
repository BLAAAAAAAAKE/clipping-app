import { describe, expect, it } from 'vitest';
import { parseBatchInput, parseYouTubeUrl } from '../src/core/urls';

const ID = 'dQw4w9WgXcQ';

describe('parseYouTubeUrl — valid (FR-1)', () => {
  it.each([
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?v=${ID}`,
    `http://www.youtube.com/watch?v=${ID}`,
    `www.youtube.com/watch?v=${ID}`,
    `youtube.com/watch?v=${ID}&t=42s`,
    `https://m.youtube.com/watch?v=${ID}`,
    `https://music.youtube.com/watch?v=${ID}`,
    `https://www.youtube.com/watch?feature=share&v=${ID}`,
    `https://www.youtube.com/watch?v=${ID}&list=PLabc123`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?si=abcdef&t=10`,
    `youtu.be/${ID}`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://youtube.com/shorts/${ID}?feature=share`,
    `https://www.youtube.com/live/${ID}`,
    `https://www.youtube.com/live/${ID}?si=x`,
    `   https://youtu.be/${ID}   `,
  ])('%s', (url) => {
    expect(parseYouTubeUrl(url)).toEqual({ ok: true, videoId: ID, url: `https://www.youtube.com/watch?v=${ID}` });
  });
});

describe('parseYouTubeUrl — invalid (FR-2, FR-3)', () => {
  it.each([
    ['', /Paste/],
    ['not a url', /spaces/],
    ['https://www.youtube.com/playlist?list=PL1234567890', /Playlists/],
    ['https://www.youtube.com/watch?list=PL1234567890', /Playlists/],
    ['https://www.youtube.com/channel/UC1234567890', /channel/],
    ['https://www.youtube.com/@SomeCreator', /channel/],
    ['https://www.youtube.com/c/SomeCreator', /channel/],
    ['https://www.youtube.com/user/someone', /channel/],
    ['https://vimeo.com/12345', /Only YouTube/],
    ['https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ', /Only YouTube/],
    ['https://www.youtube.com/watch?v=short', /invalid/],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ$(rm)', /invalid/],
    ['https://youtu.be/', /missing/],
    ['https://www.youtube.com/feed/trending', /Unsupported/],
    ['ftp://youtube.com/watch?v=dQw4w9WgXcQ', /http/],
    ['javascript:alert(1)', /./],
  ])('%s', (url, msg) => {
    const r = parseYouTubeUrl(url);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(msg);
  });
});

describe('parseBatchInput (batch mode)', () => {
  it('accepts lines, spaces and commas; drops duplicates; reports invalid entries', () => {
    const r = parseBatchInput(`https://youtu.be/${ID}
      https://www.youtube.com/watch?v=jNQXAC9IVRw, https://youtu.be/${ID}?t=5
      see:   https://www.youtube.com/playlist?list=PL1
      my notes here

      youtube.com/shorts/abcdefghijk`);
    expect(r.items.map((x) => x.videoId)).toEqual([ID, 'jNQXAC9IVRw', 'abcdefghijk']);
    expect(r.duplicates).toBe(1);
    expect(r.invalid.map((x) => x.input)).toEqual(['https://www.youtube.com/playlist?list=PL1', 'my notes here']);
  });

  it('handles empty input', () => {
    expect(parseBatchInput('  \n ')).toEqual({ items: [], invalid: [], duplicates: 0 });
  });
});
