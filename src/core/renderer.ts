// ffmpeg command builders (FR-10..FR-12, §6.2 renderer.ts). Pure: returns argument arrays only,
// which are passed straight to spawn() — never joined into a shell string (NFR-6).

export interface MediaInfo {
  width: number;
  height: number;
  /** Frame rate as an ffmpeg rational string, e.g. "30000/1001". */
  fps: string;
  hasAudio: boolean;
  duration: number;
}

/** A time range to read from a local media file. */
export interface InputClip {
  path: string;
  start: number;
  duration: number;
}

export type Aspect = 'original' | 'vertical';
export type Reframe = 'blur' | 'crop';

export interface EncodeOptions {
  maxHeight: number;
  crf?: number;
  preset?: string;
  /** 'vertical' = 9:16 for TikTok / YouTube Shorts. Default 'original'. */
  aspect?: Aspect;
  /** How landscape video fills a vertical frame: blurred background (whole frame visible) or centre crop. */
  reframe?: Reframe;
  /**
   * Burn in captions from this .ass file (FR-28). It must be a bare file name, and ffmpeg must be
   * run with its working directory (cwd) set to the folder holding the file. See subtitlesFilter().
   */
  subtitles?: string;
}

/**
 * The `subtitles` filter step. Inside a filter graph, ':' '\' ',' and quotes all have special
 * meaning, so a full Windows path like C:\Users\...\captions.ass would need fragile escaping —
 * exactly the kind of string-building NFR-6 warns against. Instead we only ever pass a short,
 * fixed-pattern file name and run ffmpeg in the folder that holds it. Anything else is rejected.
 */
export function subtitlesFilter(file: string): string {
  if (!/^[A-Za-z0-9_-]+\.ass$/.test(file)) throw new Error(`Unsafe subtitles file name: ${file}`);
  return `subtitles=filename=${file}`;
}

const t = (n: number) => (Math.round(n * 1000) / 1000).toFixed(3);

export function probeArgs(path: string): string[] {
  return ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path];
}

