// TikTok posting helpers (FR-41..FR-47). Pure: no network, no Electron, no clock, no randomness, no
// Node modules — everything they need is passed in, so they're easy to unit test and the app's
// window can use them too (labels, checks, consent text). The network side is in
// tiktokApi.ts, token storage in tiktokTokens.ts, the Electron wiring in src/main/tiktok.ts.
//
// Docs (read 2026-12-11): Login Kit for Desktop, Content Posting API (Direct Post), Media Transfer
// Guide, Content Sharing Guidelines — all on developers.tiktok.com.

export const TIKTOK_AUTH_URL = 'https://www.tiktok.com/v2/auth/authorize/';
export const TIKTOK_API_BASE = 'https://open.tiktokapis.com';
/** video.publish = Direct Post. user.info.basic comes with Login Kit. */
export const TIKTOK_SCOPES = ['user.info.basic', 'video.publish'] as const;
/** Desktop redirect URIs must be localhost/127.0.0.1 with a port; register http://127.0.0.1:*\/callback/ */
export const REDIRECT_PATH = '/callback/';
export const redirectUriFor = (port: number) => `http://127.0.0.1:${port}${REDIRECT_PATH}`;

// ---------- Login (OAuth 2 with PKCE) ----------

const VERIFIER_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';

/**
 * PKCE "code verifier": a random secret the app keeps while the user logs in. Only its hash
 * (the challenge) goes into the login link, so someone who sees the link can't finish the login.
 * `random` must be cryptographically random bytes (crypto.randomBytes); 64 → 64 characters.
 */
export function makeCodeVerifier(random: Uint8Array): string {
  if (random.length < 43 || random.length > 128) throw new Error('A code verifier needs 43–128 random bytes.');
  return Array.from(random, (b) => VERIFIER_CHARS[b % VERIFIER_CHARS.length]).join('');
}

export interface AuthUrlParams {
  clientKey: string;
  redirectUri: string;
  /** Random value echoed back by TikTok; proves the callback belongs to this login attempt. */
  state: string;
  challenge: string;
}

