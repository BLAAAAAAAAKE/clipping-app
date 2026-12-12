// Captions end-to-end with the real ffmpeg + whisper.cpp binaries, but no network: a short spoken
// sample (tests/fixtures/speech.m4a) is turned into a video, cut into two pieces with a crossfade,
// transcribed, and rendered with burned-in captions. Run with: npm run test:e2e
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { requireBinaries } from '../../src/core/binaries';
import { buildCaptionFile, captionLayout, buildCues, remapWords } from '../../src/core/captions';
import { run } from '../../src/core/proc';
import { buildCombinedArgs, combinedLength, frameSize, parseProbe, probeArgs, type InputClip } from '../../src/core/renderer';
import { snapToSentences, snapWindows } from '../../src/core/selector';
import { transcribeAll, transcribeEach } from '../../src/core/transcribe';
import type { Transcript } from '../../src/core/types';

const E2E = process.env.E2E === '1';
const dir = mkdtempSync(join(tmpdir(), 'clip-captions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const bins = () => requireBinaries([join(__dirname, '..', '..', 'bin')]);

/** One video frame at time `t`, as 8-bit grey pixels. */
async function grabFrame(file: string, t: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  const r = await run(bins().ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'], {
    onStdoutBytes: (b) => parts.push(b),
  });
  expect(r.code).toBe(0);
  return Buffer.concat(parts);
}

describe.skipIf(!E2E)('captions with real whisper + ffmpeg', { timeout: 300_000 }, () => {
  const source = join(dir, 'source.mp4');
  // Two pieces of the ~10s sample: "Welcome back… testing" and "Does it work? I really hope so…".
  const segments = [{ start: 0, end: 4.5 }, { start: 5.3, end: 10.1 }];
  const inputs: InputClip[] = segments.map((s) => ({ path: source, start: s.start, duration: s.end - s.start }));
  const info = { width: 640, height: 360, fps: '30', hasAudio: true, duration: 10.5 };
  const enc = { maxHeight: 1080, aspect: 'vertical' as const, reframe: 'blur' as const };
  const xf = 0.25;
  let transcript: Transcript;

  it('whisper is installed (npm run fetch-binaries)', () => {
    expect(bins().whisper).toBeDefined();
  });

  it('transcribes each piece into source-video time', async () => {
    const mk = await run(bins().ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-n', '-f', 'lavfi', '-i', 'color=c=gray:s=640x360:r=30:d=10.5',
      '-i', join(__dirname, '..', 'fixtures', 'speech.m4a'), '-shortest', '-c:v', 'libx264', '-c:a', 'aac', source,
    ]);
    expect(mk.code).toBe(0);
    const ac = new AbortController();
    transcript = await transcribeAll(
      { ffmpeg: bins().ffmpeg, whisper: bins().whisper!, workDir: dir, signal: ac.signal },
      inputs.map((clip, i) => ({ clip, srcStart: segments[i].start })),
    );
    const words = transcript.segments.flatMap((s) => s.words);
    const text = words.map((w) => w.text.toLowerCase()).join(' ');
    expect(text).toContain('welcome back');
    expect(text).toContain('does it work');
    // Piece 2 was transcribed from a file starting at 0, but its words carry source times (≥ 5.3s).
    const does = words.find((w) => /^does$/i.test(w.text))!;
    expect(does.start).toBeGreaterThan(5.3);
    expect(does.start).toBeLessThan(6.5);
  });

  it('snaps mid-sentence cuts to real sentence breaks found by whisper', async () => {
    // Cuts chosen mid-sentence: 1.0s is inside "Welcome back…", 6.2s inside "Does it work?".
    const picked = [{ start: 1.0, end: 4.0, score: 1 }, { start: 6.2, end: 9.0, score: 1 }];
    const wins = snapWindows(picked, info.duration, 2);
    const ac = new AbortController();
    const work = join(dir, 'snap'); // own folder: the earlier test already wrote speech_00.wav etc.
    mkdirSync(work);
    const perWindow = await transcribeEach(
      { ffmpeg: bins().ffmpeg, whisper: bins().whisper!, workDir: work, signal: ac.signal },
      wins.map((w) => ({ clip: { path: source, start: w.start, duration: w.end - w.start }, srcStart: w.start })),
    );
    const out = snapToSentences(picked, perWindow, { maxShift: 2, target: 60, minSeg: 1, duration: info.duration });
    const moved = out.flatMap((s, i) => [
      ...(s.start !== picked[i].start ? [s.start] : []),
      ...(s.end !== picked[i].end ? [s.end] : []),
    ]);
    expect(moved.length).toBeGreaterThan(0);
    // No word is cut through at any moved cut point.
    const words = perWindow.flatMap((t) => t.segments.flatMap((s) => s.words));
    for (const cut of moved) expect(words.filter((w) => w.start + 0.05 < cut && cut < w.end - 0.05)).toEqual([]);
    out.forEach((s, i) => {
      expect(Math.abs(s.start - picked[i].start)).toBeLessThanOrEqual(2);
      expect(Math.abs(s.end - picked[i].end)).toBeLessThanOrEqual(2);
    });
  });

  it('renders a vertical highlight with captions at the right times', async () => {
    const frame = frameSize(info, enc);
    const ass = buildCaptionFile(transcript, segments.map((s, i) => ({ srcStart: s.start, duration: inputs[i].duration })), xf, frame, { size: 'medium', position: 'bottom' });
    expect(ass).not.toBeNull();
    writeFileSync(join(dir, 'captions_combined.ass'), ass!);

    const withCaps = join(dir, 'with.mp4');
    const without = join(dir, 'without.mp4');
    for (const [out, subtitles] of [[withCaps, 'captions_combined.ass'], [without, undefined]] as const) {
      const r = await run(bins().ffmpeg, buildCombinedArgs(inputs, out, info, xf, { ...enc, subtitles }), { cwd: dir });
      expect(r.stderr).toBe('');
      expect(r.code).toBe(0);
    }
    const probed = parseProbe((await run(bins().ffprobe, probeArgs(withCaps))).stdout);
    expect(probed).toMatchObject({ width: 1080, height: 1920 });
    expect(Math.abs(probed.duration - combinedLength(inputs.map((c) => c.duration), xf))).toBeLessThan(0.3);

    // Halfway through the first caption of piece 2, the frames differ (text is drawn)…
    const layout = captionLayout(frame.width, frame.height, 'medium', 'bottom');
    const cues = buildCues(remapWords(transcript, segments.map((s, i) => ({ srcStart: s.start, duration: inputs[i].duration })), xf), { maxChars: layout.maxChars });
    const cue = cues.find((c) => /does/i.test(c.text))!;
    const t = (cue.start + cue.end) / 2;
    const a = await grabFrame(withCaps, t);
    const b = await grabFrame(without, t);
    let changed = 0;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 60) changed++;
    expect(changed).toBeGreaterThan(2000);
  });
});
