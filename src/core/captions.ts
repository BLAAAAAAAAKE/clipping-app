// Auto captions (FR-25..FR-30): turn whisper.cpp output into timed caption lines and an .ass
// subtitle file that ffmpeg burns into the video. Pure functions only (no files, no processes),
// so every step here is unit-tested in tests/captions.test.ts.
//
// The flow:  whisper JSON ──parseWhisperJson──▶ Transcript (source-video time)
//                        ──remapWords──▶ words in output time, one list per segment
//                        ──buildCues──▶ short caption lines
//                        ──buildAss──▶ .ass file text
import { effectiveCrossfade } from './renderer';
import type { CaptionOptions, CaptionPosition, CaptionSize, Transcript, TranscriptSegment, Word } from './types';

export const CAPTION_SIZES: readonly CaptionSize[] = ['small', 'medium', 'large'];
export const CAPTION_POSITIONS: readonly CaptionPosition[] = ['bottom', 'middle', 'top'];
export const DEFAULT_CAPTIONS: CaptionOptions = { enabled: true, size: 'medium', position: 'bottom' };

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Validate untrusted input (IPC) into CaptionOptions. Missing → captions off. */
export function normalizeCaptionOptions(input: unknown): CaptionOptions {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  return {
    enabled: o.enabled === true,
    size: CAPTION_SIZES.includes(o.size as CaptionSize) ? (o.size as CaptionSize) : DEFAULT_CAPTIONS.size,
    position: CAPTION_POSITIONS.includes(o.position as CaptionPosition) ? (o.position as CaptionPosition) : DEFAULT_CAPTIONS.position,
  };
}

// ---------------------------------------------------------------------------------------------
// 1. Parse whisper.cpp's `--output-json-full` file.
//
// whisper works in *tokens*, not words. A token is a piece of text such as " Welcome", " capt",
// "ions" or ".". A token that starts with a space begins a new word; one without a space continues
// the previous word ("capt" + "ions" → "captions"). Tokens like "[_BEG_]" or "[_TT_112]" are
// whisper's internal markers, not speech, so they are skipped. Offsets are in milliseconds.
// ---------------------------------------------------------------------------------------------

interface WhisperToken {
  text?: unknown;
  offsets?: { from?: unknown; to?: unknown };
}
interface WhisperSegment {
  offsets?: { from?: unknown; to?: unknown };
  tokens?: WhisperToken[];
}

const SPECIAL_TOKEN = /^\[_[^\]]*\]$|^<\|.*\|>$/;
const PUNCTUATION_ONLY = /^[^\p{L}\p{N}]+$/u;
/** Non-speech labels whisper sometimes writes for music or silence: "[Music]", "(laughs)", "♪". */
const NON_SPEECH = /^[[(*♪].*[\])*♪]$|^♪+$/;

/** Shortest duration a word is given (s). */
const MIN_WORD = 0.05;

const ms = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v / 1000 : null);

/**
 * Parse whisper's full JSON into a Transcript. `offset` (seconds) is added to every time, which
 * moves the result from "seconds into this audio file" to "seconds into the source video".
 */
export function parseWhisperJson(json: string, offset = 0): Transcript {
  let data: { transcription?: WhisperSegment[] };
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error('Unreadable whisper output (not JSON)');
  }
  const segments: TranscriptSegment[] = [];
  for (const seg of Array.isArray(data?.transcription) ? data.transcription : []) {
    const words: Word[] = [];
    for (const tok of Array.isArray(seg?.tokens) ? seg.tokens : []) {
      const raw = typeof tok?.text === 'string' ? tok.text : '';
      const text = raw.trim();
      if (!text || SPECIAL_TOKEN.test(text)) continue;
      const from = ms(tok.offsets?.from);
      const to = ms(tok.offsets?.to);
      if (from === null || to === null) continue;
      const last = words[words.length - 1];
      if (last && !/^\s/.test(raw)) {
        // No leading space: continues the previous word. Punctuation is often stamped late (at the
        // segment end), so it adds text but doesn't stretch the word's end time.
        last.text += text;
        if (!PUNCTUATION_ONLY.test(text)) last.end = Math.max(last.end, to);
      } else {
        words.push({ start: from, end: Math.max(from, to), text });
      }
    }
    // Drop non-speech labels like "[Music]", then any stray punctuation left on its own (" -").
    const spoken = words.filter((w) => !NON_SPEECH.test(w.text) && !PUNCTUATION_ONLY.test(w.text));
    if (spoken.length === 0) continue;
    // whisper sometimes stamps short words with zero length ("I" at 7.15–7.15). Give them a real
    // duration (up to the next word, at least MIN_WORD) so later steps don't treat them as empty.
    spoken.forEach((w, i) => {
      if (w.end - w.start < MIN_WORD) {
        const next = spoken[i + 1]?.start ?? w.start + 0.3;
        w.end = Math.max(w.start + MIN_WORD, Math.min(next, w.start + 0.3));
      }
    });
    segments.push({
      start: r3(spoken[0].start + offset),
      end: r3(Math.max(...spoken.map((w) => w.end)) + offset),
      text: spoken.map((w) => w.text).join(' '),
      words: spoken.map((w) => ({ start: r3(w.start + offset), end: r3(w.end + offset), text: w.text })),
    });
  }
  return { segments };
}

