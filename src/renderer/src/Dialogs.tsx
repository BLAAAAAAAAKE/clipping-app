import { useEffect, useState } from 'react';
import { DEFAULT_TOPICS, normalizeTopics } from '../../core/discover';
import { RESOLUTION_CHOICES, TARGET_CHOICES } from '../../core/types';
import type { Aspect, CaptionPosition, CaptionSize, DownloadMode, ExportMode, Reframe, Settings } from '../../core/types';
import type { BinaryStatus, TikTokStatus } from '../../shared/api';

/** One-time legal notice on first launch (§8). */
export function FirstRunNotice({ onAccept }: { onAccept(): void }) {
  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="notice-title">
        <h2 id="notice-title">Before you start</h2>
        <p>
          Clipping App is a <strong>personal-use tool</strong> for study, reference and fair-use commentary.
        </p>
        <p>
          Downloading YouTube content with third-party tools may break YouTube's Terms of Service, and highlight clips can
          contain copyrighted material. <strong>You are responsible</strong> for following YouTube's Terms of Service and
          copyright law where you live.
        </p>
        <p className="muted">The app has no accounts and sends no telemetry. It only talks to YouTube (through yt-dlp) and, when you ask, the yt-dlp update server.</p>
        <div className="modal-actions">
          <button className="primary" onClick={onAccept} autoFocus>
            I understand
          </button>
        </div>
      </div>
    </div>
  );
}

interface SettingsProps {
  settings: Settings;
  onSave(patch: Partial<Settings>): void;
  onClose(): void;
}

