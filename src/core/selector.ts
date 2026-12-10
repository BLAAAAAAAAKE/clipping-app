// Segment selection (SPEC §5). Pure functions, no I/O — safe for the renderer and unit tests.
import type { HeatBucket, Segment, SelectorOptions } from './types';

export const DEFAULT_SELECTOR: Required<SelectorOptions> = {
  target: 60,
  minSeg: 4,
  pad: 1.5,
  maxPick: 0, // 0 = auto: max(2*minSeg, target/4)
  introFraction: 0.03,
  introWeight: 0.5,
  mergeGap: 2,
};

const EPS = 1e-6;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function totalLength(segments: Segment[]): number {
  return round3(segments.reduce((sum, s) => sum + (s.end - s.start), 0));
}

/** 3-bucket moving average (§5.2 step 1). Edges average the neighbours that exist. */
export function smooth(values: number[]): number[] {
  return values.map((_, i) => {
    let sum = 0;
    let n = 0;
    for (let j = i - 1; j <= i + 1; j++) {
      if (j >= 0 && j < values.length) {
        sum += values[j];
        n++;
      }
    }
    return sum / n;
  });
}

/** Merge ranges whose gap is <= `gap` seconds. Input need not be sorted. Score = max of merged. */
export function mergeSegments(segments: Segment[], gap: number): Segment[] {
  const sorted = [...segments].sort((a, b) => a.start - b.start);
  const out: Segment[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start - last.end <= gap + EPS) {
      last.end = Math.max(last.end, s.end);
      last.score = Math.max(last.score, s.score);
    } else {
      out.push({ ...s });
    }
  }
  return out;
}

/** Evenly spaced slices — the last-resort fallback (§5.3 step 3): 6 × 10s for a 60s target. */
export function evenSegments(duration: number, target: number, sliceLen = 10): Segment[] {
  if (duration <= 0) return [];
  if (duration <= target) return [{ start: 0, end: round3(duration), score: 0 }];
  const n = Math.max(1, Math.round(target / sliceLen));
  const len = Math.min(sliceLen, target / n);
  const segs: Segment[] = [];
  for (let i = 0; i < n; i++) {
    const center = ((i + 0.5) * duration) / n;
    const start = Math.min(Math.max(0, center - len / 2), duration - len);
    segs.push({ start: round3(start), end: round3(start + len), score: 0 });
  }
  return mergeSegments(segs, 0);
}

/**
 * Select highlight segments from a heatmap (§5.2).
 * Returns chronologically sorted segments whose total is <= target and, when the video is long
 * enough, >= 90% of target.
 */
