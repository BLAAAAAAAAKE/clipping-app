// TikTok network calls (FR-42..FR-46): login, account info, upload, status. No Electron here —
// the browser opener, the token store and `fetch` are passed in, so tests can run the whole flow
// against a fake TikTok server on 127.0.0.1.
import { createHash, randomBytes } from 'node:crypto';
import { open } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { AppError } from './errors';
import {
  buildAuthUrl, buildInitBody, chunkPlan, contentRange, makeCodeVerifier, parseCreatorInfo, parseStatus,
  parseTokenResponse, redirectUriFor, REDIRECT_PATH, TIKTOK_API_BASE, TikTokError,
  type CreatorInfo, type PostForm, type PrivacyLevel, type PublishStatus, type TikTokTokens,
} from './tiktok';

/** TikTok's desktop PKCE uses the SHA-256 of the verifier as **hex**, not base64url like most sites. */
export const codeChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('hex');

export interface TikTokConfig {
  clientKey: string;
  clientSecret: string;
  /** Override for tests (the fake server). */
  apiBase?: string;
  authUrl?: string;
  fetch?: typeof fetch;
}

export class TikTokApi {
  private base: string;
  private f: typeof fetch;
  constructor(private cfg: TikTokConfig) {
    this.base = cfg.apiBase ?? TIKTOK_API_BASE;
    this.f = cfg.fetch ?? fetch;
  }

  // --- OAuth token endpoint (form-encoded) ---

  private async tokenCall(params: Record<string, string>): Promise<TikTokTokens> {
    const body = new URLSearchParams({ client_key: this.cfg.clientKey, client_secret: this.cfg.clientSecret, ...params });
    const res = await this.request(`${this.base}/v2/oauth/token/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    return parseTokenResponse(await readJson(res), Date.now());
  }

  exchangeCode(code: string, verifier: string, redirectUri: string): Promise<TikTokTokens> {
    return this.tokenCall({ code, grant_type: 'authorization_code', redirect_uri: redirectUri, code_verifier: verifier });
  }

  refresh(refreshToken: string): Promise<TikTokTokens> {
    return this.tokenCall({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  /** Tell TikTok to cancel the app's access (used by Disconnect). Errors are ignored by the caller. */
  async revoke(accessToken: string): Promise<void> {
    const body = new URLSearchParams({ client_key: this.cfg.clientKey, client_secret: this.cfg.clientSecret, token: accessToken });
    await this.request(`${this.base}/v2/oauth/revoke/`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  }

  // --- Content Posting API (JSON with { data, error }) ---

  private async apiCall(path: string, token: string, body: unknown): Promise<Record<string, unknown>> {
    const res = await this.request(`${this.base}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(body ?? {}),
    });
    const j = (await readJson(res)) as { data?: Record<string, unknown>; error?: { code?: string; message?: string; log_id?: string } };
    const code = j.error?.code ?? (res.ok ? 'ok' : `http_${res.status}`);
    if (code !== 'ok') throw new TikTokError(code, j.error?.message ?? '', j.error?.log_id);
    return j.data ?? {};
  }

  async creatorInfo(token: string): Promise<CreatorInfo> {
    return parseCreatorInfo(await this.apiCall('/v2/post/publish/creator_info/query/', token, {}));
  }

  async initVideo(token: string, body: unknown): Promise<{ publishId: string; uploadUrl: string }> {
    const d = await this.apiCall('/v2/post/publish/video/init/', token, body);
    if (typeof d.publish_id !== 'string' || typeof d.upload_url !== 'string') throw new TikTokError('invalid_response', 'No upload address was returned.');
    return { publishId: d.publish_id, uploadUrl: d.upload_url };
  }

  async status(token: string, publishId: string): Promise<PublishStatus> {
    return parseStatus(await this.apiCall('/v2/post/publish/status/fetch/', token, { publish_id: publishId }));
  }

  /**
   * Upload the file to TikTok's upload URL in chunks, in order. Each chunk is read from disk only
   * when it's sent, so a big file never sits in memory all at once. Server errors (5xx) are retried.
   */
  async upload(uploadUrl: string, file: string, size: number, onProgress: (sentBytes: number) => void, signal?: AbortSignal): Promise<void> {
    const plan = chunkPlan(size);
    const fh = await open(file, 'r');
    try {
      for (const r of plan.ranges) {
        const len = r.last - r.first + 1;
        const buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, r.first);
        for (let attempt = 1; ; attempt++) {
          const res = await this.request(uploadUrl, {
            method: 'PUT',
            // fetch sets Content-Length from the body itself.
            headers: { 'Content-Type': 'video/mp4', 'Content-Range': contentRange(r, size) },
            body: buf,
            signal,
          });
          await res.arrayBuffer().catch(() => undefined); // drain the body
          if (res.ok) break; // 206 = chunk received, 201 = whole file received
          if (res.status >= 500 && attempt < 3) continue;
          if (res.status === 403) throw new TikTokError('upload_expired', 'The upload link expired (they last one hour). Try posting again.');
          throw new TikTokError(`upload_http_${res.status}`, 'TikTok refused part of the upload.');
        }
        onProgress(r.last + 1);
      }
    } finally {
      await fh.close();
    }
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.f(url, init);
    } catch (e) {
      if (init.signal?.aborted) throw new AppError('CANCELLED', 'Cancelled.');
      throw new AppError('NO_NETWORK', "Couldn't reach TikTok.", 'Check your internet connection and try again.', String(e));
    }
  }
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new TikTokError(`http_${res.status}`, 'TikTok sent a response the app could not read.');
  }
}

// ---------- Login in the user's own browser ----------

