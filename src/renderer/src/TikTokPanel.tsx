// "Post to TikTok" panel on the Done screen (FR-45). Follows TikTok's Content Sharing Guidelines:
// shows the creator's nickname and a preview; privacy has no preselected value; comment/duet/stitch
// start off; commercial-content disclosure; the consent line above the Post button.
import { useEffect, useState } from 'react';
import {
  commercialLabel, consentText, EMPTY_FORM, MAX_CAPTION, postProblems, PRIVACY_LABELS,
  type PostForm, type PrivacyLevel,
} from '../../core/tiktok';
import type { PostProgress } from '../../core/tiktokApi';
import type { AppErrorInfo } from '../../core/types';
import type { TikTokPrepared, TikTokStatus } from '../../shared/api';

const basename = (p: string) => p.split(/[\\/]/).pop() ?? p;

function ErrorBox({ error }: { error: AppErrorInfo }) {
  return (
    <div className="error-text inline small">
      {error.message}
      {error.hint && <div className="muted">{error.hint}</div>}
    </div>
  );
}

export default function TikTokPanel({ files }: { files: string[] }) {
  const mp4s = files.filter((f) => f.toLowerCase().endsWith('.mp4'));
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<TikTokStatus | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [file, setFile] = useState(mp4s[0] ?? '');
  const [prep, setPrep] = useState<TikTokPrepared | null>(null);
  const [form, setForm] = useState<PostForm>(EMPTY_FORM);
  const [error, setError] = useState<AppErrorInfo | null>(null);
  const [progress, setProgress] = useState<PostProgress | null>(null);
  const posting = !!progress && !['done', 'failed'].includes(progress.stage);

  useEffect(() => window.api.onTikTokProgress(setProgress), []);
  useEffect(() => {
    if (open) window.api.tiktokStatus().then(setStatus);
  }, [open]);

  // Load the account info + video facts whenever we're connected and the chosen file changes.
  useEffect(() => {
    if (!open || !status?.connected || !file) return;
    let live = true;
    setPrep(null);
    setError(null);
    window.api.tiktokPrepare(file).then((r) => {
      if (!live) return;
      if (r.ok) setPrep(r.value);
      else {
        setError(r.error);
        if (r.error.code === 'TIKTOK_NOT_CONNECTED') window.api.tiktokStatus().then(setStatus);
      }
    });
    return () => {
      live = false;
    };
  }, [open, status?.connected, file]);

  if (mp4s.length === 0) return null;
  if (!open) {
    return (
      <div className="tiktok-open">
        <button onClick={() => setOpen(true)}>Post to TikTok…</button>
      </div>
    );
  }

  async function connect() {
    setConnecting(true);
    setError(null);
    const r = await window.api.tiktokConnect();
    setConnecting(false);
    if (r.ok) setStatus(r.value);
    else if (r.error.code !== 'CANCELLED' || r.error.message.includes('timed out')) setError(r.error);
  }

  async function disconnect() {
    setStatus(await window.api.tiktokDisconnect());
    setPrep(null);
    setForm(EMPTY_FORM);
  }

  async function post() {
    setError(null);
    setProgress({ stage: 'checking', message: 'Checking with TikTok…' });
    const r = await window.api.tiktokPost(file, form);
    if (!r.ok) {
      setError(r.error);
      if (r.error.code === 'TIKTOK_NOT_CONNECTED') window.api.tiktokStatus().then(setStatus);
    }
  }

  const set = (patch: Partial<PostForm>) => setForm((f) => ({ ...f, ...patch }));
  const problems = prep ? postProblems(form, prep.creator, prep.video, !!status?.audited) : [];
  // Only nag about the privacy choice once the user has started filling in the form.
  const shown = problems.filter((p) => form.privacy !== null || !p.startsWith('Choose who'));
  const label = commercialLabel(form);

  return (
    <div className="tiktok">
      <div className="tiktok-head">
        <h3>Post to TikTok</h3>
        {status?.connected && (
          <button className="ghost small" onClick={disconnect} disabled={posting}>Disconnect</button>
        )}
      </div>

      {!status && <div className="muted small">Checking…</div>}

      {status && !status.configured && (
        <div className="small">
          <p>TikTok posting isn't set up yet. It needs your own TikTok developer app's key and secret in a <code>.env</code> file:</p>
          <pre className="code">TIKTOK_CLIENT_KEY=…{'\n'}TIKTOK_CLIENT_SECRET=…</pre>
          <p className="muted">
            The app looks for it here (first one found wins):
            {status.envPaths.map((p) => <span key={p}><br />{p}</span>)}
          </p>
          <p className="muted">Step-by-step setup: README → "Post to TikTok".</p>
          <button onClick={() => window.api.tiktokStatus().then(setStatus)}>Check again</button>
        </div>
      )}

      {status?.configured && !status.connected && (
        <div className="small">
          {connecting ? (
            <div className="row">
              <span>Finish logging in in your browser…</span>
              <button className="small" onClick={() => window.api.tiktokCancelConnect()}>Cancel</button>
            </div>
          ) : (
            <>
              <p className="muted">You log in on TikTok's own website, in your normal browser. This app never sees your password.</p>
              <button className="primary" onClick={connect}>Connect TikTok</button>
            </>
          )}
        </div>
      )}

      {status?.connected && !prep && !error && <div className="muted small">Loading your TikTok account…</div>}

      {status?.connected && prep && (
        <div className="tiktok-body">
          <video className="tiktok-preview" src={prep.previewUrl} controls preload="metadata" />
          <div className="form-grid tiktok-form">
            <label>Account</label>
            <div>
              <strong>{prep.creator.nickname}</strong>
              {prep.creator.username && <span className="muted"> @{prep.creator.username}</span>}
            </div>

            {mp4s.length > 1 && (
              <>
                <label>Video</label>
                <select value={file} onChange={(e) => { setFile(e.target.value); setProgress(null); }} disabled={posting}>
                  {mp4s.map((f) => <option key={f} value={f}>{basename(f)}</option>)}
                </select>
              </>
            )}

            <label>Caption</label>
            <div>
              <textarea
                rows={3}
                value={form.caption}
                maxLength={MAX_CAPTION}
                disabled={posting}
                placeholder="Caption, #hashtags, @mentions"
                onChange={(e) => set({ caption: e.target.value })}
              />
              <div className="muted small right">{form.caption.length}/{MAX_CAPTION}</div>
            </div>

            <label>Who can see it</label>
            <div>
              <select value={form.privacy ?? ''} disabled={posting} onChange={(e) => set({ privacy: (e.target.value || null) as PrivacyLevel | null })}>
                <option value="" disabled>Choose…</option>
                {prep.privacyChoices.map((p) => <option key={p} value={p}>{PRIVACY_LABELS[p]}</option>)}
              </select>
              {!status.audited && (
                <div className="notice">
                  Posts are private ("Only me") until this app passes TikTok's review, and your TikTok account must be set to
                  private while you post. You can make the video public afterwards in the TikTok app.
                </div>
              )}
            </div>

            <label>Allow</label>
            <div className="row wrap">
              {([
                ['allowComment', 'Comments', prep.creator.commentDisabled],
                ['allowDuet', 'Duet', prep.creator.duetDisabled],
                ['allowStitch', 'Stitch', prep.creator.stitchDisabled],
              ] as const).map(([k, text, off]) => (
                <label key={k} className={`check${off ? ' disabled' : ''}`} title={off ? 'Turned off in your TikTok settings' : undefined}>
                  <input type="checkbox" checked={form[k] && !off} disabled={off || posting} onChange={(e) => set({ [k]: e.target.checked })} />
                  {text}
                </label>
              ))}
            </div>

            <label>Commercial content</label>
            <div>
              <label className="check">
                <input type="checkbox" checked={form.commercial} disabled={posting} onChange={(e) => set({ commercial: e.target.checked, yourBrand: false, brandedContent: false })} />
                This video promotes a brand, product or service
              </label>
              {form.commercial && (
                <div className="tiktok-commercial">
                  <label className="check">
                    <input type="checkbox" checked={form.yourBrand} disabled={posting} onChange={(e) => set({ yourBrand: e.target.checked })} />
                    Your brand <span className="muted">(promoting yourself or your own business)</span>
                  </label>
                  <label className={`check${form.privacy === 'SELF_ONLY' ? ' disabled' : ''}`} title={form.privacy === 'SELF_ONLY' ? "Branded content can't be private" : undefined}>
                    <input type="checkbox" checked={form.brandedContent} disabled={posting || form.privacy === 'SELF_ONLY'} onChange={(e) => set({ brandedContent: e.target.checked })} />
                    Branded content <span className="muted">(paid partnership with another brand)</span>
                  </label>
                  {label && <div className="muted small">{label}</div>}
                </div>
              )}
            </div>
          </div>

          <div className="tiktok-foot">
            {shown.length > 0 && (
              <ul className="warn-text">
                {shown.map((p) => <li key={p}>{p}</li>)}
              </ul>
            )}
            <div className="muted small">{consentText(form)} TikTok may take a few minutes to process the video after the upload.</div>
            <div className="muted small">Only post clips you have the rights to, for example of your own videos.</div>
            {progress && (
              <div className="tiktok-progress">
                <div className={`small ${progress.stage === 'failed' ? 'error-text' : progress.stage === 'done' ? 'ok-text' : ''}`}>{progress.message}</div>
                {progress.stage === 'uploading' && <div className="bar"><div style={{ width: `${progress.percent ?? 0}%` }} /></div>}
                {(progress.stage === 'processing' || progress.stage === 'checking') && <div className="bar indeterminate"><div style={{ width: '30%' }} /></div>}
              </div>
            )}
            <div className="actions">
              {progress?.stage === 'uploading' && <button onClick={() => window.api.tiktokCancelPost()}>Cancel upload</button>}
              <button className="primary" disabled={posting || problems.length > 0 || progress?.stage === 'done'} onClick={post}>
                {progress?.stage === 'done' ? 'Posted ✓' : 'Post'}
              </button>
            </div>
          </div>
        </div>
      )}

      {error && <ErrorBox error={error} />}
    </div>
  );
}