/** Join several transcripts (e.g. one per downloaded segment) into one, in time order. */
export function mergeTranscripts(parts: Transcript[]): Transcript {
  return { segments: parts.flatMap((p) => p.segments).sort((a, b) => a.start - b.start) };
}

// ---------------------------------------------------------------------------------------------
// 2. Remap source-video time → output time.
//
// The output is made of pieces cut from the source. Piece k starts in the output at
//     outStart(k) = d0 + d1 + … + d(k-1)  −  k × crossfade
// because each crossfade overlaps two neighbouring pieces. A word at source time t inside piece k
// lands at  outStart(k) + (t − piece.srcStart).
// ---------------------------------------------------------------------------------------------

/** One piece of the output: `duration` seconds taken from the source starting at `srcStart`. */
export interface Piece {
  srcStart: number;
  duration: number;
}

/**
 * Words in output time, one list per piece (so captions never run across a cut).
 * - A word chopped by a cut is kept only if at least half of it is still in the piece.
 * - During a crossfade both pieces are audible; captions switch at the midpoint of the overlap.
 * `crossfade` is the requested length; it is clamped the same way the renderer clamps it.
 */
export function remapWords(transcript: Transcript, pieces: Piece[], crossfade: number): Word[][] {
  const xf = effectiveCrossfade(pieces.map((p) => p.duration), crossfade);
  const words = transcript.segments.flatMap((s) => s.words);
  let outStart = 0;
  return pieces.map((p, k) => {
    const srcEnd = p.srcStart + p.duration;
    const visibleFrom = outStart + (k > 0 ? xf / 2 : 0);
    const visibleTo = outStart + p.duration - (k < pieces.length - 1 ? xf / 2 : 0);
    const out: Word[] = [];
    for (const w of words) {
      const inside = Math.min(w.end, srcEnd) - Math.max(w.start, p.srcStart);
      const len = Math.max(w.end - w.start, 0.001);
      if (inside <= 0 || inside < len / 2) continue;
      const start = Math.max(visibleFrom, outStart + (w.start - p.srcStart));
      const end = Math.min(visibleTo, outStart + (w.end - p.srcStart));
      if (end - start > 0.01) out.push({ start: r3(start), end: r3(end), text: w.text });
    }
    outStart += p.duration - xf;
    return out;
  });
}

// ---------------------------------------------------------------------------------------------
// 3. Group words into short caption lines ("cues").
// ---------------------------------------------------------------------------------------------

export interface Cue {
  start: number;
  end: number;
  text: string;
}

export interface CueOptions {
  /** Longest line, in characters. */
  maxChars: number;
  /** Longest time one cue stays on screen (s). */
  maxDuration: number;
  /** A pause longer than this starts a new cue (s). */
  maxGap: number;
  /** Short cues are stretched to at least this long, if the next cue allows (s). */
  minDuration: number;
}

export const DEFAULT_CUE_OPTIONS: CueOptions = { maxChars: 32, maxDuration: 3, maxGap: 0.8, minDuration: 0.6 };

