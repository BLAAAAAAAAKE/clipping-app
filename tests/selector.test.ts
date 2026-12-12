import { describe, expect, it } from 'vitest';
import { audioBuckets, chapterSegments, computePlan } from '../src/core/fallback';
import {
  cutPoints, evenSegments, mergeSegments, normalizeSnapOptions, selectSegments, smooth, snapToSentences, snapWindows, totalLength,
} from '../src/core/selector';
import type { AnalysisResult, HeatBucket, Segment, Transcript } from '../src/core/types';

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

// ---------------------------------------------------------------------------------------------
// Sentence-aware cuts (FR-33..FR-36) with synthetic transcripts.
// ---------------------------------------------------------------------------------------------

/** A transcript from [start, end, text] words (one whisper segment). */
const T = (...words: Array<[number, number, string]>): Transcript => ({
  segments: words.length ? [{ start: words[0][0], end: words[words.length - 1][1], text: words.map((w) => w[2]).join(' '), words: words.map(([start, end, text]) => ({ start, end, text })) }] : [],
});
const seg = (start: number, end: number, score = 1): Segment => ({ start, end, score });
const params = { maxShift: 2, target: 60, minSeg: 4, duration: 600 };

// "…the trick. | Here's how it works, you take the card and flip it. | Next…"
// The picked segment [100, 110] starts mid-sentence and ends mid-word.
const speech = T(
  [97.6, 98.0, 'the'], [98.0, 98.6, 'trick.'],
  [99.0, 99.4, "Here's"], [99.4, 99.6, 'how'], [99.6, 99.8, 'it'], [99.8, 100.4, 'works,'], [100.6, 100.9, 'you'], [100.9, 101.2, 'take'],
  [101.2, 101.4, 'the'], [101.4, 102, 'card'], [102.2, 102.5, 'and'], [102.5, 109.9, 'flip'], [109.9, 110.8, 'it.'],
  [111.5, 111.9, 'Next'],
);

describe('snapWindows', () => {
  it('widens each segment by maxShift (+ lead/tail room), capped at the midpoint to neighbours and the video', () => {
    expect(snapWindows([seg(1, 10), seg(14, 20), seg(590, 599)], 600, 2)).toEqual([
      { start: 0, end: 12 }, // clamped at 0; midpoint between 10 and 14 is 12
      { start: 12, end: 22.3 },
      { start: 587.85, end: 600 },
    ]);
  });
});

describe('cutPoints', () => {
  it('finds sentence starts/ends with a small lead-in and tail', () => {
    const { starts, ends } = cutPoints(speech, { start: 97.85, end: 112.3 });
    expect(starts).toContain(98.85); // "Here's" at 99.0, minus 0.15 lead
    expect(ends).toContain(98.8); // "trick." ends 98.6, +0.2 (half the 0.4s gap, less than the 0.3 tail)
    expect(ends).toContain(111.1); // "it." ends 110.8, + 0.3 tail
    expect(starts).toContain(111.35); // "Next" 111.5 − 0.15
    expect(ends).not.toContain(100.7); // "works," — a comma is not a sentence end
  });

  it('at the very start/end of the video the first/last word is a clean break', () => {
    const t = T([0.1, 0.5, 'Hello'], [0.5, 2.9, 'there']);
    expect(cutPoints(t, { start: 0, end: 3 }, 3)).toEqual({ starts: [0.05], ends: [2.95] }); // halfway into the 0.1s edge silence
    expect(cutPoints(t, { start: 0, end: 3 }, 100).ends).toEqual([]); // 3s is not the video's end here
  });

  it('treats a long pause as a break even without punctuation', () => {
    const { starts, ends } = cutPoints(T([10, 11, 'um'], [12, 13, 'so']), { start: 9, end: 14 });
    expect(ends).toContain(11.3);
    expect(starts).toContain(11.85);
  });

  it("doesn't trust the window edges, where whisper can't hear the neighbouring words", () => {
    // Words run right up to both edges; whisper's final "." there is not a real sentence end.
    const { starts, ends } = cutPoints(T([5.05, 5.5, 'middle'], [5.5, 7.95, 'cut.']), { start: 5, end: 8 });
    expect(starts).toEqual([]);
    expect(ends).toEqual([]);
  });
});

