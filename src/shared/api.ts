// The IPC surface exposed to the renderer via the preload script.
import type { AnalysisResult, AppErrorInfo, ExportRequest, ExportResult, JobProgress, Settings } from '../core/types';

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
}

declare global {
  interface Window {
    api: ClipApi;
  }
}
