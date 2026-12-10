import { describe, expect, it } from 'vitest';
import { audioBuckets, chapterSegments, computePlan } from '../src/core/fallback';
import { evenSegments, mergeSegments, selectSegments, smooth, totalLength } from '../src/core/selector';
import type { AnalysisResult, HeatBucket, Segment } from '../src/core/types';

/** n evenly spaced buckets over `duration`, values from fn(i). */
function heat(duration: number, fn: (i: number, n: number) => number, n = 100): HeatBucket[] {
  const w = duration / n;
  return Array.from({ length: n }, (_, i) => ({ start: i * w, end: (i + 1) * w, value: fn(i, n) }));
}

/** Invariants every selection must satisfy (FR-6, FR-8, §5.2 step 8). */
function expectValid(segs: Segment[], duration: number, target: number, minSeg = 4) {
  expect(segs.length).toBeGreaterThan(0);
  const total = totalLength(segs);
  expect(total).toBeLessThanOrEqual(target + 1e-3);
  if (duration >= target) expect(total).toBeGreaterThanOrEqual(0.9 * target - 1e-3);
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    expect(s.start).toBeGreaterThanOrEqual(0);
    expect(s.end).toBeLessThanOrEqual(duration + 1e-9);
    expect(s.end - s.start).toBeGreaterThanOrEqual(Math.min(minSeg, duration) - 1e-3);
    if (i > 0) expect(s.start).toBeGreaterThan(segs[i - 1].end); // sorted, non-overlapping
  }
}

describe('smooth', () => {
  it('is a 3-bucket moving average with partial edges', () => {
    expect(smooth([0, 3, 0, 0])).toEqual([1.5, 1, 1, 0]);
    expect(smooth([5])).toEqual([5]);
  });
});

describe('mergeSegments', () => {
  it('merges ranges within the gap and keeps the max score', () => {
    const out = mergeSegments(
      [
        { start: 10, end: 12, score: 0.2 },
        { start: 0, end: 5, score: 0.5 },
        { start: 13.5, end: 20, score: 0.9 },
      ],
      2,
    );
    expect(out).toEqual([
      { start: 0, end: 5, score: 0.5 },
      { start: 10, end: 20, score: 0.9 },
    ]);
  });
});

describe('selectSegments', () => {
  it('single peak: centres the clip on the peak', () => {
    const d = 600;
    const segs = selectSegments(heat(d, (i) => Math.exp(-((i - 50) ** 2) / 8)), d, { target: 60 });
    expectValid(segs, d, 60);
    // Peak bucket 50 = 300–306s must be inside a segment.
    expect(segs.some((s) => s.start <= 300 && s.end >= 306)).toBe(true);
  });

  it('flat line: spreads evenly instead of clumping at the start', () => {
    const d = 1200;
    const segs = selectSegments(heat(d, () => 0.5), d, { target: 60 });
    expectValid(segs, d, 60);
    expect(segs.length).toBe(6);
    expect(segs[segs.length - 1].start).toBeGreaterThan(d / 2);
  });

  it('flat zero heatmap also works', () => {
    const d = 300;
    expectValid(selectSegments(heat(d, () => 0), d, { target: 60 }), d, 60);
  });

  it('many tiny spikes: total stays within target, segments respect min_seg', () => {
    const d = 900;
    const segs = selectSegments(heat(d, (i) => (i % 7 === 0 ? 1 : 0.05)), d, { target: 60 });
    expectValid(segs, d, 60);
  });

  it('peak at the very start is down-weighted relative to an equal later peak', () => {
    const d = 1000;
    // Equal spikes at bucket 0 (intro) and bucket 60. Target small enough for only one.
    const h = heat(d, (i) => (i === 0 || i === 1 || i === 60 || i === 61 ? 1 : 0.05));
    const segs = selectSegments(h, d, { target: 16 });
    expectValid(segs, d, 16);
    expect(segs.some((s) => s.start <= 600 + 1 && s.end >= 600)).toBe(true);
    expect(segs.some((s) => s.start < 10)).toBe(false);
  });

  it('peak at the very end is clamped to the duration', () => {
    const d = 500;
    const segs = selectSegments(heat(d, (i, n) => (i >= n - 3 ? 1 : 0.1)), d, { target: 30 });
    expectValid(segs, d, 30);
    expect(segs[segs.length - 1].end).toBeLessThanOrEqual(d);
    expect(segs.some((s) => s.end > d - 10)).toBe(true);
  });

  it('video shorter than target: returns the whole video (FR-7)', () => {
    expect(selectSegments(heat(45, () => 0.5), 45, { target: 60 })).toEqual([{ start: 0, end: 45, score: 1 }]);
  });

  it('adjacent peaks merge into one segment', () => {
    const d = 400; // 4s buckets
    const segs = selectSegments(heat(d, (i) => (i >= 40 && i <= 44 ? 1 : 0.02)), d, { target: 20 });
    expectValid(segs, d, 20);
    const hot = segs.filter((s) => s.end > 160 && s.start < 180);
    expect(hot.length).toBe(1);
  });

  it('long video with buckets wider than the target still fills ~target with several peaks', () => {
    const d = 2 * 3600; // 72s buckets
    const segs = selectSegments(heat(d, (i) => [10, 40, 75].includes(i) ? 1 : 0.1), d, { target: 60 });
    expectValid(segs, d, 60);
    expect(segs.length).toBeGreaterThanOrEqual(3);
  });

  it.each([30, 60, 90])('target %ds is honoured on a noisy heatmap', (target) => {
    const d = 3600;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const segs = selectSegments(heat(d, () => rnd()), d, { target });
    expectValid(segs, d, target);
  });

  it('padding never pushes the total over the target', () => {
    const d = 240;
    const segs = selectSegments(heat(d, (i) => (i % 10 === 0 ? 1 : 0)), d, { target: 30, pad: 5 });
    expectValid(segs, d, 30);
  });

  it('is deterministic and pure', () => {
    const h = heat(800, (i) => Math.sin(i / 5) ** 2);
    const copy = JSON.parse(JSON.stringify(h));
    expect(selectSegments(h, 800)).toEqual(selectSegments(h, 800));
    expect(h).toEqual(copy);
  });
});

