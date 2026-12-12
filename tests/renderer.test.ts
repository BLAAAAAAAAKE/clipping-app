import { describe, expect, it } from 'vitest';
import {
  buildClipArgs, buildCombinedArgs, combinedLength, effectiveCrossfade, frameFilter, frameSize, outputSize, parseProbe, parseProgressSeconds, subtitlesFilter,
  type MediaInfo,
} from '../src/core/renderer';
import { formatSelector, parseDownloadPercent, sectionArgs, fullArgs } from '../src/core/downloader';

const info: MediaInfo = { width: 3840, height: 2160, fps: '30000/1001', hasAudio: true, duration: 600 };
const enc = { maxHeight: 1080 };

describe('ffmpeg command builder (snapshots)', () => {
  it('individual clip', () => {
    expect(buildClipArgs({ path: 'in.mp4', start: 12.3456, duration: 10 }, 'out.mp4', info, enc)).toMatchSnapshot();
  });

  it('combined with crossfades', () => {
    const inputs = [
      { path: 'a.mp4', start: 0, duration: 10 },
      { path: 'b.mp4', start: 0, duration: 20 },
      { path: 'c.mp4', start: 0, duration: 15 },
    ];
    expect(buildCombinedArgs(inputs, 'out.mp4', info, 0.25, enc)).toMatchSnapshot();
  });

  it('combined with hard cuts (concat)', () => {
    const inputs = [
      { path: 'full.mp4', start: 100, duration: 10 },
      { path: 'full.mp4', start: 300, duration: 20 },
    ];
    expect(buildCombinedArgs(inputs, 'out.mp4', info, 0, enc)).toMatchSnapshot();
  });

  it('single segment, no audio', () => {
    expect(buildCombinedArgs([{ path: 'a.mp4', start: 0, duration: 5 }], 'o.mp4', { ...info, hasAudio: false }, 0.25, enc)).toMatchSnapshot();
  });

  it('never overwrites and passes paths as single arguments', () => {
    const args = buildClipArgs({ path: 'C:/my files/a "b".mp4', start: 0, duration: 5 }, 'C:/out dir/x; rm -rf.mp4', info, enc);
    expect(args).toContain('-n');
    expect(args).not.toContain('-y');
    expect(args).toContain('C:/my files/a "b".mp4');
    expect(args[args.length - 1]).toBe('C:/out dir/x; rm -rf.mp4');
  });
});

describe('render maths', () => {
  it('caps resolution at maxHeight and keeps dimensions even', () => {
    expect(outputSize({ width: 3840, height: 2160 }, 1080)).toEqual({ width: 1920, height: 1080 });
    expect(outputSize({ width: 1280, height: 720 }, 1080)).toEqual({ width: 1280, height: 720 });
    expect(outputSize({ width: 1080, height: 1920 }, 1080)).toEqual({ width: 608, height: 1080 });
  });

  it('crossfade is clamped to half the shortest segment', () => {
    expect(effectiveCrossfade([10, 0.3], 0.25)).toBeCloseTo(0.15);
    expect(effectiveCrossfade([10], 0.25)).toBe(0);
    expect(combinedLength([10, 20, 30], 0.25)).toBeCloseTo(59.5);
    expect(combinedLength([10, 20, 30], 0)).toBe(60);
  });

  it('parses ffprobe json', () => {
    const json = JSON.stringify({
      streams: [{ codec_type: 'video', width: 1920, height: 1080, avg_frame_rate: '0/0', r_frame_rate: '25/1' }, { codec_type: 'audio' }],
      format: { duration: '12.5' },
    });
    expect(parseProbe(json)).toEqual({ width: 1920, height: 1080, fps: '25/1', hasAudio: true, duration: 12.5 });
  });

  it('parses ffmpeg -progress output', () => {
    expect(parseProgressSeconds('frame=10\nout_time_us=1500000\nout_time_ms=2500000\n')).toBe(2.5);
    expect(parseProgressSeconds('frame=10')).toBeNull();
  });
});

describe('yt-dlp args', () => {
  it('format selector caps height', () => {
    expect(formatSelector(720)).toBe('bv*[height<=720][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]/b');
  });

  it('section and full download args (snapshot)', () => {
    const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    expect(sectionArgs(url, { start: 61.5, end: 75.25, score: 1 }, 'tmp/section_000.%(ext)s', 'bin/ffmpeg.exe', 1080)).toMatchSnapshot();
    expect(fullArgs(url, 'tmp/full.%(ext)s', 'bin/ffmpeg.exe', 1080)).toMatchSnapshot();
  });

  it('parses yt-dlp and ffmpeg progress', () => {
    expect(parseDownloadPercent('[download]  12.5% of 10MiB\n[download]  40.0% of 10MiB')).toBe(40);
    expect(parseDownloadPercent('size=1kB time=00:00:05.00 bitrate=1', 10)).toBe(50);
    expect(parseDownloadPercent('nothing')).toBeNull();
  });
});

