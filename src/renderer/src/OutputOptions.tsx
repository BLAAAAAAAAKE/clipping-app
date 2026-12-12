// Output choices shared by single and batch mode (§3 step 5, FR-19, vertical export).
import type { Aspect, DownloadMode, ExportMode, Reframe } from '../../core/types';

export interface OutputState {
  outputDir: string;
  downloadMode: DownloadMode;
  exportMode: ExportMode;
  keepSource: boolean;
  crossfadeOn: boolean;
  aspect: Aspect;
  reframe: Reframe;
  /** Burn auto-generated captions into the video. */
  captions: boolean;
  /** Move cuts to the nearest sentence break. */
  snap: boolean;
}

interface Props {
  value: OutputState;
  onChange(patch: Partial<OutputState>): void;
  crossfadeDuration: number;
  busy: boolean;
}

function Seg<T extends string>({ options, value, onPick, disabled }: { options: Array<[T, string]>; value: T; onPick(v: T): void; disabled: boolean }) {
  return (
    <div className="segmented">
      {options.map(([v, label]) => (
        <button key={v} className={value === v ? 'on' : ''} disabled={disabled} onClick={() => onPick(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

export default function OutputOptions({ value: v, onChange, crossfadeDuration, busy }: Props) {
  async function pick() {
    const p = await window.api.pickFolder(v.outputDir);
    if (p) onChange({ outputDir: p });
  }
  return (
    <div className="form-grid">
      <label>Folder</label>
      <div className="row">
        <input type="text" value={v.outputDir} readOnly title={v.outputDir} />
        <button onClick={pick} disabled={busy}>Choose…</button>
      </div>

      <label>Shape</label>
      <div className="row wrap">
        <Seg<Aspect>
          options={[['vertical', '9:16 Vertical (TikTok / Shorts)'], ['original', 'Original']]}
          value={v.aspect}
          onPick={(aspect) => onChange({ aspect })}
          disabled={busy}
        />
        {v.aspect === 'vertical' && (
          <Seg<Reframe>
            options={[['blur', 'Fit + blurred background'], ['crop', 'Crop to fill']]}
            value={v.reframe}
            onPick={(reframe) => onChange({ reframe })}
            disabled={busy}
          />
        )}
      </div>

      <label>Download</label>
      <Seg<DownloadMode>
        options={[['sections', 'Sections only'], ['full', 'Full video']]}
        value={v.downloadMode}
        onPick={(downloadMode) => onChange({ downloadMode })}
        disabled={busy}
      />

      <label>Export</label>
      <Seg<ExportMode>
        options={[['combined', 'Combined highlight'], ['individual', 'Individual clips'], ['both', 'Both']]}
        value={v.exportMode}
        onPick={(exportMode) => onChange({ exportMode })}
        disabled={busy}
      />

      <label>Options</label>
      <div className="row wrap">
        <label className="check" title="Transcribes the speech on this computer (whisper.cpp) and burns captions into the video">
          <input type="checkbox" checked={v.captions} disabled={busy} onChange={(e) => onChange({ captions: e.target.checked })} />
          Captions
        </label>
        <label className="check" title="Nudges each cut (up to a couple of seconds) so clips don't start or end mid-sentence">
          <input type="checkbox" checked={v.snap} disabled={busy} onChange={(e) => onChange({ snap: e.target.checked })} />
          Snap to sentences
        </label>
        <label className="check">
          <input type="checkbox" checked={v.crossfadeOn} disabled={busy || v.exportMode === 'individual'} onChange={(e) => onChange({ crossfadeOn: e.target.checked })} />
          Crossfade ({crossfadeDuration}s)
        </label>
        <label className={`check${v.downloadMode !== 'full' ? ' disabled' : ''}`} title="Only in full-video mode">
          <input type="checkbox" checked={v.downloadMode === 'full' && v.keepSource} disabled={busy || v.downloadMode !== 'full'} onChange={(e) => onChange({ keepSource: e.target.checked })} />
          Keep source video
        </label>
      </div>
    </div>
  );
}