describe('fallbacks (§5.3)', () => {
  it('even sampling: 6 × 10s for a 60s target', () => {
    const segs = evenSegments(1200, 60);
    expect(segs).toHaveLength(6);
    expect(segs.every((s) => Math.abs(s.end - s.start - 10) < 1e-6)).toBe(true);
    expectValid(segs, 1200, 60);
  });

  it('chapters: middle of evenly spread chapters', () => {
    const chapters = Array.from({ length: 12 }, (_, i) => ({ start: i * 100, end: (i + 1) * 100, title: `C${i}` }));
    const segs = chapterSegments(chapters, 1200, 60);
    expectValid(segs, 1200, 60);
    expect(segs).toHaveLength(6);
    // Each slice is centred in its chapter.
    for (const s of segs) {
      const mid = (s.start + s.end) / 2;
      expect(mid % 100).toBeCloseTo(50, 5);
    }
  });

  it('chapters: short chapters hand unused time to longer ones', () => {
    const chapters = [
      { start: 0, end: 5, title: 'a' },
      { start: 5, end: 300, title: 'b' },
      { start: 300, end: 600, title: 'c' },
    ];
    const segs = chapterSegments(chapters, 600, 60);
    expectValid(segs, 600, 60);
  });

  it('chapters: fewer than two usable chapters → none', () => {
    expect(chapterSegments([{ start: 0, end: 600, title: 'x' }], 600, 60)).toEqual([]);
  });

  it('audio buckets normalize RMS to 0..1 per second and feed the selector', () => {
    const rms = Array.from({ length: 600 }, (_, i) => (i >= 300 && i < 320 ? 0.8 : 0.05 + (i % 3) * 0.01));
    const b = audioBuckets(rms);
    expect(b).toHaveLength(600);
    expect(Math.max(...b.map((x) => x.value))).toBe(1);
    expect(Math.min(...b.map((x) => x.value))).toBe(0);
    const segs = selectSegments(b, 600, { target: 30 });
    expectValid(segs, 600, 30);
    expect(segs.some((s) => s.start <= 305 && s.end >= 315)).toBe(true);
  });

  it('computePlan dispatches on source and reports wholeVideo', () => {
    const base: AnalysisResult = {
      videoId: 'dQw4w9WgXcQ', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 't', duration: 1200,
      source: 'even', buckets: [], chapters: [], estimatedSize: 0, notices: [],
    };
    expect(computePlan(base, 60).segments).toHaveLength(6);
    expect(computePlan({ ...base, source: 'chapters' }, 60).segments).toHaveLength(6); // no chapters → even
    const short = computePlan({ ...base, duration: 40, source: 'heatmap', buckets: heat(40, () => 0.3) }, 60);
    expect(short.wholeVideo).toBe(true);
    expect(short.totalLength).toBe(40);
  });
});