describe('vertical 9:16 export (TikTok / Shorts)', () => {
  const v = { maxHeight: 1080, aspect: 'vertical' as const };

  it('always renders 1080×1920, even from low-res or 4K sources', () => {
    expect(frameSize({ width: 3840, height: 2160 }, v)).toEqual({ width: 1080, height: 1920 });
    expect(frameSize({ width: 320, height: 240 }, v)).toEqual({ width: 1080, height: 1920 });
    expect(frameSize({ width: 1920, height: 1080 }, { ...v, maxHeight: 720 })).toEqual({ width: 720, height: 1280 });
    expect(frameSize({ width: 3840, height: 2160 }, { maxHeight: 1080 })).toEqual({ width: 1920, height: 1080 });
  });

  it('crop mode fills the frame', () => {
    expect(frameFilter(info, { ...v, reframe: 'crop' }, '0:v:0', 'vout')).toBe(
      '[0:v:0]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1[vout]',
    );
  });

  it('blur mode overlays the full frame on a blurred background', () => {
    const f = frameFilter(info, { ...v, reframe: 'blur' }, '0:v:0', 'v0', ',format=yuv420p');
    expect(f).toContain('split=2');
    expect(f).toContain('boxblur');
    expect(f).toContain('overlay=(W-w)/2:(H-h)/2,format=yuv420p[v0]');
  });

  it('combined + individual args (snapshot)', () => {
    const inputs = [
      { path: 'a.mp4', start: 0, duration: 10 },
      { path: 'b.mp4', start: 0, duration: 12 },
    ];
    expect(buildCombinedArgs(inputs, 'out.mp4', info, 0.25, { ...v, reframe: 'blur' })).toMatchSnapshot();
    expect(buildClipArgs(inputs[0], 'clip.mp4', info, { ...v, reframe: 'crop' })).toMatchSnapshot();
  });
});

describe('burned-in captions (FR-28)', () => {
  const v = { maxHeight: 1080, aspect: 'vertical' as const, reframe: 'blur' as const };
  const inputs = [
    { path: 'a.mp4', start: 0, duration: 10 },
    { path: 'b.mp4', start: 0, duration: 12 },
  ];

  it('adds the subtitles filter after joining, so caption times match the finished video', () => {
    const args = buildCombinedArgs(inputs, 'out.mp4', info, 0.25, { ...v, subtitles: 'captions_combined.ass' });
    const graph = args[args.indexOf('-filter_complex') + 1];
    expect(graph).toContain('xfade=transition=fade:duration=0.250:offset=9.750[vjoin]');
    expect(graph.endsWith('[vjoin]subtitles=filename=captions_combined.ass[vout]')).toBe(true);
    expect(args).toMatchSnapshot();
  });

  it('works with hard cuts and single segments too', () => {
    const cut = buildCombinedArgs(inputs, 'o.mp4', info, 0, { ...v, subtitles: 'c.ass' });
    expect(cut[cut.indexOf('-filter_complex') + 1]).toContain('concat=n=2:v=1:a=1[vjoin][aout];[vjoin]subtitles=filename=c.ass[vout]');
    const one = buildCombinedArgs(inputs.slice(0, 1), 'o.mp4', info, 0, { ...v, subtitles: 'c.ass' });
    expect(one[one.indexOf('-filter_complex') + 1]).toContain('[v0]null[vjoin];');
  });

  it('individual clips get the filter at the end of their chain', () => {
    const args = buildClipArgs(inputs[0], 'clip.mp4', info, { ...v, reframe: 'crop', subtitles: 'captions_clip_01.ass' });
    expect(args[args.indexOf('-filter_complex') + 1]).toBe(
      '[0:v:0]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,format=yuv420p,subtitles=filename=captions_clip_01.ass[vout]',
    );
  });

  it('without captions the args are unchanged', () => {
    expect(buildCombinedArgs(inputs, 'out.mp4', info, 0.25, v)).toEqual(buildCombinedArgs(inputs, 'out.mp4', info, 0.25, { ...v, subtitles: undefined }));
    expect(buildCombinedArgs(inputs, 'out.mp4', info, 0.25, v).join(' ')).not.toContain('subtitles');
  });

  it('only accepts a bare, safe file name (no paths or filter syntax)', () => {
    for (const bad of ['C:\\tmp\\c.ass', '../c.ass', 'c.ass:force_style=x', "c'.ass", 'c.srt', 'a,b.ass']) {
      expect(() => subtitlesFilter(bad)).toThrow(/Unsafe/);
    }
    expect(subtitlesFilter('captions_clip_01.ass')).toBe('subtitles=filename=captions_clip_01.ass');
  });
});
