// Locate the yt-dlp / ffmpeg / ffprobe sidecars, and update yt-dlp in place (NFR-4).
import { existsSync, mkdirSync, copyFileSync, chmodSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { AppError } from './errors';
import { run } from './proc';

/** whisper.cpp's command-line program plus the speech model file it loads. */
export interface WhisperPaths {
  cli: string;
  model: string;
}

export interface Binaries {
  ytdlp: string;
  ffmpeg: string;
  ffprobe: string;
  /** Optional: only needed when captions are on, so a missing whisper is not an error here. */
  whisper?: WhisperPaths;
}

export const WHISPER_MODEL_FILE = 'ggml-base.en.bin';

/**
 * Find whisper-cli and its model. Layout (from scripts/fetch-binaries.mjs):
 *   <bin dir>/whisper/whisper-cli(.exe)   (+ its .dll/.so files next to it)
 *   <bin dir>/models/ggml-base.en.bin
 * CLIP_WHISPER and CLIP_WHISPER_MODEL override the search. Returns null if either is missing.
 */
export function findWhisper(searchDirs: string[]): WhisperPaths | null {
  const firstExisting = (paths: string[]) => paths.find((p) => existsSync(p)) ?? null;
  const envCli = process.env.CLIP_WHISPER;
  const envModel = process.env.CLIP_WHISPER_MODEL;
  const pathDirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  const cli = firstExisting([
    ...(envCli ? [envCli] : []),
    ...searchDirs.map((d) => join(d, 'whisper', exe('whisper-cli'))),
    ...pathDirs.map((d) => join(d, exe('whisper-cli'))),
  ]);
  const model = firstExisting([...(envModel ? [envModel] : []), ...searchDirs.map((d) => join(d, 'models', WHISPER_MODEL_FILE))]);
  return cli && model ? { cli, model } : null;
}

export const missingWhisperError = () =>
  new AppError(
    'MISSING_BINARY',
    'Captions and sentence snapping need whisper.cpp, which was not found.',
    'Run "npm run fetch-binaries" to download it, or turn off Captions and Snap to sentences.',
  );

type Name = 'ytdlp' | 'ffmpeg' | 'ffprobe';
const FILE: Record<Name, string> = { ytdlp: 'yt-dlp', ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' };
const ENV: Record<Name, string> = { ytdlp: 'CLIP_YTDLP', ffmpeg: 'CLIP_FFMPEG', ffprobe: 'CLIP_FFPROBE' };
const exe = (n: string) => (process.platform === 'win32' ? `${n}.exe` : n);

export function findBinary(name: Name, searchDirs: string[]): string | null {
  const override = process.env[ENV[name]];
  if (override && existsSync(override)) return override;
  const dirs = [...searchDirs, ...(process.env.PATH ?? '').split(delimiter).filter(Boolean)];
  for (const d of dirs) {
    const p = join(d, exe(FILE[name]));
    if (existsSync(p)) return p;
  }
  return null;
}

export function resolveBinaries(searchDirs: string[]): { bins: Partial<Binaries>; missing: Name[] } {
  const bins: Partial<Binaries> = {};
  const missing: Name[] = [];
  for (const n of Object.keys(FILE) as Name[]) {
    const p = findBinary(n, searchDirs);
    if (p) bins[n] = p;
    else missing.push(n);
  }
  return { bins, missing };
}

export function requireBinaries(searchDirs: string[]): Binaries {
  const { bins, missing } = resolveBinaries(searchDirs);
  if (missing.length) {
    const names = missing.map((m) => FILE[m]).join(', ');
    throw new AppError('MISSING_BINARY', `Required program not found: ${names}.`, `Put ${names} in the app's bin folder or on your PATH (searched: ${searchDirs.join(', ')}).`);
  }
  const whisper = findWhisper(searchDirs);
  return { ...(bins as Binaries), ...(whisper ? { whisper } : {}) };
}

export async function binaryVersion(bin: string, kind: Name): Promise<string> {
  const r = await run(bin, kind === 'ytdlp' ? ['--version'] : ['-version']);
  const first = r.stdout.split(/\r?\n/)[0] ?? '';
  return kind === 'ytdlp' ? first.trim() : (first.match(/version\s+(\S+)/)?.[1] ?? first.trim());
}

/**
 * Update yt-dlp. Bundled sidecars may live in a read-only install folder, so the binary is first
 * copied into a writable per-user folder (which is searched first) and updated there with `-U`.
 */
export async function updateYtDlp(current: string, userBinDir: string): Promise<{ path: string; output: string; version: string }> {
  mkdirSync(userBinDir, { recursive: true });
  const target = join(userBinDir, exe('yt-dlp'));
  if (current !== target) {
    copyFileSync(current, target);
    if (process.platform !== 'win32') chmodSync(target, 0o755);
  }
  const r = await run(target, ['-U']);
  const output = (r.stdout + '\n' + r.stderr).trim();
  if (r.code !== 0) throw new AppError('UNKNOWN', 'yt-dlp update failed.', output.split(/\r?\n/).slice(-2).join(' '));
  return { path: target, output, version: await binaryVersion(target, 'ytdlp') };
}
