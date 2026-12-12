import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assTime, buildAss, buildCaptionFile, buildCues, captionLayout, escapeAssText, mergeTranscripts, normalizeCaptionOptions,
  parseWhisperJson, remapWords,
} from '../src/core/captions';
import { extractAudioArgs, parseWhisperProgress, whisperArgs } from '../src/core/transcribe';
import type { Transcript, Word } from '../src/core/types';

// Real whisper.cpp (b5907, ggml-base.en) output for a short spoken sample.
const fixture = readFileSync(join(__dirname, 'fixtures', 'whisper-full.json'), 'utf8');

/** Build a one-segment transcript from [start, end, text] triples. */
const tr = (...words: Array<[number, number, string]>): Transcript => ({
  segments: [{ start: words[0][0], end: words[words.length - 1][1], text: words.map((w) => w[2]).join(' '), words: words.map(([start, end, text]) => ({ start, end, text })) }],
});
const texts = (ws: Word[]) => ws.map((w) => w.text);

describe('parseWhisperJson', () => {
  it('turns tokens into words, skipping special tokens and joining sub-word pieces', () => {
    const t = parseWhisperJson(fixture);
    expect(t.segments.map((s) => s.text)).toEqual([
      'Welcome back to the channel.',
      'Today we are testing automatic captions.',
      'Does it work?',
      'I really hope so, because this took a while.',
    ]);
    // "capt" + "ions" → one word spanning both tokens.
    const captions = t.segments[1].words.find((w) => w.text === 'captions.')!;
    expect(captions).toBeDefined();
    expect(captions.end).toBeGreaterThan(captions.start);
    expect(t.segments.flatMap((s) => s.words).some((w) => w.text.includes('[_'))).toBe(false);
  });

  it('converts milliseconds to seconds, and punctuation does not stretch the word', () => {
    const w = parseWhisperJson(fixture).segments[0].words;
    expect(w[0]).toEqual({ start: 0.12, end: 0.6, text: 'Welcome' });
    // "." is stamped at 2.24s but "channel" ends at 1.45s.
    expect(w[4]).toEqual({ start: 1.37, end: 1.45, text: 'channel.' });
  });

  it('adds the offset so times are in source-video time', () => {
    const t = parseWhisperJson(fixture, 100);
    expect(t.segments[0].words[0].start).toBe(100.12);
    expect(t.segments[0].start).toBe(100.12);
  });

  it('drops non-speech labels and stray punctuation', () => {
    const json = JSON.stringify({
      transcription: [
        { tokens: [{ text: ' [', offsets: { from: 0, to: 100 } }, { text: 'Music', offsets: { from: 100, to: 500 } }, { text: ']', offsets: { from: 500, to: 600 } }] },
        { tokens: [{ text: ' Hi', offsets: { from: 1000, to: 1200 } }, { text: ' -', offsets: { from: 1200, to: 1300 } }, { text: ' there', offsets: { from: 1300, to: 1600 } }] },
      ],
    });
    const t = parseWhisperJson(json);
    expect(t.segments).toHaveLength(1);
    expect(texts(t.segments[0].words)).toEqual(['Hi', 'there']);
  });

  it('tolerates empty or odd input but rejects non-JSON', () => {
    expect(parseWhisperJson('{}').segments).toEqual([]);
    expect(parseWhisperJson('{"transcription":[{"tokens":[{"text":" x"}]}]}').segments).toEqual([]);
    expect(() => parseWhisperJson('nope')).toThrow(/whisper/);
  });

  it('merges per-segment transcripts in time order', () => {
    const m = mergeTranscripts([tr([50, 51, 'b']), tr([10, 11, 'a'])]);
    expect(m.segments.map((s) => s.text)).toEqual(['a', 'b']);
  });
});

