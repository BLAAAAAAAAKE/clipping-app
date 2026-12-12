// The end-to-end flow shared by the desktop app and the CLI: analyze → export.
import { mkdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { computeRms } from './audio';
import { missingWhisperError, type Binaries } from './binaries';
import { buildCaptionFile, mergeTranscripts, normalizeCaptionOptions, type Piece } from './captions';
import { downloadAudio, downloadFull, downloadSections, type DlContext } from './downloader';
import { AppError, cancelledError, toAppError } from './errors';
import { audioBuckets } from './fallback';
import type { Job } from './jobs';
import { fetchInfo } from './metadata';
import { clipFileName, fullVideoFileName, highlightFileName } from './names';
import { createVideoFolder, estimateSpace, moveNoOverwrite, preflight, removeDir } from './output';
import { run } from './proc';
import { buildClipArgs, buildCombinedArgs, combinedLength, frameSize, parseProbe, parseProgressSeconds, probeArgs, type InputClip, type MediaInfo } from './renderer';
import { DEFAULT_SELECTOR, mergeSegments, normalizeSnapOptions, snapToSentences, snapWindows, type Range } from './selector';
import { transcribeEach } from './transcribe';
import type { AnalysisResult, ExportRequest, ExportResult, JobProgress, Segment, SnapChange, Transcript } from './types';
import { parseYouTubeUrl } from './urls';

export type ProgressFn = (p: JobProgress) => void;

export interface AnalyzeOptions {
  maxResolution: number;
  /** Disable the (slow) audio fallback, e.g. for tests. */
  skipAudio?: boolean;
  /** Testing aids: pretend the video has no heatmap / chapters to exercise the fallback chain. */
  ignoreHeatmap?: boolean;
  ignoreChapters?: boolean;
}

/** Fetch metadata and decide the selection source, following the fallback chain (FR-4, FR-5, §5.3). */
export async function analyze(bins: Binaries, rawUrl: string, job: Job, opts: AnalyzeOptions, progress: ProgressFn): Promise<AnalysisResult> {
  const parsed = parseYouTubeUrl(rawUrl); // FR-3: validate before any network call
  if (!parsed.ok) throw new AppError('INVALID_URL', parsed.error);

  progress({ stage: 'fetching', message: 'Fetching video info…' });
  const info = await fetchInfo(bins.ytdlp, parsed.url, opts.maxResolution, job.signal);
  const base = {
    videoId: info.videoId,
    url: parsed.url,
    title: info.title,
    duration: info.duration,
    thumbnail: info.thumbnail,
    uploader: info.uploader,
    chapters: info.chapters,
    estimatedSize: info.estimatedSize,
  };

  if (info.heatmap.length > 0 && !opts.ignoreHeatmap) return { ...base, source: 'heatmap', buckets: info.heatmap, notices: [] };

  const noHeat = 'This video has no "Most replayed" data (common for new, short or low-view videos).';
  if (info.chapters.length >= 2 && !opts.ignoreChapters) {
    return { ...base, source: 'chapters', buckets: [], notices: [`${noHeat} Using the video's chapters instead.`] };
  }

  if (!opts.skipAudio) {
    try {
      progress({ stage: 'analyzing', message: 'No replay data — analyzing audio for loud moments…', percent: 0 });
      const ctx: DlContext = { ytdlp: bins.ytdlp, ffmpeg: bins.ffmpeg, url: parsed.url, tmpDir: job.tmpDir, maxRes: opts.maxResolution, signal: job.signal };
      const audio = await downloadAudio(ctx, (p) =>
        progress({ stage: 'analyzing', message: 'Downloading audio for analysis…', percent: p * 0.8 }),
      );
      progress({ stage: 'analyzing', message: 'Measuring loudness…', percent: 85 });
      const rms = await computeRms(bins.ffmpeg, audio, job.signal);
      if (rms.length > 0) {
        return { ...base, source: 'audio', buckets: audioBuckets(rms), notices: [`${noHeat} Using the loudest moments of the audio instead.`] };
      }
    } catch (e) {
      if (job.signal.aborted) throw cancelledError();
      const err = toAppError(e);
      if (err.code === 'NO_NETWORK') throw err;
      // Otherwise fall through to even sampling.
    }
  }
  return { ...base, source: 'even', buckets: [], notices: [`${noHeat} Using evenly spaced samples instead.`] };
}

/** Clamp, sort and de-overlap user-edited segments (FR-8). */
export function normalizeSegments(segments: Segment[], duration: number): Segment[] {
  const clamped = segments
    .map((s) => ({ start: Math.max(0, Math.min(duration, s.start)), end: Math.max(0, Math.min(duration, s.end)), score: s.score ?? 0 }))
    .filter((s) => s.end - s.start >= 0.5);
  return mergeSegments(clamped, 0);
}

async function probe(ffprobe: string, file: string, signal: AbortSignal): Promise<MediaInfo> {
  const r = await run(ffprobe, probeArgs(file), { signal });
  if (r.code !== 0) throw new AppError('PROCESSING_FAILED', 'Couldn\'t read the downloaded video.', undefined, r.stderr.slice(-500));
  return parseProbe(r.stdout);
}

async function ffmpeg(bin: string, args: string[], expectSec: number, signal: AbortSignal, onPct: (p: number) => void, cwd?: string): Promise<void> {
  const r = await run(bin, args, {
    signal,
    cwd,
    onStdout: (s) => {
      const sec = parseProgressSeconds(s);
      if (sec !== null && expectSec > 0) onPct(Math.min(100, (sec / expectSec) * 100));
    },
  });
  if (r.code !== 0) {
    const last = r.stderr.trim().split(/\r?\n/).slice(-3).join(' ');
    throw new AppError('PROCESSING_FAILED', 'Video processing failed.', last || undefined, r.stderr.slice(-2000));
  }
}

/** Download, cut, join and write the output files (FR-9..FR-13, FR-19..FR-24). */
export async function exportClip(bins: Binaries, req: ExportRequest, job: Job, progress: ProgressFn): Promise<ExportResult> {
  const { analysis: a, options: opt } = req;
  const parsed = parseYouTubeUrl(a.url);
  if (!parsed.ok || parsed.videoId !== a.videoId) throw new AppError('INVALID_URL', 'Invalid video URL.');
  const requested = normalizeSegments(req.segments, a.duration);
  if (requested.length === 0) throw new AppError('PROCESSING_FAILED', 'No segments selected.', 'Add at least one segment on the graph.');
  const downloadMode = opt.downloadMode;
  const keepSource = downloadMode === 'full' && opt.keepSource;
  const captions = normalizeCaptionOptions(req.captions);
  const snap = normalizeSnapOptions(req.snap);
  const needSpeech = captions.enabled || snap.enabled;
  const signal = job.signal;
  const check = () => {
    if (signal.aborted) throw cancelledError();
  };
  // Fail before downloading anything if captions/snapping are on but whisper isn't installed.
  if (needSpeech && !bins.whisper) throw missingWhisperError();

  // With snapping, each segment is downloaded with some room around it (its "window", see
  // snapWindows) so a cut can move up to maxShift seconds. Without it, window = the segment.
  const windows: Range[] = snap.enabled ? snapWindows(requested, a.duration, snap.maxShift) : requested.map((s) => ({ start: s.start, end: s.end }));

  // FR-24: preflight before downloading anything.
  progress({ stage: 'fetching', message: 'Checking output folder…' });
  await mkdir(opt.outputDir, { recursive: true }).catch(() => undefined);
  await preflight(
    opt.outputDir,
    job.tmpDir,
    estimateSpace({ fullSize: a.estimatedSize, duration: a.duration, segments: windows.map((w) => ({ ...w, score: 0 })), downloadMode, exportMode: opt.exportMode, keepSource }),
  );

  // Download. `windowInputs[i]` reads window i: from its own section file, or from the full video.
  const ctx: DlContext = { ytdlp: bins.ytdlp, ffmpeg: bins.ffmpeg, url: parsed.url, tmpDir: job.tmpDir, maxRes: req.maxResolution, signal };
  let windowInputs: InputClip[];
  let fullFile: string | null = null;
  if (downloadMode === 'sections') {
    const files = await downloadSections(ctx, windows.map((w) => ({ ...w, score: 0 })), (done, total, pct) =>
      progress({ stage: 'downloading', message: `Downloading segments (${done}/${total})`, current: done, total, percent: pct }),
    );
    windowInputs = files.map((path, i) => ({ path, start: 0, duration: windows[i].end - windows[i].start }));
  } else {
    fullFile = await downloadFull(ctx, (p) => progress({ stage: 'downloading', message: 'Downloading full video', current: 0, total: 1, percent: p }));
    windowInputs = windows.map((w) => ({ path: fullFile!, start: w.start, duration: w.end - w.start }));
  }
  check();

  // Process.
  progress({ stage: 'processing', message: 'Preparing…', percent: 0 });
  const info = await probe(bins.ffprobe, windowInputs[0].path, signal);
  if (downloadMode === 'sections') {
    // Section files can be a hair shorter than requested; never read past their end.
    for (const c of windowInputs) {
      const d = (await probe(bins.ffprobe, c.path, signal)).duration;
      if (d > 0) c.duration = Math.min(c.duration, d);
    }
  }
  const vertical = req.aspect === 'vertical';
  const enc = { maxHeight: req.maxResolution, aspect: req.aspect ?? 'original', reframe: req.reframe ?? 'blur' };

  // Speech: transcribe each window. Times come back in source-video time (srcStart is added), so
  // the same transcripts serve snapping, the combined video's captions and every clip's captions.
  let transcripts: Transcript[] | null = null;
  if (needSpeech && bins.whisper && info.hasAudio) {
    transcripts = await transcribeEach(
      { ffmpeg: bins.ffmpeg, whisper: bins.whisper, workDir: job.tmpDir, signal },
      windowInputs.map((clip, i) => ({ clip, srcStart: windows[i].start })),
      (done, total, pct) =>
        progress({ stage: 'transcribing', message: `Transcribing speech (${Math.min(done + 1, total)}/${total})`, current: done, total, percent: pct }),
    );
    check();
  }

  // Sentence-aware cuts (FR-33..FR-36): move cut points to the nearest sentence break.
  const segments =
    snap.enabled && transcripts
      ? snapToSentences(requested, transcripts, { maxShift: snap.maxShift, target: req.target, minSeg: DEFAULT_SELECTOR.minSeg, duration: a.duration })
      : requested;
  const snapped: SnapChange[] = segments.flatMap((s, i) =>
    Math.abs(s.start - requested[i].start) > 0.001 || Math.abs(s.end - requested[i].end) > 0.001
      ? [{ index: i, before: { start: requested[i].start, end: requested[i].end }, after: { start: s.start, end: s.end } }]
      : [],
  );
  // What to actually cut: segment i, read from inside window i's input.
  const inputs: InputClip[] = segments.map((s, i) => {
    const w = windowInputs[i];
    const offset = Math.max(0, s.start - windows[i].start);
    return { path: w.path, start: w.start + offset, duration: Math.max(0.1, Math.min(s.end - s.start, w.duration - offset)) };
  });
  const transcript: Transcript | null = captions.enabled && transcripts ? mergeTranscripts(transcripts) : null;
  // Captions, step 2: for one output file, remap the transcript to that file's timeline and write
  // an .ass file into the temp folder. Returns the bare file name (ffmpeg runs in that folder).
  const frame = frameSize(info, enc);
  const writeCaptions = async (name: string, pieces: Piece[], crossfade: number): Promise<string | undefined> => {
    if (!transcript) return undefined;
    const ass = buildCaptionFile(transcript, pieces, crossfade, frame, captions);
    if (!ass) return undefined; // nothing was said in this part
    await writeFile(join(job.tmpDir, name), ass, 'utf8');
    return name;
  };
  const pieceOf = (i: number): Piece => ({ srcStart: segments[i].start, duration: inputs[i].duration });

  const folder = await createVideoFolder(opt.outputDir, a.title, a.videoId);
  const files: string[] = [];
  try {
    const wantCombined = opt.exportMode !== 'individual';
    const wantClips = opt.exportMode !== 'combined';
    const combinedSec = wantCombined ? combinedLength(inputs.map((c) => c.duration), req.crossfade) : 0;
    const clipsSec = wantClips ? inputs.reduce((s, c) => s + c.duration, 0) : 0;
    const totalSec = combinedSec + clipsSec;
    let doneSec = 0;
    const steps = (wantCombined ? 1 : 0) + (wantClips ? inputs.length : 0);
    let step = 0;
    const report = (label: string, sec: number) => (p: number) =>
      progress({ stage: 'processing', message: label, current: step, total: steps, percent: ((doneSec + (p / 100) * sec) / totalSec) * 100 });

    if (wantCombined) {
      step++;
      const out = join(folder, highlightFileName(a.title, req.target, vertical));
      const subtitles = await writeCaptions('captions_combined.ass', inputs.map((_, i) => pieceOf(i)), req.crossfade);
      await ffmpeg(bins.ffmpeg, buildCombinedArgs(inputs, out, info, req.crossfade, { ...enc, subtitles }), combinedSec, signal, report('Rendering highlight', combinedSec), job.tmpDir);
      files.push(out);
      doneSec += combinedSec;
    }
    if (wantClips) {
      for (let i = 0; i < inputs.length; i++) {
        step++;
        check();
        const out = join(folder, clipFileName(i, segments[i], vertical));
        const subtitles = await writeCaptions(`captions_clip_${String(i + 1).padStart(2, '0')}.ass`, [pieceOf(i)], 0);
        await ffmpeg(bins.ffmpeg, buildClipArgs(inputs[i], out, info, { ...enc, subtitles }), inputs[i].duration, signal, report(`Rendering clip ${i + 1}/${inputs.length}`, inputs[i].duration), job.tmpDir);
        files.push(out);
        doneSec += inputs[i].duration;
      }
    }
    if (keepSource && fullFile) {
      check();
      const dest = join(folder, fullVideoFileName(a.title).replace(/\.mp4$/, extname(fullFile) || '.mp4'));
      await moveNoOverwrite(fullFile, dest);
      files.push(dest);
    }
  } catch (e) {
    // The folder was created by this job, so on failure/cancel remove it with any partial files.
    await removeDir(folder);
    throw e;
  }

  progress({ stage: 'done', message: 'Done', percent: 100 });
  return { folder, files, snapped };
}
