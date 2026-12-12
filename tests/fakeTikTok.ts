// A pretend TikTok for tests: login (authorize → token, PKCE checked), refresh with rotation,
// creator info, Direct Post init, chunked upload and status — on 127.0.0.1, no real network.
// It behaves like an *unaudited* app by default: only SELF_ONLY posts are accepted.
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

export interface FakeOptions {
  clientKey?: string;
  clientSecret?: string;
  /** Unaudited apps can only post SELF_ONLY (default true). */
  unaudited?: boolean;
  /** Make processing end in FAILED with this reason. */
  failReason?: string;
  /** Status polls that say "still processing" before the result (default 1). */
  processingPolls?: number;
  /** Seconds the access token lasts (default 7200). */
  accessSeconds?: number;
  maxDurationSec?: number;
}

export interface FakeTikTok {
  url: string;
  close(): Promise<void>;
  /** What the fake saw — for test assertions. */
  seen: {
    challenge?: string;
    tokenCalls: string[];
    initBodies: Record<string, unknown>[];
    contentRanges: string[];
    uploadedBytes: number;
    revoked: string[];
  };
  tokens: { access: string; refresh: string };
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
};
const apiError = (res: ServerResponse, status: number, code: string, message = '') =>
  json(res, status, { data: {}, error: { code, message, log_id: 'fake-log' } });

async function body(req: IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const c of req) parts.push(c as Buffer);
  return Buffer.concat(parts);
}

