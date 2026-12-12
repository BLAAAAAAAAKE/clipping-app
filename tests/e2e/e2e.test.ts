// End-to-end tests against real, long-lived public videos (§9). Needs network + bin/ sidecars.
// Run with: npm run test:e2e   (skipped in the normal `npm test`).
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { requireBinaries } from '../../src/core/binaries';
import { computePlan } from '../../src/core/fallback';
import { JobManager } from '../../src/core/jobs';
import { analyze, exportClip } from '../../src/core/pipeline';
import { run } from '../../src/core/proc';
import { combinedLength, parseProbe, probeArgs } from '../../src/core/renderer';
import type { AnalysisResult, DownloadMode } from '../../src/core/types';

const E2E = process.env.E2E === '1';
const VIDEO = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'; // public, long-lived, has a heatmap
const out = mkdtempSync(join(tmpdir(), 'clip-e2e-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

const bins = () => requireBinaries([join(__dirname, '..', '..', 'bin')]);
const noop = () => {};

async function duration(file: string) {
  const r = await run(bins().ffprobe, probeArgs(file));
  return parseProbe(r.stdout).duration;
}

describe.skipIf(!E2E)('end-to-end', { timeout: 600_000 }, () => {
  const jobs = new JobManager();
  let analysis: AnalysisResult;

  it('analyzes in under 5s using the heatmap (NFR-1)', async () => {
    const t0 = Date.now();
    analysis = await jobs.run('a', (job) => analyze(bins(), VIDEO, job, { maxResolution: 720 }, noop));
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(analysis.source).toBe('heatmap');
    expect(analysis.buckets.length).toBeGreaterThan(50);
  });

  const lengths: Record<string, number> = {};
  it.each<DownloadMode>(['sections', 'full'])('%s mode: output length within ±1s of the plan; both modes match', async (mode) => {
    const plan = computePlan(analysis, 30);
    const dir = join(out, mode);
    const res = await jobs.run('e', (job) =>
      exportClip(bins(), {
        analysis, segments: plan.segments, target: 30, maxResolution: 720, crossfade: 0.25,
        options: { outputDir: dir, downloadMode: mode, exportMode: 'both', keepSource: false },
      }, job, noop),
    );
    expect(res.files).toHaveLength(1 + plan.segments.length);
    const expected = combinedLength(plan.segments.map((s) => s.end - s.start), 0.25);
    const actual = await duration(res.files[0]);
    expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1);
    lengths[mode] = actual;
    if (lengths.sections && lengths.full) expect(Math.abs(lengths.sections - lengths.full)).toBeLessThan(0.1);
    expect(readdirSync(dir)).toHaveLength(1); // one per-video subfolder
  });

  it('captions + sentence snapping on: vertical highlight + clips render with the snapped length', async () => {
    const plan = computePlan(analysis, 30);
    const dir = join(out, 'captions');
    const stages = new Set<string>();
    const res = await jobs.run('e', (job) =>
      exportClip(bins(), {
        analysis, segments: plan.segments, target: 30, maxResolution: 720, crossfade: 0.25, aspect: 'vertical', reframe: 'blur',
        captions: { enabled: true, size: 'medium', position: 'bottom' },
        snap: { enabled: true, maxShift: 2 },
        options: { outputDir: dir, downloadMode: 'sections', exportMode: 'both', keepSource: false },
      }, job, (p) => stages.add(p.stage)),
    );
    expect(stages.has('transcribing')).toBe(true);
    expect(res.files).toHaveLength(1 + plan.segments.length);
    const final = plan.segments.map((s, i) => res.snapped?.find((c) => c.index === i)?.after ?? s);
    for (const c of res.snapped ?? []) {
      expect(Math.abs(c.after.start - c.before.start)).toBeLessThanOrEqual(2);
      expect(Math.abs(c.after.end - c.before.end)).toBeLessThanOrEqual(2);
    }
    expect(final.reduce((n, s) => n + s.end - s.start, 0)).toBeLessThanOrEqual(30 + 1e-3);
    const expected = combinedLength(final.map((s) => s.end - s.start), 0.25);
    expect(Math.abs((await duration(res.files[0])) - expected)).toBeLessThanOrEqual(1);
  });

  it('reports a deleted video clearly', async () => {
    await expect(jobs.run('a', (job) => analyze(bins(), 'https://youtu.be/aaaaaaaaaaa', job, { maxResolution: 720 }, noop))).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });

  it('cancel mid-download removes temp files and writes nothing', async () => {
    const plan = computePlan(analysis, 30);
    const dir = join(out, 'cancel');
    const p = jobs.run('e', (job) =>
      exportClip(bins(), {
        analysis, segments: plan.segments, target: 30, maxResolution: 720, crossfade: 0,
        options: { outputDir: dir, downloadMode: 'full', exportMode: 'combined', keepSource: false },
      }, job, noop),
    );
    setTimeout(() => jobs.cancel(), 3000);
    await expect(p).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(readdirSync(jobs.root).filter((n) => n.startsWith('job-'))).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });
});

// Trending tab (FR-48..FR-52): the live YouTube search still parses. Results change daily, so only
// the shape is checked, not specific videos.
describe.skipIf(!E2E)('trending search (live)', { timeout: 120_000 }, () => {
  it('page 1 and "More" return real, long-enough videos, with new ones on page 2', async () => {
    const { fetchTrending } = await import('../../src/core/metadata');
    const { mergePages } = await import('../../src/core/discover');
    const p1 = await fetchTrending(bins().ytdlp, 'podcast', 'week', 0);
    expect(p1.videos.length).toBeGreaterThanOrEqual(6);
    expect(p1.hasMore).toBe(true);
    for (const v of p1.videos) {
      expect(v.id).toMatch(/^[A-Za-z0-9_-]{11}$/);
      if (v.duration !== null) expect(v.duration).toBeGreaterThanOrEqual(60);
    }
    const p2 = await fetchTrending(bins().ytdlp, 'podcast', 'week', 1);
    expect(mergePages(p1.videos, p2.videos).length).toBeGreaterThan(p1.videos.length);
  });

  it.each(['today', 'month'] as const)('the "%s" filter returns videos too', async (period) => {
    const { fetchTrending } = await import('../../src/core/metadata');
    expect((await fetchTrending(bins().ytdlp, 'news', period, 0)).videos.length).toBeGreaterThan(0);
  });

  it('a picked trending video analyzes like a pasted link', async () => {
    const { fetchTrending } = await import('../../src/core/metadata');
    const [first] = (await fetchTrending(bins().ytdlp, 'podcast', 'week', 0)).videos;
    const a = await new JobManager().run('analyze', (job) => analyze(bins(), first.url, job, { maxResolution: 720 }, noop));
    expect(a.videoId).toBe(first.id);
    expect(a.duration).toBeGreaterThan(0);
  });
});
