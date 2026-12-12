// M1 CLI: `node clip.js <url> [more urls…] [options]` → highlight MP4(s).
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { requireBinaries } from '../src/core/binaries';
import { toAppError } from '../src/core/errors';
import { computePlan } from '../src/core/fallback';
import { JobManager } from '../src/core/jobs';
import { formatTime } from '../src/core/names';
import { analyze, exportClip } from '../src/core/pipeline';
import { SettingsStore } from '../src/core/settings';
import { CAPTION_POSITIONS, CAPTION_SIZES } from '../src/core/captions';
import {
  SOURCE_LABELS, type Aspect, type CaptionOptions, type CaptionPosition, type CaptionSize, type DownloadMode, type ExportMode, type Reframe,
} from '../src/core/types';
import { parseBatchInput } from '../src/core/urls';

const HELP = `Usage: node clip.js <youtube-url> [more urls…] [options]
       node clip.js --batch urls.txt [options]

Several URLs (or --batch) run one after another; a failure doesn't stop the rest.

Options:
  -t, --target <30|60|90>     Target length in seconds (default from settings, 60)
  -o, --out <dir>             Output folder (default from settings)
  -d, --download <mode>       sections | full
  -e, --export <mode>         combined | individual | both
      --keep-source           Keep the full source video (full mode only)
      --no-crossfade          Hard cuts instead of 0.25s crossfades
      --max-res <height>      Max output height (default 1080)
      --vertical              9:16 output for TikTok / Shorts (default from settings)
      --landscape             Keep the original shape
      --reframe <blur|crop>   Vertical framing: blurred background or centre crop
                              (aliases: blur-fill, center-crop)
      --captions              Burn in auto captions (default from settings: on)
      --no-captions           No captions
      --caption-size <small|medium|large>
      --caption-pos <bottom|middle|top>
      --no-snap               Don't move cuts to sentence breaks
      --snap-shift <seconds>  Furthest a cut may move (default from settings: 2)
  -b, --batch <file>          Read URLs from a text file (one per line)
      --plan                  Only print the selected segments; don't download
      --ignore-heatmap        Skip replay data (test the fallback chain)
      --ignore-chapters       Skip chapters (test the audio / even fallbacks)
  -h, --help                  Show this help`;

function parseArgs(argv: string[]) {
  const o: Record<string, string | boolean> = {};
  const pos: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`Missing value for ${a}`);
      return v;
    };
    switch (a) {
      case '-t': case '--target': o.target = val(); break;
      case '-o': case '--out': o.out = val(); break;
      case '-d': case '--download': o.download = val(); break;
      case '-e': case '--export': o.export = val(); break;
      case '--max-res': o.maxRes = val(); break;
      case '--vertical': o.aspect = 'vertical'; break;
      case '--landscape': o.aspect = 'original'; break;
      case '--reframe': o.reframe = val(); break;
      case '--captions': o.captions = true; break;
      case '--no-captions': o.captions = false; break;
      case '--caption-size': o.captionSize = val(); break;
      case '--caption-pos': o.captionPos = val(); break;
      case '--snap': o.snap = true; break;
      case '--no-snap': o.snap = false; break;
      case '--snap-shift': o.snapShift = val(); break;
      case '-b': case '--batch': o.batch = val(); break;
      case '--keep-source': o.keepSource = true; break;
      case '--no-crossfade': o.noCrossfade = true; break;
      case '--plan': o.plan = true; break;
      case '--ignore-heatmap': o.ignoreHeatmap = true; break;
      case '--ignore-chapters': o.ignoreChapters = true; break;
      case '-h': case '--help': o.help = true; break;
      default:
        if (a.startsWith('-')) throw new Error(`Unknown option ${a}`);
        pos.push(a);
    }
  }
  return { o, pos };
}