export interface LoginOptions {
  /** Opens a URL in the user's normal browser (Electron: shell.openExternal). */
  openBrowser: (url: string) => Promise<void> | void;
  signal?: AbortSignal;
  /** Give up if the user doesn't finish logging in. Default 5 minutes. */
  timeoutMs?: number;
}

const PAGE = (msg: string) =>
  `<!doctype html><meta charset="utf-8"><title>Clipping App</title><body style="font-family:system-ui;background:#0f1115;color:#e6e6e6;display:grid;place-items:center;height:90vh"><p style="font-size:18px">${msg}</p></body>`;

/**
 * Log in with TikTok (Login Kit for Desktop):
 *  1. start a tiny web server on 127.0.0.1 at a random free port;
 *  2. open TikTok's login page in the user's browser, with that address as the redirect URI,
 *     a random `state`, and the PKCE challenge;
 *  3. the user logs in and approves on TikTok's own site; TikTok redirects the browser back to
 *     our server with a one-time `code`;
 *  4. check `state`, then swap the code (+ the PKCE verifier) for tokens.
 * The server only listens on 127.0.0.1 (not reachable from other computers) and closes afterwards.
 */
export async function loginWithBrowser(api: TikTokApi, cfg: Pick<TikTokConfig, 'clientKey' | 'authUrl'>, o: LoginOptions): Promise<TikTokTokens> {
  const verifier = makeCodeVerifier(randomBytes(64));
  const state = randomBytes(16).toString('hex');
  let server: Server | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = new Promise<{ code: string; redirectUri: string }>((resolve, reject) => {
      server = createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (req.method !== 'GET' || url.pathname !== REDIRECT_PATH) {
          res.writeHead(404).end();
          return;
        }
        // Ignore anything that doesn't carry our state: it's not the redirect we're waiting for.
        if (url.searchParams.get('state') !== state) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(PAGE('This login link is not valid. Go back to Clipping App and try again.'));
          return;
        }
        const error = url.searchParams.get('error');
        const code = url.searchParams.get('code');
        if (error || !code) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(PAGE('TikTok login was not completed. You can close this tab.'));
          reject(new TikTokError(error || 'access_denied', url.searchParams.get('error_description') ?? ''));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(PAGE('Connected to TikTok. You can close this tab and go back to Clipping App.'));
        resolve({ code, redirectUri: redirectUriFor((server!.address() as { port: number }).port) });
      });
      server.on('error', reject);
      server.listen(0, '127.0.0.1', async () => {
        const port = (server!.address() as { port: number }).port;
        const authUrl = buildAuthUrl({ clientKey: cfg.clientKey, redirectUri: redirectUriFor(port), state, challenge: codeChallenge(verifier) }, cfg.authUrl);
        try {
          await o.openBrowser(authUrl);
        } catch (e) {
          reject(e);
        }
      });
      timer = setTimeout(() => reject(new AppError('CANCELLED', 'TikTok login timed out. Try Connect again.')), o.timeoutMs ?? 5 * 60_000);
      o.signal?.addEventListener('abort', () => reject(new AppError('CANCELLED', 'TikTok login was cancelled.')), { once: true });
    });
    const { code, redirectUri } = await result;
    return await api.exchangeCode(code, verifier, redirectUri);
  } finally {
    if (timer) clearTimeout(timer);
    server?.closeAllConnections?.();
    server?.close();
  }
}

// ---------- Posting ----------

export type PostStage = 'checking' | 'uploading' | 'processing' | 'done' | 'failed';

export interface PostProgress {
  stage: PostStage;
  /** 0–100 while uploading. */
  percent?: number;
  message: string;
}

export interface PostResult {
  publishId: string;
  state: PublishStatus['state'];
  postIds: string[];
}

export interface PostOptions {
  file: string;
  size: number;
  form: PostForm & { privacy: PrivacyLevel };
  onProgress: (p: PostProgress) => void;
  signal?: AbortSignal;
  /** How often to ask TikTok for the status. TikTok allows 6 requests a minute per token. */
  pollMs?: number;
  /** Stop waiting after this long; the post may still finish on TikTok's side. */
  maxWaitMs?: number;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new AppError('CANCELLED', 'Cancelled.')); }, { once: true });
  });

/** Start a Direct Post, upload the file, and wait until TikTok has published (or failed). */
export async function postVideo(api: TikTokApi, token: () => Promise<string>, o: PostOptions): Promise<PostResult> {
  const plan = chunkPlan(o.size);
  o.onProgress({ stage: 'uploading', percent: 0, message: 'Starting upload…' });
  const { publishId, uploadUrl } = await api.initVideo(await token(), buildInitBody(o.form, o.size, plan));
  await api.upload(uploadUrl, o.file, o.size, (sent) => {
    const percent = Math.round((sent / o.size) * 100);
    o.onProgress({ stage: 'uploading', percent, message: `Uploading… ${percent}%` });
  }, o.signal);

  // After the upload TikTok processes the video; this can take a few minutes (and can't be cancelled from here).
  o.onProgress({ stage: 'processing', message: 'TikTok is processing the video. This can take a few minutes…' });
  const pollMs = o.pollMs ?? 15_000;
  const deadline = Date.now() + (o.maxWaitMs ?? 10 * 60_000);
  for (;;) {
    await sleep(pollMs);
    const s = await api.status(await token(), publishId);
    if (s.state === 'PUBLISH_COMPLETE') return { publishId, state: s.state, postIds: s.postIds };
    if (s.state === 'FAILED') throw new TikTokError(s.failReason ?? 'internal');
    if (Date.now() > deadline) {
      return { publishId, state: s.state, postIds: [] }; // still processing: the caller says "check TikTok"
    }
  }
}
