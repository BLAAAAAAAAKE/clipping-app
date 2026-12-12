// Trending tab (FR-48..FR-52): the most-viewed recent videos for a topic, 12 at a time, with "More".
// Clicking a video hands its URL to the Single tab, which analyzes it right away.
import { useEffect, useRef, useState } from 'react';
import { cleanTopic, formatViews, mergePages, PERIOD_LABELS, TRENDING_PERIODS, type TrendingPeriod, type TrendingVideo } from '../../core/discover';
import { formatTime } from '../../core/names';
import type { AppErrorInfo, Settings } from '../../core/types';

interface Props {
  settings: Settings;
  onSettingsChange(patch: Partial<Settings>): void;
  onPick(video: TrendingVideo): void;
}

export default function TrendingView({ settings, onSettingsChange, onPick }: Props) {
  const [topic, setTopic] = useState(settings.lastTrendingTopic);
  const [period, setPeriod] = useState<TrendingPeriod>(settings.trendingPeriod);
  const [search, setSearch] = useState('');
  const [videos, setVideos] = useState<TrendingVideo[]>([]);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<AppErrorInfo | null>(null);
  // Each request gets a number; results from an older request (e.g. the user clicked another topic
  // while it was loading) are ignored.
  const latest = useRef(0);

  async function load(t: string, p: TrendingPeriod, pageNo: number) {
    const id = ++latest.current;
    setLoading(true);
    setError(null);
    if (pageNo === 0) setVideos([]);
    const r = await window.api.listTrending(t, p, pageNo);
    if (id !== latest.current) return; // a newer request replaced this one
    setLoading(false);
    if (!r.ok) {
      if (r.error.code !== 'CANCELLED') setError(r.error);
      return;
    }
    setVideos((shown) => (pageNo === 0 ? r.value.videos : mergePages(shown, r.value.videos)));
    setPage(pageNo);
    setHasMore(r.value.hasMore);
  }

  // Load the remembered topic the first time the tab is shown.
  useEffect(() => {
    load(topic, period, 0);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- runs once on purpose

  function choose(t: string, p = period) {
    setTopic(t);
    setPeriod(p);
    onSettingsChange({ lastTrendingTopic: t, trendingPeriod: p });
    load(t, p, 0);
  }

  function onSearch(e: React.FormEvent) {
    e.preventDefault();
    const t = cleanTopic(search);
    if (t) choose(t);
  }

  return (
    <div className="trending">
      <section className="card">
        <div className="trending-head">
          <div className="topic-chips">
            {settings.trendingTopics.map((t) => (
              <button key={t} className={`chip${t.toLowerCase() === topic.toLowerCase() ? ' on' : ''}`} onClick={() => choose(t)}>
                {t}
              </button>
            ))}
          </div>
          <select value={period} onChange={(e) => choose(topic, e.target.value as TrendingPeriod)} aria-label="Uploaded">
            {TRENDING_PERIODS.map((p) => <option key={p} value={p}>{PERIOD_LABELS[p]}</option>)}
          </select>
        </div>
        <form className="row trending-search" onSubmit={onSearch}>
          <input type="text" placeholder="Or search any topic…" value={search} maxLength={40} onChange={(e) => setSearch(e.target.value)} />
          <button type="submit" disabled={!cleanTopic(search)}>Search</button>
        </form>
        <div className="muted small">
          Most-viewed videos about <strong>{topic}</strong> uploaded {PERIOD_LABELS[period].toLowerCase()}. YouTube no longer has a
          Trending page, so this is the closest match. Shorts and live streams are left out. Click a video to analyze it.
        </div>
      </section>

      {error && (
        <div className="banner error">
          <div>
            <strong>{error.message}</strong>
            {error.hint && <div className="hint">{error.hint}</div>}
          </div>
        </div>
      )}

      <div className="trend-grid">
        {videos.map((v) => (
          <button key={v.id} className="trend-card" onClick={() => onPick(v)} title={v.title}>
            <div className="trend-thumb">
              <img src={v.thumbnail} alt="" loading="lazy" />
              {v.duration !== null && <span className="trend-len">{formatTime(v.duration)}</span>}
              {v.wasLive && <span className="trend-live">Past live</span>}
            </div>
            <div className="trend-title">{v.title}</div>
            <div className="muted small trend-meta">
              {v.channel}
              {v.channel && v.views !== null && ' · '}
              {formatViews(v.views)}
            </div>
          </button>
        ))}
      </div>

      <div className="trend-foot">
        {loading && <div className="muted">Loading videos… (this takes a few seconds)</div>}
        {!loading && !error && videos.length === 0 && <div className="muted">No videos found. Try another topic or time period.</div>}
        {!loading && videos.length > 0 && (hasMore ? (
          <button onClick={() => load(topic, period, page + 1)}>More</button>
        ) : (
          <div className="muted small">That's all YouTube returned for this search.</div>
        ))}
      </div>
    </div>
  );
}