export function parseProbe(json: string): MediaInfo {
  const data = JSON.parse(json) as {
    streams?: Array<{ codec_type?: string; width?: number; height?: number; avg_frame_rate?: string; r_frame_rate?: string; duration?: string }>;
    format?: { duration?: string };
  };
  const streams = data.streams ?? [];
  const v = streams.find((s) => s.codec_type === 'video');
  if (!v || !v.width || !v.height) throw new Error('No video stream found');
  const validRate = (r?: string) => !!r && /^\d+(\/\d+)?$/.test(r) && !/^0(\/|$)/.test(r) && !r.endsWith('/0');
  let fps = validRate(v.avg_frame_rate) ? v.avg_frame_rate! : validRate(v.r_frame_rate) ? v.r_frame_rate! : '30';
  // Guard against absurd rates reported by some containers.
  const [num, den = '1'] = fps.split('/');
  if (Number(num) / Number(den) > 120) fps = '60';
  return {
    width: v.width,
    height: v.height,
    fps,
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
    duration: Number(data.format?.duration ?? v.duration ?? 0) || 0,
  };
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** How much darker the blurred background is in blur-fill mode (ffmpeg eq: -1..1, 0 = unchanged). */
export const BLUR_BACKGROUND_BRIGHTNESS = -0.15;

/** Output frame size: source size capped at maxHeight, both dimensions even (FR-12). */
export function outputSize(info: Pick<MediaInfo, 'width' | 'height'>, maxHeight: number): { width: number; height: number } {
  const h = Math.min(info.height, maxHeight);
  return { width: even((info.width * h) / info.height), height: even(h) };
}

/**
 * Frame size for the chosen aspect. Vertical is always the platform size TikTok/Shorts expect
 * (1080×1920, or smaller if max resolution is set lower), even for low-res sources.
 */
export function frameSize(info: Pick<MediaInfo, 'width' | 'height'>, o: EncodeOptions): { width: number; height: number } {
  if (o.aspect !== 'vertical') return outputSize(info, o.maxHeight);
  const w = even(Math.min(o.maxHeight, 1080));
  return { width: w, height: even((w * 16) / 9) };
}

/**
 * Video filter chain from pad [input] to pad [output] that scales/reframes to the output frame.
 * `tail` is appended to the final stage (e.g. ",fps=30,format=yuv420p").
 */
export function frameFilter(info: MediaInfo, o: EncodeOptions, input: string, output: string, tail = ''): string {
  const { width: W, height: H } = frameSize(info, o);
  if (o.aspect !== 'vertical') {
    return `[${input}]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1${tail}[${output}]`;
  }
  if (o.reframe === 'crop') {
    return `[${input}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1${tail}[${output}]`;
  }
  // Blur-fit: the whole frame, centred, over a blurred, zoomed, darkened copy of itself. The
  // background is blurred at 1/4 size for speed, then scaled back up. Darkening it (eq brightness)
  // makes the real video and the captions stand out from it.
  const p = `${output}_`;
  const w4 = even(W / 4);
  const h4 = even(H / 4);
  return [
    `[${input}]split=2[${p}bg][${p}fg]`,
    `[${p}bg]scale=${w4}:${h4}:force_original_aspect_ratio=increase,crop=${w4}:${h4},boxblur=10:2,eq=brightness=${BLUR_BACKGROUND_BRIGHTNESS},scale=${W}:${H},setsar=1[${p}bgb]`,
    `[${p}fg]scale=${W}:${H}:force_original_aspect_ratio=decrease,setsar=1[${p}fgs]`,
    `[${p}bgb][${p}fgs]overlay=(W-w)/2:(H-h)/2${tail}[${output}]`,
  ].join(';');
}

export function encodeArgs(o: EncodeOptions): string[] {
  return [
    '-c:v', 'libx264', '-preset', o.preset ?? 'veryfast', '-crf', String(o.crf ?? 20), '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '160k', '-ar', '48000',
    '-movflags', '+faststart',
  ];
}

const COMMON = ['-hide_banner', '-nostdin', '-n', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats'];

/** One segment → one MP4, re-encoded for frame-accurate cuts (FR-10, FR-19 individual clips). */
export function buildClipArgs(input: InputClip, output: string, info: MediaInfo, o: EncodeOptions): string[] {
  return [
    ...COMMON,
    '-ss', t(input.start), '-t', t(input.duration), '-i', input.path,
    '-filter_complex', frameFilter(info, o, '0:v:0', 'vout', `,format=yuv420p${o.subtitles ? ',' + subtitlesFilter(o.subtitles) : ''}`),
    '-map', '[vout]', '-map', '0:a:0?',
    ...encodeArgs(o),
    output,
  ];
}

/** Final length of a combined render: crossfades overlap neighbouring segments. */
export function effectiveCrossfade(durations: number[], crossfade: number): number {
  if (durations.length < 2 || crossfade <= 0) return 0;
  return Math.max(0, Math.min(crossfade, Math.min(...durations) / 2));
}

export function combinedLength(durations: number[], crossfade: number): number {
  const xf = effectiveCrossfade(durations, crossfade);
  return durations.reduce((a, b) => a + b, 0) - xf * (durations.length - 1);
}

/** Many segments → one highlight MP4 with optional xfade/acrossfade (FR-10, FR-11). */
export function buildCombinedArgs(inputs: InputClip[], output: string, info: MediaInfo, crossfade: number, o: EncodeOptions): string[] {
  if (inputs.length === 0) throw new Error('No segments to render');
  const args = [...COMMON];
  for (const c of inputs) args.push('-ss', t(c.start), '-t', t(c.duration), '-i', c.path);

  const f: string[] = [];
  inputs.forEach((_, i) => {
    f.push(frameFilter(info, o, `${i}:v:0`, `v${i}`, `,fps=${info.fps},format=yuv420p,setpts=PTS-STARTPTS`));
    if (info.hasAudio) {
      f.push(`[${i}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[a${i}]`);
    }
  });

  const n = inputs.length;
  const xf = effectiveCrossfade(inputs.map((c) => c.duration), crossfade);
  // With captions, the joined video goes to [vjoin] first, then through the subtitles filter to
  // [vout]. Captions are added last so their times match the finished (joined) video.
  const vEnd = o.subtitles ? 'vjoin' : 'vout';
  if (n === 1) {
    f.push(`[v0]null[${vEnd}]`);
    if (info.hasAudio) f.push(`[a0]anull[aout]`);
  } else if (xf > 0) {
    let acc = inputs[0].duration;
    let vPrev = 'v0';
    let aPrev = 'a0';
    for (let k = 1; k < n; k++) {
      const last = k === n - 1;
      const vOut = last ? vEnd : `vx${k}`;
      const aOut = last ? 'aout' : `ax${k}`;
      f.push(`[${vPrev}][v${k}]xfade=transition=fade:duration=${t(xf)}:offset=${t(acc - xf)}[${vOut}]`);
      if (info.hasAudio) f.push(`[${aPrev}][a${k}]acrossfade=d=${t(xf)}:c1=tri:c2=tri[${aOut}]`);
      acc += inputs[k].duration - xf;
      vPrev = vOut;
      aPrev = aOut;
    }
  } else {
    const pads = inputs.map((_, i) => (info.hasAudio ? `[v${i}][a${i}]` : `[v${i}]`)).join('');
    f.push(`${pads}concat=n=${n}:v=1:a=${info.hasAudio ? 1 : 0}${info.hasAudio ? `[${vEnd}][aout]` : `[${vEnd}]`}`);
  }
  if (o.subtitles) f.push(`[${vEnd}]${subtitlesFilter(o.subtitles)}[vout]`);

  args.push('-filter_complex', f.join(';'), '-map', '[vout]');
  if (info.hasAudio) args.push('-map', '[aout]');
  args.push(...encodeArgs(o), output);
  return args;
}

/** Decode audio to mono 16-bit PCM on stdout for RMS analysis (§5.3.2). */
export function buildAudioPcmArgs(input: string, sampleRate: number): string[] {
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', input, '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', 'pipe:1'];
}

/** Parse "-progress pipe:1" output; returns seconds processed, or null. */
export function parseProgressSeconds(chunk: string): number | null {
  const matches = [...chunk.matchAll(/out_time_(?:us|ms)=(\d+)/g)];
  if (matches.length === 0) return null;
  return Number(matches[matches.length - 1][1]) / 1e6;
}