export function buildAuthUrl(p: AuthUrlParams, base = TIKTOK_AUTH_URL): string {
  const u = new URL(base);
  u.searchParams.set('client_key', p.clientKey);
  u.searchParams.set('scope', TIKTOK_SCOPES.join(','));
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('redirect_uri', p.redirectUri);
  u.searchParams.set('state', p.state);
  u.searchParams.set('code_challenge', p.challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

export interface TikTokTokens {
  accessToken: string;
  refreshToken: string;
  openId: string;
  scope: string;
  /** Epoch milliseconds. */
  accessExpiresAt: number;
  refreshExpiresAt: number;
}

/** Turn the token endpoint's JSON into TikTokTokens. Throws TikTokError on an error response. */
export function parseTokenResponse(json: unknown, now: number): TikTokTokens {
  const j = (json ?? {}) as Record<string, unknown>;
  if (typeof j.error === 'string' && j.error) throw new TikTokError(j.error, String(j.error_description ?? ''));
  const { access_token, refresh_token, open_id, scope, expires_in, refresh_expires_in } = j;
  if (typeof access_token !== 'string' || typeof refresh_token !== 'string' || typeof expires_in !== 'number' || typeof refresh_expires_in !== 'number') {
    throw new TikTokError('invalid_response', 'TikTok sent an unexpected login response.');
  }
  return {
    accessToken: access_token,
    refreshToken: refresh_token,
    openId: String(open_id ?? ''),
    scope: String(scope ?? ''),
    accessExpiresAt: now + expires_in * 1000,
    refreshExpiresAt: now + refresh_expires_in * 1000,
  };
}

/** Refresh a few minutes early so a token never expires halfway through an upload. */
export const REFRESH_MARGIN_MS = 5 * 60 * 1000;
export const accessTokenUsable = (t: TikTokTokens, now: number) => t.accessExpiresAt - REFRESH_MARGIN_MS > now;
export const refreshTokenUsable = (t: TikTokTokens, now: number) => t.refreshExpiresAt - 60_000 > now;

// ---------- Creator info and the post form ----------

export type PrivacyLevel = 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'FOLLOWER_OF_CREATOR' | 'SELF_ONLY';

export const PRIVACY_LABELS: Record<PrivacyLevel, string> = {
  PUBLIC_TO_EVERYONE: 'Everyone',
  MUTUAL_FOLLOW_FRIENDS: 'Friends',
  FOLLOWER_OF_CREATOR: 'Followers',
  SELF_ONLY: 'Only me (private)',
};

export interface CreatorInfo {
  nickname: string;
  username: string;
  avatarUrl: string;
  privacyOptions: PrivacyLevel[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxDurationSec: number;
}

export function parseCreatorInfo(data: Record<string, unknown>): CreatorInfo {
  const opts = Array.isArray(data.privacy_level_options) ? data.privacy_level_options : [];
  return {
    nickname: String(data.creator_nickname ?? ''),
    username: String(data.creator_username ?? ''),
    avatarUrl: String(data.creator_avatar_url ?? ''),
    privacyOptions: opts.filter((o): o is PrivacyLevel => typeof o === 'string' && o in PRIVACY_LABELS),
    commentDisabled: data.comment_disabled === true,
    duetDisabled: data.duet_disabled === true,
    stitchDisabled: data.stitch_disabled === true,
    maxDurationSec: typeof data.max_video_post_duration_sec === 'number' ? data.max_video_post_duration_sec : 180,
  };
}

/**
 * Privacy choices to offer. Until TikTok audits the app, it can only post as "Only me" (FR-43),
 * so that is the only choice — the user still has to pick it (TikTok forbids a preselected value).
 */
export function privacyChoices(creator: CreatorInfo, audited: boolean): PrivacyLevel[] {
  return audited ? creator.privacyOptions : creator.privacyOptions.filter((o) => o === 'SELF_ONLY');
}

export const MAX_CAPTION = 2200;

/** What the user filled in on the "Post to TikTok" panel. */
export interface PostForm {
  caption: string;
  /** null = not chosen yet. TikTok's rules: no default value. */
  privacy: PrivacyLevel | null;
  allowComment: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  /** "Disclose commercial content" switch and its two options. */
  commercial: boolean;
  yourBrand: boolean;
  brandedContent: boolean;
}

export const EMPTY_FORM: PostForm = {
  caption: '',
  privacy: null,
  allowComment: false,
  allowDuet: false,
  allowStitch: false,
  commercial: false,
  yourBrand: false,
  brandedContent: false,
};

/** The facts about the video file that TikTok checks (Media Transfer Guide, "Video restrictions"). */
export interface VideoFacts {
  duration: number;
  width: number;
  height: number;
  fps: number;
  size: number;
}

/** "30000/1001" → 29.97 (ffprobe reports frame rates as fractions). */
export function fpsValue(rational: string): number {
  const [n, d] = rational.split('/').map(Number);
  const v = d ? n / d : n;
  return Number.isFinite(v) ? v : 0;
}

export const VIDEO_LIMITS = { minSide: 360, maxSide: 4096, minFps: 23, maxFps: 60, maxBytes: 4 * 1024 ** 3 };

/** Everything that would stop the post, in plain language. Empty list = ready to post. */
export function postProblems(form: PostForm, creator: CreatorInfo, video: VideoFacts, audited: boolean): string[] {
  const out: string[] = [];
  if (!form.privacy) out.push('Choose who can see the post.');
  else if (!privacyChoices(creator, audited).includes(form.privacy)) out.push(`"${PRIVACY_LABELS[form.privacy]}" isn't available for this account.`);
  if (form.caption.length > MAX_CAPTION) out.push(`The caption is too long (${form.caption.length}/${MAX_CAPTION} characters).`);
  if (form.commercial && !form.yourBrand && !form.brandedContent) out.push('Choose "Your brand", "Branded content", or both — or turn off commercial content.');
  if (form.commercial && form.brandedContent && form.privacy === 'SELF_ONLY') out.push("Branded content can't be private. Change the privacy, or turn off \"Branded content\".");
  if (video.duration > creator.maxDurationSec) out.push(`The video is ${Math.ceil(video.duration)}s; this account can post up to ${creator.maxDurationSec}s.`);
  if (Math.min(video.width, video.height) < VIDEO_LIMITS.minSide) out.push(`The video is too small for TikTok (${video.width}×${video.height}; each side must be at least ${VIDEO_LIMITS.minSide}px).`);
  if (Math.max(video.width, video.height) > VIDEO_LIMITS.maxSide) out.push(`The video is too large for TikTok (${video.width}×${video.height}; max ${VIDEO_LIMITS.maxSide}px).`);
  if (video.fps < VIDEO_LIMITS.minFps || video.fps > VIDEO_LIMITS.maxFps) out.push(`TikTok needs 23–60 frames per second; this video has ${Math.round(video.fps)}.`);
  if (video.size > VIDEO_LIMITS.maxBytes) out.push('The file is larger than TikTok\'s 4 GB limit.');
  return out;
}

/** The consent line shown above the Post button (Content Sharing Guidelines). */
export function consentText(form: Pick<PostForm, 'commercial' | 'brandedContent'>): string {
  return form.commercial && form.brandedContent
    ? "By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation."
    : "By posting, you agree to TikTok's Music Usage Confirmation.";
}

/** The label TikTok will add, shown so the user knows before posting. */
export function commercialLabel(form: Pick<PostForm, 'commercial' | 'yourBrand' | 'brandedContent'>): string | null {
  if (!form.commercial) return null;
  if (form.brandedContent) return 'Your video will be labeled "Paid partnership".';
  if (form.yourBrand) return 'Your video will be labeled "Promotional content".';
  return null;
}

// ---------- Upload ----------

export const MIN_CHUNK = 5 * 1024 * 1024;
export const MAX_CHUNK = 64 * 1024 * 1024;
/** We use 10 MB chunks: well inside TikTok's 5–64 MB, and small enough for a useful progress bar. */
export const CHUNK = 10 * 1024 * 1024;

export interface ChunkPlan {
  chunkSize: number;
  count: number;
  /** Inclusive byte ranges, in upload order. */
  ranges: { first: number; last: number }[];
}

/**
 * Split a file into upload chunks the way TikTok expects: count = floor(size / chunkSize), and the
 * last chunk takes the leftover bytes (so it can be up to 2× chunkSize; TikTok allows 128 MB).
 * Files up to one chunk are sent whole.
 */
export function chunkPlan(size: number, chunk = CHUNK): ChunkPlan {
  if (!Number.isInteger(size) || size <= 0) throw new Error('Empty video file.');
  if (chunk < MIN_CHUNK || chunk > MAX_CHUNK) throw new Error('Chunk size must be 5–64 MB.');
  const chunkSize = size <= chunk ? size : chunk;
  const count = Math.floor(size / chunkSize);
  const ranges = Array.from({ length: count }, (_, i) => ({
    first: i * chunkSize,
    last: i === count - 1 ? size - 1 : (i + 1) * chunkSize - 1,
  }));
  return { chunkSize, count, ranges };
}

export const contentRange = (r: { first: number; last: number }, total: number) => `bytes ${r.first}-${r.last}/${total}`;

/** Body of POST /v2/post/publish/video/init/ (Direct Post, file upload). */
export function buildInitBody(form: PostForm & { privacy: PrivacyLevel }, size: number, plan: ChunkPlan) {
  return {
    post_info: {
      title: form.caption,
      privacy_level: form.privacy,
      disable_comment: !form.allowComment,
      disable_duet: !form.allowDuet,
      disable_stitch: !form.allowStitch,
      brand_organic_toggle: form.commercial && form.yourBrand,
      brand_content_toggle: form.commercial && form.brandedContent,
    },
    source_info: {
      source: 'FILE_UPLOAD',
      video_size: size,
      chunk_size: plan.chunkSize,
      total_chunk_count: plan.count,
    },
  };
}

// ---------- Status and errors ----------

export type PublishState = 'PROCESSING_UPLOAD' | 'PROCESSING_DOWNLOAD' | 'SEND_TO_USER_INBOX' | 'PUBLISH_COMPLETE' | 'FAILED';

export interface PublishStatus {
  state: PublishState;
  failReason?: string;
  postIds: string[];
}

export function parseStatus(data: Record<string, unknown>): PublishStatus {
  const ids = data.publicaly_available_post_id; // (sic) TikTok's spelling
  return {
    state: String(data.status ?? 'PROCESSING_UPLOAD') as PublishState,
    failReason: typeof data.fail_reason === 'string' && data.fail_reason ? data.fail_reason : undefined,
    postIds: Array.isArray(ids) ? ids.map(String) : [],
  };
}

/** An error reported by TikTok: `code` is TikTok's own error code, e.g. "rate_limit_exceeded". */
export class TikTokError extends Error {
  constructor(public code: string, public detail = '', public logId?: string) {
    super(friendlyTikTokError(code, detail));
    this.name = 'TikTokError';
  }
  /** Errors that mean "log in again". */
  get needsReconnect(): boolean {
    return ['access_token_invalid', 'scope_not_authorized', 'scope_permission_missed', 'invalid_grant', 'auth_removed'].includes(this.code);
  }
}

const MESSAGES: Record<string, string> = {
  unaudited_client_can_only_post_to_private_accounts:
    'Your TikTok account must be set to private while posting from this app. In TikTok: Profile → ☰ → Settings and privacy → Privacy → Private account. You can switch it back afterwards.',
  reached_active_user_cap: 'This app has reached TikTok\'s limit of accounts posting today (5 for unreviewed apps). Try again tomorrow.',
  spam_risk_too_many_posts: 'TikTok says this account has posted too much today. Try again later.',
  spam_risk_user_banned_from_posting: 'TikTok is not allowing this account to post right now.',
  spam_risk_too_many_pending_share: 'Too many posts are still being processed by TikTok. Wait a few minutes and try again.',
  spam_risk_text: 'TikTok rejected the caption. Try different wording.',
  spam_risk: 'TikTok rejected the post as possible spam.',
  privacy_level_option_mismatch: 'That privacy option isn\'t allowed for this account. Reopen the panel and choose again.',
  rate_limit_exceeded: 'Too many requests to TikTok in a short time. Wait a minute and try again.',
  access_token_invalid: 'Your TikTok login has expired. Connect TikTok again.',
  scope_not_authorized: 'The app doesn\'t have permission to post. Connect TikTok again and allow posting.',
  scope_permission_missed: 'The app doesn\'t have permission to post. Connect TikTok again and allow posting.',
  invalid_grant: 'Your TikTok login is no longer valid. Connect TikTok again.',
  auth_removed: 'Access to your TikTok account was removed. Connect TikTok again.',
  access_denied: 'TikTok login was cancelled.',
  invalid_client: 'TikTok didn\'t accept the app\'s client key/secret. Check TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET in .env.',
  file_format_check_failed: 'TikTok couldn\'t read the video file format.',
  duration_check_failed: 'The video is too long or too short for this TikTok account.',
  frame_rate_check_failed: 'TikTok rejected the video\'s frame rate (it needs 23–60 fps).',
  picture_size_check_failed: 'TikTok rejected the video\'s size (each side must be 360–4096 px).',
  publish_cancelled: 'The post was cancelled.',
  internal: 'TikTok had an internal error. Try again later.',
  url_ownership_unverified: 'TikTok needs the video URL\'s domain to be verified.',
};

export function friendlyTikTokError(code: string, detail = ''): string {
  return MESSAGES[code] ?? `TikTok returned an error${code ? ` (${code})` : ''}${detail ? `: ${detail}` : '.'}`;
}