const SENTENCE_END = /[.?!]["')\]]*$/;
const CLAUSE_END = /[,;:]$/;

export function buildCues(groups: Word[][], opts: Partial<CueOptions> = {}): Cue[] {
  const o = { ...DEFAULT_CUE_OPTIONS, ...opts };
  const cues: Cue[] = [];
  for (const group of groups) {
    let cur: Word[] = [];
    const flush = () => {
      if (cur.length) cues.push({ start: cur[0].start, end: cur[cur.length - 1].end, text: cur.map((w) => w.text).join(' ') });
      cur = [];
    };
    for (const w of group) {
      if (cur.length) {
        const prev = cur[cur.length - 1];
        const length = cur.reduce((n, x) => n + x.text.length + 1, 0) + w.text.length;
        if (length > o.maxChars || w.end - cur[0].start > o.maxDuration || w.start - prev.end > o.maxGap || SENTENCE_END.test(prev.text)) flush();
      }
      cur.push(w);
      // Break after a comma once the line is reasonably full, so lines follow natural phrasing.
      if (CLAUSE_END.test(w.text) && cur.reduce((n, x) => n + x.text.length + 1, 0) >= o.maxChars / 2) flush();
    }
    flush();
  }
  cues.sort((a, b) => a.start - b.start);
  // Stretch very short cues so they're readable, but never into the next cue.
  for (let i = 0; i < cues.length; i++) {
    const next = cues[i + 1]?.start ?? Infinity;
    const wanted = Math.max(cues[i].end, cues[i].start + o.minDuration);
    cues[i].end = r3(Math.min(wanted, Math.max(cues[i].end, next)));
  }
  return cues;
}

// ---------------------------------------------------------------------------------------------
// 4. Write an .ass (Advanced SubStation Alpha) subtitle file.
//
// We use .ass rather than .srt because .ass lets us declare the video's size (PlayResX/PlayResY).
// Font size and margins are then in output pixels, so captions are placed the same way in a
// 1920×1080 landscape video and a 1080×1920 vertical one.
// ---------------------------------------------------------------------------------------------

/** Font height as a fraction of the frame's shorter side. */
const SIZE_FRACTION: Record<CaptionSize, number> = { small: 0.05, medium: 0.065, large: 0.08 };
/** ASS "numpad" alignment: 2 = bottom centre, 5 = middle centre, 8 = top centre. */
const ALIGNMENT: Record<CaptionPosition, number> = { bottom: 2, middle: 5, top: 8 };

export interface CaptionLayout {
  fontSize: number;
  alignment: number;
  marginH: number;
  marginV: number;
  /** How many characters fit on one line at this font size. */
  maxChars: number;
}

export function captionLayout(width: number, height: number, size: CaptionSize, position: CaptionPosition): CaptionLayout {
  const fontSize = Math.round(Math.min(width, height) * SIZE_FRACTION[size]);
  const portrait = height > width;
  const marginH = Math.round(width * 0.06);
  // In vertical video, TikTok/Shorts draw their own buttons and description over the bottom ~20%
  // and the top ~10%, so captions stay clear of those areas.
  const marginV = Math.round(height * (portrait ? (position === 'bottom' ? 0.2 : 0.12) : 0.06));
  // Bold Arial averages roughly 0.5 × font size per character (measured: ~0.46).
  const maxChars = Math.max(12, Math.min(42, Math.floor((width - 2 * marginH) / (fontSize * 0.5))));
  return { fontSize, alignment: ALIGNMENT[position], marginH, marginV, maxChars };
}

/** 83.456 → "0:01:23.46" (ASS uses centiseconds). */
export function assTime(seconds: number): string {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`;
}

/**
 * In ASS, "{...}" holds styling commands and "\N", "\h" etc. are special. Spoken text should never
 * be able to inject those, so braces become parentheses and backslashes a look-alike character.
 */
export function escapeAssText(text: string): string {
  return text.replace(/\\/g, '＼').replace(/\{/g, '(').replace(/\}/g, ')').replace(/[\r\n]+/g, ' ').trim();
}

export function buildAss(cues: Cue[], width: number, height: number, layout: CaptionLayout): string {
  const { fontSize, alignment, marginH, marginV } = layout;
  const outline = Math.max(2, Math.round(fontSize * 0.07));
  const shadow = Math.max(1, Math.round(fontSize * 0.03));
  const lines = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: TV.709',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    // White bold text, black outline, soft shadow. Colours are &HAABBGGRR (AA = transparency).
    `Style: Default,Arial,${fontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,${outline},${shadow},${alignment},${marginH},${marginH},${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...cues.map((c) => `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Default,,0,0,0,,${escapeAssText(c.text)}`),
    '',
  ];
  return lines.join('\n');
}

/**
 * All four steps in one: the .ass text for an output made of `pieces`, or null if nothing is said
 * in it (then the video is rendered without a subtitles filter).
 */
export function buildCaptionFile(
  transcript: Transcript,
  pieces: Piece[],
  crossfade: number,
  frame: { width: number; height: number },
  opts: Pick<CaptionOptions, 'size' | 'position'>,
): string | null {
  const layout = captionLayout(frame.width, frame.height, opts.size, opts.position);
  const cues = buildCues(remapWords(transcript, pieces, crossfade), { maxChars: layout.maxChars });
  return cues.length ? buildAss(cues, frame.width, frame.height, layout) : null;
}