export function SettingsDialog({ settings, onSave, onClose }: SettingsProps) {
  const [s, setS] = useState<Settings>(settings);
  const [bins, setBins] = useState<BinaryStatus | null>(null);
  const [updating, setUpdating] = useState(false);
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);
  const [tiktok, setTiktok] = useState<TikTokStatus | null>(null);
  // Edited as one comma-separated line; turned into the list (trimmed, no duplicates) on every change.
  const [topicsText, setTopicsText] = useState(settings.trendingTopics.join(', '));
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS((p) => ({ ...p, [k]: v }));

  useEffect(() => {
    window.api.binaryStatus().then(setBins);
    window.api.tiktokStatus().then(setTiktok);
  }, []);

  async function update() {
    setUpdating(true);
    setUpdateMsg(null);
    const r = await window.api.updateYtDlp();
    setUpdating(false);
    if (r.ok) {
      setUpdateMsg(`yt-dlp is now ${r.value.version}.`);
      setBins(await window.api.binaryStatus());
    } else setUpdateMsg(`${r.error.message}${r.error.hint ? ' ' + r.error.hint : ''}`);
  }

  async function pick() {
    const p = await window.api.pickFolder(s.outputDir);
    if (p) set('outputDir', p);
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <h2 id="settings-title">Settings</h2>
        <div className="form-grid">
          <label>Output folder</label>
          <div className="row">
            <input type="text" value={s.outputDir} readOnly />
            <button onClick={pick}>Choose…</button>
          </div>

          <label>Default target length</label>
          <select value={s.targetLength} onChange={(e) => set('targetLength', Number(e.target.value))}>
            {TARGET_CHOICES.map((t) => (
              <option key={t} value={t}>{t} seconds</option>
            ))}
          </select>

          <label>Max resolution</label>
          <select value={s.maxResolution} onChange={(e) => set('maxResolution', Number(e.target.value))}>
            {RESOLUTION_CHOICES.map((r) => (
              <option key={r} value={r}>{r}p</option>
            ))}
          </select>

          <label>Crossfade</label>
          <div className="row">
            <label className="check">
              <input type="checkbox" checked={s.crossfade} onChange={(e) => set('crossfade', e.target.checked)} /> On
            </label>
            <input
              type="number" min={0.05} max={2} step={0.05} value={s.crossfadeDuration} disabled={!s.crossfade}
              onChange={(e) => set('crossfadeDuration', Number(e.target.value))} className="num"
            />
            <span className="muted">seconds</span>
          </div>

          <label>Padding before peaks</label>
          <div className="row">
            <input type="number" min={0} max={10} step={0.5} value={s.padding} onChange={(e) => set('padding', Number(e.target.value))} className="num" />
            <span className="muted">seconds</span>
          </div>

          <label>Shortest segment</label>
          <div className="row">
            <input type="number" min={1} max={30} step={1} value={s.minSegment} onChange={(e) => set('minSegment', Number(e.target.value))} className="num" />
            <span className="muted">seconds</span>
          </div>

          <label>Default download mode</label>
          <select value={s.downloadMode} onChange={(e) => set('downloadMode', e.target.value as DownloadMode)}>
            <option value="sections">Sections only (faster)</option>
            <option value="full">Full video</option>
          </select>

          <label>Default export mode</label>
          <select value={s.exportMode} onChange={(e) => set('exportMode', e.target.value as ExportMode)}>
            <option value="combined">Combined highlight</option>
            <option value="individual">Individual clips</option>
            <option value="both">Both</option>
          </select>

          <label>Default shape</label>
          <div className="row">
            <select value={s.aspect} onChange={(e) => set('aspect', e.target.value as Aspect)}>
              <option value="vertical">9:16 Vertical (TikTok / Shorts)</option>
              <option value="original">Original</option>
            </select>
            <select value={s.reframe} disabled={s.aspect !== 'vertical'} onChange={(e) => set('reframe', e.target.value as Reframe)}>
              <option value="blur">Fit + blurred background</option>
              <option value="crop">Crop to fill</option>
            </select>
          </div>

          <label>Captions</label>
          <div className="row wrap">
            <label className="check">
              <input type="checkbox" checked={s.captions} onChange={(e) => set('captions', e.target.checked)} /> On by default
            </label>
            <select value={s.captionSize} onChange={(e) => set('captionSize', e.target.value as CaptionSize)} aria-label="Caption size">
              <option value="small">Small text</option>
              <option value="medium">Medium text</option>
              <option value="large">Large text</option>
            </select>
            <select value={s.captionPosition} onChange={(e) => set('captionPosition', e.target.value as CaptionPosition)} aria-label="Caption position">
              <option value="bottom">Bottom</option>
              <option value="middle">Middle</option>
              <option value="top">Top</option>
            </select>
          </div>

          <label>Snap to sentences</label>
          <div className="row">
            <label className="check">
              <input type="checkbox" checked={s.snapToSentences} onChange={(e) => set('snapToSentences', e.target.checked)} /> On by default, up to
            </label>
            <input
              type="number" min={0.5} max={5} step={0.5} value={s.snapMaxShift} disabled={!s.snapToSentences}
              onChange={(e) => set('snapMaxShift', Number(e.target.value))} className="num" aria-label="Maximum shift"
            />
            <span className="muted">seconds</span>
          </div>

          <label>Keep source video</label>
          <label className="check">
            <input type="checkbox" checked={s.keepSource} onChange={(e) => set('keepSource', e.target.checked)} /> Keep the full video
            (full-video mode only)
          </label>

          <label>Trending topics</label>
          <div>
            <input
              type="text" value={topicsText} style={{ width: '100%', boxSizing: 'border-box' }}
              onChange={(e) => {
                setTopicsText(e.target.value);
                setS((cur) => ({ ...cur, trendingTopics: normalizeTopics(e.target.value.split(','), DEFAULT_TOPICS) }));
              }}
            />
            <div className="muted small">Buttons on the Trending tab, separated by commas (up to 12). Leave empty for the defaults.</div>
          </div>
        </div>

        <h3>Tools</h3>
        <div className="tools">
          <div>
            yt-dlp: <code>{bins ? (bins.ytdlp.version ?? 'not found') : '…'}</code>
            <button onClick={update} disabled={updating || !bins?.ytdlp.path}>
              {updating ? 'Updating…' : 'Update yt-dlp'}
            </button>
          </div>
          {updateMsg && <div className="muted small">{updateMsg}</div>}
          <div>
            ffmpeg: <code>{bins ? (bins.ffmpeg.version ?? 'not found') : '…'}</code>
          </div>
          {bins && !bins.ffprobe.path && <div className="error-text">ffprobe not found</div>}
          <div>
            whisper (captions): <code>{bins ? (bins.whisper ? 'ready' : 'not found') : '…'}</code>
          </div>
          {bins && !bins.whisper && <div className="muted small">Run <code>npm run fetch-binaries</code> to download it, or turn off captions and sentence snapping.</div>}
          <div>
            TikTok:{' '}
            <code>{!tiktok ? '…' : !tiktok.configured ? 'not set up (.env)' : tiktok.connected ? 'connected' : 'not connected'}</code>
            {tiktok?.connected && (
              <button onClick={async () => setTiktok(await window.api.tiktokDisconnect())}>Disconnect</button>
            )}
          </div>
          {tiktok?.configured && !tiktok.audited && <div className="muted small">Unreviewed TikTok app: posts are private ("Only me").</div>}
        </div>

        <div className="modal-actions">
          <button onClick={onClose}>Cancel</button>
          <button
            className="primary"
            onClick={() => {
              onSave(s);
              onClose();
            }}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
