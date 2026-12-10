// Output folder handling (§6.2 output.ts, FR-21..FR-24). The native folder picker itself lives in
// the Electron main process; this module is UI-agnostic so the CLI can share it.
import { constants, existsSync } from 'node:fs';
import { copyFile, mkdir, rename, rm, stat, statfs, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { AppError } from './errors';
import { videoFolderName } from './names';
import type { DownloadMode, ExportMode, Segment } from './types';

export function defaultOutputDir(home = homedir()): string {
  for (const d of ['Videos', 'Movies', 'Downloads']) {
    const p = join(home, d);
    if (existsSync(p)) return p;
  }
  return home;
}

/** Create `<base>/<title>_<id>`, adding _2, _3… if it already exists (FR-23). Never reuses a folder. */
export async function createVideoFolder(base: string, title: string, videoId: string): Promise<string> {
  const name = videoFolderName(title, videoId);
  for (let n = 1; n < 1000; n++) {
    const p = join(base, n === 1 ? name : `${name}_${n}`);
    try {
      await mkdir(p); // non-recursive: fails with EEXIST instead of reusing
      return p;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') continue;
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') throw notWritable(base);
      throw e;
    }
  }
  throw new AppError('NOT_WRITABLE', 'Too many existing folders for this video.', `Clean up ${base}.`);
}

const notWritable = (dir: string) =>
  new AppError('NOT_WRITABLE', 'Can\'t write to the chosen folder.', `Pick a different folder. (${dir})`);

export async function checkWritable(dir: string): Promise<void> {
  try {
    const s = await stat(dir);
    if (!s.isDirectory()) throw new Error('not a directory');
    const probe = join(dir, `.clipping-app-write-test-${process.pid}-${Date.now()}`);
    await writeFile(probe, 'ok', { flag: 'wx' });
    await unlink(probe);
  } catch {
    throw notWritable(dir);
  }
}

export async function freeBytes(dir: string): Promise<number | null> {
  try {
    const s = await statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

export interface SpaceNeeds {
  /** Bytes the temp folder needs (downloads + intermediate files). */
  temp: number;
  /** Bytes the output folder needs (finished files, kept source). */
  output: number;
}

/**
 * Estimate disk needs from yt-dlp's reported full-video size (FR-24). Outputs are re-encoded at a
 * similar bitrate, so the source's bytes/second is a reasonable proxy for every file we write.
 */
export function estimateSpace(opts: {
  fullSize: number;
  duration: number;
  segments: Segment[];
  downloadMode: DownloadMode;
  exportMode: ExportMode;
  keepSource: boolean;
}): SpaceNeeds {
  const { fullSize, duration, segments } = opts;
  const rate = duration > 0 ? fullSize / duration : 0;
  const selected = segments.reduce((s, x) => s + (x.end - x.start), 0);
  const outCount = (opts.exportMode === 'both' ? 2 : 1) * selected * rate * 1.3; // re-encode headroom
  const download = opts.downloadMode === 'full' ? fullSize : selected * rate * 1.5; // sections round to keyframes
  return {
    temp: Math.round(download * 1.1),
    output: Math.round(outCount + (opts.downloadMode === 'full' && opts.keepSource ? fullSize : 0)),
  };
}

const fmtBytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

/** Preflight before any download: folder writable + enough space (FR-24). */
export async function preflight(outputDir: string, tmpDir: string, needs: SpaceNeeds): Promise<void> {
  await checkWritable(outputDir);
  const outFree = await freeBytes(outputDir);
  const tmpFree = await freeBytes(tmpDir);
  // Same volume? Then both needs come out of the same pool.
  let sameVolume = false;
  try {
    sameVolume = (await stat(outputDir)).dev === (await stat(tmpDir)).dev;
  } catch {
    /* ignore */
  }
  if (sameVolume && outFree !== null) {
    const need = needs.temp + needs.output;
    if (need > outFree) throw diskFull(outputDir, need, outFree);
    return;
  }
  if (outFree !== null && needs.output > outFree) throw diskFull(outputDir, needs.output, outFree);
  if (tmpFree !== null && needs.temp > tmpFree) throw diskFull(tmpDir, needs.temp, tmpFree);
}

const diskFull = (dir: string, need: number, free: number) =>
  new AppError('DISK_FULL', 'Not enough free disk space.', `Needs about ${fmtBytes(need)}, but only ${fmtBytes(free)} is free on ${dir}.`);

/** Move a file without ever overwriting the destination (FR-23). Works across volumes. */
export async function moveNoOverwrite(src: string, dest: string): Promise<void> {
  if (existsSync(dest)) throw new AppError('NOT_WRITABLE', `File already exists: ${dest}`);
  try {
    await rename(src, dest);
  } catch {
    await copyFile(src, dest, constants.COPYFILE_EXCL);
    await unlink(src);
  }
}

/** Remove a folder, retrying briefly — on Windows a just-killed process can hold file locks. */
export async function removeDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
}
