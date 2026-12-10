// Heatmap graph with draggable segment overlays (§3 steps 3–4, M4).
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { formatTime } from '../../core/names';
import type { Chapter, HeatBucket, Segment } from '../../core/types';

interface Props {
  duration: number;
  buckets: HeatBucket[];
  chapters: Chapter[];
  segments: Segment[];
  selected: number | null;
  minSeg: number;
  pad: number;
  onSelect(i: number | null): void;
  onChange(segments: Segment[]): void;
}

const H = 220;
const TOP = 14;
const BOTTOM = 24;
const PLOT = H - TOP - BOTTOM;
const MIN_LEN = 1; // smallest a drag can shrink a segment to (s)

type Drag = { kind: 'start' | 'end' | 'move'; index: number; originT: number; orig: Segment; moved: boolean };

function niceStep(duration: number, width: number): number {
  const target = duration / Math.max(2, Math.floor(width / 90));
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
  return steps.find((s) => s >= target) ?? 7200;
}

export default function HeatmapEditor({ duration, buckets, chapters, segments, selected, minSeg, pad, onSelect, onChange }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<number | null>(null);
  const drag = useRef<Drag | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(300, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const x = (t: number) => (t / duration) * width;
  const y = (v: number) => TOP + (1 - v) * PLOT;
  const tAt = (clientX: number) => {
    const r = svgRef.current!.getBoundingClientRect();
    return Math.min(duration, Math.max(0, ((clientX - r.left) / r.width) * duration));
  };

  const area = useMemo(() => {
    if (buckets.length === 0) return null;
    const pts = buckets.map((b) => `${x((b.start + b.end) / 2).toFixed(1)},${y(b.value).toFixed(1)}`);
    const first = x(buckets[0].start);
    const last = x(buckets[buckets.length - 1].end);
    return {
      fill: `M${first},${y(0)} L${first},${y(buckets[0].value)} L${pts.join(' L')} L${last},${y(buckets[buckets.length - 1].value)} L${last},${y(0)} Z`,
      line: `M${first},${y(buckets[0].value)} L${pts.join(' L')} L${last},${y(buckets[buckets.length - 1].value)}`,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buckets, width, duration]);

  const ticks = useMemo(() => {
    const step = niceStep(duration, width);
    const out: number[] = [];
    for (let t = 0; t <= duration; t += step) out.push(t);
    return out;
  }, [duration, width]);

  const valueAt = (t: number) => buckets.find((b) => t >= b.start && t < b.end)?.value;

  function bounds(i: number, segs: Segment[]) {
    return { lo: i > 0 ? segs[i - 1].end : 0, hi: i < segs.length - 1 ? segs[i + 1].start : duration };
  }

  function onPointerDownSeg(e: RPointerEvent, index: number, kind: Drag['kind']) {
    e.stopPropagation();
    (e.target as Element).setPointerCapture(e.pointerId);
    drag.current = { kind, index, originT: tAt(e.clientX), orig: { ...segments[index] }, moved: false };
    onSelect(index);
  }

  function onPointerMove(e: RPointerEvent) {
    const t = tAt(e.clientX);
    setHover(t);
    const d = drag.current;
    if (!d) return;
    const delta = t - d.originT;
    if (Math.abs(delta) > duration / width) d.moved = true;
    if (!d.moved) return;
    const segs = segments.map((s) => ({ ...s }));
    const { lo, hi } = bounds(d.index, segs);
    const s = segs[d.index];
    if (d.kind === 'start') s.start = Math.min(Math.max(lo, d.orig.start + delta), s.end - MIN_LEN);
    else if (d.kind === 'end') s.end = Math.max(Math.min(hi, d.orig.end + delta), s.start + MIN_LEN);
    else {
      const len = d.orig.end - d.orig.start;
      const start = Math.min(Math.max(lo, d.orig.start + delta), hi - len);
      s.start = start;
      s.end = start + len;
    }
    s.start = Math.round(s.start * 10) / 10;
    s.end = Math.round(s.end * 10) / 10;
    onChange(segs);
  }

  function onPointerUp() {
    drag.current = null;
  }

  /** Click on empty graph → add a segment around the nearest local peak. */
  function onBackgroundClick(e: React.MouseEvent) {
    const t = tAt(e.clientX);
    let center = t;
    let len = Math.max(minSeg * 2, 8);
    let score = 0;
    if (buckets.length) {
      let bi = buckets.findIndex((b) => t >= b.start && t < b.end);
      if (bi < 0) bi = buckets.length - 1;
      for (let k = Math.max(0, bi - 2); k <= Math.min(buckets.length - 1, bi + 2); k++) {
        if (buckets[k].value > buckets[bi].value) bi = k;
      }
      const b = buckets[bi];
      center = (b.start + b.end) / 2;
      score = b.value;
      len = Math.min(15, Math.max(len, b.end - b.start));
    }
    // Free gap around the click.
    const sorted = [...segments].sort((a, b) => a.start - b.start);
    const prev = [...sorted].reverse().find((s) => s.end <= t);
    const next = sorted.find((s) => s.start >= t);
    const lo = prev ? prev.end : 0;
    const hi = next ? next.start : duration;
    if (sorted.some((s) => t >= s.start && t <= s.end) || hi - lo < MIN_LEN) return;
    let start = Math.max(lo, center - len / 2 - pad);
    let end = Math.min(hi, start + len + pad);
    start = Math.max(lo, Math.min(start, end - len - pad));
    if (end - start < MIN_LEN) return;
    const seg = { start: Math.round(start * 10) / 10, end: Math.round(end * 10) / 10, score: Math.round(score * 1000) / 1000 };
    const segs = [...sorted, seg].sort((a, b) => a.start - b.start);
    onChange(segs);
    onSelect(segs.indexOf(seg));
  }

  const hoverVal = hover !== null ? valueAt(hover) : undefined;

  return (
    <div className="heatmap" ref={wrapRef}>
      <svg
        ref={svgRef}
        width={width}
        height={H}
        viewBox={`0 0 ${width} ${H}`}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label="Replay heatmap with selected segments"
      >
        <rect x={0} y={0} width={width} height={H - BOTTOM} className="hm-bg" onClick={onBackgroundClick} />
        {[0.25, 0.5, 0.75].map((v) => (
          <line key={v} x1={0} x2={width} y1={y(v)} y2={y(v)} className="hm-grid" />
        ))}
        {chapters.map((c, i) => (
          <g key={i} className="hm-chapter" pointerEvents="none">
            <line x1={x(c.start)} x2={x(c.start)} y1={TOP} y2={y(0)} />
            {x(c.end) - x(c.start) > 60 && (
              <text x={x(c.start) + 4} y={TOP + 10}>
                {c.title.length > 24 ? c.title.slice(0, 23) + '…' : c.title}
              </text>
            )}
          </g>
        ))}
        {area && (
          <g pointerEvents="none">
            <path d={area.fill} className="hm-area" />
            <path d={area.line} className="hm-line" />
          </g>
        )}
        {!area && (
          <text x={width / 2} y={H / 2 - 10} className="hm-empty" textAnchor="middle" pointerEvents="none">
            No replay graph for this video — click to add segments
          </text>
        )}
        {segments.map((s, i) => {
          const x0 = x(s.start);
          const x1 = x(s.end);
          const sel = selected === i;
          return (
            <g key={i} className={`hm-seg${sel ? ' selected' : ''}`}>
              <rect x={x0} y={TOP} width={Math.max(2, x1 - x0)} height={PLOT} className="hm-seg-body" onPointerDown={(e) => onPointerDownSeg(e, i, 'move')} />
              <rect x={x0 - 4} y={TOP} width={8} height={PLOT} className="hm-handle" onPointerDown={(e) => onPointerDownSeg(e, i, 'start')} />
              <rect x={x1 - 4} y={TOP} width={8} height={PLOT} className="hm-handle" onPointerDown={(e) => onPointerDownSeg(e, i, 'end')} />
              <text x={(x0 + x1) / 2} y={TOP + PLOT - 6} textAnchor="middle" className="hm-seg-label" pointerEvents="none">
                {i + 1}
              </text>
              {sel && (
                <g
                  className="hm-remove"
                  transform={`translate(${Math.min(width - 10, Math.max(10, (x0 + x1) / 2))}, ${TOP - 2})`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onChange(segments.filter((_, k) => k !== i));
                    onSelect(null);
                  }}
                >
                  <title>Remove segment</title>
                  <circle r={9} />
                  <text textAnchor="middle" dy={4}>×</text>
                </g>
              )}
            </g>
          );
        })}
        {hover !== null && (
          <g pointerEvents="none" className="hm-hover">
            <line x1={x(hover)} x2={x(hover)} y1={TOP} y2={y(0)} />
            <text x={Math.min(width - 4, Math.max(4, x(hover) + 6))} y={H - BOTTOM - 6} textAnchor={x(hover) > width - 120 ? 'end' : 'start'}>
              {formatTime(hover)}
              {hoverVal !== undefined ? ` · ${(hoverVal * 100).toFixed(0)}%` : ''}
            </text>
          </g>
        )}
        <g className="hm-axis" pointerEvents="none">
          <line x1={0} x2={width} y1={y(0)} y2={y(0)} />
          {ticks.map((t) => (
            <text key={t} x={Math.min(width - 2, x(t) + 2)} y={H - 6} textAnchor={x(t) > width - 40 ? 'end' : 'start'}>
              {formatTime(t)}
            </text>
          ))}
        </g>
      </svg>
    </div>
  );
}
