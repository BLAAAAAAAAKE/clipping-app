// Child-process helpers. Arguments are always passed as arrays (NFR-6). Supports cancellation.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cancelledError } from './errors';

export interface RunOptions {
  signal?: AbortSignal;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  /** Receive raw stdout bytes instead of text (for PCM). */
  onStdoutBytes?: (chunk: Buffer) => void;
  cwd?: string;
  /** Extra environment variables, added to the current environment. */
  env?: Record<string, string>;
  /** Max bytes of stdout to keep in the result (default 64 MB). */
  maxBuffer?: number;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Kill a process and its children (yt-dlp spawns ffmpeg). */
export function killTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    } catch {
      child.kill();
    }
  } else {
    try {
      child.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }
}

export function run(bin: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(cancelledError());
    const env = opts.env ? { ...process.env, ...opts.env } : undefined;
    const child = spawn(bin, args, { cwd: opts.cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const max = opts.maxBuffer ?? 64 * 1024 * 1024;
    const out: Buffer[] = [];
    let outLen = 0;
    let stderr = '';
    const onAbort = () => killTree(child);
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout!.on('data', (b: Buffer) => {
      if (opts.onStdoutBytes) opts.onStdoutBytes(b);
      else {
        if (outLen < max) {
          out.push(b);
          outLen += b.length;
        }
        opts.onStdout?.(b.toString('utf8'));
      }
    });
    child.stderr!.on('data', (b: Buffer) => {
      const s = b.toString('utf8');
      stderr = (stderr + s).slice(-200_000);
      opts.onStderr?.(s);
    });
    child.on('error', (err) => {
      opts.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', (code) => {
      opts.signal?.removeEventListener('abort', onAbort);
      if (opts.signal?.aborted) return reject(cancelledError());
      resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr });
    });
  });
}