describe('remapWords (source time → output time)', () => {
  // Two segments: source 100–110 and 300–305.
  const pieces = [{ srcStart: 100, duration: 10 }, { srcStart: 300, duration: 5 }];
  const t = mergeTranscripts([tr([101, 102, 'one'], [108, 109, 'two']), tr([300.5, 301, 'three'], [304, 304.5, 'four'])]);

  it('hard cuts: piece k starts where piece k-1 ended', () => {
    const [a, b] = remapWords(t, pieces, 0);
    expect(a).toEqual([{ start: 1, end: 2, text: 'one' }, { start: 8, end: 9, text: 'two' }]);
    // 300.5 is 0.5s into piece 2, which starts at 10s in the output.
    expect(b).toEqual([{ start: 10.5, end: 11, text: 'three' }, { start: 14, end: 14.5, text: 'four' }]);
  });

  it('crossfades: later pieces move earlier by the overlap', () => {
    const [, b] = remapWords(t, pieces, 1);
    // piece 2 starts at 10 - 1 = 9s; its captions can't show before the overlap midpoint (9.5s).
    expect(b[0]).toEqual({ start: 9.5, end: 10, text: 'three' });
    expect(b[1]).toEqual({ start: 13, end: 13.5, text: 'four' });
  });

  it('drops words outside every piece and words mostly cut off', () => {
    const t2 = tr([50, 51, 'before'], [99.2, 100.2, 'mostly-out'], [99.8, 100.8, 'mostly-in'], [109.9, 111, 'cut'], [200, 201, 'gap']);
    const [a] = remapWords(t2, [pieces[0]], 0);
    expect(texts(a)).toEqual(['mostly-in']);
    expect(a[0]).toEqual({ start: 0, end: 0.8, text: 'mostly-in' }); // clipped to the piece start
  });

  it('individual clips are just one piece with no crossfade', () => {
    const [b] = remapWords(t, [pieces[1]], 0.25);
    expect(b[0].start).toBe(0.5);
  });
});

describe('buildCues', () => {
  const w = (start: number, end: number, text: string): Word => ({ start, end, text });

  it('breaks at sentence ends, long pauses and the character limit', () => {
    const cues = buildCues([[w(0, 0.3, 'Hello'), w(0.3, 0.6, 'there.'), w(0.7, 1, 'New'), w(1, 1.3, 'line'), w(3, 3.3, 'after'), w(3.3, 3.6, 'pause')]], { minDuration: 0 });
    expect(cues.map((c) => c.text)).toEqual(['Hello there.', 'New line', 'after pause']);
    const long = buildCues([[w(0, 0.2, 'aaaa'), w(0.2, 0.4, 'bbbb'), w(0.4, 0.6, 'cccc')]], { maxChars: 9, minDuration: 0 });
    expect(long.map((c) => c.text)).toEqual(['aaaa bbbb', 'cccc']);
  });

  it('never joins words from different pieces (across a cut)', () => {
    const cues = buildCues([[w(0, 0.5, 'end')], [w(0.6, 1, 'start')]], { minDuration: 0 });
    expect(cues.map((c) => c.text)).toEqual(['end', 'start']);
  });

  it('stretches short cues for readability but never into the next cue', () => {
    const cues = buildCues([[w(0, 0.1, 'Hi.'), w(0.3, 0.5, 'Yo.'), w(5, 5.1, 'Bye.')]], { minDuration: 0.6 });
    expect(cues[0].end).toBe(0.3); // capped at the next cue's start
    expect(cues[1].end).toBe(0.9);
    expect(cues[2].end).toBe(5.6);
  });
});

