// Fallback chain helpers (SPEC §5.3) and plan building. Pure — safe for the renderer.
import { DEFAULT_SELECTOR, evenSegments, mergeSegments, selectSegments, totalLength } from './selector';
import type { AnalysisResult, Chapter, ClipPlan, HeatBucket, Segment, SelectorOptions } from './types';

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * §5.3.1 Chapters: take the middle part of chapters spread evenly through the video.
 * Returns [] when there aren't enough chapters to be useful.
 */
export function chapterSegments(chapters: Chapter[], duration: number, target: number, minSeg = DEFAULT_SELECTOR.minSeg): Segment[] {
  const chs = chapters
    .map((c) => ({ ...c, start: Math.max(0, c.start), end: Math.min(duration, c.end) }))
    .filter((c) => c.end - c.start >= minSeg)
    .sort((a, b) => a.start - b.start);
  if (chs.length < 2) return [];
  if (duration <= target) return [{ start: 0, end: round3(duration), score: 0.5 }];

  const n = Math.min(chs.length, Math.max(1, Math.floor(target / 10)));
  const picked: Chapter[] = [];
  for (let i = 0; i < n; i++) picked.push(chs[Math.floor(((i + 0.5) * chs.length) / n)]);

  // Share the budget; short chapters hand their unused time to the others.
  let budget = target;
  let left = picked.length;
  const segs: Segment[] = [];
  const byLength = [...picked].sort((a, b) => a.end - a.start - (b.end - b.start));
  for (const c of byLength) {
    const share = budget / left;
    const len = Math.min(share, c.end - c.start);
    const start = c.start + (c.end - c.start - len) / 2;
    segs.push({ start: round3(start), end: round3(start + len), score: 0.5 });
    budget -= len;
    left--;
  }
  return mergeSegments(segs, 0);
}

/**
 * §5.3.2 Audio energy: turn per-second RMS loudness into heatmap-like buckets (0..1).
 * Uses a robust 10th–99th percentile normalization so a single blast doesn't flatten everything.
 */
export function audioBuckets(rms: number[]): HeatBucket[] {
  if (rms.length === 0) return [];
  const sorted = [...rms].sort((a, b) => a - b);
  const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
  const lo = pct(0.1);
  const hi = pct(0.99);
  const span = hi - lo;
  return rms.map((v, i) => ({
    start: i,
    end: i + 1,
    value: span > 0 ? Math.min(1, Math.max(0, (v - lo) / span)) : 0,
  }));
}

/** Build the clip plan for an analysis + target. Used by the CLI, main process and UI. */
export function computePlan(a: AnalysisResult, target: number, opts: Partial<SelectorOptions> = {}): ClipPlan {
  const sel = { ...opts, target };
  let segments: Segment[];
  switch (a.source) {
    case 'heatmap':
    case 'audio':
      segments = selectSegments(a.buckets, a.duration, sel);
      break;
    case 'chapters':
      segments = chapterSegments(a.chapters, a.duration, target, sel.minSeg);
      if (segments.length === 0) segments = evenSegments(a.duration, target);
      break;
    default:
      segments = evenSegments(a.duration, target);
  }
  return {
    videoId: a.videoId,
    title: a.title,
    duration: a.duration,
    target,
    source: a.source,
    segments,
    totalLength: totalLength(segments),
    wholeVideo: a.duration <= target,
  };
}