export async function startFakeTikTok(o: FakeOptions = {}): Promise<FakeTikTok> {
  const key = o.clientKey ?? 'test-key';
  const secret = o.clientSecret ?? 'test-secret';
  const unaudited = o.unaudited ?? true;
  let n = 0;
  let pendingCode: { code: string; redirectUri: string; challenge: string } | null = null;
  const tokens = { access: '', refresh: '' };
  const seen: FakeTikTok['seen'] = { tokenCalls: [], initBodies: [], contentRanges: [], uploadedBytes: 0, revoked: [] };
  const uploads = new Map<string, { size: number; received: number; polls: number }>();

  const issue = () => {
    n++;
    tokens.access = `at-${n}`;
    tokens.refresh = `rt-${n}`;
    return {
      access_token: tokens.access, refresh_token: tokens.refresh, open_id: 'open-1', scope: 'user.info.basic,video.publish',
      expires_in: o.accessSeconds ?? 7200, refresh_expires_in: 15552000, token_type: 'Bearer',
    };
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const p = url.pathname;

    // The "TikTok login page": instantly approves and redirects back, like a user clicking Authorize.
    if (req.method === 'GET' && p === '/v2/auth/authorize/') {
      const q = url.searchParams;
      if (q.get('client_key') !== key || q.get('code_challenge_method') !== 'S256' || q.get('response_type') !== 'code') {
        res.writeHead(400).end('bad authorize request');
        return;
      }
      seen.challenge = q.get('code_challenge') ?? '';
      pendingCode = { code: `code-${Date.now()}`, redirectUri: q.get('redirect_uri') ?? '', challenge: seen.challenge };
      const back = new URL(pendingCode.redirectUri);
      back.searchParams.set('code', pendingCode.code);
      back.searchParams.set('scopes', q.get('scope') ?? '');
      back.searchParams.set('state', q.get('state') ?? '');
      res.writeHead(302, { Location: back.toString() }).end();
      return;
    }

    if (req.method === 'POST' && p === '/v2/oauth/token/') {
      const f = new URLSearchParams((await body(req)).toString());
      seen.tokenCalls.push(f.get('grant_type') ?? '');
      if (f.get('client_key') !== key || f.get('client_secret') !== secret) return json(res, 401, { error: 'invalid_client', error_description: 'bad client' });
      if (f.get('grant_type') === 'authorization_code') {
        const verifier = f.get('code_verifier') ?? '';
        const ok = pendingCode && f.get('code') === pendingCode.code && f.get('redirect_uri') === pendingCode.redirectUri &&
          createHash('sha256').update(verifier).digest('hex') === pendingCode.challenge;
        pendingCode = null; // codes are single-use
        return ok ? json(res, 200, issue()) : json(res, 400, { error: 'invalid_grant', error_description: 'code/verifier mismatch' });
      }
      if (f.get('grant_type') === 'refresh_token') {
        // Rotation: only the newest refresh token works.
        return f.get('refresh_token') === tokens.refresh ? json(res, 200, issue()) : json(res, 400, { error: 'invalid_grant', error_description: 'old refresh token' });
      }
      return json(res, 400, { error: 'unsupported_grant_type' });
    }

    if (req.method === 'POST' && p === '/v2/oauth/revoke/') {
      seen.revoked.push(new URLSearchParams((await body(req)).toString()).get('token') ?? '');
      return json(res, 200, {});
    }

    if (req.method === 'PUT' && p.startsWith('/upload/')) {
      const id = p.slice('/upload/'.length);
      const up = uploads.get(id);
      if (!up) return void res.writeHead(404).end();
      const range = String(req.headers['content-range'] ?? '');
      seen.contentRanges.push(range);
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
      const data = await body(req);
      if (!m || Number(m[3]) !== up.size || Number(m[1]) !== up.received || Number(m[2]) - Number(m[1]) + 1 !== data.length) {
        return void res.writeHead(416).end();
      }
      up.received += data.length;
      seen.uploadedBytes += data.length;
      return void res.writeHead(up.received === up.size ? 201 : 206).end();
    }

    // Content Posting API: Bearer token required.
    if (req.method === 'POST' && p.startsWith('/v2/post/publish/')) {
      if (req.headers.authorization !== `Bearer ${tokens.access}` || !tokens.access) return apiError(res, 401, 'access_token_invalid', 'bad token');
      const b = JSON.parse((await body(req)).toString() || '{}');
      if (p === '/v2/post/publish/creator_info/query/') {
        return json(res, 200, {
          data: {
            creator_avatar_url: 'https://example.invalid/a.jpg', creator_username: 'tester', creator_nickname: 'Test Creator',
            privacy_level_options: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'],
            comment_disabled: false, duet_disabled: false, stitch_disabled: true, max_video_post_duration_sec: o.maxDurationSec ?? 300,
          },
          error: { code: 'ok', message: '', log_id: 'fake-log' },
        });
      }
      if (p === '/v2/post/publish/video/init/') {
        seen.initBodies.push(b);
        if (unaudited && b.post_info?.privacy_level !== 'SELF_ONLY') return apiError(res, 403, 'unaudited_client_can_only_post_to_private_accounts');
        const s = b.source_info ?? {};
        if (s.source !== 'FILE_UPLOAD' || !(s.video_size > 0) || Math.floor(s.video_size / s.chunk_size) !== s.total_chunk_count) {
          return apiError(res, 400, 'invalid_params', 'bad source_info');
        }
        const id = `v_pub_file~${uploads.size + 1}`;
        uploads.set(id, { size: s.video_size, received: 0, polls: 0 });
        const addr = server.address() as { port: number };
        return json(res, 200, { data: { publish_id: id, upload_url: `http://127.0.0.1:${addr.port}/upload/${encodeURIComponent(id)}` }, error: { code: 'ok', message: '', log_id: 'x' } });
      }
      if (p === '/v2/post/publish/status/fetch/') {
        const up = uploads.get(b.publish_id);
        if (!up) return apiError(res, 400, 'invalid_publish_id');
        up.polls++;
        const status = up.received < up.size || up.polls <= (o.processingPolls ?? 1) ? 'PROCESSING_UPLOAD' : o.failReason ? 'FAILED' : 'PUBLISH_COMPLETE';
        return json(res, 200, {
          data: { status, fail_reason: status === 'FAILED' ? o.failReason : '', publicaly_available_post_id: [], uploaded_bytes: up.received },
          error: { code: 'ok', message: '', log_id: 'x' },
        });
      }
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    tokens,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}

// Run on its own (node tests/fakeTikTok.ts) to try the app's TikTok panel without a real account.
if (process.argv[1]?.replace(/\\/g, '/').endsWith('tests/fakeTikTok.ts')) {
  startFakeTikTok({ processingPolls: 2 }).then((f) => {
    console.log(`Fake TikTok listening on ${f.url} (client key "test-key", secret "test-secret")`);
  });
}
