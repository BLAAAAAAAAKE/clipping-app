// Settings stored as local JSON (FR-17, FR-18).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { defaultOutputDir } from './output';
import { CAPTION_POSITIONS, CAPTION_SIZES } from './captions';
import { cleanTopic, DEFAULT_TOPICS, normalizeTopics, TRENDING_PERIODS } from './discover';
import type { Aspect, CaptionPosition, CaptionSize, DownloadMode, ExportMode, Reframe, Settings } from './types';
export { TARGET_CHOICES, RESOLUTION_CHOICES } from './types';

export function defaultSettings(): Settings {
  return {
    outputDir: defaultOutputDir(),
    targetLength: 60,
    maxResolution: 1080,
    crossfade: true,
    crossfadeDuration: 0.25,
    padding: 1.5,
    minSegment: 4,
    downloadMode: 'sections',
    exportMode: 'combined',
    keepSource: false,
    aspect: 'vertical',
    reframe: 'blur',
    captions: true,
    captionSize: 'medium',
    captionPosition: 'bottom',
    snapToSentences: true,
    snapMaxShift: 2,
    acceptedNotice: false,
    trendingTopics: [...DEFAULT_TOPICS],
    trendingPeriod: 'week',
    lastTrendingTopic: DEFAULT_TOPICS[0],
  };
}

const num = (v: unknown, lo: number, hi: number, d: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
const oneOf = <T extends string>(v: unknown, opts: readonly T[], d: T): T => (opts.includes(v as T) ? (v as T) : d);

/** Validate untrusted input (file contents or IPC) into a complete Settings object. */
export function normalizeSettings(input: unknown, base: Settings = defaultSettings()): Settings {
  const s = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  return {
    outputDir: typeof s.outputDir === 'string' && isAbsolute(s.outputDir) ? s.outputDir : base.outputDir,
    targetLength: num(s.targetLength, 10, 600, base.targetLength),
    maxResolution: num(s.maxResolution, 144, 4320, base.maxResolution),
    crossfade: typeof s.crossfade === 'boolean' ? s.crossfade : base.crossfade,
    crossfadeDuration: num(s.crossfadeDuration, 0.05, 2, base.crossfadeDuration),
    padding: num(s.padding, 0, 10, base.padding),
    minSegment: num(s.minSegment, 1, 30, base.minSegment),
    downloadMode: oneOf<DownloadMode>(s.downloadMode, ['sections', 'full'], base.downloadMode),
    exportMode: oneOf<ExportMode>(s.exportMode, ['combined', 'individual', 'both'], base.exportMode),
    keepSource: typeof s.keepSource === 'boolean' ? s.keepSource : base.keepSource,
    aspect: oneOf<Aspect>(s.aspect, ['original', 'vertical'], base.aspect),
    reframe: oneOf<Reframe>(s.reframe, ['blur', 'crop'], base.reframe),
    captions: typeof s.captions === 'boolean' ? s.captions : base.captions,
    captionSize: oneOf<CaptionSize>(s.captionSize, CAPTION_SIZES, base.captionSize),
    captionPosition: oneOf<CaptionPosition>(s.captionPosition, CAPTION_POSITIONS, base.captionPosition),
    snapToSentences: typeof s.snapToSentences === 'boolean' ? s.snapToSentences : base.snapToSentences,
    snapMaxShift: num(s.snapMaxShift, 0.5, 5, base.snapMaxShift),
    acceptedNotice: typeof s.acceptedNotice === 'boolean' ? s.acceptedNotice : base.acceptedNotice,
    trendingTopics: normalizeTopics(s.trendingTopics, base.trendingTopics),
    trendingPeriod: oneOf(s.trendingPeriod, TRENDING_PERIODS, base.trendingPeriod),
    lastTrendingTopic: cleanTopic(s.lastTrendingTopic) ?? base.lastTrendingTopic,
  };
}

export class SettingsStore {
  private current: Settings;
  constructor(private file: string) {
    this.current = this.load();
  }

  private load(): Settings {
    try {
      return normalizeSettings(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch {
      return defaultSettings();
    }
  }

  get(): Settings {
    return { ...this.current };
  }

  update(patch: Partial<Settings>): Settings {
    this.current = normalizeSettings({ ...this.current, ...patch }, this.current);
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.current, null, 2));
    renameSync(tmp, this.file);
    return this.get();
  }
}
