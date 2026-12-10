// One active job at a time (§6.2 jobs.ts): state, temp dir and cancellation (FR-15, NFR-3).
import { mkdirSync, readdirSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppError, cancelledError } from './errors';
import { removeDir } from './output';

export interface Job {
  id: string;
  kind: string;
  tmpDir: string;
  signal: AbortSignal;
}

export class JobManager {
  private active: (Job & { controller: AbortController }) | null = null;

  constructor(private tempRoot = join(tmpdir(), 'clipping-app')) {
    mkdirSync(this.tempRoot, { recursive: true });
  }

  get busy(): boolean {
    return this.active !== null;
  }

  get root(): string {
    return this.tempRoot;
  }

  /** Remove temp folders left behind by a crash. Call at startup, when no job is running. */
  async cleanupStale(): Promise<void> {
    if (this.active) return;
    for (const name of readdirSync(this.tempRoot)) {
      if (name.startsWith('job-')) await removeDir(join(this.tempRoot, name));
    }
  }

  /** Run `fn` as the active job. The temp dir is always deleted afterwards — success, failure or cancel. */
  async run<T>(kind: string, fn: (job: Job) => Promise<T>): Promise<T> {
    if (this.active) throw new AppError('BUSY', 'Another job is already running.', 'Wait for it to finish or cancel it.');
    const controller = new AbortController();
    // Claim the slot synchronously so a second call (or cancel) sees this job immediately.
    const job = { id: '', kind, tmpDir: '', signal: controller.signal, controller };
    this.active = job;
    try {
      job.tmpDir = await mkdtemp(join(this.tempRoot, 'job-'));
      job.id = job.tmpDir.slice(-6);
      if (controller.signal.aborted) throw cancelledError();
      return await fn(job);
    } finally {
      this.active = null;
      if (job.tmpDir) await removeDir(job.tmpDir);
    }
  }

  cancel(): boolean {
    if (!this.active) return false;
    this.active.controller.abort();
    return true;
  }
}
