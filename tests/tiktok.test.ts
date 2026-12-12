// Post to TikTok (FR-41..FR-47): pure helpers, token storage, and the whole login → upload →
// status flow against a fake TikTok server on 127.0.0.1 (tests/fakeTikTok.ts). No real network.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildAuthUrl, buildInitBody, chunkPlan, commercialLabel, consentText, contentRange, EMPTY_FORM, fpsValue, friendlyTikTokError,
  makeCodeVerifier, MAX_CAPTION, parseCreatorInfo, parseStatus, parseTokenResponse, postProblems, privacyChoices, redirectUriFor,
  TikTokError, type CreatorInfo, type PostForm, type TikTokTokens, type VideoFacts,
} from '../src/core/tiktok';
import { codeChallenge, loginWithBrowser, postVideo, TikTokApi, type PostProgress } from '../src/core/tiktokApi';
import { TikTokSession, TokenStore, type Encryptor } from '../src/core/tiktokTokens';
import { startFakeTikTok, type FakeTikTok } from './fakeTikTok';

const MB = 1024 * 1024;
const dir = mkdtempSync(join(tmpdir(), 'clip-tiktok-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const creator: CreatorInfo = {
  nickname: 'Me', username: 'me', avatarUrl: '', privacyOptions: ['PUBLIC_TO_EVERYONE', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'],
  commentDisabled: false, duetDisabled: false, stitchDisabled: false, maxDurationSec: 180,
};
const video: VideoFacts = { duration: 59.5, width: 1080, height: 1920, fps: 30, size: 20 * MB };
const ready: PostForm = { ...EMPTY_FORM, caption: 'hi', privacy: 'SELF_ONLY' };

describe('login link and PKCE', () => {
  it('makes a verifier from allowed characters only, 43–128 long', () => {
    const v = makeCodeVerifier(new Uint8Array(64).map((_, i) => i * 7));
    expect(v).toHaveLength(64);
    expect(v).toMatch(/^[A-Za-z0-9\-._~]+$/);
    expect(() => makeCodeVerifier(new Uint8Array(10))).toThrow();
  });

  it('uses hex SHA-256 for the challenge (TikTok desktop), not base64url', () => {
    expect(codeChallenge('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('builds the authorize URL with every required parameter', () => {
    const u = new URL(buildAuthUrl({ clientKey: 'k', redirectUri: redirectUriFor(5123), state: 's1', challenge: 'c1' }));
    expect(u.origin + u.pathname).toBe('https://www.tiktok.com/v2/auth/authorize/');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_key: 'k', scope: 'user.info.basic,video.publish', response_type: 'code', redirect_uri: 'http://127.0.0.1:5123/callback/',
      state: 's1', code_challenge: 'c1', code_challenge_method: 'S256',
    });
  });

  it('parses tokens into absolute expiry times, and errors into TikTokError', () => {
    const t = parseTokenResponse({ access_token: 'a', refresh_token: 'r', open_id: 'o', scope: 'video.publish', expires_in: 7200, refresh_expires_in: 100 }, 1000);
    expect(t).toEqual({ accessToken: 'a', refreshToken: 'r', openId: 'o', scope: 'video.publish', accessExpiresAt: 7_201_000, refreshExpiresAt: 101_000 });
    expect(() => parseTokenResponse({ error: 'invalid_grant', error_description: 'x' }, 0)).toThrow(TikTokError);
    expect(() => parseTokenResponse({ access_token: 'a' }, 0)).toThrow(/unexpected/);
  });
});

describe('upload chunks (Media Transfer Guide)', () => {
  it.each([
    ['tiny file: one chunk of the whole file', 1000, 1000, 1],
    ['under 10 MB: one chunk', 8 * MB, 8 * MB, 1],
    ['15 MB: one 15 MB chunk (the last chunk takes the leftover)', 15 * MB, 10 * MB, 1],
    ['35 MB + 123 bytes: three chunks, the last one bigger', 35 * MB + 123, 10 * MB, 3],
  ])('%s', (_n, size, chunkSize, count) => {
    const p = chunkPlan(size);
    expect(p.chunkSize).toBe(chunkSize);
    expect(p.count).toBe(count);
    expect(p.count).toBe(Math.floor(size / p.chunkSize)); // TikTok's rule
    // Ranges cover the file exactly once, in order.
    expect(p.ranges[0].first).toBe(0);
    expect(p.ranges.at(-1)!.last).toBe(size - 1);
    p.ranges.slice(1).forEach((r, i) => expect(r.first).toBe(p.ranges[i].last + 1));
    // Every chunk but the last is exactly chunkSize; the last is < 2 × chunkSize (≤ 128 MB).
    p.ranges.slice(0, -1).forEach((r) => expect(r.last - r.first + 1).toBe(p.chunkSize));
    const last = p.ranges.at(-1)!;
    expect(last.last - last.first + 1).toBeLessThan(2 * p.chunkSize + 1);
  });

  it('a 4 GB file stays within 1000 chunks', () => {
    expect(chunkPlan(4 * 1024 * MB).count).toBeLessThanOrEqual(1000);
  });

  it('formats Content-Range', () => {
    expect(contentRange({ first: 0, last: 9 }, 50)).toBe('bytes 0-9/50');
  });

  it('rejects empty files and chunk sizes outside 5–64 MB', () => {
    expect(() => chunkPlan(0)).toThrow();
    expect(() => chunkPlan(100, 4 * MB)).toThrow();
  });
});

describe('the post form', () => {
  it('until audited, offers only "Only me"', () => {
    expect(privacyChoices(creator, false)).toEqual(['SELF_ONLY']);
    expect(privacyChoices(creator, true)).toEqual(creator.privacyOptions);
  });

  it('starts with nothing chosen and every interaction off (TikTok guidelines)', () => {
    expect(EMPTY_FORM.privacy).toBeNull();
    expect([EMPTY_FORM.allowComment, EMPTY_FORM.allowDuet, EMPTY_FORM.allowStitch, EMPTY_FORM.commercial]).toEqual([false, false, false, false]);
    expect(postProblems(EMPTY_FORM, creator, video, false)).toEqual(['Choose who can see the post.']);
  });

  it('a complete private post has no problems', () => {
    expect(postProblems(ready, creator, video, false)).toEqual([]);
  });

  it('refuses public posting while unaudited', () => {
    expect(postProblems({ ...ready, privacy: 'PUBLIC_TO_EVERYONE' }, creator, video, false)[0]).toMatch(/isn't available/);
    expect(postProblems({ ...ready, privacy: 'PUBLIC_TO_EVERYONE' }, creator, video, true)).toEqual([]);
  });

  it('checks caption length, commercial choices, branded+private, and the video', () => {
    const p = (f: Partial<PostForm>, v: Partial<VideoFacts> = {}) => postProblems({ ...ready, ...f }, creator, { ...video, ...v }, true);
    expect(p({ caption: 'x'.repeat(MAX_CAPTION + 1) })[0]).toMatch(/too long/);
    expect(p({ commercial: true })[0]).toMatch(/Your brand/);
    expect(p({ commercial: true, yourBrand: true })).toEqual([]);
    expect(p({ commercial: true, brandedContent: true })[0]).toMatch(/Branded content can't be private/);
    expect(p({ commercial: true, brandedContent: true, privacy: 'PUBLIC_TO_EVERYONE' })).toEqual([]);
    expect(p({}, { duration: 200 })[0]).toMatch(/up to 180s/);
    expect(p({}, { width: 320, height: 568 })[0]).toMatch(/too small/);
    expect(p({}, { fps: 15 })[0]).toMatch(/23–60/);
  });

  it('shows the right consent line and label', () => {
    expect(consentText(ready)).toBe("By posting, you agree to TikTok's Music Usage Confirmation.");
    expect(consentText({ commercial: true, brandedContent: true })).toMatch(/Branded Content Policy and Music Usage/);
    expect(commercialLabel({ commercial: false, yourBrand: true, brandedContent: false })).toBeNull();
    expect(commercialLabel({ commercial: true, yourBrand: true, brandedContent: false })).toMatch(/Promotional content/);
    expect(commercialLabel({ commercial: true, yourBrand: true, brandedContent: true })).toMatch(/Paid partnership/);
  });

  it('builds the init body: switches turn into disable_* flags', () => {
    const b = buildInitBody({ ...ready, allowComment: true, privacy: 'SELF_ONLY' }, 15 * MB, chunkPlan(15 * MB));
    expect(b).toEqual({
      post_info: { title: 'hi', privacy_level: 'SELF_ONLY', disable_comment: false, disable_duet: true, disable_stitch: true, brand_organic_toggle: false, brand_content_toggle: false },
      source_info: { source: 'FILE_UPLOAD', video_size: 15 * MB, chunk_size: 10 * MB, total_chunk_count: 1 },
    });
  });

  it('parses creator info, skipping unknown privacy values', () => {
    const c = parseCreatorInfo({ creator_nickname: 'N', privacy_level_options: ['SELF_ONLY', 'SOMETHING_NEW'], stitch_disabled: true, max_video_post_duration_sec: 600 });
    expect(c.privacyOptions).toEqual(['SELF_ONLY']);
    expect(c.stitchDisabled).toBe(true);
    expect(c.maxDurationSec).toBe(600);
  });

  it('reads status, frame rates and error messages', () => {
    expect(parseStatus({ status: 'FAILED', fail_reason: 'frame_rate_check_failed' })).toEqual({ state: 'FAILED', failReason: 'frame_rate_check_failed', postIds: [] });
    expect(fpsValue('30000/1001')).toBeCloseTo(29.97, 2);
    expect(fpsValue('bad')).toBe(0);
    expect(friendlyTikTokError('unaudited_client_can_only_post_to_private_accounts')).toMatch(/set to private/);
    expect(friendlyTikTokError('brand_new_code', 'detail')).toBe('TikTok returned an error (brand_new_code): detail');
    expect(new TikTokError('access_token_invalid').needsReconnect).toBe(true);
    expect(new TikTokError('rate_limit_exceeded').needsReconnect).toBe(false);
  });
});

/** Stand-in for Electron safeStorage: "encrypts" by XOR so plain text never appears in the file. */
const fakeCrypto = (available = true): Encryptor => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.concat([Buffer.from('ENC:'), Buffer.from(s).map((b) => b ^ 0x5a)]),
  decryptString: (b) => {
    if (b.subarray(0, 4).toString() !== 'ENC:') throw new Error('not ours');
    return Buffer.from(b.subarray(4)).map((x) => x ^ 0x5a).toString();
  },
});

const tokens = (over: Partial<TikTokTokens> = {}): TikTokTokens => ({
  accessToken: 'secret-access', refreshToken: 'secret-refresh', openId: 'o', scope: 'video.publish',
  accessExpiresAt: Date.now() + 3_600_000, refreshExpiresAt: Date.now() + 86_400_000, ...over,
});

describe('token storage (safeStorage)', () => {
  let n = 0;
  const file = () => join(dir, `login-${++n}.enc`);

  it('never writes tokens in plain text, and reads them back', () => {
    const f = file();
    const s = new TokenStore(f, fakeCrypto());
    s.save(tokens());
    const raw = readFileSync(f).toString('latin1');
    expect(raw).not.toContain('secret-access');
    expect(raw).not.toContain('secret-refresh');
    expect(s.load()?.accessToken).toBe('secret-access');
    s.clear();
    expect(s.load()).toBeNull();
  });

  it('refuses to save when encryption is unavailable (no plain-text fallback)', () => {
    const f = file();
    expect(() => new TokenStore(f, fakeCrypto(false)).save(tokens())).toThrow(/securely/);
    expect(() => readFileSync(f)).toThrow();
  });

  it('a file it cannot decrypt counts as logged out, and is removed', () => {
    const f = file();
    writeFileSync(f, 'garbage');
    expect(new TokenStore(f, fakeCrypto()).load()).toBeNull();
    expect(() => readFileSync(f)).toThrow();
  });

  it('refreshes an expiring access token once, even for two calls at the same time, and saves the new pair', async () => {
    const s = new TokenStore(file(), fakeCrypto());
    s.save(tokens({ accessExpiresAt: Date.now() + 60_000 })); // inside the 5-minute margin
    let calls = 0;
    const session = new TikTokSession(s, async (rt) => {
      calls++;
      expect(rt).toBe('secret-refresh');
      return tokens({ accessToken: 'new-access', refreshToken: 'new-refresh' });
    });
    expect(await Promise.all([session.accessToken(), session.accessToken()])).toEqual(['new-access', 'new-access']);
    expect(calls).toBe(1);
    expect(s.load()?.refreshToken).toBe('new-refresh');
  });

  it('an expired refresh token, or a rejected refresh, means "connect again"', async () => {
    const s1 = new TokenStore(file(), fakeCrypto());
    s1.save(tokens({ refreshExpiresAt: Date.now() - 1 }));
    await expect(new TikTokSession(s1, async () => tokens()).accessToken()).rejects.toMatchObject({ code: 'TIKTOK_NOT_CONNECTED' });
    expect(s1.load()).toBeNull();

    const s2 = new TokenStore(file(), fakeCrypto());
    s2.save(tokens({ accessExpiresAt: 0 }));
    const session = new TikTokSession(s2, async () => { throw new TikTokError('invalid_grant'); });
    await expect(session.accessToken()).rejects.toMatchObject({ code: 'TIKTOK_NOT_CONNECTED' });
    expect(s2.load()).toBeNull();
  });
});

describe('the whole flow against a fake TikTok', () => {
  let fake: FakeTikTok;
  let api: TikTokApi;
  beforeEach(async () => {
    fake = await startFakeTikTok();
    api = new TikTokApi({ clientKey: 'test-key', clientSecret: 'test-secret', apiBase: fake.url });
  });
  afterEach(() => fake.close());

  /** Plays the browser: follows the login page's redirect back to the app's local server. */
  const browser = async (url: string) => {
    expect(url.startsWith(`${fake.url}/v2/auth/authorize/`)).toBe(true);
    const r = await fetch(url, { redirect: 'manual' });
    const back = r.headers.get('location')!;
    expect(back).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback\/\?/);
    const page = await fetch(back);
    expect(await page.text()).toContain('Connected to TikTok');
  };

  it('logs in with PKCE through the local callback, then refreshes with rotation', async () => {
    const t = await loginWithBrowser(api, { clientKey: 'test-key', authUrl: `${fake.url}/v2/auth/authorize/` }, { openBrowser: browser });
    expect(t.accessToken).toBe('at-1');
    expect(t.scope).toContain('video.publish');
    expect(fake.seen.challenge).toMatch(/^[0-9a-f]{64}$/); // hex SHA-256

    const t2 = await api.refresh(t.refreshToken);
    expect(t2.refreshToken).toBe('rt-2');
    // The old refresh token no longer works (TikTok rotates them).
    await expect(api.refresh(t.refreshToken)).rejects.toMatchObject({ code: 'invalid_grant', needsReconnect: true });
  });

  it('rejects a callback with the wrong state, and reports a denied login', async () => {
    const attempt = loginWithBrowser(api, { clientKey: 'test-key', authUrl: `${fake.url}/v2/auth/authorize/` }, {
      openBrowser: async (url) => {
        const back = new URL((await fetch(url, { redirect: 'manual' })).headers.get('location')!);
        const forged = new URL(back);
        forged.searchParams.set('state', 'forged');
        expect((await fetch(forged)).status).toBe(400); // ignored, still waiting
        back.searchParams.delete('code');
        back.searchParams.set('error', 'access_denied');
        await fetch(back);
      },
    });
    await expect(attempt).rejects.toMatchObject({ code: 'access_denied' });
  });

  it('times out if the user never finishes logging in, and frees the port', async () => {
    await expect(loginWithBrowser(api, { clientKey: 'test-key' }, { openBrowser: () => {}, timeoutMs: 200 })).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('posts a 25 MB video: init, two chunks in order (the last one takes the leftover), processing, published', async () => {
    await loginWithBrowser(api, { clientKey: 'test-key', authUrl: `${fake.url}/v2/auth/authorize/` }, { openBrowser: browser });
    const file = join(dir, 'clip.mp4');
    const size = 25 * MB + 7;
    writeFileSync(file, Buffer.alloc(size, 1));
    const creatorInfo = await api.creatorInfo(fake.tokens.access);
    expect(creatorInfo.nickname).toBe('Test Creator');
    expect(creatorInfo.stitchDisabled).toBe(true);

    const progress: PostProgress[] = [];
    const r = await postVideo(api, async () => fake.tokens.access, {
      file, size, form: { ...ready, privacy: 'SELF_ONLY' }, onProgress: (p) => progress.push(p), pollMs: 5,
    });
    expect(r.state).toBe('PUBLISH_COMPLETE');
    expect(fake.seen.contentRanges).toEqual([
      `bytes 0-${10 * MB - 1}/${size}`,
      `bytes ${10 * MB}-${size - 1}/${size}`,
    ]);
    expect(fake.seen.uploadedBytes).toBe(size);
    expect(progress.filter((p) => p.stage === 'uploading').map((p) => p.percent)).toEqual([0, 40, 100]);
    expect(progress.at(-1)?.stage).toBe('processing');
  });

  it('an unaudited app posting publicly gets the plain-language "set your account to private" error', async () => {
    await loginWithBrowser(api, { clientKey: 'test-key', authUrl: `${fake.url}/v2/auth/authorize/` }, { openBrowser: browser });
    const file = join(dir, 'small.mp4');
    writeFileSync(file, Buffer.alloc(1000));
    await expect(postVideo(api, async () => fake.tokens.access, { file, size: 1000, form: { ...ready, privacy: 'PUBLIC_TO_EVERYONE' }, onProgress: () => {} }))
      .rejects.toThrow(/must be set to private/);
  });

  it('reports a failed publish with TikTok\'s reason', async () => {
    await fake.close();
    fake = await startFakeTikTok({ failReason: 'frame_rate_check_failed' });
    api = new TikTokApi({ clientKey: 'test-key', clientSecret: 'test-secret', apiBase: fake.url });
    await loginWithBrowser(api, { clientKey: 'test-key', authUrl: `${fake.url}/v2/auth/authorize/` }, { openBrowser: browser });
    const file = join(dir, 'small2.mp4');
    writeFileSync(file, Buffer.alloc(2000));
    await expect(postVideo(api, async () => fake.tokens.access, { file, size: 2000, form: { ...ready, privacy: 'SELF_ONLY' }, onProgress: () => {}, pollMs: 5 }))
      .rejects.toThrow(/frame rate/);
  });

  it('a wrong client secret gives a clear .env hint', async () => {
    const bad = new TikTokApi({ clientKey: 'test-key', clientSecret: 'nope', apiBase: fake.url });
    await expect(bad.refresh('x')).rejects.toThrow(/TIKTOK_CLIENT_SECRET/);
  });

  it('an invalid access token asks the user to reconnect', async () => {
    await expect(api.creatorInfo('wrong')).rejects.toMatchObject({ code: 'access_token_invalid', needsReconnect: true });
  });

  it('cancelling during the upload stops it', async () => {
    await loginWithBrowser(api, { clientKey: 'test-key', authUrl: `${fake.url}/v2/auth/authorize/` }, { openBrowser: browser });
    const file = join(dir, 'cancel.mp4');
    writeFileSync(file, Buffer.alloc(30 * MB));
    const ac = new AbortController();
    const p = postVideo(api, async () => fake.tokens.access, {
      file, size: 30 * MB, form: { ...ready, privacy: 'SELF_ONLY' }, signal: ac.signal,
      onProgress: (pr) => { if (pr.stage === 'uploading' && (pr.percent ?? 0) > 0) ac.abort(); },
    });
    await expect(p).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(fake.seen.uploadedBytes).toBeLessThan(30 * MB);
  });
});

// Sanity check that the test's own hex expectation matches Node's.
it('hex sha256 helper agrees with node:crypto', () => {
  expect(codeChallenge('xyz')).toBe(createHash('sha256').update('xyz').digest('hex'));
});
