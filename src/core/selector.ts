// Segment selection (SPEC §5). Pure functions, no I/O — safe for the renderer and unit tests.
import type { HeatBucket, Segment, SelectorOptions, SnapOptions, Transcript } from './types';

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

// =============================================================================================
// Sentence-aware cuts (FR-33..FR-36). Pure, like the rest of this file.
//
// The heatmap knows *when* people rewatched, not *what was said*, so picked segments often start
// or end mid-sentence. Snapping moves each cut to the nearest sentence break found in the
// transcript, but never further than `maxShift` seconds.
//
// Each segment gets a "window": its range widened by maxShift (plus a little room for the lead-in
// and tail below), but never past the midpoint to its neighbours or outside the video. The export
// downloads and transcribes exactly these windows, and a snapped cut always stays inside its own
// window. So snapped segments can never overlap, and never need video that wasn't downloaded.
// =============================================================================================

/** Start a clip this much before the first word, so its first syllable isn't clipped (s). */
export const SNAP_LEAD = 0.15;
/** End a clip this much after the last word, so the word can finish (s). */
export const SNAP_TAIL = 0.3;
/** A silence at least this long between words also counts as a break (s). */
export const SNAP_PAUSE = 0.5;
/** At a window's edge we can't see the neighbouring word, so require this much silence (s). */
const EDGE_SILENCE = 0.3;
const SENTENCE_END = /[.?!]["')\]]*$/;

export const DEFAULT_SNAP: SnapOptions = { enabled: true, maxShift: 2 };

/** Validate untrusted input (IPC) into SnapOptions. Missing → snapping off. */
export function normalizeSnapOptions(input: unknown): SnapOptions {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const shift = typeof o.maxShift === 'number' && Number.isFinite(o.maxShift) ? Math.min(5, Math.max(0.5, o.maxShift)) : DEFAULT_SNAP.maxShift;
  return { enabled: o.enabled === true, maxShift: shift };
}

export interface Range {
  start: number;
  end: number;
}

/** The time range around each segment that snapping may use (and that the export downloads). */
export function snapWindows(segments: Range[], duration: number, maxShift: number): Range[] {
  return segments.map((s, i) => {
    const lo = i > 0 ? (segments[i - 1].end + s.start) / 2 : 0;
    const hi = i < segments.length - 1 ? (s.end + segments[i + 1].start) / 2 : duration;
    return {
      start: round3(Math.max(lo, s.start - maxShift - SNAP_LEAD)),
      end: round3(Math.min(hi, s.end + maxShift + SNAP_TAIL)),
    };
  });
}

/**
 * Where a clip may cleanly start or end inside one window, from that window's transcript.
 * A break is after a word ending in . ? ! or a pause of SNAP_PAUSE or more. The cut sits a little
 * before the next word (SNAP_LEAD) or after the last one (SNAP_TAIL), but never more than halfway
 * into the silence, so it can't catch the neighbouring word.
 */
export function cutPoints(transcript: Transcript, win: Range, duration = Infinity): { starts: number[]; ends: number[] } {
  // A window edge that is also the video's start/end hides nothing, so the edge rule doesn't apply.
  const openStart = win.start > EPS;
  const openEnd = win.end < duration - EPS;
  const words = transcript.segments.flatMap((s) => s.words).filter((w) => w.end > win.start && w.start < win.end);
  words.sort((a, b) => a.start - b.start);
  const starts: number[] = [];
  const ends: number[] = [];
  words.forEach((w, k) => {
    const prev = words[k - 1];
    const next = words[k + 1];
    // whisper can't hear past the window's edge and tends to add a "." there, so at the edges
    // only real silence counts.
    const gapBefore = prev ? w.start - prev.end : w.start - win.start;
    if (prev ? SENTENCE_END.test(prev.text) || gapBefore >= SNAP_PAUSE : !openStart || gapBefore >= EDGE_SILENCE) {
      starts.push(round3(Math.max(win.start, w.start - Math.min(SNAP_LEAD, Math.max(0, gapBefore) / 2))));
    }
    const gapAfter = next ? next.start - w.end : win.end - w.end;
    if (next ? SENTENCE_END.test(w.text) || gapAfter >= SNAP_PAUSE : !openEnd || gapAfter >= EDGE_SILENCE) {
      ends.push(round3(Math.min(win.end, w.end + Math.min(SNAP_TAIL, Math.max(0, gapAfter) / 2))));
    }
  });
  return { starts, ends };
}

const nearest = (points: number[], to: number, lo: number, hi: number): number | null => {
  let best: number | null = null;
  for (const p of points) if (p >= lo - EPS && p <= hi + EPS && (best === null || Math.abs(p - to) < Math.abs(best - to))) best = p;
  return best;
};

export interface SnapParams {
  maxShift: number;
  /** The highlight's target length. Snapping never pushes the total above it. */
  target: number;
  /** Shortest segment allowed. */
  minSeg: number;
  duration: number;
}

/**
 * Move each segment's start/end to the nearest sentence break within ±maxShift.
 * `transcripts[i]` is the transcript of segment i's window (see snapWindows).
 *
 * Rules:
 * - A cut at the very start or end of the video stays put (that's already a natural edge).
 * - If no break is close enough, that cut stays put.
 * - A segment is never made shorter than minSeg (or its original length, if that was shorter).
 * - The total stays ≤ max(target, original total). (The original can exceed the target if the
 *   user made it so.) Auto-picked plans usually fill the target exactly, so any snap that makes a
 *   segment longer has to be paid for. When over budget:
 *     1. first, a cut that moved outward switches to the nearest break in the *shorter* direction,
 *        if there is one — the cut stays clean and the highlight gets a little shorter;
 *     2. only then are outward moves undone, the ones that added the most time first.
 * - Segments keep their order and never overlap (each stays inside its own window).
 */
export function snapToSentences(segments: Segment[], transcripts: Transcript[], p: SnapParams): Segment[] {
  const windows = snapWindows(segments, p.duration, p.maxShift);
  const out = segments.map((s) => ({ ...s }));
  const floorLen = (i: number) => Math.min(p.minSeg, segments[i].end - segments[i].start);

  /** One cut point, with the break it would use if it had to make its segment shorter. */
  interface Edge {
    i: number;
    side: 'start' | 'end';
    inward: number | null;
  }
  const edges: Edge[] = [];

  segments.forEach((s, i) => {
    const t = transcripts[i];
    if (!t) return;
    const win = windows[i];
    const { starts, ends } = cutPoints(t, win, p.duration);
    // A cut moves at most maxShift either way (and stays inside its window).
    const sLo = Math.max(win.start, s.start - p.maxShift);
    const sHi = Math.min(win.end, s.start + p.maxShift);
    const eLo = Math.max(win.start, s.end - p.maxShift);
    const eHi = Math.min(win.end, s.end + p.maxShift);
    const start = s.start <= EPS ? null : nearest(starts, s.start, sLo, sHi);
    const end = s.end >= p.duration - EPS ? null : nearest(ends, s.end, eLo, eHi);
    // "Inward" = the nearest break that makes the segment shorter: a later start, an earlier end.
    if (start !== null) edges.push({ i, side: 'start', inward: nearest(starts.filter((x) => x > s.start + EPS), s.start, sLo, sHi) });
    if (end !== null) edges.push({ i, side: 'end', inward: nearest(ends.filter((x) => x < s.end - EPS), s.end, eLo, eHi) });
    const ns = start ?? s.start;
    const ne = end ?? s.end;
    if (ne - ns >= floorLen(i) - EPS) {
      out[i].start = ns;
      out[i].end = ne;
    } else if (start !== null && s.end - start >= floorLen(i) - EPS) {
      out[i].start = start; // only the start fits
    } else if (end !== null && end - s.start >= floorLen(i) - EPS) {
      out[i].end = end; // only the end fits
    }
  });

  // Keep the total within budget.
  const limit = Math.max(p.target, totalLength(segments));
  const growth = (e: Edge) => (e.side === 'start' ? segments[e.i].start - out[e.i].start : out[e.i].end - segments[e.i].end);
  const lengthIf = (e: Edge, v: number) => (e.side === 'start' ? out[e.i].end - v : v - out[e.i].start);
  while (totalLength(out) > limit + EPS) {
    const growing = edges.filter((e) => growth(e) > EPS);
    if (growing.length === 0) break;
    // 1. Prefer switching an outward cut to its inward break (biggest saving first).
    const switchable = growing.filter((e) => e.inward !== null && lengthIf(e, e.inward) >= floorLen(e.i) - EPS);
    if (switchable.length) {
      const saving = (e: Edge) => growth(e) + Math.abs(e.inward! - segments[e.i][e.side]);
      const e = switchable.reduce((a, b) => (saving(b) > saving(a) ? b : a));
      out[e.i][e.side] = e.inward!;
      e.inward = null;
      continue;
    }
    // 2. Otherwise undo the outward move that added the most time.
    const e = growing.reduce((a, b) => (growth(b) > growth(a) ? b : a));
    out[e.i][e.side] = segments[e.i][e.side];
    // Undoing one edge can leave the segment too short if the other edge moved inward.
    if (out[e.i].end - out[e.i].start < floorLen(e.i) - EPS) out[e.i] = { ...segments[e.i] };
  }
  return out.map((s) => ({ start: round3(s.start), end: round3(s.end), score: s.score }));
}
