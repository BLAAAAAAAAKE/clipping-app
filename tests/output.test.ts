import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '../src/core/errors';
import { JobManager } from '../src/core/jobs';
import { clipFileName, fileTimestamp, formatTime, highlightFileName, sanitizeFileName, videoFolderName } from '../src/core/names';
import { checkWritable, createVideoFolder, estimateSpace, moveNoOverwrite, preflight } from '../src/core/output';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'clip-test-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('names (FR-13, FR-21, FR-22)', () => {
  it('sanitizes titles', () => {
    expect(sanitizeFileName('My: Video / "Best" <Part> 1?')).toBe('My_Video_Best_Part_1');
    expect(sanitizeFileName('  ...hidden  ')).toBe('hidden');
    expect(sanitizeFileName('CON')).toBe('video_CON');
    expect(sanitizeFileName('???')).toBe('video');
    expect(sanitizeFileName('a\u0000b\nc')).toBe('a_b_c');
    expect(sanitizeFileName('x'.repeat(200)).length).toBe(80);
    expect(sanitizeFileName('../../etc/passwd')).not.toContain('/');
  });

  it('builds the spec file names', () => {
    expect(highlightFileName('My Video', 60)).toBe('My_Video_highlights_60s.mp4');
    expect(highlightFileName('My Video', 60, true)).toBe('My_Video_highlights_60s_vertical.mp4');
    expect(clipFileName(0, { start: 754, end: 766 }, true)).toBe('clip_01_00-12-34_to_00-12-46_vertical.mp4');
    expect(videoFolderName('My Video', 'dQw4w9WgXcQ')).toBe('My_Video_dQw4w9WgXcQ');
    expect(clipFileName(0, { start: 754, end: 766 })).toBe('clip_01_00-12-34_to_00-12-46.mp4');
    expect(clipFileName(1, { start: 1865.4, end: 1879.2 })).toBe('clip_02_00-31-05_to_00-31-20.mp4');
    expect(fileTimestamp(3 * 3600 + 5)).toBe('03-00-05');
    expect(formatTime(3754)).toBe('1:02:34');
    expect(formatTime(65.25, 1)).toBe('1:05.3');
  });
});

describe('output folder (FR-21, FR-23, FR-24)', () => {
  it('creates a per-video subfolder and suffixes on conflict, never reusing', async () => {
    const a = await createVideoFolder(dir, 'My Video', 'dQw4w9WgXcQ');
    writeFileSync(join(a, 'existing.mp4'), 'keep');
    const b = await createVideoFolder(dir, 'My Video', 'dQw4w9WgXcQ');
    const c = await createVideoFolder(dir, 'My Video', 'dQw4w9WgXcQ');
    expect(a.endsWith('My_Video_dQw4w9WgXcQ')).toBe(true);
    expect(b.endsWith('My_Video_dQw4w9WgXcQ_2')).toBe(true);
    expect(c.endsWith('My_Video_dQw4w9WgXcQ_3')).toBe(true);
    expect(readdirSync(a)).toEqual(['existing.mp4']);
  });

  it('moveNoOverwrite refuses to clobber', async () => {
    writeFileSync(join(dir, 'a'), 'A');
    writeFileSync(join(dir, 'b'), 'B');
    await expect(moveNoOverwrite(join(dir, 'a'), join(dir, 'b'))).rejects.toThrow(/already exists/);
    await moveNoOverwrite(join(dir, 'a'), join(dir, 'c'));
    expect(existsSync(join(dir, 'c'))).toBe(true);
  });

  it('rejects a folder that cannot be written', async () => {
    const file = join(dir, 'not-a-dir');
    writeFileSync(file, '');
    await expect(checkWritable(file)).rejects.toMatchObject({ code: 'NOT_WRITABLE' });
    await expect(checkWritable(join(dir, 'missing'))).rejects.toMatchObject({ code: 'NOT_WRITABLE' });
    await expect(preflight(file, dir, { temp: 0, output: 0 })).rejects.toBeInstanceOf(AppError);
  });

  it('reports a full disk before downloading', async () => {
    await expect(preflight(dir, dir, { temp: 1e18, output: 1e18 })).rejects.toMatchObject({ code: 'DISK_FULL' });
    await expect(preflight(dir, dir, { temp: 1, output: 1 })).resolves.toBeUndefined();
  });

  it('estimates space from the reported format size', () => {
    const segs = [{ start: 0, end: 30, score: 1 }, { start: 100, end: 130, score: 1 }];
    const base = { fullSize: 600e6, duration: 600, segments: segs, keepSource: false };
    const sec = estimateSpace({ ...base, downloadMode: 'sections', exportMode: 'combined' });
    const full = estimateSpace({ ...base, downloadMode: 'full', exportMode: 'both', keepSource: true });
    expect(sec.temp).toBeLessThan(full.temp);
    expect(full.output).toBeGreaterThan(600e6);
  });
});

describe('jobs (FR-15, NFR-3)', () => {
  it('deletes the temp dir on success, failure and cancel; allows one job at a time', async () => {
    const jm = new JobManager(join(dir, 'tmp'));
    let seen = '';
    await jm.run('x', async (job) => {
      seen = job.tmpDir;
      writeFileSync(join(job.tmpDir, 'f'), 'x');
      await expect(jm.run('y', async () => 1)).rejects.toMatchObject({ code: 'BUSY' });
    });
    expect(existsSync(seen)).toBe(false);

    await expect(jm.run('x', async (job) => {
      seen = job.tmpDir;
      throw new Error('boom');
    })).rejects.toThrow('boom');
    expect(existsSync(seen)).toBe(false);

    const p = jm.run('x', (job) => new Promise((_, rej) => {
      seen = job.tmpDir;
      job.signal.addEventListener('abort', () => rej(new AppError('CANCELLED', 'Cancelled.')));
    }));
    expect(jm.cancel()).toBe(true);
    await expect(p).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(existsSync(seen)).toBe(false);
    expect(jm.cancel()).toBe(false);
  });

  it('cleans up stale job folders', async () => {
    const root = join(dir, 'tmp2');
    mkdirSync(join(root, 'job-stale'), { recursive: true });
    const jm = new JobManager(root);
    await jm.cleanupStale();
    expect(readdirSync(root)).toEqual([]);
  });
});
