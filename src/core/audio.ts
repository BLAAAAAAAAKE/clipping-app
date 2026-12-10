// Per-second RMS loudness for the audio-energy fallback (§5.3.2).
import { AppError } from './errors';
import { run } from './proc';
import { buildAudioPcmArgs } from './renderer';

const RATE = 8000;

/** Pure: RMS of each whole second of 16-bit mono PCM. A trailing partial second is included. */
export class RmsAccumulator {
  private leftover: Buffer | null = null;
  private sumSq = 0;
  private count = 0;
  readonly values: number[] = [];
  constructor(private rate = RATE) {}

  push(chunk: Buffer): void {
    const buf = this.leftover ? Buffer.concat([this.leftover, chunk]) : chunk;
    const usable = buf.length - (buf.length % 2);
    this.leftover = usable < buf.length ? Buffer.from(buf.subarray(usable)) : null;
    for (let o = 0; o < usable; o += 2) {
      const v = buf.readInt16LE(o) / 32768;
      this.sumSq += v * v;
      if (++this.count === this.rate) this.flush();
    }
  }

  private flush(): void {
    this.values.push(Math.sqrt(this.sumSq / this.count));
    this.sumSq = 0;
    this.count = 0;
  }

  finish(): number[] {
    if (this.count > this.rate / 4) this.flush();
    return this.values;
  }
}

export async function computeRms(ffmpeg: string, input: string, signal?: AbortSignal): Promise<number[]> {
  const acc = new RmsAccumulator(RATE);
  const r = await run(ffmpeg, buildAudioPcmArgs(input, RATE), { signal, onStdoutBytes: (b) => acc.push(b) });
  if (r.code !== 0) throw new AppError('PROCESSING_FAILED', 'Couldn\'t analyze the audio.', undefined, r.stderr.slice(-500));
  return acc.finish();
}
