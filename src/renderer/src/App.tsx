import { useCallback, useEffect, useMemo, useState } from 'react';
import { computePlan } from '../../core/fallback';
import { formatTime } from '../../core/names';
import { combinedLength } from '../../core/renderer';
import { totalLength } from '../../core/selector';
import {
  SOURCE_LABELS, TARGET_CHOICES,
  type AnalysisResult, type AppErrorInfo, type ExportResult, type JobProgress, type Segment, type Settings,
} from '../../core/types';
import { parseYouTubeUrl } from '../../core/urls';
import { FirstRunNotice, SettingsDialog } from './Dialogs';
import BatchView from './BatchView';
import HeatmapEditor from './HeatmapEditor';
import OutputOptions, { type OutputState } from './OutputOptions';
import TikTokPanel from './TikTokPanel';
import TrendingView from './TrendingView';

type Phase = 'idle' | 'analyzing' | 'ready' | 'exporting' | 'done';

const STAGES: Array<{ key: JobProgress['stage'][]; label: string; speechOnly?: boolean }> = [
  { key: ['fetching', 'analyzing'], label: 'Fetching info' },
  { key: ['downloading'], label: 'Downloading' },
  { key: ['transcribing'], label: 'Speech', speechOnly: true },
  { key: ['processing'], label: 'Processing' },
  { key: ['done'], label: 'Done' },
];