export function selectSegments(heatmap: HeatBucket[], duration: number, opts: Partial<SelectorOptions> = {}): Segment[] {
  const o = { ...DEFAULT_SELECTOR, ...opts };
  const { target, minSeg, pad } = o;
  if (!(duration > 0) || !(target > 0)) return [];
  // FR-7: video shorter than the target → whole video.
  if (duration <= target) return [{ start: 0, end: round3(duration), score: 1 }];

  const buckets = heatmap
    .map((b) => ({ start: Math.max(0, b.start), end: Math.min(duration, b.end), value: Number.isFinite(b.value) ? b.value : 0 }))
    .filter((b) => b.end - b.start > EPS)
    .sort((a, b) => a.start - b.start);
  if (buckets.length === 0) return evenSegments(duration, target);

  // 1. Smooth.
  const sm = smooth(buckets.map((b) => b.value));
  // A flat heatmap carries no signal — spread picks evenly instead of clumping at the start.
  if (Math.max(...sm) - Math.min(...sm) < 0.02) return evenSegments(duration, target);

  // 2. Down-weight the intro.
  const introEnd = o.introFraction * duration;
  const weighted = sm.map((v, i) => (buckets[i].start < introEnd ? v * o.introWeight : v));

  // 3. Rank (stable: earlier bucket wins ties).
  const order = weighted.map((_, i) => i).sort((a, b) => weighted[b] - weighted[a] || a - b);

  // 4. Greedy pick.
  const maxPick = o.maxPick > 0 ? o.maxPick : Math.max(2 * minSeg, target / 4);
  const goal = 0.9 * target;
  let picks: Segment[] = [];
  let total = 0;
  for (const i of order) {
    if (total >= goal - EPS) break;
    const b = buckets[i];
    const len = b.end - b.start;
    const remaining = target - total;
    let want = Math.min(len, maxPick);
    if (want > remaining + EPS) {
      if (remaining < minSeg) continue;
      want = remaining;
    }
    let start = b.start;
    if (want < len - EPS) {
      // Take a window inside a wide bucket, nudged toward the hotter neighbour.
      const left = i > 0 ? sm[i - 1] : 0;
      const right = i < sm.length - 1 ? sm[i + 1] : 0;
      const bias = right + left > 0 ? (right - left) / (right + left) : 0; // -1..1
      const slack = len - want;
      start = b.start + slack / 2 + (bias * slack) / 2;
    }
    picks.push({ start, end: start + want, score: sm[i] });
    total += want;
  }

  // 5. Merge ranges that touch or are within mergeGap.
  let segs = mergeSegments(picks, o.mergeGap);

  // 6. Pad & clamp, merge again. Padding can leave ranges a sliver apart, which would play as a
  //    jarring jump-cut, so the same mergeGap as step 5 is used rather than overlap-only.
  segs = mergeSegments(
    segs.map((s) => ({ start: Math.max(0, s.start - pad), end: Math.min(duration, s.end), score: s.score })),
    o.mergeGap,
  );

  // 7. Trim to fit — lowest-value segment first.
  segs = trimToFit(segs, target, minSeg);

  // 8. Enforce min_seg: extend if budget allows, otherwise drop.
  segs = enforceMinSeg(segs, duration, target, minSeg);

  // Top up if drops left us under 90% (keeps FR-6 when the video is long enough).
  if (totalLength(segs) < goal - EPS) segs = growToTarget(segs, duration, target);

  // 9. Chronological order.
  return segs
    .sort((a, b) => a.start - b.start)
    .map((s) => ({ start: round3(s.start), end: round3(s.end), score: round3(s.score) }));
}

function trimToFit(segs: Segment[], target: number, minSeg: number): Segment[] {
  let excess = totalLength(segs) - target;
  if (excess <= EPS) return segs;
  const byScore = [...segs].sort((a, b) => a.score - b.score);
  for (const s of byScore) {
    if (excess <= EPS) break;
    const cut = Math.min(excess, Math.max(0, s.end - s.start - minSeg));
    s.end -= cut; // keep the padded lead-in, trim the tail
    excess -= cut;
  }
  // Still over (every segment already at min_seg): drop the weakest.
  let result = segs;
  for (const s of byScore) {
    if (excess <= EPS) break;
    result = result.filter((x) => x !== s);
    excess -= s.end - s.start;
  }
  return result;
}

function enforceMinSeg(segs: Segment[], duration: number, target: number, minSeg: number): Segment[] {
  const sorted = [...segs].sort((a, b) => a.start - b.start);
  let total = totalLength(sorted);
  const keep: Segment[] = [];
  for (let k = 0; k < sorted.length; k++) {
    const s = sorted[k];
    const len = s.end - s.start;
    if (len >= minSeg - EPS) {
      keep.push(s);
      continue;
    }
    const need = minSeg - len;
    if (total + need <= target + EPS && duration >= minSeg) {
      let end = Math.min(duration, s.end + need);
      let start = Math.max(0, end - minSeg);
      end = start + minSeg;
      keep.push({ ...s, start, end });
      total += need;
    } else {
      total -= len;
    }
  }
  // Extensions may have created overlaps; merging only shrinks the total.
  return mergeSegments(keep, 0);
}

function growToTarget(segs: Segment[], duration: number, target: number): Segment[] {
  const sorted = mergeSegments(segs, 0);
  let remaining = target - totalLength(sorted);
  const byScore = [...sorted].sort((a, b) => b.score - a.score);
  for (const pass of ['end', 'start'] as const) {
    for (const s of byScore) {
      if (remaining <= EPS) break;
      const idx = sorted.indexOf(s);
      if (pass === 'end') {
        const limit = idx < sorted.length - 1 ? sorted[idx + 1].start : duration;
        const grow = Math.min(remaining, Math.max(0, limit - s.end));
        s.end += grow;
        remaining -= grow;
      } else {
        const limit = idx > 0 ? sorted[idx - 1].end : 0;
        const grow = Math.min(remaining, Math.max(0, s.start - limit));
        s.start -= grow;
        remaining -= grow;
      }
    }
  }
  return mergeSegments(sorted, 0);
}
