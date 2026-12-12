// Shared data types (SPEC §6.3). Pure types only — safe to import from the renderer.

export type HeatBucket = { start: number; end: number; value: number }; // value 0..1
export type Segment = { start: number; end: number; score: number };
export type Source = 'heatmap' | 'chapters' | 'audio' | 'even';

export interface Chapter {
  start: number;
  end: number;
  title: string;
}

export interface ClipPlan {
  videoId: string;
  title: string;
  duration: number;
  target: number;
  source: Source;
  segments: Segment[];
  totalLength: number;
  /** Set when the whole video is shorter than the target (FR-7). */
  wholeVideo?: boolean;
}

export type DownloadMode = 'sections' | 'full';
export type Aspect = 'original' | 'vertical';
export type Reframe = 'blur' | 'crop';
export type ExportMode = 'combined' | 'individual' | 'both';

export interface ExportOptions {
  outputDir: string; // chosen via folder picker
  downloadMode: DownloadMode;
  exportMode: ExportMode;
  keepSource: boolean; // only applies to 'full'
}

export interface SelectorOptions {
  target: number;
  /** Shortest segment allowed (s). */
  minSeg: number;
  /** Seconds added before each peak for context. */
  pad: number;
  /** Longest window taken from a single bucket (s). Matters for long videos with wide buckets. */
  maxPick?: number;
  /** Fraction of the video treated as the "intro" (§5.2 step 2). */
  introFraction?: number;
  /** Weight multiplier applied to intro buckets. */
  introWeight?: number;
  /** Ranges closer than this are merged (§5.2 step 5). */
  mergeGap?: number;
}

// --- Captions (FR-25..FR-30) ---

/** One spoken word. Times are seconds in *source-video* time unless a function says otherwise. */
export interface Word {
  start: number;
  end: number;
  text: string;
}

/** A stretch of speech as whisper groups it (usually a sentence or clause). */
export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
  words: Word[];
}

export interface Transcript {
  segments: TranscriptSegment[];
}

export type CaptionSize = 'small' | 'medium' | 'large';
export type CaptionPosition = 'bottom' | 'middle' | 'top';

export interface CaptionOptions {
  enabled: boolean;
  size: CaptionSize;
  position: CaptionPosition;
}

// --- Sentence-aware cuts (FR-33..FR-36) ---

export interface SnapOptions {
  enabled: boolean;
  /** Furthest a cut may move, in seconds, either way. */
  maxShift: number;
}

/** A segment whose cut points were moved by snapping, for the "Done" screen. */
export interface SnapChange {
  index: number;
  before: { start: number; end: number };
  after: { start: number; end: number };
}

export const SOURCE_LABELS: Record<Source, string> = {
  heatmap: 'Most Replayed',
  chapters: 'Chapters',
  audio: 'Audio peaks',
  even: 'Even sampling',
};

/** Everything the UI needs after "Analyze". Serializable over IPC. */
export interface AnalysisResult {
  videoId: string;
  url: string;
  title: string;
  duration: number;
  thumbnail?: string;
  uploader?: string;
  source: Source;
  /** Heatmap (source=heatmap) or per-second audio energy (source=audio). Empty otherwise. */
  buckets: HeatBucket[];
  chapters: Chapter[];
  /** Estimated bytes of the full video at the configured max resolution. */
  estimatedSize: number;
  /** Human-readable notes (e.g. fallback explanation). */
  notices: string[];
}

export interface Settings {
  outputDir: string;
  targetLength: number;
  maxResolution: number;
  crossfade: boolean;
  crossfadeDuration: number;
  padding: number;
  minSegment: number;
  downloadMode: DownloadMode;
  exportMode: ExportMode;
  keepSource: boolean;
  /** Output shape: 'vertical' = 9:16 for TikTok / Shorts. */
  aspect: Aspect;
  reframe: Reframe;
  /** Burn auto-generated captions into exports (whisper.cpp, runs locally). */
  captions: boolean;
  captionSize: CaptionSize;
  captionPosition: CaptionPosition;
  /** Move cut points to the nearest sentence break (needs whisper.cpp). */
  snapToSentences: boolean;
  snapMaxShift: number;
  acceptedNotice: boolean;
  /** Topic buttons on the Trending tab (FR-50). */
  trendingTopics: string[];
  trendingPeriod: 'today' | 'week' | 'month';
  /** The topic shown when the Trending tab opens. */
  lastTrendingTopic: string;
}

export type JobStage = 'fetching' | 'analyzing' | 'downloading' | 'transcribing' | 'processing' | 'done' | 'cancelled' | 'error';

export interface JobProgress {
  stage: JobStage;
  message: string;
  /** 0..100 for the current stage, if known. */
  percent?: number;
  /** Current item / total items (e.g. segments) in the stage. */
  current?: number;
  total?: number;
}

export interface ExportRequest {
  analysis: AnalysisResult;
  segments: Segment[];
  target: number;
  options: ExportOptions;
  crossfade: number; // seconds, 0 = hard cuts
  maxResolution: number;
  aspect?: Aspect; // default 'original'
  reframe?: Reframe; // default 'blur'
  captions?: CaptionOptions; // default: off
  snap?: SnapOptions; // default: off
}

export interface ExportResult {
  folder: string;
  files: string[];
  /** Segments whose cuts were moved to sentence breaks (empty/absent if none). */
  snapped?: SnapChange[];
}

export interface AppErrorInfo {
  code: string;
  message: string;
  hint?: string;
}

export const TARGET_CHOICES = [30, 60, 90] as const;
export const RESOLUTION_CHOICES = [480, 720, 1080, 1440, 2160] as const;
