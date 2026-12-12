// Electron wiring for "Post to TikTok" (FR-41..FR-47): reads the app credentials from .env, keeps
// the login in safeStorage, opens the login page in the user's own browser, and runs posts.
// The TikTok logic itself is in src/core/tiktok*.ts.
import { app, ipcMain, net, protocol, safeStorage, shell, type BrowserWindow } from 'electron';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { requireBinaries } from '../core/binaries';
import { AppError, toAppError } from '../core/errors';
import { run } from '../core/proc';
import { parseProbe, probeArgs } from '../core/renderer';
import {
  fpsValue, postProblems, privacyChoices, PRIVACY_LABELS, TikTokError,
  type PostForm, type PrivacyLevel, type VideoFacts,
} from '../core/tiktok';
import { loginWithBrowser, postVideo, TikTokApi } from '../core/tiktokApi';
import { TikTokSession, TokenStore } from '../core/tiktokTokens';
import type { Result, TikTokPrepared, TikTokStatus } from '../shared/api';

// ---------- Credentials from .env ----------

/**
 * Where .env is looked for, first match wins. Packaged apps never contain .env (the installer only
 * includes out/** and package.json), so an installed app reads it from its data folder.
 */
function envPaths(): string[] {
  const paths = [join(app.getPath('userData'), '.env')];
  if (!app.isPackaged) paths.push(join(app.getAppPath(), '.env'), join(process.cwd(), '.env'));
  return [...new Set(paths)];
}

interface Credentials {
  clientKey: string;
  clientSecret: string;
  audited: boolean;
  /** Only in developer test mode (see devFake). */
  apiBase?: string;
  authUrl?: string;
}

/**
 * Developer test mode: when running from source (never in an installed app) with
 * TIKTOK_DEV_API_BASE set, talk to the fake TikTok server (node tests/fakeTikTok.ts) instead of
 * the real one. Lets you try the whole panel without a TikTok account.
 */
function devFake(): Credentials | null {
  const base = process.env.TIKTOK_DEV_API_BASE;
  if (app.isPackaged || !base) return null;
  return { clientKey: 'test-key', clientSecret: 'test-secret', audited: false, apiBase: base, authUrl: `${base}/v2/auth/authorize/` };
}

/**
 * Read the credentials fresh each time, so editing .env doesn't need a restart. They are kept in
 * a local object, not copied into process.env, so child programs (yt-dlp, ffmpeg) never see them.
 */
function readCredentials(): Credentials | null {
  const dev = devFake();
  if (dev) return dev;
  for (const p of envPaths()) {
    if (!existsSync(p)) continue;
    const env = parseEnv(readFileSync(p, 'utf8'));
    const clientKey = env.TIKTOK_CLIENT_KEY?.trim();
    const clientSecret = env.TIKTOK_CLIENT_SECRET?.trim();
    if (clientKey && clientSecret) return { clientKey, clientSecret, audited: env.TIKTOK_AUDITED?.trim() === '1' };
  }
  return null;
}

function requireCredentials(): Credentials {
  const c = readCredentials();
  if (!c) {
    throw new AppError('TIKTOK_NOT_CONFIGURED', 'TikTok posting is not set up yet.', `Put TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET in ${envPaths()[envPaths().length - 1]} (see README → Post to TikTok).`);
  }
  return c;
}

// ---------- Token storage ----------

const store = () => new TokenStore(join(app.getPath('userData'), devFake() ? 'tiktok-login-devfake.enc' : 'tiktok-login.enc'), safeStorage);

function session(c: Credentials) {
  const api = new TikTokApi(c);
  return { api, session: new TikTokSession(store(), (rt) => api.refresh(rt)) };
}

function status(): TikTokStatus {
  const c = readCredentials();
  return {
    configured: !!c,
    connected: !!c && session(c).session.connected(),
    audited: !!c?.audited,
    envPaths: envPaths(),
  };
}

// ---------- Preview player: serves only files this session exported ----------

export const MEDIA_SCHEME = 'clip-media';

/** Must run before app 'ready'. */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true } }]);
}

const previewUrl = (file: string) => `${MEDIA_SCHEME}://media/${encodeURIComponent(file)}`;

function handleMediaProtocol(producedPaths: Set<string>): void {
  protocol.handle(MEDIA_SCHEME, (req) => {
    const file = decodeURIComponent(new URL(req.url).pathname.slice(1));
    if (!producedPaths.has(file)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString(), { headers: req.headers });
  });
}

// ---------- IPC ----------

/** Turn TikTok's errors into the app's error type, so the UI shows them like any other error. */
function toTikTokAppError(e: unknown): AppError {
  if (e instanceof TikTokError) {
    if (e.needsReconnect) {
      store().clear();
      return new AppError('TIKTOK_NOT_CONNECTED', e.message, 'Click "Connect TikTok" to log in again.', `${e.code} ${e.logId ?? ''}`);
    }
    return new AppError('TIKTOK_FAILED', e.message, undefined, `${e.code} ${e.detail} ${e.logId ?? ''}`);
  }
  return toAppError(e);
}

async function wrap<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    const err = toTikTokAppError(e);
    if (err.code !== 'CANCELLED') console.error('[tiktok]', err.code, err.message, err.detail ?? '');
    return { ok: false, error: err.toInfo() };
  }
}