describe('snapToSentences', () => {
  it('moves cuts out to the surrounding sentence breaks', () => {
    expect(snapToSentences([seg(100, 110)], [speech], params)).toEqual([seg(98.85, 111.1)]);
  });

  it('leaves a cut alone when no break is within maxShift', () => {
    expect(snapToSentences([seg(100, 110)], [speech], { ...params, maxShift: 0.5 })).toEqual([seg(100, 110)]);
    expect(snapToSentences([seg(100, 110)], [T()], params)).toEqual([seg(100, 110)]);
    expect(snapToSentences([seg(100, 110)], [], params)).toEqual([seg(100, 110)]); // no transcript (e.g. no audio)
  });

  it('keeps the total at or under the target, undoing the biggest additions first', () => {
    // Both snaps add 2.25s, which would go over a 11.2s target. The start adds the most (1.15s), so it's undone.
    expect(snapToSentences([seg(100, 110)], [speech], { ...params, target: 11.2 })).toEqual([seg(100, 111.1)]);
    // At exactly the original length, nothing can grow.
    expect(snapToSentences([seg(100, 110)], [speech], { ...params, target: 10 })).toEqual([seg(100, 110)]);
  });

  it('when the plan already fills the target, uses clean breaks in the shorter direction instead of giving up', () => {
    // Regression (found running the real app): auto plans fill the target exactly, so every outward
    // snap went over budget and was undone — snapping did nothing. Now segment A ends at the earlier
    // break ("bye.") so segment B can still end cleanly a little later.
    const a = T([17.5, 18, 'bye.'], [18.8, 20.3, 'you.'], [21.5, 22, 'Next']); // A's end: 18.3 (inward) or 20.6 (outward, nearer)
    const b = T([49, 51, 'end.'], [52, 52.2, 'x']); // B's end: 51.3 (outward only)
    const out = snapToSentences([seg(10, 20), seg(40, 50)], [a, b], { ...params, target: 20 });
    expect(out).toEqual([seg(10, 18.3), seg(40, 51.3)]);
    expect(totalLength(out)).toBeLessThanOrEqual(20);
  });

  it('allows an over-target edit to stay as long as it was, but not grow', () => {
    const out = snapToSentences([seg(100, 110)], [speech], { ...params, target: 5 });
    expect(totalLength(out)).toBeLessThanOrEqual(10);
  });

  it('never moves a cut at the very start or end of the video', () => {
    const t = T([0.5, 1, 'Hi.'], [1.5, 2, 'So'], [8, 9.5, 'end.']);
    expect(snapToSentences([seg(0, 9.5)], [t], { ...params, duration: 9.5 })).toEqual([seg(0, 9.5)]);
  });

  it('never shrinks a segment below the minimum length', () => {
    // Start would snap later to 103.35 and end earlier to 104.3 → only 0.95s. Only the end move fits.
    const t = T([100.5, 101, 'a'], [101, 101.5, 'b.'], [103.5, 104, 'c.'], [105.5, 106, 'd']);
    const out = snapToSentences([seg(100, 105)], [t], { ...params, target: 60 });
    expect(out[0].end - out[0].start).toBeGreaterThanOrEqual(4);
  });

  it('neighbouring segments never overlap, even when they share a sentence break', () => {
    const t1 = T([108, 109, 'done.']);
    const t2 = T([111, 111.4, 'Next']); // 0.5s of silence inside its window (which starts at 110.5)
    const out = snapToSentences([seg(100, 110), seg(111, 120)], [t1, t2], params);
    expect(out[0].end).toBeLessThanOrEqual(out[1].start);
    expect(out[0].end).toBe(109.3);
    expect(out[1].start).toBe(110.85);
  });

  it('holds its invariants on random inputs', () => {
    let seed = 42;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let trial = 0; trial < 300; trial++) {
      const duration = 300;
      // Random non-overlapping segments.
      const segs: Segment[] = [];
      let t = rnd() * 10;
      while (segs.length < 5 && t < duration - 10) {
        const len = 4 + rnd() * 12;
        segs.push(seg(Math.round(t * 1000) / 1000, Math.round((t + len) * 1000) / 1000));
        t += len + rnd() * 6;
      }
      // Random speech: words with random punctuation and pauses.
      const words: Array<[number, number, string]> = [];
      for (let w = rnd(); w < duration - 1; ) {
        const len = 0.1 + rnd() * 0.5;
        words.push([w, w + len, rnd() < 0.15 ? 'end.' : 'word']);
        w += len + (rnd() < 0.1 ? 0.6 + rnd() : rnd() * 0.2);
      }
      const all = T(...words);
      const windows = snapWindows(segs, duration, 2);
      const per = windows.map((win) => T(...words.filter(([s, e]) => e > win.start && s < win.end)));
      const target = totalLength(segs) + rnd() * 5;
      const out = snapToSentences(segs, per, { maxShift: 2, target, minSeg: 4, duration });
      expect(out).toHaveLength(segs.length);
      expect(totalLength(out)).toBeLessThanOrEqual(Math.max(target, totalLength(segs)) + 1e-6);
      out.forEach((s, i) => {
        expect(Math.abs(s.start - segs[i].start)).toBeLessThanOrEqual(2 + 1e-6);
        expect(Math.abs(s.end - segs[i].end)).toBeLessThanOrEqual(2 + 1e-6);
        expect(s.end - s.start).toBeGreaterThanOrEqual(Math.min(4, segs[i].end - segs[i].start) - 1e-6);
        expect(s.start).toBeGreaterThanOrEqual(windows[i].start - 1e-6);
        expect(s.end).toBeLessThanOrEqual(windows[i].end + 1e-6);
        if (i > 0) expect(s.start).toBeGreaterThanOrEqual(out[i - 1].end);
      });
      expect(all.segments.length).toBe(1);
    }
  });
});

describe('normalizeSnapOptions', () => {
  it('validates untrusted input', () => {
    expect(normalizeSnapOptions(undefined)).toEqual({ enabled: false, maxShift: 2 });
    expect(normalizeSnapOptions({ enabled: true, maxShift: 99 })).toEqual({ enabled: true, maxShift: 5 });
    expect(normalizeSnapOptions({ enabled: 'yes', maxShift: 'x' })).toEqual({ enabled: false, maxShift: 2 });
  });
});