const basename = (p: string) => p.split(/[\\/]/).pop() ?? p;

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [url, setUrl] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [error, setError] = useState<AppErrorInfo | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [target, setTarget] = useState(60);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [edited, setEdited] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [progress, setProgress] = useState<JobProgress | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  // Per-export choices, initialised from settings.
  const [output, setOutput] = useState<OutputState>({
    outputDir: '', downloadMode: 'sections', exportMode: 'combined', keepSource: false, crossfadeOn: true, aspect: 'vertical', reframe: 'blur', captions: true, snap: true,
  });
  const patchOutput = useCallback((patch: Partial<OutputState>) => setOutput((o) => ({ ...o, ...patch })), []);
  const [mode, setMode] = useState<'single' | 'batch' | 'trending'>('single');
  /** The Trending tab stays mounted once opened, so its results survive switching tabs. */
  const [trendingOpened, setTrendingOpened] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);

  const applySettings = useCallback((s: Settings) => {
    setSettings(s);
    setOutput({
      outputDir: s.outputDir, downloadMode: s.downloadMode, exportMode: s.exportMode, keepSource: s.keepSource,
      crossfadeOn: s.crossfade, aspect: s.aspect, reframe: s.reframe, captions: s.captions, snap: s.snapToSentences,
    });
  }, []);

  useEffect(() => {
    window.api.getSettings().then((s) => {
      applySettings(s);
      setTarget(s.targetLength);
    });
    return window.api.onProgress(setProgress);
  }, [applySettings]);

  const replan = useCallback(
    (a: AnalysisResult, t: number, s: Settings) => {
      const plan = computePlan(a, t, { pad: s.padding, minSeg: s.minSegment });
      setSegments(plan.segments);
      setEdited(false);
      setSelected(null);
    },
    [],
  );

  // Delete key removes the selected segment.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (phase !== 'ready' || selected === null) return;
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        setSegments((segs) => segs.filter((_, i) => i !== selected));
        setSelected(null);
        setEdited(true);
      } else if (e.key === 'Escape') setSelected(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, selected]);

  function onAnalyze(e?: React.FormEvent) {
    e?.preventDefault();
    analyzeUrl(url);
  }

  /** Picked on the Trending tab: switch to Single and analyze it straight away (FR-51). */
  function onPickTrending(videoUrl: string) {
    setUrl(videoUrl);
    setMode('single');
    analyzeUrl(videoUrl);
  }

  async function analyzeUrl(input: string) {
    if (!settings) return;
    const parsed = parseYouTubeUrl(input); // FR-3: validate before any network call
    if (!parsed.ok) {
      setUrlError(parsed.error);
      return;
    }
    setUrlError(null);
    setError(null);
    setResult(null);
    setAnalysis(null);
    setProgress({ stage: 'fetching', message: 'Fetching video info…' });
    setPhase('analyzing');
    const r = await window.api.analyze(parsed.url);
    setProgress(null);
    if (!r.ok) {
      if (r.error.code !== 'CANCELLED') setError(r.error);
      setPhase('idle');
      return;
    }
    setAnalysis(r.value);
    replan(r.value, target, settings);
    setPhase('ready');
  }

  async function onExport() {
    if (!analysis || !settings) return;
    setError(null);
    setResult(null);
    setProgress({ stage: 'fetching', message: 'Starting…' });
    setPhase('exporting');
    const r = await window.api.exportClip({
      analysis,
      segments,
      target,
      maxResolution: settings.maxResolution,
      crossfade: output.crossfadeOn ? settings.crossfadeDuration : 0,
      aspect: output.aspect,
      reframe: output.reframe,
      captions: { enabled: output.captions, size: settings.captionSize, position: settings.captionPosition },
      snap: { enabled: output.snap, maxShift: settings.snapMaxShift },
      options: {
        outputDir: output.outputDir,
        downloadMode: output.downloadMode,
        exportMode: output.exportMode,
        keepSource: output.downloadMode === 'full' && output.keepSource,
      },
    });
    if (r.ok) {
      setResult(r.value);
      setPhase('done');
      window.api.getSettings().then(setSettings);
    } else {
      setProgress(null);
      if (r.error.code !== 'CANCELLED') setError(r.error);
      setPhase('ready');
    }
  }

  const total = totalLength(segments);
  const outLen = useMemo(
    () =>
      output.exportMode === 'individual' || segments.length < 2 || !output.crossfadeOn || !settings
        ? total
        : combinedLength(segments.map((s) => s.end - s.start), settings.crossfadeDuration),
    [segments, output.exportMode, output.crossfadeOn, settings, total],
  );
  const busy = phase === 'analyzing' || phase === 'exporting';

  if (!settings) return <div className="loading">Loading…</div>;

  return (
    <div className="app">
      {!settings.acceptedNotice && (
        <FirstRunNotice onAccept={async () => setSettings(await window.api.updateSettings({ acceptedNotice: true }))} />
      )}
      {showSettings && (
        <SettingsDialog
          settings={settings}
          onClose={() => setShowSettings(false)}
          onSave={async (patch) => {
            const s = await window.api.updateSettings(patch);
            applySettings(s);
          }}
        />
      )}

      <header className="topbar">
        <h1>
          <span className="logo">✂</span> Clipping App
        </h1>
        <div className="segmented mode-toggle" role="tablist" aria-label="Mode">
          <button className={mode === 'single' ? 'on' : ''} disabled={busy || batchBusy} onClick={() => setMode('single')}>Single</button>
          <button className={mode === 'batch' ? 'on' : ''} disabled={busy || batchBusy} onClick={() => setMode('batch')}>Batch</button>
          <button className={mode === 'trending' ? 'on' : ''} disabled={busy || batchBusy} onClick={() => { setMode('trending'); setTrendingOpened(true); }}>Trending</button>
        </div>
        <button className="ghost" onClick={() => setShowSettings(true)} disabled={busy || batchBusy} title="Settings">
          ⚙ Settings
        </button>
      </header>

      {trendingOpened && settings && (
        <div hidden={mode !== 'trending'}>
          <TrendingView
            settings={settings}
            onSettingsChange={async (patch) => setSettings(await window.api.updateSettings(patch))}
            onPick={(v) => onPickTrending(v.url)}
          />
        </div>
      )}

      {mode === 'batch' && (
        <BatchView
          settings={settings}
          output={output}
          onOutputChange={patchOutput}
          target={target}
          onTargetChange={setTarget}
          onBusyChange={setBatchBusy}
        />
      )}

      {mode === 'single' && (<>

      <form className="url-bar" onSubmit={onAnalyze}>
        <input
          type="text"
          placeholder="Paste a YouTube URL (watch, youtu.be, shorts or live link)"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            setUrlError(null);
          }}
          disabled={busy}
          autoFocus
          spellCheck={false}
        />
        <button className="primary" type="submit" disabled={busy || !url.trim()}>
          {phase === 'analyzing' ? 'Analyzing…' : 'Analyze'}
        </button>
      </form>
      {urlError && <div className="error-text inline">{urlError}</div>}

      {error && (
        <div className="banner error" role="alert">
          <div>
            <strong>{error.message}</strong>
            {error.hint && <div className="hint">{error.hint}</div>}
          </div>
          <button className="ghost" onClick={() => setError(null)} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}

      {phase === 'analyzing' && progress && (
        <div className="card progress-card">
          <div className="progress-msg">{progress.message}</div>
          <div className={`bar${progress.percent === undefined ? ' indeterminate' : ''}`}>
            <div style={{ width: `${progress.percent ?? 30}%` }} />
          </div>
          <div className="actions">
            <button onClick={() => window.api.cancel()}>Cancel</button>
          </div>
        </div>
      )}

      {analysis && phase !== 'analyzing' && (
        <>
          <section className="card video">
            {analysis.thumbnail && <img src={analysis.thumbnail} alt="" className="thumb" />}
            <div className="video-meta">
              <h2 title={analysis.title}>{analysis.title}</h2>
              <div className="muted">
                {analysis.uploader ? `${analysis.uploader} · ` : ''}
                {formatTime(analysis.duration)}
              </div>
              <div className="badges">
                <span className={`badge source-${analysis.source}`}>Based on: {SOURCE_LABELS[analysis.source]}</span>
              </div>
              {analysis.notices.map((n, i) => (
                <div key={i} className="notice">{n}</div>
              ))}
              {analysis.duration <= target && (
                <div className="notice">The video is shorter than {target}s, so the whole video will be exported.</div>
              )}
            </div>
          </section>

          <section className="card editor">
            <div className="editor-head">
              <div className={`total${total > target + 0.05 ? ' over' : ''}`}>
                <strong>{total.toFixed(1)}s</strong> / {target}s
                {outLen !== total && <span className="muted small"> · {outLen.toFixed(1)}s after crossfades</span>}
              </div>
              <div className="row">
                <label className="muted">Target</label>
                <div className="segmented">
                  {TARGET_CHOICES.map((t) => (
                    <button
                      key={t}
                      className={t === target ? 'on' : ''}
                      disabled={busy}
                      onClick={() => {
                        if (edited && !confirm('Changing the target re-selects segments and discards your edits. Continue?')) return;
                        setTarget(t);
                        replan(analysis, t, settings);
                      }}
                    >
                      {t}s
                    </button>
                  ))}
                </div>
                <button className="ghost" disabled={!edited || busy} onClick={() => replan(analysis, target, settings)}>
                  Reset
                </button>
              </div>
            </div>
            {total > target + 0.05 && <div className="warn-text">Your edits are longer than the {target}s target. That's allowed, but the highlight will be longer.</div>}
            <HeatmapEditor
              duration={analysis.duration}
              buckets={analysis.buckets}
              chapters={analysis.chapters}
              segments={segments}
              selected={selected}
              minSeg={settings.minSegment}
              pad={settings.padding}
              onSelect={setSelected}
              onChange={(s) => {
                if (busy) return;
                setSegments(s);
                setEdited(true);
              }}
            />
            <div className="hint small muted">Drag segment edges to trim or extend, drag the middle to move. Click an empty spot to add a segment there; select one and press Delete (or ×) to remove it.</div>
            <table className="segments">
              <thead>
                <tr>
                  <th>#</th><th>Start</th><th>End</th><th>Length</th><th>Score</th><th></th>
                </tr>
              </thead>
              <tbody>
                {segments.map((s, i) => (
                  <tr key={i} className={selected === i ? 'selected' : ''} onClick={() => setSelected(i)}>
                    <td>{i + 1}</td>
                    <td>{formatTime(s.start, 1)}</td>
                    <td>{formatTime(s.end, 1)}</td>
                    <td>{(s.end - s.start).toFixed(1)}s</td>
                    <td>
                      <div className="score"><div style={{ width: `${Math.round(s.score * 100)}%` }} /></div>
                    </td>
                    <td className="row-actions">
                      <button className="ghost small" title="Watch this moment on YouTube" onClick={(e) => { e.stopPropagation(); window.api.openOnYouTube(analysis.videoId, s.start); }}>
                        ▶ Preview
                      </button>
                      <button
                        className="ghost small"
                        title="Remove"
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSegments(segments.filter((_, k) => k !== i));
                          setSelected(null);
                          setEdited(true);
                        }}
                      >
                        ×
                      </button>
                    </td>
                  </tr>
                ))}
                {segments.length === 0 && (
                  <tr><td colSpan={6} className="muted">No segments. Click the graph to add one.</td></tr>
                )}
              </tbody>
            </table>
          </section>

          <section className="card output">
            <h3>Output</h3>
            <OutputOptions value={output} onChange={patchOutput} crossfadeDuration={settings.crossfadeDuration} busy={busy} />

            {phase === 'exporting' && progress ? (
              <div className="progress-card">
                <ol className="stages">
                  {STAGES.filter((st) => output.captions || output.snap || !st.speechOnly).map((st, i, shown) => {
                    const cur = shown.findIndex((x) => x.key.includes(progress.stage));
                    return (
                      <li key={st.label} className={i < cur ? 'done' : i === cur ? 'active' : ''}>
                        {st.label}
                      </li>
                    );
                  })}
                </ol>
                <div className="progress-msg">
                  {progress.message}
                  {progress.percent !== undefined && ` — ${progress.percent.toFixed(0)}%`}
                </div>
                <div className={`bar${progress.percent === undefined ? ' indeterminate' : ''}`}>
                  <div style={{ width: `${progress.percent ?? 30}%` }} />
                </div>
                <div className="actions">
                  <button onClick={() => window.api.cancel()} disabled={progress.stage === 'cancelled'}>
                    {progress.stage === 'cancelled' ? 'Cancelling…' : 'Cancel'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="actions">
                <button className="primary big" onClick={onExport} disabled={busy || segments.length === 0 || !output.outputDir}>
                  Create Clip
                </button>
              </div>
            )}
          </section>

          {phase === 'done' && result && (
            <section className="card done">
              <h3>Done ✓</h3>
              <div className="muted small">Saved to {result.folder}</div>
              {result.snapped && result.snapped.length > 0 && (
                <div className="snaps">
                  <div className="muted small">Cuts moved to sentence breaks:</div>
                  <ul className="small">
                    {result.snapped.map((c) => (
                      <li key={c.index}>
                        Segment {c.index + 1}: {formatTime(c.before.start, 1)}–{formatTime(c.before.end, 1)} → {formatTime(c.after.start, 1)}–{formatTime(c.after.end, 1)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <ul className="files">
                {result.files.map((f) => (
                  <li key={f}>
                    <span className="file-name" title={f}>{basename(f)}</span>
                    <button onClick={() => window.api.openPath(f)}>Open</button>
                    <button onClick={() => window.api.showInFolder(f)}>Show in folder</button>
                  </li>
                ))}
              </ul>
              <TikTokPanel key={result.folder} files={result.files} />
            </section>
          )}
        </>
      )}

      {phase === 'idle' && !analysis && !error && (
        <div className="empty">
          <p>Paste a YouTube link and click <strong>Analyze</strong>.</p>
          <p className="muted">The app reads YouTube's "Most replayed" graph, picks the peaks, and builds a ~{target}s highlight.</p>
          <p className="muted">Have a list of videos? Switch to <strong>Batch</strong> at the top.</p>
        </div>
      )}
      </>)}
    </div>
  );
}