/** Accept only well-formed form values from the window (never trust IPC input). */
function cleanForm(f: unknown): PostForm {
  const o = (f ?? {}) as Record<string, unknown>;
  const b = (k: string) => o[k] === true;
  const privacy = typeof o.privacy === 'string' && o.privacy in PRIVACY_LABELS ? (o.privacy as PrivacyLevel) : null;
  return {
    caption: typeof o.caption === 'string' ? o.caption : '',
    privacy,
    allowComment: b('allowComment'),
    allowDuet: b('allowDuet'),
    allowStitch: b('allowStitch'),
    commercial: b('commercial'),
    yourBrand: b('yourBrand'),
    brandedContent: b('brandedContent'),
  };
}

export interface TikTokIpcDeps {
  getWin: () => BrowserWindow | null;
  /** Files exported in this session: the only files that may be previewed or posted. */
  producedPaths: Set<string>;
  binDirs: () => string[];
}

export function registerTikTok(deps: TikTokIpcDeps): void {
  handleMediaProtocol(deps.producedPaths);
  let connectAbort: AbortController | null = null;
  let postAbort: AbortController | null = null;

  const checkFile = (file: unknown): string => {
    if (typeof file !== 'string' || !deps.producedPaths.has(file) || extname(file).toLowerCase() !== '.mp4') {
      throw new AppError('TIKTOK_FAILED', 'Only videos exported in this session can be posted.');
    }
    return file;
  };

  const videoFacts = async (file: string): Promise<VideoFacts> => {
    const bins = requireBinaries(deps.binDirs());
    const r = await run(bins.ffprobe, probeArgs(file));
    if (r.code !== 0) throw new AppError('TIKTOK_FAILED', "Couldn't read the video file.", undefined, r.stderr);
    const info = parseProbe(r.stdout);
    return { duration: info.duration, width: info.width, height: info.height, fps: fpsValue(info.fps), size: statSync(file).size };
  };

  ipcMain.handle('tiktok:status', () => status());

  ipcMain.handle('tiktok:connect', () =>
    wrap(async () => {
      const c = requireCredentials();
      connectAbort?.abort();
      connectAbort = new AbortController();
      const { api } = session(c);
      try {
        const tokens = await loginWithBrowser(api, c, {
          // The user's normal browser, on TikTok's real page: they type their password into TikTok, never into this app.
          openBrowser: (url) => shell.openExternal(url),
          signal: connectAbort.signal,
        });
        if (!tokens.scope.split(',').includes('video.publish')) {
          throw new AppError('TIKTOK_FAILED', 'TikTok login worked, but posting permission was not granted.', 'Connect again and allow "Post content to TikTok". Also check that Direct Post is enabled for your developer app.');
        }
        store().save(tokens);
      } finally {
        connectAbort = null;
      }
      deps.getWin()?.focus();
      return status();
    }),
  );

  ipcMain.handle('tiktok:cancelConnect', () => connectAbort?.abort());

  ipcMain.handle('tiktok:disconnect', async () => {
    const c = readCredentials();
    const t = store().load();
    store().clear(); // forget locally first, whatever happens next
    if (c && t) await new TikTokApi(c).revoke(t.accessToken).catch(() => undefined);
    return status();
  });

  ipcMain.handle('tiktok:prepare', (_e, file: unknown) =>
    wrap(async (): Promise<TikTokPrepared> => {
      const f = checkFile(file);
      const c = requireCredentials();
      const { api, session: s } = session(c);
      const creator = await api.creatorInfo(await s.accessToken());
      return { creator, privacyChoices: privacyChoices(creator, c.audited), video: await videoFacts(f), previewUrl: previewUrl(f) };
    }),
  );

  ipcMain.handle('tiktok:post', (_e, file: unknown, rawForm: unknown) =>
    wrap(async () => {
      if (postAbort) throw new AppError('BUSY', 'A post is already in progress.');
      const f = checkFile(file);
      const form = cleanForm(rawForm);
      const c = requireCredentials();
      const { api, session: s } = session(c);
      const send = (p: unknown) => deps.getWin()?.webContents.send('tiktok:progress', p);
      postAbort = new AbortController();
      try {
        send({ stage: 'checking', message: 'Checking with TikTok…' });
        // Ask again right before posting: the account's options or limits may have changed.
        const creator = await api.creatorInfo(await s.accessToken());
        const video = await videoFacts(f);
        const problems = postProblems(form, creator, video, c.audited);
        if (problems.length) throw new AppError('TIKTOK_FAILED', problems.join(' '));
        const result = await postVideo(api, () => s.accessToken(), {
          file: f,
          size: video.size,
          form: { ...form, privacy: form.privacy! },
          onProgress: send,
          signal: postAbort.signal,
        });
        send({
          stage: 'done',
          message: result.state === 'PUBLISH_COMPLETE' ? 'Posted to TikTok.' : 'Uploaded. TikTok is still processing it; check your profile in a few minutes.',
        });
        return result;
      } catch (e) {
        const err = toTikTokAppError(e);
        send({ stage: 'failed', message: err.message });
        throw err;
      } finally {
        postAbort = null;
      }
    }),
  );

  ipcMain.handle('tiktok:cancelPost', () => postAbort?.abort());
}