describe('.ass output', () => {
  it('formats times as H:MM:SS.cc', () => {
    expect(assTime(0)).toBe('0:00:00.00');
    expect(assTime(83.456)).toBe('0:01:23.46');
    expect(assTime(3723.1)).toBe('1:02:03.10');
    expect(assTime(-1)).toBe('0:00:00.00');
  });

  it('escapes text so speech cannot inject styling commands', () => {
    expect(escapeAssText('a {\\pos(0,0)} b\\N c\nd')).toBe('a (＼pos(0,0)) b＼N c d');
  });

  it('scales font and margins to the frame, and keeps vertical captions clear of the TikTok UI', () => {
    const v = captionLayout(1080, 1920, 'medium', 'bottom');
    expect(v).toEqual({ fontSize: 70, alignment: 2, marginH: 65, marginV: 384, maxChars: 27 });
    const l = captionLayout(1920, 1080, 'medium', 'bottom');
    expect(l.fontSize).toBe(70);
    expect(l.marginV).toBe(65);
    expect(l.maxChars).toBe(42);
    expect(captionLayout(1080, 1920, 'large', 'top').alignment).toBe(8);
    expect(captionLayout(1080, 1920, 'small', 'middle').alignment).toBe(5);
  });

  it('builds a complete file (snapshot)', () => {
    const cues = [{ start: 0.12, end: 1.45, text: 'Welcome back to the channel.' }, { start: 2.5, end: 4, text: 'Does it {work}?' }];
    expect(buildAss(cues, 1080, 1920, captionLayout(1080, 1920, 'medium', 'bottom'))).toMatchSnapshot();
  });

  it('buildCaptionFile returns null when nothing is said', () => {
    expect(buildCaptionFile({ segments: [] }, [{ srcStart: 0, duration: 5 }], 0, { width: 1080, height: 1920 }, { size: 'medium', position: 'bottom' })).toBeNull();
    const t = parseWhisperJson(fixture);
    const ass = buildCaptionFile(t, [{ srcStart: 0, duration: 11 }], 0, { width: 1080, height: 1920 }, { size: 'medium', position: 'bottom' })!;
    expect(ass).toContain('PlayResY: 1920');
    // Every spoken word makes it into the captions, in order.
    const shown = ass.split('\n').filter((l) => l.startsWith('Dialogue:')).map((l) => l.split(',,').pop()).join(' ');
    expect(shown).toBe(t.segments.map((s) => s.text).join(' '));
  });

  it('gives zero-length words a real duration so they are not dropped', () => {
    const w = parseWhisperJson(fixture).segments[3].words;
    expect(w[0]).toEqual({ start: 7.15, end: 7.2, text: 'I' }); // was 7.15–7.15; next word at 7.16 → min 0.05s
    expect(w[4]).toEqual({ start: 9.11, end: 9.37, text: 'because' }); // stretched to the next word
  });

  it('validates caption options from IPC', () => {
    expect(normalizeCaptionOptions(undefined)).toEqual({ enabled: false, size: 'medium', position: 'bottom' });
    expect(normalizeCaptionOptions({ enabled: 'yes', size: 'huge', position: 'top' })).toEqual({ enabled: false, size: 'medium', position: 'top' });
    expect(normalizeCaptionOptions({ enabled: true, size: 'large' }).enabled).toBe(true);
  });
});

describe('transcribe command builders', () => {
  it('extracts 16 kHz mono WAV for just the segment', () => {
    expect(extractAudioArgs({ path: 'C:/my files/full.mp4', start: 12.3456, duration: 10 }, 'speech_00.wav')).toEqual([
      '-hide_banner', '-nostdin', '-n', '-loglevel', 'error', '-ss', '12.346', '-t', '10.000', '-i', 'C:/my files/full.mp4',
      '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', 'speech_00.wav',
    ]);
  });

  it('runs whisper with full JSON output, as separate arguments', () => {
    const args = whisperArgs('m.bin', 'a b.wav', 'out dir/speech', 4);
    expect(args).toContain('-ojf');
    expect(args[args.indexOf('-f') + 1]).toBe('a b.wav');
    expect(args[args.indexOf('-of') + 1]).toBe('out dir/speech');
  });

  it('reads progress lines', () => {
    expect(parseWhisperProgress('whisper_print_progress_callback: progress =  45%\nwhisper_print_progress_callback: progress = 50%')).toBe(50);
    expect(parseWhisperProgress('nothing')).toBeNull();
  });
});
