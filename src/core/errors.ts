// Readable error messages (FR-16).
import type { AppErrorInfo } from './types';

export type ErrorCode =
  | 'INVALID_URL'
  | 'PRIVATE'
  | 'AGE_RESTRICTED'
  | 'REGION_LOCKED'
  | 'LIVE_IN_PROGRESS'
  | 'UNAVAILABLE'
  | 'NO_NETWORK'
  | 'MISSING_BINARY'
  | 'EXTRACTION_FAILED'
  | 'DOWNLOAD_FAILED'
  | 'PROCESSING_FAILED'
  | 'NOT_WRITABLE'
  | 'DISK_FULL'
  | 'CANCELLED'
  | 'BUSY'
  | 'TIKTOK_NOT_CONFIGURED'
  | 'TIKTOK_NOT_CONNECTED'
  | 'TIKTOK_FAILED'
  | 'UNKNOWN';

export class AppError extends Error {
  constructor(public code: ErrorCode, message: string, public hint?: string, public detail?: string) {
    super(message);
    this.name = 'AppError';
  }
  toInfo(): AppErrorInfo {
    return { code: this.code, message: this.message, hint: this.hint };
  }
}

export const cancelledError = () => new AppError('CANCELLED', 'Cancelled.');

export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  return new AppError('UNKNOWN', msg || 'Something went wrong.');
}

const UPDATE_HINT = 'YouTube changes often. Try updating yt-dlp (Settings → Update yt-dlp), then try again.';

/** Map yt-dlp stderr to a friendly error. */
export function classifyYtDlpError(stderr: string, stage: 'metadata' | 'download' = 'metadata'): AppError {
  const s = stderr || '';
  const detail = s.trim().split(/\r?\n/).filter((l) => /ERROR/i.test(l)).slice(-3).join('\n') || s.trim().slice(-500);
  const has = (re: RegExp) => re.test(s);

  if (has(/private video|this video is private/i))
    return new AppError('PRIVATE', 'This video is private.', 'Only the uploader (and people they invite) can watch it.', detail);
  if (has(/sign in to confirm your age|age[- ]restricted|inappropriate for some users/i))
    return new AppError('AGE_RESTRICTED', 'This video is age-restricted.', 'Age-restricted videos need a signed-in account, which this app doesn\'t use.', detail);
  if (has(/available in your country|blocked it in your country|geo.?restrict/i))
    return new AppError('REGION_LOCKED', 'This video isn\'t available in your region.', undefined, detail);
  if (has(/live event will begin|premieres in|is_upcoming|this live stream (is|has) not|currently live|live stream.*in progress/i))
    return new AppError('LIVE_IN_PROGRESS', 'This is a live stream or premiere that hasn\'t finished yet.', 'Try again after the stream ends and YouTube processes the replay.', detail);
  if (has(/getaddrinfo|name resolution|failed to resolve|network is unreachable|no route to host|timed out|connection (refused|reset)|urlopen error|unable to connect|nodename nor servname/i))
    return new AppError('NO_NETWORK', 'Couldn\'t reach YouTube.', 'Check your internet connection and try again.', detail);
  if (has(/video (is )?unavailable|has been removed|account .* terminated|does not exist|no longer available/i))
    return new AppError('UNAVAILABLE', 'This video is unavailable (it may have been deleted).', undefined, detail);
  if (has(/sign in to confirm you.re not a bot|HTTP Error 429|too many requests/i))
    return new AppError('EXTRACTION_FAILED', 'YouTube is rate-limiting requests.', 'Wait a few minutes and try again. ' + UPDATE_HINT, detail);
  if (stage === 'download')
    return new AppError('DOWNLOAD_FAILED', 'Download failed.', 'Try "Full video" download mode, or ' + UPDATE_HINT.charAt(0).toLowerCase() + UPDATE_HINT.slice(1), detail);
  return new AppError('EXTRACTION_FAILED', 'yt-dlp couldn\'t read this video.', UPDATE_HINT, detail);
}