async function main() {
  const { o, pos } = parseArgs(process.argv.slice(2));
  const batchText = [...pos, o.batch ? readFileSync(String(o.batch), 'utf8') : ''].join('\n');
  if (o.help || !batchText.trim()) {
    console.log(HELP);
    process.exit(o.help ? 0 : 2);
  }
  const { items, invalid, duplicates } = parseBatchInput(batchText);
  for (const bad of invalid) console.error(`Skipping "${bad.input}": ${bad.error}`);
  if (duplicates) console.error(`Skipping ${duplicates} duplicate URL(s).`);
  if (items.length === 0) throw new Error('No valid YouTube video URLs given.');

  const settings = new SettingsStore(join(homedir(), '.clipping-app', 'settings.json')).get();
  const target = o.target ? Number(o.target) : settings.targetLength;
  const maxRes = o.maxRes ? Number(o.maxRes) : settings.maxResolution;
  const downloadMode = (o.download as DownloadMode) ?? settings.downloadMode;
  const exportMode = (o.export as ExportMode) ?? settings.exportMode;
  const aspect = (o.aspect as Aspect) ?? settings.aspect;
  // "blur-fill" / "center-crop" are accepted as friendlier spellings of the stored names.
  const REFRAME_ALIASES: Record<string, Reframe> = { 'blur-fill': 'blur', 'center-crop': 'crop', 'centre-crop': 'crop' };
  const reframe = typeof o.reframe === 'string' ? (REFRAME_ALIASES[o.reframe] ?? (o.reframe as Reframe)) : settings.reframe;
  if (!['sections', 'full'].includes(downloadMode)) throw new Error('--download must be sections or full');
  if (!['combined', 'individual', 'both'].includes(exportMode)) throw new Error('--export must be combined, individual or both');
  if (!['blur', 'crop'].includes(reframe)) throw new Error('--reframe must be blur (blur-fill) or crop (center-crop)');
  const captions: CaptionOptions = {
    enabled: typeof o.captions === 'boolean' ? o.captions : settings.captions,
    size: (o.captionSize as CaptionSize) ?? settings.captionSize,
    position: (o.captionPos as CaptionPosition) ?? settings.captionPosition,
  };
  if (!CAPTION_SIZES.includes(captions.size)) throw new Error('--caption-size must be small, medium or large');
  if (!CAPTION_POSITIONS.includes(captions.position)) throw new Error('--caption-pos must be bottom, middle or top');
  const snap = { enabled: typeof o.snap === 'boolean' ? o.snap : settings.snapToSentences, maxShift: o.snapShift ? Number(o.snapShift) : settings.snapMaxShift };
  if (!(snap.maxShift >= 0.5 && snap.maxShift <= 5)) throw new Error('--snap-shift must be between 0.5 and 5 seconds');
  if (!(target > 0)) throw new Error('--target must be a positive number');

  const here = typeof __dirname !== 'undefined' ? __dirname : process.cwd();
  const bins = requireBinaries([join(here, 'bin'), join(here, '..', 'bin'), join(dirname(process.execPath), 'bin')]);
  const jobs = new JobManager();
  let stopping = false;
  process.on('SIGINT', () => {
    stopping = true;
    if (jobs.cancel()) console.error('\nCancelling…');
    else process.exit(130);
  });

  let lastLine = '';
  const progress = (p: { stage: string; message: string; percent?: number }) => {
    const line = `[${p.stage}] ${p.message}${p.percent !== undefined ? ` ${p.percent.toFixed(0)}%` : ''}`;
    if (line !== lastLine && process.stderr.isTTY) process.stderr.write(`\r${line.padEnd(70)}`);
    else if (line !== lastLine && p.percent === undefined) console.error(line);
    lastLine = line;
  };
  const endLine = () => process.stderr.isTTY && process.stderr.write('\n');

  let failed = 0;
  for (const [n, item] of items.entries()) {
    if (stopping) break;
    if (items.length > 1) console.log(`\n=== ${n + 1}/${items.length}: ${item.url}`);
    try {
      const analysis = await jobs.run('analyze', (job) =>
        analyze(bins, item.url, job, { maxResolution: maxRes, ignoreHeatmap: !!o.ignoreHeatmap, ignoreChapters: !!o.ignoreChapters }, progress),
      );
      endLine();
      const plan = computePlan(analysis, target, { pad: settings.padding, minSeg: settings.minSegment });
      console.log(`${analysis.title} (${formatTime(analysis.duration)})`);
      console.log(`Based on: ${SOURCE_LABELS[plan.source]}`);
      for (const note of analysis.notices) console.log(`Note: ${note}`);
      if (plan.wholeVideo) console.log(`Note: the video is shorter than ${target}s, so the whole video is used.`);
      plan.segments.forEach((s, i) =>
        console.log(`  ${String(i + 1).padStart(2)}. ${formatTime(s.start, 1)} – ${formatTime(s.end, 1)}  (${(s.end - s.start).toFixed(1)}s, score ${s.score.toFixed(2)})`),
      );
      console.log(`Total: ${plan.totalLength.toFixed(1)}s / ${target}s`);
      if (o.plan) continue;

      const result = await jobs.run('export', (job) =>
        exportClip(
          bins,
          {
            analysis,
            segments: plan.segments,
            target,
            maxResolution: maxRes,
            crossfade: o.noCrossfade || !settings.crossfade ? 0 : settings.crossfadeDuration,
            aspect,
            reframe,
            captions,
            snap,
            options: { outputDir: resolve(String(o.out ?? settings.outputDir)), downloadMode, exportMode, keepSource: !!o.keepSource || settings.keepSource },
          },
          job,
          progress,
        ),
      );
      endLine();
      for (const c of result.snapped ?? []) {
        console.log(`Snapped segment ${c.index + 1}: ${formatTime(c.before.start, 1)}–${formatTime(c.before.end, 1)} → ${formatTime(c.after.start, 1)}–${formatTime(c.after.end, 1)}`);
      }
      console.log(`Saved to ${result.folder}`);
      for (const f of result.files) console.log(`  ${f}`);
    } catch (e) {
      endLine();
      const err = toAppError(e);
      if (err.code === 'CANCELLED' || items.length === 1) throw err;
      failed++;
      console.error(`Failed: ${err.message}${err.hint ? ` (${err.hint})` : ''}`);
    }
  }
  if (items.length > 1) console.log(`\nBatch finished: ${items.length - failed} succeeded, ${failed} failed.`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  const err = toAppError(e);
  console.error(`\nError: ${err.message}${err.hint ? `\n${err.hint}` : ''}`);
  process.exit(err.code === 'CANCELLED' ? 130 : 1);
});
