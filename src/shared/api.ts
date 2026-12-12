// The IPC surface exposed to the renderer via the preload script.
import type { AnalysisResult, AppErrorInfo, ExportRequest, ExportResult, JobProgress, Settings } from '../core/types';
import type { CreatorInfo, PostForm, PrivacyLevel, VideoFacts } from '../core/tiktok';
import type { TrendingPage, TrendingPeriod } from '../core/discover';
import type { PostProgress, PostResult } from '../core/tiktokApi';

export interface TikTokStatus {
  /** TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET were found in a .env file. */
  configured: boolean;
  connected: boolean;
  /** TIKTOK_AUDITED=1 in .env: the app passed TikTok's review, so public posting is allowed. */
  audited: boolean;
  /** Where the app looks for .env (shown in the setup hint). */
  envPaths: string[];
}

/** Everything the "Post to TikTok" panel needs before the user fills it in. */
export interface TikTokPrepared {
  creator: CreatorInfo;
  privacyChoices: PrivacyLevel[];
  video: VideoFacts;
  /** clip-media:// address the panel's <video> preview can play. */
  previewUrl: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: AppErrorInfo };

export interface BinaryStatus {
  ytdlp: { path: string | null; version: string | null };
  ffmpeg: { path: string | null; version: string | null };
  ffprobe: { path: string | null };
  /** whisper.cpp for captions: null if the program or its model is missing. */
  whisper: { path: string; model: string } | null;
}

export interface ClipApi {
  getSettings(): Promise<Settings>;
  updateSettings(patch: Partial<Settings>): Promise<Settings>;
  analyze(url: string): Promise<Result<AnalysisResult>>;
  exportClip(req: ExportRequest): Promise<Result<ExportResult>>;
  cancel(): Promise<boolean>;
  pickFolder(current?: string): Promise<string | null>;
  openPath(path: string): Promise<void>;
  showInFolder(path: string): Promise<void>;
  openOnYouTube(videoId: string, seconds: number): Promise<void>;
  binaryStatus(): Promise<BinaryStatus>;
  updateYtDlp(): Promise<Result<{ version: string; output: string }>>;
  onProgress(cb: (p: JobProgress) => void): () => void;

  // Trending tab (FR-48..FR-52). A new request cancels the previous one (it then resolves CANCELLED).
  listTrending(topic: string, period: TrendingPeriod, page: number): Promise<Result<TrendingPage>>;

  // TikTok (FR-41..FR-47)
  tiktokStatus(): Promise<TikTokStatus>;
  tiktokConnect(): Promise<Result<TikTokStatus>>;
  tiktokCancelConnect(): Promise<void>;
  tiktokDisconnect(): Promise<TikTokStatus>;
  tiktokPrepare(file: string): Promise<Result<TikTokPrepared>>;
  tiktokPost(file: string, form: PostForm): Promise<Result<PostResult>>;
  tiktokCancelPost(): Promise<void>;
  onTikTokProgress(cb: (p: PostProgress) => void): () => void;
}

declare global {
  interface Window {
    api: ClipApi;
  }
}
