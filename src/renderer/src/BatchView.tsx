// Batch mode: paste many URLs, export each with automatic segment picks, one after another.
import { useEffect, useMemo, useRef, useState } from 'react';
import { computePlan } from '../../core/fallback';
import { SOURCE_LABELS, TARGET_CHOICES, type JobProgress, type Settings, type Source } from '../../core/types';
import { parseBatchInput } from '../../core/urls';
import OutputOptions, { type OutputState } from './OutputOptions';

type Status = 'queued' | 'analyzing' | 'downloading' | 'processing' | 'done' | 'failed' | 'cancelled';

interface Item {
  videoId: string;
  url: string;
  title?: string;
  source?: Source;
  total?: number;
  status: Status;
  message?: string;
  percent?: number;
  files?: string[];
  error?: string;
}

interface Props {
  settings: Settings;
  output: OutputState;
  onOutputChange(patch: Partial<OutputState>): void;
  target: number;
  onTargetChange(t: number): void;
  onBusyChange(busy: boolean): void;
}

const LABEL: Record<Status, string> = {
  queued: 'Queued',
  analyzing: 'Analyzing',
  downloading: 'Downloading',
  processing: 'Processing',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export default function BatchView({ settings, output, onOutputChange, target, onTargetChange, onBusyChange }: Props) {
  const [text, setText] = useState('');
  const [items, setItems] = useState<Item[]>([]);
  const [running, setRunning] = useState(false);
  const current = useRef<number | null>(null);
  const stop = useRef(false);
  const parsed = useMemo(() => parseBatchInput(text), [text]);

  const update = (i: number, patch: Partial<Item>) => setItems((xs) => xs.map((x, k) => (k === i ? { ...x, ...patch } : x)));

  useEffect(
    () =>
      window.api.onProgress((p: JobProgress) => {
        const i = current.current;
        if (i === null) return;
        const status: Status | undefined = p.stage === 'downloading' ? 'downloading' : p.stage === 'processing' || p.stage === 'transcribing' ? 'processing' : undefined;
        update(i, { message: p.message, percent: p.percent, ...(status ? { status } : {}) });
      }),
    [],
  );

  useEffect(() => onBusyChange(running), [running, onBusyChange]);

  async function run(list: Item[], indexes: number[]) {
    setItems(list);
    setRunning(true);
    stop.current = false;
    for (const i of indexes) {
      if (stop.current) {
        update(i, { status: 'cancelled', message: undefined, percent: undefined });
        continue;
      }
      current.current = i;
      update(i, { status: 'analyzing', message: 'Fetching video info…', percent: undefined, error: undefined });
      const a = await window.api.analyze(list[i].url);
      if (!a.ok) {
        const cancelled = a.error.code === 'CANCELLED';
        update(i, { status: cancelled ? 'cancelled' : 'failed', error: cancelled ? undefined : [a.error.message, a.error.hint].filter(Boolean).join(' '), message: undefined, percent: undefined });
        continue;
      }
      const plan = computePlan(a.value, target, { pad: settings.padding, minSeg: settings.minSegment });
      update(i, { title: a.value.title, source: a.value.source, total: plan.totalLength });
      if (stop.current) {
        update(i, { status: 'cancelled', message: undefined });
        continue;
      }
      const r = await window.api.exportClip({
        analysis: a.value,
        segments: plan.segments,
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
      if (r.ok) update(i, { status: 'done', files: r.value.files, message: undefined, percent: 100 });
      else {
        const cancelled = r.error.code === 'CANCELLED';
        update(i, { status: cancelled ? 'cancelled' : 'failed', error: cancelled ? undefined : [r.error.message, r.error.hint].filter(Boolean).join(' '), message: undefined, percent: undefined });
      }
    }
    current.current = null;
    setRunning(false);
  }

  function start() {
    const list: Item[] = parsed.items.map((x) => ({ ...x, status: 'queued' }));
    run(list, list.map((_, i) => i));
  }

  function retry() {
    const idx = items.map((x, i) => (x.status === 'failed' || x.status === 'cancelled' ? i : -1)).filter((i) => i >= 0);
    const list = items.map((x, i) => (idx.includes(i) ? { ...x, status: 'queued' as Status, error: undefined } : x));
    run(list, idx);
  }

  function cancel() {
    stop.current = true;
    window.api.cancel();
  }

  const done = items.filter((x) => x.status === 'done').length;
  const failed = items.filter((x) => x.status === 'failed').length;
  const retryable = items.some((x) => x.status === 'failed' || x.status === 'cancelled');

  return (
    <>
      <section className="card">
        <h3>Batch</h3>
        <textarea
          className="batch-input"
          placeholder={'Paste YouTube URLs, one per line\nhttps://youtu.be/…\nhttps://www.youtube.com/watch?v=…'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={running}
          spellCheck={false}
          rows={6}
        />
        <div className="row batch-summary">
          <span>
            <strong>{parsed.items.length}</strong> video{parsed.items.length === 1 ? '' : 's'} ready
          </span>
          {parsed.duplicates > 0 && <span className="muted">· {parsed.duplicates} duplicate{parsed.duplicates === 1 ? '' : 's'} skipped</span>}
          {parsed.invalid.length > 0 && (
            <span className="warn-text" title={parsed.invalid.map((x) => `${x.input}: ${x.error}`).join('\n')}>
              · {parsed.invalid.length} invalid (hover for details)
            </span>
          )}
          <span className="spacer" />
          <label className="muted">Target</label>
          <div className="segmented">
            {TARGET_CHOICES.map((t) => (
              <button key={t} className={t === target ? 'on' : ''} disabled={running} onClick={() => onTargetChange(t)}>
                {t}s
              </button>
            ))}
          </div>
        </div>
        <div className="muted small">Each video gets the automatic picks (Most Replayed, or the fallbacks). Use Single mode to fine-tune one video.</div>
      </section>

      <section className="card output">
        <h3>Output</h3>
        <OutputOptions value={output} onChange={onOutputChange} crossfadeDuration={settings.crossfadeDuration} busy={running} />
        <div className="actions">
          {running ? (
            <button onClick={cancel}>Cancel batch</button>
          ) : (
            <>
              {retryable && <button onClick={retry}>Retry failed</button>}
              <button className="primary big" onClick={start} disabled={parsed.items.length === 0 || !output.outputDir}>
                Start batch ({parsed.items.length})
              </button>
            </>
          )}
        </div>
      </section>

      {items.length > 0 && (
        <section className="card">
          <h3>
            Queue <span className="muted small">· {done} done{failed ? ` · ${failed} failed` : ''} · {items.length} total</span>
          </h3>
          <ul className="queue">
            {items.map((x) => (
              <li key={x.videoId} className={`q-${x.status}`}>
                <div className="q-main">
                  <div className="q-title" title={x.url}>
                    {x.title ?? x.url}
                  </div>
                  <div className="muted small">
                    {x.source && `Based on: ${SOURCE_LABELS[x.source]} · `}
                    {x.total !== undefined && `${x.total.toFixed(1)}s · `}
                    {x.error ? <span className="error-text">{x.error}</span> : (x.message ?? LABEL[x.status])}
                  </div>
                  {(x.status === 'downloading' || x.status === 'processing') && (
                    <div className={`bar thin${x.percent === undefined ? ' indeterminate' : ''}`}>
                      <div style={{ width: `${x.percent ?? 30}%` }} />
                    </div>
                  )}
                </div>
                <span className={`q-status q-${x.status}`}>{LABEL[x.status]}</span>
                {x.status === 'done' && x.files?.[0] && (
                  <>
                    <button className="small" onClick={() => window.api.openPath(x.files![0])}>Open</button>
                    <button className="small" onClick={() => window.api.showInFolder(x.files![0])}>Show in folder</button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
