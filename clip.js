"use strict";

// cli/clip.ts
var import_node_fs6 = require("node:fs");
var import_node_os4 = require("node:os");
var import_node_path8 = require("node:path");

// src/core/binaries.ts
var import_node_fs = require("node:fs");
var import_node_path = require("node:path");

// src/core/errors.ts
var AppError = class extends Error {
  constructor(code, message, hint, detail) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.detail = detail;
    this.name = "AppError";
  }
  code;
  hint;
  detail;
  toInfo() {
    return { code: this.code, message: this.message, hint: this.hint };
  }
};
var cancelledError = () => new AppError("CANCELLED", "Cancelled.");
function toAppError(err) {
  if (err instanceof AppError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  return new AppError("UNKNOWN", msg || "Something went wrong.");
}
var UPDATE_HINT = "YouTube changes often. Try updating yt-dlp (Settings \u2192 Update yt-dlp), then try again.";
function classifyYtDlpError(stderr, stage = "metadata") {
  const s = stderr || "";
  const detail = s.trim().split(/\r?\n/).filter((l) => /ERROR/i.test(l)).slice(-3).join("\n") || s.trim().slice(-500);
  const has = (re) => re.test(s);
  if (has(/private video|this video is private/i))
    return new AppError("PRIVATE", "This video is private.", "Only the uploader (and people they invite) can watch it.", detail);
  if (has(/sign in to confirm your age|age[- ]restricted|inappropriate for some users/i))
    return new AppError("AGE_RESTRICTED", "This video is age-restricted.", "Age-restricted videos need a signed-in account, which this app doesn't use.", detail);
  if (has(/available in your country|blocked it in your country|geo.?restrict/i))
    return new AppError("REGION_LOCKED", "This video isn't available in your region.", void 0, detail);
  if (has(/live event will begin|premieres in|is_upcoming|this live stream (is|has) not|currently live|live stream.*in progress/i))
    return new AppError("LIVE_IN_PROGRESS", "This is a live stream or premiere that hasn't finished yet.", "Try again after the stream ends and YouTube processes the replay.", detail);
  if (has(/getaddrinfo|name resolution|failed to resolve|network is unreachable|no route to host|timed out|connection (refused|reset)|urlopen error|unable to connect|nodename nor servname/i))
    return new AppError("NO_NETWORK", "Couldn't reach YouTube.", "Check your internet connection and try again.", detail);
  if (has(/video (is )?unavailable|has been removed|account .* terminated|does not exist|no longer available/i))
    return new AppError("UNAVAILABLE", "This video is unavailable (it may have been deleted).", void 0, detail);
  if (has(/sign in to confirm you.re not a bot|HTTP Error 429|too many requests/i))
    return new AppError("EXTRACTION_FAILED", "YouTube is rate-limiting requests.", "Wait a few minutes and try again. " + UPDATE_HINT, detail);
  if (stage === "download")
    return new AppError("DOWNLOAD_FAILED", "Download failed.", 'Try "Full video" download mode, or ' + UPDATE_HINT.charAt(0).toLowerCase() + UPDATE_HINT.slice(1), detail);
  return new AppError("EXTRACTION_FAILED", "yt-dlp couldn't read this video.", UPDATE_HINT, detail);
}

// src/core/proc.ts
var import_node_child_process = require("node:child_process");
function killTree(child) {
  if (child.exitCode !== null || child.pid === void 0) return;
  if (process.platform === "win32") {
    try {
      (0, import_node_child_process.spawnSync)("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
    } catch {
      child.kill();
    }
  } else {
    try {
      child.kill("SIGTERM");
    } catch {
    }
  }
}
function run(bin, args, opts = {}) {
  return new Promise((resolve2, reject) => {
    if (opts.signal?.aborted) return reject(cancelledError());
    const env = opts.env ? { ...process.env, ...opts.env } : void 0;
    const child = (0, import_node_child_process.spawn)(bin, args, { cwd: opts.cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const max = opts.maxBuffer ?? 64 * 1024 * 1024;
    const out = [];
    let outLen = 0;
    let stderr = "";
    const onAbort = () => killTree(child);
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (b) => {
      if (opts.onStdoutBytes) opts.onStdoutBytes(b);
      else {
        if (outLen < max) {
          out.push(b);
          outLen += b.length;
        }
        opts.onStdout?.(b.toString("utf8"));
      }
    });
    child.stderr.on("data", (b) => {
      const s = b.toString("utf8");
      stderr = (stderr + s).slice(-2e5);
      opts.onStderr?.(s);
    });
    child.on("error", (err) => {
      opts.signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code) => {
      opts.signal?.removeEventListener("abort", onAbort);
      if (opts.signal?.aborted) return reject(cancelledError());
      resolve2({ code, stdout: Buffer.concat(out).toString("utf8"), stderr });
    });
  });
}

// src/core/binaries.ts
var WHISPER_MODEL_FILE = "ggml-base.en.bin";
function findWhisper(searchDirs) {
  const firstExisting = (paths) => paths.find((p) => (0, import_node_fs.existsSync)(p)) ?? null;
  const envCli = process.env.CLIP_WHISPER;
  const envModel = process.env.CLIP_WHISPER_MODEL;
  const pathDirs = (process.env.PATH ?? "").split(import_node_path.delimiter).filter(Boolean);
  const cli = firstExisting([
    ...envCli ? [envCli] : [],
    ...searchDirs.map((d) => (0, import_node_path.join)(d, "whisper", exe("whisper-cli"))),
    ...pathDirs.map((d) => (0, import_node_path.join)(d, exe("whisper-cli")))
  ]);
  const model = firstExisting([...envModel ? [envModel] : [], ...searchDirs.map((d) => (0, import_node_path.join)(d, "models", WHISPER_MODEL_FILE))]);
  return cli && model ? { cli, model } : null;
}
var missingWhisperError = () => new AppError(
  "MISSING_BINARY",
  "Captions and sentence snapping need whisper.cpp, which was not found.",
  'Run "npm run fetch-binaries" to download it, or turn off Captions and Snap to sentences.'
);
var FILE = { ytdlp: "yt-dlp", ffmpeg: "ffmpeg", ffprobe: "ffprobe" };
var ENV = { ytdlp: "CLIP_YTDLP", ffmpeg: "CLIP_FFMPEG", ffprobe: "CLIP_FFPROBE" };
var exe = (n) => process.platform === "win32" ? `${n}.exe` : n;
function findBinary(name, searchDirs) {
  const override = process.env[ENV[name]];
  if (override && (0, import_node_fs.existsSync)(override)) return override;
  const dirs = [...searchDirs, ...(process.env.PATH ?? "").split(import_node_path.delimiter).filter(Boolean)];
  for (const d of dirs) {
    const p = (0, import_node_path.join)(d, exe(FILE[name]));
    if ((0, import_node_fs.existsSync)(p)) return p;
  }
  return null;
}
function resolveBinaries(searchDirs) {
  const bins = {};
  const missing = [];
  for (const n of Object.keys(FILE)) {
    const p = findBinary(n, searchDirs);
    if (p) bins[n] = p;
    else missing.push(n);
  }
  return { bins, missing };
}
function requireBinaries(searchDirs) {
  const { bins, missing } = resolveBinaries(searchDirs);
  if (missing.length) {
    const names = missing.map((m) => FILE[m]).join(", ");
    throw new AppError("MISSING_BINARY", `Required program not found: ${names}.`, `Put ${names} in the app's bin folder or on your PATH (searched: ${searchDirs.join(", ")}).`);
  }
  const whisper = findWhisper(searchDirs);
  return { ...bins, ...whisper ? { whisper } : {} };
}

// src/core/selector.ts
var DEFAULT_SELECTOR = {
  target: 60,
  minSeg: 4,
  pad: 1.5,
  maxPick: 0,
  // 0 = auto: max(2*minSeg, target/4)
  introFraction: 0.03,
  introWeight: 0.5,
  mergeGap: 2
};
var EPS = 1e-6;
var round3 = (n) => Math.round(n * 1e3) / 1e3;
function totalLength(segments) {
  return round3(segments.reduce((sum, s) => sum + (s.end - s.start), 0));
}
function smooth(values) {
  return values.map((_, i) => {
    let sum = 0;
    let n = 0;
    for (let j = i - 1; j <= i + 1; j++) {
      if (j >= 0 && j < values.length) {
        sum += values[j];
        n++;
      }
    }
    return sum / n;
  });
}
function mergeSegments(segments, gap) {
  const sorted = [...segments].sort((a, b) => a.start - b.start);
  const out = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start - last.end <= gap + EPS) {
      last.end = Math.max(last.end, s.end);
      last.score = Math.max(last.score, s.score);
    } else {
      out.push({ ...s });
    }
  }
  return out;
}
function evenSegments(duration, target, sliceLen = 10) {
  if (duration <= 0) return [];
  if (duration <= target) return [{ start: 0, end: round3(duration), score: 0 }];
  const n = Math.max(1, Math.round(target / sliceLen));
  const len = Math.min(sliceLen, target / n);
  const segs = [];
  for (let i = 0; i < n; i++) {
    const center = (i + 0.5) * duration / n;
    const start = Math.min(Math.max(0, center - len / 2), duration - len);
    segs.push({ start: round3(start), end: round3(start + len), score: 0 });
  }
  return mergeSegments(segs, 0);
}
function selectSegments(heatmap, duration, opts = {}) {
  const o = { ...DEFAULT_SELECTOR, ...opts };
  const { target, minSeg, pad } = o;
  if (!(duration > 0) || !(target > 0)) return [];
  if (duration <= target) return [{ start: 0, end: round3(duration), score: 1 }];
  const buckets = heatmap.map((b) => ({ start: Math.max(0, b.start), end: Math.min(duration, b.end), value: Number.isFinite(b.value) ? b.value : 0 })).filter((b) => b.end - b.start > EPS).sort((a, b) => a.start - b.start);
  if (buckets.length === 0) return evenSegments(duration, target);
  const sm = smooth(buckets.map((b) => b.value));
  if (Math.max(...sm) - Math.min(...sm) < 0.02) return evenSegments(duration, target);
  const introEnd = o.introFraction * duration;
  const weighted = sm.map((v, i) => buckets[i].start < introEnd ? v * o.introWeight : v);
  const order = weighted.map((_, i) => i).sort((a, b) => weighted[b] - weighted[a] || a - b);
  const maxPick = o.maxPick > 0 ? o.maxPick : Math.max(2 * minSeg, target / 4);
  const goal = 0.9 * target;
  let picks = [];
  let total = 0;
  for (const i of order) {
    if (total >= goal - EPS) break;
    const b = buckets[i];
    const len = b.end - b.start;
    const remaining = target - total;
    let want = Math.min(len, maxPick);
    if (want > remaining + EPS) {
      if (remaining < minSeg) continue;
      want = remaining;
    }
    let start = b.start;
    if (want < len - EPS) {
      const left = i > 0 ? sm[i - 1] : 0;
      const right = i < sm.length - 1 ? sm[i + 1] : 0;
      const bias = right + left > 0 ? (right - left) / (right + left) : 0;
      const slack = len - want;
      start = b.start + slack / 2 + bias * slack / 2;
    }
    picks.push({ start, end: start + want, score: sm[i] });
    total += want;
  }
  let segs = mergeSegments(picks, o.mergeGap);
  segs = mergeSegments(
    segs.map((s) => ({ start: Math.max(0, s.start - pad), end: Math.min(duration, s.end), score: s.score })),
    o.mergeGap
  );
  segs = trimToFit(segs, target, minSeg);
  segs = enforceMinSeg(segs, duration, target, minSeg);
  if (totalLength(segs) < goal - EPS) segs = growToTarget(segs, duration, target);
  return segs.sort((a, b) => a.start - b.start).map((s) => ({ start: round3(s.start), end: round3(s.end), score: round3(s.score) }));
}
function trimToFit(segs, target, minSeg) {
  let excess = totalLength(segs) - target;
  if (excess <= EPS) return segs;
  const byScore = [...segs].sort((a, b) => a.score - b.score);
  for (const s of byScore) {
    if (excess <= EPS) break;
    const cut = Math.min(excess, Math.max(0, s.end - s.start - minSeg));
    s.end -= cut;
    excess -= cut;
  }
  let result = segs;
  for (const s of byScore) {
    if (excess <= EPS) break;
    result = result.filter((x) => x !== s);
    excess -= s.end - s.start;
  }
  return result;
}
function enforceMinSeg(segs, duration, target, minSeg) {
  const sorted = [...segs].sort((a, b) => a.start - b.start);
  let total = totalLength(sorted);
  const keep = [];
  for (let k = 0; k < sorted.length; k++) {
    const s = sorted[k];
    const len = s.end - s.start;
    if (len >= minSeg - EPS) {
      keep.push(s);
      continue;
    }
    const need = minSeg - len;
    if (total + need <= target + EPS && duration >= minSeg) {
      let end = Math.min(duration, s.end + need);
      let start = Math.max(0, end - minSeg);
      end = start + minSeg;
      keep.push({ ...s, start, end });
      total += need;
    } else {
      total -= len;
    }
  }
  return mergeSegments(keep, 0);
}
function growToTarget(segs, duration, target) {
  const sorted = mergeSegments(segs, 0);
  let remaining = target - totalLength(sorted);
  const byScore = [...sorted].sort((a, b) => b.score - a.score);
  for (const pass of ["end", "start"]) {
    for (const s of byScore) {
      if (remaining <= EPS) break;
      const idx = sorted.indexOf(s);
      if (pass === "end") {
        const limit = idx < sorted.length - 1 ? sorted[idx + 1].start : duration;
        const grow = Math.min(remaining, Math.max(0, limit - s.end));
        s.end += grow;
        remaining -= grow;
      } else {
        const limit = idx > 0 ? sorted[idx - 1].end : 0;
        const grow = Math.min(remaining, Math.max(0, s.start - limit));
        s.start -= grow;
        remaining -= grow;
      }
    }
  }
  return mergeSegments(sorted, 0);
}
var SNAP_LEAD = 0.15;
var SNAP_TAIL = 0.3;
var SNAP_PAUSE = 0.5;
var EDGE_SILENCE = 0.3;
var SENTENCE_END = /[.?!]["')\]]*$/;
var DEFAULT_SNAP = { enabled: true, maxShift: 2 };
function normalizeSnapOptions(input) {
  const o = input && typeof input === "object" ? input : {};
  const shift = typeof o.maxShift === "number" && Number.isFinite(o.maxShift) ? Math.min(5, Math.max(0.5, o.maxShift)) : DEFAULT_SNAP.maxShift;
  return { enabled: o.enabled === true, maxShift: shift };
}
function snapWindows(segments, duration, maxShift) {
  return segments.map((s, i) => {
    const lo = i > 0 ? (segments[i - 1].end + s.start) / 2 : 0;
    const hi = i < segments.length - 1 ? (s.end + segments[i + 1].start) / 2 : duration;
    return {
      start: round3(Math.max(lo, s.start - maxShift - SNAP_LEAD)),
      end: round3(Math.min(hi, s.end + maxShift + SNAP_TAIL))
    };
  });
}
function cutPoints(transcript, win, duration = Infinity) {
  const openStart = win.start > EPS;
  const openEnd = win.end < duration - EPS;
  const words = transcript.segments.flatMap((s) => s.words).filter((w) => w.end > win.start && w.start < win.end);
  words.sort((a, b) => a.start - b.start);
  const starts = [];
  const ends = [];
  words.forEach((w, k) => {
    const prev = words[k - 1];
    const next = words[k + 1];
    const gapBefore = prev ? w.start - prev.end : w.start - win.start;
    if (prev ? SENTENCE_END.test(prev.text) || gapBefore >= SNAP_PAUSE : !openStart || gapBefore >= EDGE_SILENCE) {
      starts.push(round3(Math.max(win.start, w.start - Math.min(SNAP_LEAD, Math.max(0, gapBefore) / 2))));
    }
    const gapAfter = next ? next.start - w.end : win.end - w.end;
    if (next ? SENTENCE_END.test(w.text) || gapAfter >= SNAP_PAUSE : !openEnd || gapAfter >= EDGE_SILENCE) {
      ends.push(round3(Math.min(win.end, w.end + Math.min(SNAP_TAIL, Math.max(0, gapAfter) / 2))));
    }
  });
  return { starts, ends };
}
var nearest = (points, to, lo, hi) => {
  let best = null;
  for (const p of points) if (p >= lo - EPS && p <= hi + EPS && (best === null || Math.abs(p - to) < Math.abs(best - to))) best = p;
  return best;
};
function snapToSentences(segments, transcripts, p) {
  const windows = snapWindows(segments, p.duration, p.maxShift);
  const out = segments.map((s) => ({ ...s }));
  const floorLen = (i) => Math.min(p.minSeg, segments[i].end - segments[i].start);
  const edges = [];
  segments.forEach((s, i) => {
    const t3 = transcripts[i];
    if (!t3) return;
    const win = windows[i];
    const { starts, ends } = cutPoints(t3, win, p.duration);
    const sLo = Math.max(win.start, s.start - p.maxShift);
    const sHi = Math.min(win.end, s.start + p.maxShift);
    const eLo = Math.max(win.start, s.end - p.maxShift);
    const eHi = Math.min(win.end, s.end + p.maxShift);
    const start = s.start <= EPS ? null : nearest(starts, s.start, sLo, sHi);
    const end = s.end >= p.duration - EPS ? null : nearest(ends, s.end, eLo, eHi);
    if (start !== null) edges.push({ i, side: "start", inward: nearest(starts.filter((x) => x > s.start + EPS), s.start, sLo, sHi) });
    if (end !== null) edges.push({ i, side: "end", inward: nearest(ends.filter((x) => x < s.end - EPS), s.end, eLo, eHi) });
    const ns = start ?? s.start;
    const ne = end ?? s.end;
    if (ne - ns >= floorLen(i) - EPS) {
      out[i].start = ns;
      out[i].end = ne;
    } else if (start !== null && s.end - start >= floorLen(i) - EPS) {
      out[i].start = start;
    } else if (end !== null && end - s.start >= floorLen(i) - EPS) {
      out[i].end = end;
    }
  });
  const limit = Math.max(p.target, totalLength(segments));
  const growth = (e) => e.side === "start" ? segments[e.i].start - out[e.i].start : out[e.i].end - segments[e.i].end;
  const lengthIf = (e, v) => e.side === "start" ? out[e.i].end - v : v - out[e.i].start;
  while (totalLength(out) > limit + EPS) {
    const growing = edges.filter((e2) => growth(e2) > EPS);
    if (growing.length === 0) break;
    const switchable = growing.filter((e2) => e2.inward !== null && lengthIf(e2, e2.inward) >= floorLen(e2.i) - EPS);
    if (switchable.length) {
      const saving = (e3) => growth(e3) + Math.abs(e3.inward - segments[e3.i][e3.side]);
      const e2 = switchable.reduce((a, b) => saving(b) > saving(a) ? b : a);
      out[e2.i][e2.side] = e2.inward;
      e2.inward = null;
      continue;
    }
    const e = growing.reduce((a, b) => growth(b) > growth(a) ? b : a);
    out[e.i][e.side] = segments[e.i][e.side];
    if (out[e.i].end - out[e.i].start < floorLen(e.i) - EPS) out[e.i] = { ...segments[e.i] };
  }
  return out.map((s) => ({ start: round3(s.start), end: round3(s.end), score: s.score }));
}

// src/core/fallback.ts
var round32 = (n) => Math.round(n * 1e3) / 1e3;
function chapterSegments(chapters, duration, target, minSeg = DEFAULT_SELECTOR.minSeg) {
  const chs = chapters.map((c) => ({ ...c, start: Math.max(0, c.start), end: Math.min(duration, c.end) })).filter((c) => c.end - c.start >= minSeg).sort((a, b) => a.start - b.start);
  if (chs.length < 2) return [];
  if (duration <= target) return [{ start: 0, end: round32(duration), score: 0.5 }];
  const n = Math.min(chs.length, Math.max(1, Math.floor(target / 10)));
  const picked = [];
  for (let i = 0; i < n; i++) picked.push(chs[Math.floor((i + 0.5) * chs.length / n)]);
  let budget = target;
  let left = picked.length;
  const segs = [];
  const byLength = [...picked].sort((a, b) => a.end - a.start - (b.end - b.start));
  for (const c of byLength) {
    const share = budget / left;
    const len = Math.min(share, c.end - c.start);
    const start = c.start + (c.end - c.start - len) / 2;
    segs.push({ start: round32(start), end: round32(start + len), score: 0.5 });
    budget -= len;
    left--;
  }
  return mergeSegments(segs, 0);
}
function audioBuckets(rms) {
  if (rms.length === 0) return [];
  const sorted = [...rms].sort((a, b) => a - b);
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
  const lo = pct(0.1);
  const hi = pct(0.99);
  const span = hi - lo;
  return rms.map((v, i) => ({
    start: i,
    end: i + 1,
    value: span > 0 ? Math.min(1, Math.max(0, (v - lo) / span)) : 0
  }));
}
function computePlan(a, target, opts = {}) {
  const sel = { ...opts, target };
  let segments;
  switch (a.source) {
    case "heatmap":
    case "audio":
      segments = selectSegments(a.buckets, a.duration, sel);
      break;
    case "chapters":
      segments = chapterSegments(a.chapters, a.duration, target, sel.minSeg);
      if (segments.length === 0) segments = evenSegments(a.duration, target);
      break;
    default:
      segments = evenSegments(a.duration, target);
  }
  return {
    videoId: a.videoId,
    title: a.title,
    duration: a.duration,
    target,
    source: a.source,
    segments,
    totalLength: totalLength(segments),
    wholeVideo: a.duration <= target
  };
}

// src/core/jobs.ts
var import_node_fs3 = require("node:fs");
var import_promises2 = require("node:fs/promises");
var import_node_os2 = require("node:os");
var import_node_path3 = require("node:path");

// src/core/output.ts
var import_node_fs2 = require("node:fs");
var import_promises = require("node:fs/promises");
var import_node_os = require("node:os");
var import_node_path2 = require("node:path");

// src/core/names.ts
var RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
function sanitizeFileName(name, maxLength = 80) {
  let s = (name ?? "").normalize("NFKC").replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, " ").replace(/[\s_]+/g, "_").replace(/^[_.\s-]+|[_.\s]+$/g, "");
  if (s.length > maxLength) s = s.slice(0, maxLength).replace(/[_.\s]+$/g, "");
  if (!s || RESERVED.test(s)) s = `video${s ? "_" + s : ""}`;
  return s;
}
function fileTimestamp(seconds) {
  const t3 = Math.max(0, Math.floor(seconds));
  const h = Math.floor(t3 / 3600);
  const m = Math.floor(t3 % 3600 / 60);
  const s = t3 % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join("-");
}
function formatTime(seconds, decimals = 0) {
  const neg = seconds < 0;
  const t3 = Math.abs(seconds);
  const h = Math.floor(t3 / 3600);
  const m = Math.floor(t3 % 3600 / 60);
  const sRaw = t3 % 60;
  const s = decimals > 0 ? sRaw.toFixed(decimals).padStart(3 + decimals, "0") : String(Math.floor(sRaw)).padStart(2, "0");
  const body = h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
  return neg ? `-${body}` : body;
}
function videoFolderName(title, videoId) {
  return `${sanitizeFileName(title, 60)}_${videoId}`;
}
function highlightFileName(title, target, vertical = false) {
  return `${sanitizeFileName(title)}_highlights_${Math.round(target)}s${vertical ? "_vertical" : ""}.mp4`;
}
function fullVideoFileName(title) {
  return `${sanitizeFileName(title)}_full.mp4`;
}
function clipFileName(index, seg, vertical = false) {
  const n = String(index + 1).padStart(2, "0");
  return `clip_${n}_${fileTimestamp(seg.start)}_to_${fileTimestamp(Math.ceil(seg.end))}${vertical ? "_vertical" : ""}.mp4`;
}

// src/core/output.ts
function defaultOutputDir(home = (0, import_node_os.homedir)()) {
  for (const d of ["Videos", "Movies", "Downloads"]) {
    const p = (0, import_node_path2.join)(home, d);
    if ((0, import_node_fs2.existsSync)(p)) return p;
  }
  return home;
}
async function createVideoFolder(base, title, videoId) {
  const name = videoFolderName(title, videoId);
  for (let n = 1; n < 1e3; n++) {
    const p = (0, import_node_path2.join)(base, n === 1 ? name : `${name}_${n}`);
    try {
      await (0, import_promises.mkdir)(p);
      return p;
    } catch (e) {
      const code = e.code;
      if (code === "EEXIST") continue;
      if (code === "EACCES" || code === "EPERM" || code === "EROFS") throw notWritable(base);
      throw e;
    }
  }
  throw new AppError("NOT_WRITABLE", "Too many existing folders for this video.", `Clean up ${base}.`);
}
var notWritable = (dir) => new AppError("NOT_WRITABLE", "Can't write to the chosen folder.", `Pick a different folder. (${dir})`);
async function checkWritable(dir) {
  try {
    const s = await (0, import_promises.stat)(dir);
    if (!s.isDirectory()) throw new Error("not a directory");
    const probe2 = (0, import_node_path2.join)(dir, `.clipping-app-write-test-${process.pid}-${Date.now()}`);
    await (0, import_promises.writeFile)(probe2, "ok", { flag: "wx" });
    await (0, import_promises.unlink)(probe2);
  } catch {
    throw notWritable(dir);
  }
}
async function freeBytes(dir) {
  try {
    const s = await (0, import_promises.statfs)(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}
function estimateSpace(opts) {
  const { fullSize, duration, segments } = opts;
  const rate = duration > 0 ? fullSize / duration : 0;
  const selected = segments.reduce((s, x) => s + (x.end - x.start), 0);
  const outCount = (opts.exportMode === "both" ? 2 : 1) * selected * rate * 1.3;
  const download = opts.downloadMode === "full" ? fullSize : selected * rate * 1.5;
  return {
    temp: Math.round(download * 1.1),
    output: Math.round(outCount + (opts.downloadMode === "full" && opts.keepSource ? fullSize : 0))
  };
}
var fmtBytes = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`;
async function preflight(outputDir, tmpDir, needs) {
  await checkWritable(outputDir);
  const outFree = await freeBytes(outputDir);
  const tmpFree = await freeBytes(tmpDir);
  let sameVolume = false;
  try {
    sameVolume = (await (0, import_promises.stat)(outputDir)).dev === (await (0, import_promises.stat)(tmpDir)).dev;
  } catch {
  }
  if (sameVolume && outFree !== null) {
    const need = needs.temp + needs.output;
    if (need > outFree) throw diskFull(outputDir, need, outFree);
    return;
  }
  if (outFree !== null && needs.output > outFree) throw diskFull(outputDir, needs.output, outFree);
  if (tmpFree !== null && needs.temp > tmpFree) throw diskFull(tmpDir, needs.temp, tmpFree);
}
var diskFull = (dir, need, free) => new AppError("DISK_FULL", "Not enough free disk space.", `Needs about ${fmtBytes(need)}, but only ${fmtBytes(free)} is free on ${dir}.`);
async function moveNoOverwrite(src, dest) {
  if ((0, import_node_fs2.existsSync)(dest)) throw new AppError("NOT_WRITABLE", `File already exists: ${dest}`);
  try {
    await (0, import_promises.rename)(src, dest);
  } catch {
    await (0, import_promises.copyFile)(src, dest, import_node_fs2.constants.COPYFILE_EXCL);
    await (0, import_promises.unlink)(src);
  }
}
async function removeDir(dir) {
  await (0, import_promises.rm)(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => void 0);
}

// src/core/jobs.ts
var JobManager = class {
  constructor(tempRoot = (0, import_node_path3.join)((0, import_node_os2.tmpdir)(), "clipping-app")) {
    this.tempRoot = tempRoot;
    (0, import_node_fs3.mkdirSync)(this.tempRoot, { recursive: true });
  }
  tempRoot;
  active = null;
  get busy() {
    return this.active !== null;
  }
  get root() {
    return this.tempRoot;
  }
  /** Remove temp folders left behind by a crash. Call at startup, when no job is running. */
  async cleanupStale() {
    if (this.active) return;
    for (const name of (0, import_node_fs3.readdirSync)(this.tempRoot)) {
      if (name.startsWith("job-")) await removeDir((0, import_node_path3.join)(this.tempRoot, name));
    }
  }
  /** Run `fn` as the active job. The temp dir is always deleted afterwards — success, failure or cancel. */
  async run(kind, fn) {
    if (this.active) throw new AppError("BUSY", "Another job is already running.", "Wait for it to finish or cancel it.");
    const controller = new AbortController();
    const job = { id: "", kind, tmpDir: "", signal: controller.signal, controller };
    this.active = job;
    try {
      job.tmpDir = await (0, import_promises2.mkdtemp)((0, import_node_path3.join)(this.tempRoot, "job-"));
      job.id = job.tmpDir.slice(-6);
      if (controller.signal.aborted) throw cancelledError();
      return await fn(job);
    } finally {
      this.active = null;
      if (job.tmpDir) await removeDir(job.tmpDir);
    }
  }
  cancel() {
    if (!this.active) return false;
    this.active.controller.abort();
    return true;
  }
};

// src/core/pipeline.ts
var import_promises4 = require("node:fs/promises");
var import_node_path6 = require("node:path");

// src/core/renderer.ts
function subtitlesFilter(file) {
  if (!/^[A-Za-z0-9_-]+\.ass$/.test(file)) throw new Error(`Unsafe subtitles file name: ${file}`);
  return `subtitles=filename=${file}`;
}
var t = (n) => (Math.round(n * 1e3) / 1e3).toFixed(3);
function probeArgs(path) {
  return ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", path];
}
function parseProbe(json) {
  const data = JSON.parse(json);
  const streams = data.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video");
  if (!v || !v.width || !v.height) throw new Error("No video stream found");
  const validRate = (r) => !!r && /^\d+(\/\d+)?$/.test(r) && !/^0(\/|$)/.test(r) && !r.endsWith("/0");
  let fps = validRate(v.avg_frame_rate) ? v.avg_frame_rate : validRate(v.r_frame_rate) ? v.r_frame_rate : "30";
  const [num2, den = "1"] = fps.split("/");
  if (Number(num2) / Number(den) > 120) fps = "60";
  return {
    width: v.width,
    height: v.height,
    fps,
    hasAudio: streams.some((s) => s.codec_type === "audio"),
    duration: Number(data.format?.duration ?? v.duration ?? 0) || 0
  };
}
var even = (n) => Math.max(2, Math.round(n / 2) * 2);
var BLUR_BACKGROUND_BRIGHTNESS = -0.15;
function outputSize(info, maxHeight) {
  const h = Math.min(info.height, maxHeight);
  return { width: even(info.width * h / info.height), height: even(h) };
}
function frameSize(info, o) {
  if (o.aspect !== "vertical") return outputSize(info, o.maxHeight);
  const w = even(Math.min(o.maxHeight, 1080));
  return { width: w, height: even(w * 16 / 9) };
}
function frameFilter(info, o, input, output, tail = "") {
  const { width: W, height: H } = frameSize(info, o);
  if (o.aspect !== "vertical") {
    return `[${input}]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1${tail}[${output}]`;
  }
  if (o.reframe === "crop") {
    return `[${input}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1${tail}[${output}]`;
  }
  const p = `${output}_`;
  const w4 = even(W / 4);
  const h4 = even(H / 4);
  return [
    `[${input}]split=2[${p}bg][${p}fg]`,
    `[${p}bg]scale=${w4}:${h4}:force_original_aspect_ratio=increase,crop=${w4}:${h4},boxblur=10:2,eq=brightness=${BLUR_BACKGROUND_BRIGHTNESS},scale=${W}:${H},setsar=1[${p}bgb]`,
    `[${p}fg]scale=${W}:${H}:force_original_aspect_ratio=decrease,setsar=1[${p}fgs]`,
    `[${p}bgb][${p}fgs]overlay=(W-w)/2:(H-h)/2${tail}[${output}]`
  ].join(";");
}
function encodeArgs(o) {
  return [
    "-c:v",
    "libx264",
    "-preset",
    o.preset ?? "veryfast",
    "-crf",
    String(o.crf ?? 20),
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "160k",
    "-ar",
    "48000",
    "-movflags",
    "+faststart"
  ];
}
var COMMON = ["-hide_banner", "-nostdin", "-n", "-loglevel", "error", "-progress", "pipe:1", "-nostats"];
function buildClipArgs(input, output, info, o) {
  return [
    ...COMMON,
    "-ss",
    t(input.start),
    "-t",
    t(input.duration),
    "-i",
    input.path,
    "-filter_complex",
    frameFilter(info, o, "0:v:0", "vout", `,format=yuv420p${o.subtitles ? "," + subtitlesFilter(o.subtitles) : ""}`),
    "-map",
    "[vout]",
    "-map",
    "0:a:0?",
    ...encodeArgs(o),
    output
  ];
}
function effectiveCrossfade(durations, crossfade) {
  if (durations.length < 2 || crossfade <= 0) return 0;
  return Math.max(0, Math.min(crossfade, Math.min(...durations) / 2));
}
function combinedLength(durations, crossfade) {
  const xf = effectiveCrossfade(durations, crossfade);
  return durations.reduce((a, b) => a + b, 0) - xf * (durations.length - 1);
}
function buildCombinedArgs(inputs, output, info, crossfade, o) {
  if (inputs.length === 0) throw new Error("No segments to render");
  const args = [...COMMON];
  for (const c of inputs) args.push("-ss", t(c.start), "-t", t(c.duration), "-i", c.path);
  const f = [];
  inputs.forEach((_, i) => {
    f.push(frameFilter(info, o, `${i}:v:0`, `v${i}`, `,fps=${info.fps},format=yuv420p,setpts=PTS-STARTPTS`));
    if (info.hasAudio) {
      f.push(`[${i}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[a${i}]`);
    }
  });
  const n = inputs.length;
  const xf = effectiveCrossfade(inputs.map((c) => c.duration), crossfade);
  const vEnd = o.subtitles ? "vjoin" : "vout";
  if (n === 1) {
    f.push(`[v0]null[${vEnd}]`);
    if (info.hasAudio) f.push(`[a0]anull[aout]`);
  } else if (xf > 0) {
    let acc = inputs[0].duration;
    let vPrev = "v0";
    let aPrev = "a0";
    for (let k = 1; k < n; k++) {
      const last = k === n - 1;
      const vOut = last ? vEnd : `vx${k}`;
      const aOut = last ? "aout" : `ax${k}`;
      f.push(`[${vPrev}][v${k}]xfade=transition=fade:duration=${t(xf)}:offset=${t(acc - xf)}[${vOut}]`);
      if (info.hasAudio) f.push(`[${aPrev}][a${k}]acrossfade=d=${t(xf)}:c1=tri:c2=tri[${aOut}]`);
      acc += inputs[k].duration - xf;
      vPrev = vOut;
      aPrev = aOut;
    }
  } else {
    const pads = inputs.map((_, i) => info.hasAudio ? `[v${i}][a${i}]` : `[v${i}]`).join("");
    f.push(`${pads}concat=n=${n}:v=1:a=${info.hasAudio ? 1 : 0}${info.hasAudio ? `[${vEnd}][aout]` : `[${vEnd}]`}`);
  }
  if (o.subtitles) f.push(`[${vEnd}]${subtitlesFilter(o.subtitles)}[vout]`);
  args.push("-filter_complex", f.join(";"), "-map", "[vout]");
  if (info.hasAudio) args.push("-map", "[aout]");
  args.push(...encodeArgs(o), output);
  return args;
}
function buildAudioPcmArgs(input, sampleRate) {
  return ["-hide_banner", "-nostdin", "-loglevel", "error", "-i", input, "-vn", "-ac", "1", "-ar", String(sampleRate), "-f", "s16le", "pipe:1"];
}
function parseProgressSeconds(chunk) {
  const matches = [...chunk.matchAll(/out_time_(?:us|ms)=(\d+)/g)];
  if (matches.length === 0) return null;
  return Number(matches[matches.length - 1][1]) / 1e6;
}

// src/core/audio.ts
var RATE = 8e3;
var RmsAccumulator = class {
  constructor(rate = RATE) {
    this.rate = rate;
  }
  rate;
  leftover = null;
  sumSq = 0;
  count = 0;
  values = [];
  push(chunk) {
    const buf = this.leftover ? Buffer.concat([this.leftover, chunk]) : chunk;
    const usable = buf.length - buf.length % 2;
    this.leftover = usable < buf.length ? Buffer.from(buf.subarray(usable)) : null;
    for (let o = 0; o < usable; o += 2) {
      const v = buf.readInt16LE(o) / 32768;
      this.sumSq += v * v;
      if (++this.count === this.rate) this.flush();
    }
  }
  flush() {
    this.values.push(Math.sqrt(this.sumSq / this.count));
    this.sumSq = 0;
    this.count = 0;
  }
  finish() {
    if (this.count > this.rate / 4) this.flush();
    return this.values;
  }
};
async function computeRms(ffmpeg2, input, signal) {
  const acc = new RmsAccumulator(RATE);
  const r = await run(ffmpeg2, buildAudioPcmArgs(input, RATE), { signal, onStdoutBytes: (b) => acc.push(b) });
  if (r.code !== 0) throw new AppError("PROCESSING_FAILED", "Couldn't analyze the audio.", void 0, r.stderr.slice(-500));
  return acc.finish();
}

// src/core/captions.ts
var CAPTION_SIZES = ["small", "medium", "large"];
var CAPTION_POSITIONS = ["bottom", "middle", "top"];
var DEFAULT_CAPTIONS = { enabled: true, size: "medium", position: "bottom" };
var r3 = (n) => Math.round(n * 1e3) / 1e3;
function normalizeCaptionOptions(input) {
  const o = input && typeof input === "object" ? input : {};
  return {
    enabled: o.enabled === true,
    size: CAPTION_SIZES.includes(o.size) ? o.size : DEFAULT_CAPTIONS.size,
    position: CAPTION_POSITIONS.includes(o.position) ? o.position : DEFAULT_CAPTIONS.position
  };
}
var SPECIAL_TOKEN = /^\[_[^\]]*\]$|^<\|.*\|>$/;
var PUNCTUATION_ONLY = /^[^\p{L}\p{N}]+$/u;
var NON_SPEECH = /^[[(*♪].*[\])*♪]$|^♪+$/;
var MIN_WORD = 0.05;
var ms = (v) => typeof v === "number" && Number.isFinite(v) ? v / 1e3 : null;
function parseWhisperJson(json, offset = 0) {
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error("Unreadable whisper output (not JSON)");
  }
  const segments = [];
  for (const seg of Array.isArray(data?.transcription) ? data.transcription : []) {
    const words = [];
    for (const tok of Array.isArray(seg?.tokens) ? seg.tokens : []) {
      const raw = typeof tok?.text === "string" ? tok.text : "";
      const text = raw.trim();
      if (!text || SPECIAL_TOKEN.test(text)) continue;
      const from = ms(tok.offsets?.from);
      const to = ms(tok.offsets?.to);
      if (from === null || to === null) continue;
      const last = words[words.length - 1];
      if (last && !/^\s/.test(raw)) {
        last.text += text;
        if (!PUNCTUATION_ONLY.test(text)) last.end = Math.max(last.end, to);
      } else {
        words.push({ start: from, end: Math.max(from, to), text });
      }
    }
    const spoken = words.filter((w) => !NON_SPEECH.test(w.text) && !PUNCTUATION_ONLY.test(w.text));
    if (spoken.length === 0) continue;
    spoken.forEach((w, i) => {
      if (w.end - w.start < MIN_WORD) {
        const next = spoken[i + 1]?.start ?? w.start + 0.3;
        w.end = Math.max(w.start + MIN_WORD, Math.min(next, w.start + 0.3));
      }
    });
    segments.push({
      start: r3(spoken[0].start + offset),
      end: r3(Math.max(...spoken.map((w) => w.end)) + offset),
      text: spoken.map((w) => w.text).join(" "),
      words: spoken.map((w) => ({ start: r3(w.start + offset), end: r3(w.end + offset), text: w.text }))
    });
  }
  return { segments };
}
function mergeTranscripts(parts) {
  return { segments: parts.flatMap((p) => p.segments).sort((a, b) => a.start - b.start) };
}
function remapWords(transcript, pieces, crossfade) {
  const xf = effectiveCrossfade(pieces.map((p) => p.duration), crossfade);
  const words = transcript.segments.flatMap((s) => s.words);
  let outStart = 0;
  return pieces.map((p, k) => {
    const srcEnd = p.srcStart + p.duration;
    const visibleFrom = outStart + (k > 0 ? xf / 2 : 0);
    const visibleTo = outStart + p.duration - (k < pieces.length - 1 ? xf / 2 : 0);
    const out = [];
    for (const w of words) {
      const inside = Math.min(w.end, srcEnd) - Math.max(w.start, p.srcStart);
      const len = Math.max(w.end - w.start, 1e-3);
      if (inside <= 0 || inside < len / 2) continue;
      const start = Math.max(visibleFrom, outStart + (w.start - p.srcStart));
      const end = Math.min(visibleTo, outStart + (w.end - p.srcStart));
      if (end - start > 0.01) out.push({ start: r3(start), end: r3(end), text: w.text });
    }
    outStart += p.duration - xf;
    return out;
  });
}
var DEFAULT_CUE_OPTIONS = { maxChars: 32, maxDuration: 3, maxGap: 0.8, minDuration: 0.6 };
var SENTENCE_END2 = /[.?!]["')\]]*$/;
var CLAUSE_END = /[,;:]$/;
function buildCues(groups, opts = {}) {
  const o = { ...DEFAULT_CUE_OPTIONS, ...opts };
  const cues = [];
  for (const group of groups) {
    let cur = [];
    const flush = () => {
      if (cur.length) cues.push({ start: cur[0].start, end: cur[cur.length - 1].end, text: cur.map((w) => w.text).join(" ") });
      cur = [];
    };
    for (const w of group) {
      if (cur.length) {
        const prev = cur[cur.length - 1];
        const length = cur.reduce((n, x) => n + x.text.length + 1, 0) + w.text.length;
        if (length > o.maxChars || w.end - cur[0].start > o.maxDuration || w.start - prev.end > o.maxGap || SENTENCE_END2.test(prev.text)) flush();
      }
      cur.push(w);
      if (CLAUSE_END.test(w.text) && cur.reduce((n, x) => n + x.text.length + 1, 0) >= o.maxChars / 2) flush();
    }
    flush();
  }
  cues.sort((a, b) => a.start - b.start);
  for (let i = 0; i < cues.length; i++) {
    const next = cues[i + 1]?.start ?? Infinity;
    const wanted = Math.max(cues[i].end, cues[i].start + o.minDuration);
    cues[i].end = r3(Math.min(wanted, Math.max(cues[i].end, next)));
  }
  return cues;
}
var SIZE_FRACTION = { small: 0.05, medium: 0.065, large: 0.08 };
var ALIGNMENT = { bottom: 2, middle: 5, top: 8 };
function captionLayout(width, height, size, position) {
  const fontSize = Math.round(Math.min(width, height) * SIZE_FRACTION[size]);
  const portrait = height > width;
  const marginH = Math.round(width * 0.06);
  const marginV = Math.round(height * (portrait ? position === "bottom" ? 0.2 : 0.12 : 0.06));
  const maxChars = Math.max(12, Math.min(42, Math.floor((width - 2 * marginH) / (fontSize * 0.5))));
  return { fontSize, alignment: ALIGNMENT[position], marginH, marginV, maxChars };
}
function assTime(seconds) {
  const cs = Math.max(0, Math.round(seconds * 100));
  const h = Math.floor(cs / 36e4);
  const m = Math.floor(cs % 36e4 / 6e3);
  const s = Math.floor(cs % 6e3 / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
}
function escapeAssText(text) {
  return text.replace(/\\/g, "\uFF3C").replace(/\{/g, "(").replace(/\}/g, ")").replace(/[\r\n]+/g, " ").trim();
}
function buildAss(cues, width, height, layout) {
  const { fontSize, alignment, marginH, marginV } = layout;
  const outline = Math.max(2, Math.round(fontSize * 0.07));
  const shadow = Math.max(1, Math.round(fontSize * 0.03));
  const lines = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "YCbCr Matrix: TV.709",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    // White bold text, black outline, soft shadow. Colours are &HAABBGGRR (AA = transparency).
    `Style: Default,Arial,${fontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,${outline},${shadow},${alignment},${marginH},${marginH},${marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...cues.map((c) => `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Default,,0,0,0,,${escapeAssText(c.text)}`),
    ""
  ];
  return lines.join("\n");
}
function buildCaptionFile(transcript, pieces, crossfade, frame, opts) {
  const layout = captionLayout(frame.width, frame.height, opts.size, opts.position);
  const cues = buildCues(remapWords(transcript, pieces, crossfade), { maxChars: layout.maxChars });
  return cues.length ? buildAss(cues, frame.width, frame.height, layout) : null;
}

// src/core/downloader.ts
var import_node_fs4 = require("node:fs");
var import_node_path4 = require("node:path");
function formatSelector(maxRes) {
  const h = `[height<=${maxRes}]`;
  return `bv*${h}[vcodec^=avc1]+ba[ext=m4a]/bv*${h}+ba/b${h}/b`;
}
var PCT_RE = /\[download\]\s+(\d+(?:\.\d+)?)%/g;
var TIME_RE = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/g;
function parseDownloadPercent(text, expected) {
  const pcts = [...text.matchAll(PCT_RE)];
  if (pcts.length) return Math.min(100, Number(pcts[pcts.length - 1][1]));
  if (expected && expected > 0) {
    const times = [...text.matchAll(TIME_RE)];
    if (times.length) {
      const [, h, m, s] = times[times.length - 1];
      return Math.min(100, (Number(h) * 3600 + Number(m) * 60 + Number(s)) / expected * 100);
    }
  }
  return null;
}
function findOutput(dir, prefix) {
  const f = (0, import_node_fs4.readdirSync)(dir).find((n) => n.startsWith(prefix + ".") && !/\.(part|ytdl|temp|tmp)$/i.test(n) && !/\.f\d+\./.test(n));
  return f ? (0, import_node_path4.join)(dir, f) : null;
}
var secs = (n) => (Math.round(n * 1e3) / 1e3).toString();
function sectionArgs(url, seg, outTemplate, ffmpegPath, maxRes) {
  return [
    "-f",
    formatSelector(maxRes),
    "--download-sections",
    `*${secs(seg.start)}-${secs(seg.end)}`,
    "--force-keyframes-at-cuts",
    "--merge-output-format",
    "mp4",
    "--ffmpeg-location",
    ffmpegPath,
    "--no-playlist",
    "--no-warnings",
    "--newline",
    "--no-mtime",
    "--no-part",
    "-o",
    outTemplate,
    "--",
    url
  ];
}
function fullArgs(url, outTemplate, ffmpegPath, maxRes) {
  return [
    "-f",
    formatSelector(maxRes),
    "--merge-output-format",
    "mp4",
    "--ffmpeg-location",
    ffmpegPath,
    "--no-playlist",
    "--no-warnings",
    "--newline",
    "--no-mtime",
    "-o",
    outTemplate,
    "--",
    url
  ];
}
async function ytdlpDownload(ctx, args, prefix, onPct, expected) {
  let buf = "";
  const onData = (s) => {
    buf = (buf + s).slice(-4e3);
    const p = parseDownloadPercent(s, expected);
    if (p !== null) onPct(p);
  };
  const r = await run(ctx.ytdlp, args, { signal: ctx.signal, onStdout: onData, onStderr: onData });
  if (ctx.signal?.aborted) throw cancelledError();
  const out = findOutput(ctx.tmpDir, prefix);
  if (r.code !== 0 || !out) throw classifyYtDlpError(r.stderr + "\n" + buf, "download");
  return out;
}
async function downloadSections(ctx, segments, onProgress, concurrency = 3) {
  const results = new Array(segments.length);
  const pct = new Array(segments.length).fill(0);
  let done = 0;
  let next = 0;
  const report = () => onProgress(done, segments.length, pct.reduce((a, b) => a + b, 0) / segments.length);
  const worker = async () => {
    while (next < segments.length) {
      const i = next++;
      const seg = segments[i];
      const prefix = `section_${String(i).padStart(3, "0")}`;
      results[i] = await ytdlpDownload(
        ctx,
        sectionArgs(ctx.url, seg, (0, import_node_path4.join)(ctx.tmpDir, `${prefix}.%(ext)s`), ctx.ffmpeg, ctx.maxRes),
        prefix,
        (p) => {
          pct[i] = Math.max(pct[i], p);
          report();
        },
        seg.end - seg.start
      );
      pct[i] = 100;
      done++;
      report();
    }
  };
  report();
  await Promise.all(Array.from({ length: Math.min(concurrency, segments.length) }, worker));
  return results;
}
async function downloadFull(ctx, onPercent) {
  let pass = 0;
  let last = 0;
  return ytdlpDownload(ctx, fullArgs(ctx.url, (0, import_node_path4.join)(ctx.tmpDir, "full.%(ext)s"), ctx.ffmpeg, ctx.maxRes), "full", (p) => {
    if (p + 20 < last) pass++;
    last = p;
    onPercent(pass === 0 ? p * 0.9 : 90 + Math.min(p, 100) * 0.1);
  });
}
async function downloadAudio(ctx, onPercent) {
  const args = ["-f", "ba/b", "--ffmpeg-location", ctx.ffmpeg, "--no-playlist", "--no-warnings", "--newline", "--no-mtime", "-o", (0, import_node_path4.join)(ctx.tmpDir, "audio.%(ext)s"), "--", ctx.url];
  return ytdlpDownload(ctx, args, "audio", onPercent);
}

// src/core/urls.ts
var VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
var YT_HOSTS = /* @__PURE__ */ new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);
var SHORT_HOSTS = /* @__PURE__ */ new Set(["youtu.be", "www.youtu.be"]);
var CHANNEL_PREFIXES = ["/channel/", "/c/", "/user/", "/@"];
var fail = (error) => ({ ok: false, error });
function canonicalUrl(videoId) {
  return `https://www.youtube.com/watch?v=${videoId}`;
}
function parseYouTubeUrl(raw) {
  const input = (raw ?? "").trim();
  if (!input) return fail("Paste a YouTube video URL.");
  if (/\s/.test(input)) return fail("That doesn't look like a URL (it contains spaces).");
  let u;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return fail("That doesn't look like a valid URL.");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return fail("Only http(s) YouTube links are supported.");
  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  let id = null;
  if (SHORT_HOSTS.has(host)) {
    id = path.split("/")[1] ?? null;
  } else if (YT_HOSTS.has(host)) {
    if (path === "/watch" || path === "/watch/") {
      id = u.searchParams.get("v");
      if (!id && u.searchParams.get("list")) return fail("Playlists aren't supported. Paste a link to a single video.");
    } else if (path.startsWith("/shorts/") || path.startsWith("/live/")) {
      id = path.split("/")[2] ?? null;
    } else if (path === "/playlist" || path.startsWith("/playlist/")) {
      return fail("Playlists aren't supported. Paste a link to a single video.");
    } else if (CHANNEL_PREFIXES.some((p) => path.startsWith(p))) {
      return fail("That's a channel link. Paste a link to a single video.");
    } else {
      return fail("Unsupported YouTube link. Use a watch, youtu.be, shorts, or live link.");
    }
  } else {
    return fail("Only YouTube links are supported.");
  }
  if (!id) return fail("The link is missing a video ID.");
  if (!VIDEO_ID_RE.test(id)) return fail("The video ID in that link is invalid.");
  return { ok: true, videoId: id, url: canonicalUrl(id) };
}
function parseBatchInput(text) {
  const items = [];
  const invalid = [];
  const seen = /* @__PURE__ */ new Set();
  let duplicates = 0;
  for (const line of (text ?? "").split(/[\r\n,]+/)) {
    const words = line.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    const links = words.filter((w) => /[./]/.test(w));
    if (links.length === 0) {
      invalid.push({ input: line.trim(), error: "Not a link." });
      continue;
    }
    for (const token of links) {
      const r = parseYouTubeUrl(token);
      if (!r.ok) invalid.push({ input: token, error: r.error });
      else if (seen.has(r.videoId)) duplicates++;
      else {
        seen.add(r.videoId);
        items.push({ videoId: r.videoId, url: r.url });
      }
    }
  }
  return { items, invalid, duplicates };
}

// src/core/discover.ts
var TRENDING_PERIODS = ["today", "week", "month"];
var DEFAULT_TOPICS = ["Podcast", "Gaming", "Sports", "News", "Music", "Comedy", "Tech"];
var MAX_TOPIC_LENGTH = 40;
function cleanTopic(topic) {
  if (typeof topic !== "string") return null;
  const t3 = topic.replace(/\s+/g, " ").trim().slice(0, MAX_TOPIC_LENGTH).trim();
  return t3 || null;
}
function normalizeTopics(v, fallback = DEFAULT_TOPICS) {
  if (!Array.isArray(v)) return [...fallback];
  const out = [];
  for (const t3 of v) {
    const c = cleanTopic(t3);
    if (c && !out.some((o) => o.toLowerCase() === c.toLowerCase())) out.push(c);
    if (out.length === 12) break;
  }
  return out.length ? out : [...fallback];
}

// src/core/metadata.ts
function estimateSize(formats = [], duration, maxRes) {
  const sizeOf = (f) => f.filesize ?? f.filesize_approx ?? (f.tbr ? f.tbr * 1e3 * duration / 8 : 0);
  const hasV = (f) => !!f.vcodec && f.vcodec !== "none";
  const hasA = (f) => !!f.acodec && f.acodec !== "none";
  const videos = formats.filter((f) => hasV(f) && (f.height ?? 0) <= maxRes && sizeOf(f) > 0);
  const audios = formats.filter((f) => hasA(f) && !hasV(f) && sizeOf(f) > 0);
  const bestV = videos.sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.tbr ?? 0) - (a.tbr ?? 0))[0];
  const bestA = audios.sort((a, b) => (b.tbr ?? 0) - (a.tbr ?? 0))[0];
  let total = 0;
  if (bestV) total += sizeOf(bestV);
  if (bestA && bestV && !hasA(bestV)) total += sizeOf(bestA);
  return Math.round(total);
}
function parseInfo(json, maxRes = 1080) {
  let raw;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new AppError("EXTRACTION_FAILED", "yt-dlp returned unreadable data.", "Try updating yt-dlp.");
  }
  if (raw._type === "playlist") throw new AppError("INVALID_URL", "Playlists aren't supported. Paste a link to a single video.");
  if (!raw.id || !VIDEO_ID_RE.test(raw.id)) throw new AppError("EXTRACTION_FAILED", "yt-dlp didn't return a video ID.", "Try updating yt-dlp.");
  if (raw.is_live || raw.live_status === "is_live" || raw.live_status === "is_upcoming" || raw.live_status === "post_live")
    throw new AppError("LIVE_IN_PROGRESS", "This is a live stream or premiere that hasn't finished yet.", "Try again after the stream ends and YouTube processes the replay.");
  const duration = Number(raw.duration) || 0;
  if (duration <= 0) throw new AppError("EXTRACTION_FAILED", "Couldn't determine the video length.", "Try updating yt-dlp.");
  const heatmap = (raw.heatmap ?? []).filter((h) => Number.isFinite(h.start_time) && Number.isFinite(h.end_time)).map((h) => ({ start: h.start_time, end: h.end_time, value: Math.min(1, Math.max(0, Number(h.value) || 0)) }));
  const chapters = (raw.chapters ?? []).map((c, i) => ({ start: c.start_time, end: c.end_time, title: c.title ?? `Chapter ${i + 1}` }));
  return {
    videoId: raw.id,
    title: raw.title || raw.id,
    duration,
    thumbnail: raw.thumbnail,
    uploader: raw.uploader ?? raw.channel,
    heatmap,
    chapters,
    liveStatus: raw.live_status,
    estimatedSize: estimateSize(raw.formats, duration, maxRes) || raw.filesize_approx || 0
  };
}
async function fetchInfo(ytdlp, url, maxRes, signal) {
  let r;
  try {
    r = await run(ytdlp, ["-J", "--no-playlist", "--no-warnings", "--", url], { signal });
  } catch (e) {
    if (e.code === "ENOENT") throw new AppError("MISSING_BINARY", "yt-dlp was not found.", "Reinstall the app or put yt-dlp on your PATH.");
    throw e;
  }
  if (r.code !== 0 || !r.stdout.trim()) throw classifyYtDlpError(r.stderr, "metadata");
  return parseInfo(r.stdout, maxRes);
}

// src/core/transcribe.ts
var import_promises3 = require("node:fs/promises");
var import_node_os3 = require("node:os");
var import_node_path5 = require("node:path");
var t2 = (n) => (Math.round(n * 1e3) / 1e3).toFixed(3);
function extractAudioArgs(clip, wavOut) {
  return [
    "-hide_banner",
    "-nostdin",
    "-n",
    "-loglevel",
    "error",
    "-ss",
    t2(clip.start),
    "-t",
    t2(clip.duration),
    "-i",
    clip.path,
    "-vn",
    "-ac",
    "1",
    "-ar",
    "16000",
    "-c:a",
    "pcm_s16le",
    wavOut
  ];
}
function whisperArgs(model, wav, outBase, threads2) {
  return [
    "-m",
    model,
    "-f",
    wav,
    "-l",
    "en",
    "-t",
    String(threads2),
    "-ojf",
    // --output-json-full: includes each token's start/end time
    "-of",
    outBase,
    // output path without the .json extension
    "-sns",
    // suppress non-speech tokens like "[Music]"
    "-np",
    // no extra console output...
    "-pp"
    // ...except progress lines, which we read for the progress bar
  ];
}
function parseWhisperProgress(chunk) {
  const m = [...chunk.matchAll(/progress\s*=\s*(\d+)%/g)];
  return m.length ? Math.min(100, Number(m[m.length - 1][1])) : null;
}
var threads = () => Math.max(1, Math.min(8, (0, import_node_os3.availableParallelism)() - 1));
async function transcribeOne(ctx, item, name, onPct = () => {
}) {
  const wav = (0, import_node_path5.join)(ctx.workDir, `${name}.wav`);
  const outBase = (0, import_node_path5.join)(ctx.workDir, name);
  const a = await run(ctx.ffmpeg, extractAudioArgs(item.clip, wav), { signal: ctx.signal });
  if (a.code !== 0) throw new AppError("PROCESSING_FAILED", "Couldn't extract audio for captions.", void 0, a.stderr.slice(-1e3));
  const env = process.platform === "linux" ? { LD_LIBRARY_PATH: [(0, import_node_path5.dirname)(ctx.whisper.cli), process.env.LD_LIBRARY_PATH].filter(Boolean).join(":") } : void 0;
  const w = await run(ctx.whisper.cli, whisperArgs(ctx.whisper.model, wav, outBase, threads()), {
    signal: ctx.signal,
    env,
    onStderr: (s) => {
      const p = parseWhisperProgress(s);
      if (p !== null) onPct(p);
    },
    onStdout: (s) => {
      const p = parseWhisperProgress(s);
      if (p !== null) onPct(p);
    }
  });
  if (w.code !== 0) {
    const last = w.stderr.trim().split(/\r?\n/).slice(-2).join(" ");
    throw new AppError("PROCESSING_FAILED", "Transcription failed.", last || "Try turning captions off.", w.stderr.slice(-2e3));
  }
  const json = await (0, import_promises3.readFile)(`${outBase}.json`, "utf8").catch(() => {
    throw new AppError("PROCESSING_FAILED", "Transcription produced no output.", "Try turning captions off.");
  });
  return parseWhisperJson(json, item.srcStart);
}
async function transcribeEach(ctx, items, onProgress = () => {
}) {
  const parts = [];
  const total = items.reduce((s, i) => s + i.clip.duration, 0) || 1;
  let doneSec = 0;
  for (const [i, item] of items.entries()) {
    if (ctx.signal.aborted) throw cancelledError();
    onProgress(i, items.length, doneSec / total * 100);
    parts.push(
      await transcribeOne(
        ctx,
        item,
        `speech_${String(i).padStart(2, "0")}`,
        (p) => onProgress(i, items.length, (doneSec + p / 100 * item.clip.duration) / total * 100)
      )
    );
    doneSec += item.clip.duration;
  }
  onProgress(items.length, items.length, 100);
  return parts;
}

// src/core/pipeline.ts
async function analyze(bins, rawUrl, job, opts, progress) {
  const parsed = parseYouTubeUrl(rawUrl);
  if (!parsed.ok) throw new AppError("INVALID_URL", parsed.error);
  progress({ stage: "fetching", message: "Fetching video info\u2026" });
  const info = await fetchInfo(bins.ytdlp, parsed.url, opts.maxResolution, job.signal);
  const base = {
    videoId: info.videoId,
    url: parsed.url,
    title: info.title,
    duration: info.duration,
    thumbnail: info.thumbnail,
    uploader: info.uploader,
    chapters: info.chapters,
    estimatedSize: info.estimatedSize
  };
  if (info.heatmap.length > 0 && !opts.ignoreHeatmap) return { ...base, source: "heatmap", buckets: info.heatmap, notices: [] };
  const noHeat = 'This video has no "Most replayed" data (common for new, short or low-view videos).';
  if (info.chapters.length >= 2 && !opts.ignoreChapters) {
    return { ...base, source: "chapters", buckets: [], notices: [`${noHeat} Using the video's chapters instead.`] };
  }
  if (!opts.skipAudio) {
    try {
      progress({ stage: "analyzing", message: "No replay data \u2014 analyzing audio for loud moments\u2026", percent: 0 });
      const ctx = { ytdlp: bins.ytdlp, ffmpeg: bins.ffmpeg, url: parsed.url, tmpDir: job.tmpDir, maxRes: opts.maxResolution, signal: job.signal };
      const audio = await downloadAudio(
        ctx,
        (p) => progress({ stage: "analyzing", message: "Downloading audio for analysis\u2026", percent: p * 0.8 })
      );
      progress({ stage: "analyzing", message: "Measuring loudness\u2026", percent: 85 });
      const rms = await computeRms(bins.ffmpeg, audio, job.signal);
      if (rms.length > 0) {
        return { ...base, source: "audio", buckets: audioBuckets(rms), notices: [`${noHeat} Using the loudest moments of the audio instead.`] };
      }
    } catch (e) {
      if (job.signal.aborted) throw cancelledError();
      const err = toAppError(e);
      if (err.code === "NO_NETWORK") throw err;
    }
  }
  return { ...base, source: "even", buckets: [], notices: [`${noHeat} Using evenly spaced samples instead.`] };
}
function normalizeSegments(segments, duration) {
  const clamped = segments.map((s) => ({ start: Math.max(0, Math.min(duration, s.start)), end: Math.max(0, Math.min(duration, s.end)), score: s.score ?? 0 })).filter((s) => s.end - s.start >= 0.5);
  return mergeSegments(clamped, 0);
}
async function probe(ffprobe, file, signal) {
  const r = await run(ffprobe, probeArgs(file), { signal });
  if (r.code !== 0) throw new AppError("PROCESSING_FAILED", "Couldn't read the downloaded video.", void 0, r.stderr.slice(-500));
  return parseProbe(r.stdout);
}
async function ffmpeg(bin, args, expectSec, signal, onPct, cwd) {
  const r = await run(bin, args, {
    signal,
    cwd,
    onStdout: (s) => {
      const sec = parseProgressSeconds(s);
      if (sec !== null && expectSec > 0) onPct(Math.min(100, sec / expectSec * 100));
    }
  });
  if (r.code !== 0) {
    const last = r.stderr.trim().split(/\r?\n/).slice(-3).join(" ");
    throw new AppError("PROCESSING_FAILED", "Video processing failed.", last || void 0, r.stderr.slice(-2e3));
  }
}
async function exportClip(bins, req, job, progress) {
  const { analysis: a, options: opt } = req;
  const parsed = parseYouTubeUrl(a.url);
  if (!parsed.ok || parsed.videoId !== a.videoId) throw new AppError("INVALID_URL", "Invalid video URL.");
  const requested = normalizeSegments(req.segments, a.duration);
  if (requested.length === 0) throw new AppError("PROCESSING_FAILED", "No segments selected.", "Add at least one segment on the graph.");
  const downloadMode = opt.downloadMode;
  const keepSource = downloadMode === "full" && opt.keepSource;
  const captions = normalizeCaptionOptions(req.captions);
  const snap = normalizeSnapOptions(req.snap);
  const needSpeech = captions.enabled || snap.enabled;
  const signal = job.signal;
  const check = () => {
    if (signal.aborted) throw cancelledError();
  };
  if (needSpeech && !bins.whisper) throw missingWhisperError();
  const windows = snap.enabled ? snapWindows(requested, a.duration, snap.maxShift) : requested.map((s) => ({ start: s.start, end: s.end }));
  progress({ stage: "fetching", message: "Checking output folder\u2026" });
  await (0, import_promises4.mkdir)(opt.outputDir, { recursive: true }).catch(() => void 0);
  await preflight(
    opt.outputDir,
    job.tmpDir,
    estimateSpace({ fullSize: a.estimatedSize, duration: a.duration, segments: windows.map((w) => ({ ...w, score: 0 })), downloadMode, exportMode: opt.exportMode, keepSource })
  );
  const ctx = { ytdlp: bins.ytdlp, ffmpeg: bins.ffmpeg, url: parsed.url, tmpDir: job.tmpDir, maxRes: req.maxResolution, signal };
  let windowInputs;
  let fullFile = null;
  if (downloadMode === "sections") {
    const files2 = await downloadSections(
      ctx,
      windows.map((w) => ({ ...w, score: 0 })),
      (done, total, pct) => progress({ stage: "downloading", message: `Downloading segments (${done}/${total})`, current: done, total, percent: pct })
    );
    windowInputs = files2.map((path, i) => ({ path, start: 0, duration: windows[i].end - windows[i].start }));
  } else {
    fullFile = await downloadFull(ctx, (p) => progress({ stage: "downloading", message: "Downloading full video", current: 0, total: 1, percent: p }));
    windowInputs = windows.map((w) => ({ path: fullFile, start: w.start, duration: w.end - w.start }));
  }
  check();
  progress({ stage: "processing", message: "Preparing\u2026", percent: 0 });
  const info = await probe(bins.ffprobe, windowInputs[0].path, signal);
  if (downloadMode === "sections") {
    for (const c of windowInputs) {
      const d = (await probe(bins.ffprobe, c.path, signal)).duration;
      if (d > 0) c.duration = Math.min(c.duration, d);
    }
  }
  const vertical = req.aspect === "vertical";
  const enc = { maxHeight: req.maxResolution, aspect: req.aspect ?? "original", reframe: req.reframe ?? "blur" };
  let transcripts = null;
  if (needSpeech && bins.whisper && info.hasAudio) {
    transcripts = await transcribeEach(
      { ffmpeg: bins.ffmpeg, whisper: bins.whisper, workDir: job.tmpDir, signal },
      windowInputs.map((clip, i) => ({ clip, srcStart: windows[i].start })),
      (done, total, pct) => progress({ stage: "transcribing", message: `Transcribing speech (${Math.min(done + 1, total)}/${total})`, current: done, total, percent: pct })
    );
    check();
  }
  const segments = snap.enabled && transcripts ? snapToSentences(requested, transcripts, { maxShift: snap.maxShift, target: req.target, minSeg: DEFAULT_SELECTOR.minSeg, duration: a.duration }) : requested;
  const snapped = segments.flatMap(
    (s, i) => Math.abs(s.start - requested[i].start) > 1e-3 || Math.abs(s.end - requested[i].end) > 1e-3 ? [{ index: i, before: { start: requested[i].start, end: requested[i].end }, after: { start: s.start, end: s.end } }] : []
  );
  const inputs = segments.map((s, i) => {
    const w = windowInputs[i];
    const offset = Math.max(0, s.start - windows[i].start);
    return { path: w.path, start: w.start + offset, duration: Math.max(0.1, Math.min(s.end - s.start, w.duration - offset)) };
  });
  const transcript = captions.enabled && transcripts ? mergeTranscripts(transcripts) : null;
  const frame = frameSize(info, enc);
  const writeCaptions = async (name, pieces, crossfade) => {
    if (!transcript) return void 0;
    const ass = buildCaptionFile(transcript, pieces, crossfade, frame, captions);
    if (!ass) return void 0;
    await (0, import_promises4.writeFile)((0, import_node_path6.join)(job.tmpDir, name), ass, "utf8");
    return name;
  };
  const pieceOf = (i) => ({ srcStart: segments[i].start, duration: inputs[i].duration });
  const folder = await createVideoFolder(opt.outputDir, a.title, a.videoId);
  const files = [];
  try {
    const wantCombined = opt.exportMode !== "individual";
    const wantClips = opt.exportMode !== "combined";
    const combinedSec = wantCombined ? combinedLength(inputs.map((c) => c.duration), req.crossfade) : 0;
    const clipsSec = wantClips ? inputs.reduce((s, c) => s + c.duration, 0) : 0;
    const totalSec = combinedSec + clipsSec;
    let doneSec = 0;
    const steps = (wantCombined ? 1 : 0) + (wantClips ? inputs.length : 0);
    let step = 0;
    const report = (label, sec) => (p) => progress({ stage: "processing", message: label, current: step, total: steps, percent: (doneSec + p / 100 * sec) / totalSec * 100 });
    if (wantCombined) {
      step++;
      const out = (0, import_node_path6.join)(folder, highlightFileName(a.title, req.target, vertical));
      const subtitles = await writeCaptions("captions_combined.ass", inputs.map((_, i) => pieceOf(i)), req.crossfade);
      await ffmpeg(bins.ffmpeg, buildCombinedArgs(inputs, out, info, req.crossfade, { ...enc, subtitles }), combinedSec, signal, report("Rendering highlight", combinedSec), job.tmpDir);
      files.push(out);
      doneSec += combinedSec;
    }
    if (wantClips) {
      for (let i = 0; i < inputs.length; i++) {
        step++;
        check();
        const out = (0, import_node_path6.join)(folder, clipFileName(i, segments[i], vertical));
        const subtitles = await writeCaptions(`captions_clip_${String(i + 1).padStart(2, "0")}.ass`, [pieceOf(i)], 0);
        await ffmpeg(bins.ffmpeg, buildClipArgs(inputs[i], out, info, { ...enc, subtitles }), inputs[i].duration, signal, report(`Rendering clip ${i + 1}/${inputs.length}`, inputs[i].duration), job.tmpDir);
        files.push(out);
        doneSec += inputs[i].duration;
      }
    }
    if (keepSource && fullFile) {
      check();
      const dest = (0, import_node_path6.join)(folder, fullVideoFileName(a.title).replace(/\.mp4$/, (0, import_node_path6.extname)(fullFile) || ".mp4"));
      await moveNoOverwrite(fullFile, dest);
      files.push(dest);
    }
  } catch (e) {
    await removeDir(folder);
    throw e;
  }
  progress({ stage: "done", message: "Done", percent: 100 });
  return { folder, files, snapped };
}

// src/core/settings.ts
var import_node_fs5 = require("node:fs");
var import_node_path7 = require("node:path");

// src/core/types.ts
var SOURCE_LABELS = {
  heatmap: "Most Replayed",
  chapters: "Chapters",
  audio: "Audio peaks",
  even: "Even sampling"
};

// src/core/settings.ts
function defaultSettings() {
  return {
    outputDir: defaultOutputDir(),
    targetLength: 60,
    maxResolution: 1080,
    crossfade: true,
    crossfadeDuration: 0.25,
    padding: 1.5,
    minSegment: 4,
    downloadMode: "sections",
    exportMode: "combined",
    keepSource: false,
    aspect: "vertical",
    reframe: "blur",
    captions: true,
    captionSize: "medium",
    captionPosition: "bottom",
    snapToSentences: true,
    snapMaxShift: 2,
    acceptedNotice: false,
    trendingTopics: [...DEFAULT_TOPICS],
    trendingPeriod: "week",
    lastTrendingTopic: DEFAULT_TOPICS[0]
  };
}
var num = (v, lo, hi, d) => typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
var oneOf = (v, opts, d) => opts.includes(v) ? v : d;
function normalizeSettings(input, base = defaultSettings()) {
  const s = input && typeof input === "object" ? input : {};
  return {
    outputDir: typeof s.outputDir === "string" && (0, import_node_path7.isAbsolute)(s.outputDir) ? s.outputDir : base.outputDir,
    targetLength: num(s.targetLength, 10, 600, base.targetLength),
    maxResolution: num(s.maxResolution, 144, 4320, base.maxResolution),
    crossfade: typeof s.crossfade === "boolean" ? s.crossfade : base.crossfade,
    crossfadeDuration: num(s.crossfadeDuration, 0.05, 2, base.crossfadeDuration),
    padding: num(s.padding, 0, 10, base.padding),
    minSegment: num(s.minSegment, 1, 30, base.minSegment),
    downloadMode: oneOf(s.downloadMode, ["sections", "full"], base.downloadMode),
    exportMode: oneOf(s.exportMode, ["combined", "individual", "both"], base.exportMode),
    keepSource: typeof s.keepSource === "boolean" ? s.keepSource : base.keepSource,
    aspect: oneOf(s.aspect, ["original", "vertical"], base.aspect),
    reframe: oneOf(s.reframe, ["blur", "crop"], base.reframe),
    captions: typeof s.captions === "boolean" ? s.captions : base.captions,
    captionSize: oneOf(s.captionSize, CAPTION_SIZES, base.captionSize),
    captionPosition: oneOf(s.captionPosition, CAPTION_POSITIONS, base.captionPosition),
    snapToSentences: typeof s.snapToSentences === "boolean" ? s.snapToSentences : base.snapToSentences,
    snapMaxShift: num(s.snapMaxShift, 0.5, 5, base.snapMaxShift),
    acceptedNotice: typeof s.acceptedNotice === "boolean" ? s.acceptedNotice : base.acceptedNotice,
    trendingTopics: normalizeTopics(s.trendingTopics, base.trendingTopics),
    trendingPeriod: oneOf(s.trendingPeriod, TRENDING_PERIODS, base.trendingPeriod),
    lastTrendingTopic: cleanTopic(s.lastTrendingTopic) ?? base.lastTrendingTopic
  };
}
var SettingsStore = class {
  constructor(file) {
    this.file = file;
    this.current = this.load();
  }
  file;
  current;
  load() {
    try {
      return normalizeSettings(JSON.parse((0, import_node_fs5.readFileSync)(this.file, "utf8")));
    } catch {
      return defaultSettings();
    }
  }
  get() {
    return { ...this.current };
  }
  update(patch) {
    this.current = normalizeSettings({ ...this.current, ...patch }, this.current);
    (0, import_node_fs5.mkdirSync)((0, import_node_path7.dirname)(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    (0, import_node_fs5.writeFileSync)(tmp, JSON.stringify(this.current, null, 2));
    (0, import_node_fs5.renameSync)(tmp, this.file);
    return this.get();
  }
};

// cli/clip.ts
var HELP = `Usage: node clip.js <youtube-url> [more urls\u2026] [options]
       node clip.js --batch urls.txt [options]

Several URLs (or --batch) run one after another; a failure doesn't stop the rest.

Options:
  -t, --target <30|60|90>     Target length in seconds (default from settings, 60)
  -o, --out <dir>             Output folder (default from settings)
  -d, --download <mode>       sections | full
  -e, --export <mode>         combined | individual | both
      --keep-source           Keep the full source video (full mode only)
      --no-crossfade          Hard cuts instead of 0.25s crossfades
      --max-res <height>      Max output height (default 1080)
      --vertical              9:16 output for TikTok / Shorts (default from settings)
      --landscape             Keep the original shape
      --reframe <blur|crop>   Vertical framing: blurred background or centre crop
                              (aliases: blur-fill, center-crop)
      --captions              Burn in auto captions (default from settings: on)
      --no-captions           No captions
      --caption-size <small|medium|large>
      --caption-pos <bottom|middle|top>
      --no-snap               Don't move cuts to sentence breaks
      --snap-shift <seconds>  Furthest a cut may move (default from settings: 2)
  -b, --batch <file>          Read URLs from a text file (one per line)
      --plan                  Only print the selected segments; don't download
      --ignore-heatmap        Skip replay data (test the fallback chain)
      --ignore-chapters       Skip chapters (test the audio / even fallbacks)
  -h, --help                  Show this help`;
function parseArgs(argv) {
  const o = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === void 0) throw new Error(`Missing value for ${a}`);
      return v;
    };
    switch (a) {
      case "-t":
      case "--target":
        o.target = val();
        break;
      case "-o":
      case "--out":
        o.out = val();
        break;
      case "-d":
      case "--download":
        o.download = val();
        break;
      case "-e":
      case "--export":
        o.export = val();
        break;
      case "--max-res":
        o.maxRes = val();
        break;
      case "--vertical":
        o.aspect = "vertical";
        break;
      case "--landscape":
        o.aspect = "original";
        break;
      case "--reframe":
        o.reframe = val();
        break;
      case "--captions":
        o.captions = true;
        break;
      case "--no-captions":
        o.captions = false;
        break;
      case "--caption-size":
        o.captionSize = val();
        break;
      case "--caption-pos":
        o.captionPos = val();
        break;
      case "--snap":
        o.snap = true;
        break;
      case "--no-snap":
        o.snap = false;
        break;
      case "--snap-shift":
        o.snapShift = val();
        break;
      case "-b":
      case "--batch":
        o.batch = val();
        break;
      case "--keep-source":
        o.keepSource = true;
        break;
      case "--no-crossfade":
        o.noCrossfade = true;
        break;
      case "--plan":
        o.plan = true;
        break;
      case "--ignore-heatmap":
        o.ignoreHeatmap = true;
        break;
      case "--ignore-chapters":
        o.ignoreChapters = true;
        break;
      case "-h":
      case "--help":
        o.help = true;
        break;
      default:
        if (a.startsWith("-")) throw new Error(`Unknown option ${a}`);
        pos.push(a);
    }
  }
  return { o, pos };
}
async function main() {
  const { o, pos } = parseArgs(process.argv.slice(2));
  const batchText = [...pos, o.batch ? (0, import_node_fs6.readFileSync)(String(o.batch), "utf8") : ""].join("\n");
  if (o.help || !batchText.trim()) {
    console.log(HELP);
    process.exit(o.help ? 0 : 2);
  }
  const { items, invalid, duplicates } = parseBatchInput(batchText);
  for (const bad of invalid) console.error(`Skipping "${bad.input}": ${bad.error}`);
  if (duplicates) console.error(`Skipping ${duplicates} duplicate URL(s).`);
  if (items.length === 0) throw new Error("No valid YouTube video URLs given.");
  const settings = new SettingsStore((0, import_node_path8.join)((0, import_node_os4.homedir)(), ".clipping-app", "settings.json")).get();
  const target = o.target ? Number(o.target) : settings.targetLength;
  const maxRes = o.maxRes ? Number(o.maxRes) : settings.maxResolution;
  const downloadMode = o.download ?? settings.downloadMode;
  const exportMode = o.export ?? settings.exportMode;
  const aspect = o.aspect ?? settings.aspect;
  const REFRAME_ALIASES = { "blur-fill": "blur", "center-crop": "crop", "centre-crop": "crop" };
  const reframe = typeof o.reframe === "string" ? REFRAME_ALIASES[o.reframe] ?? o.reframe : settings.reframe;
  if (!["sections", "full"].includes(downloadMode)) throw new Error("--download must be sections or full");
  if (!["combined", "individual", "both"].includes(exportMode)) throw new Error("--export must be combined, individual or both");
  if (!["blur", "crop"].includes(reframe)) throw new Error("--reframe must be blur (blur-fill) or crop (center-crop)");
  const captions = {
    enabled: typeof o.captions === "boolean" ? o.captions : settings.captions,
    size: o.captionSize ?? settings.captionSize,
    position: o.captionPos ?? settings.captionPosition
  };
  if (!CAPTION_SIZES.includes(captions.size)) throw new Error("--caption-size must be small, medium or large");
  if (!CAPTION_POSITIONS.includes(captions.position)) throw new Error("--caption-pos must be bottom, middle or top");
  const snap = { enabled: typeof o.snap === "boolean" ? o.snap : settings.snapToSentences, maxShift: o.snapShift ? Number(o.snapShift) : settings.snapMaxShift };
  if (!(snap.maxShift >= 0.5 && snap.maxShift <= 5)) throw new Error("--snap-shift must be between 0.5 and 5 seconds");
  if (!(target > 0)) throw new Error("--target must be a positive number");
  const here = typeof __dirname !== "undefined" ? __dirname : process.cwd();
  const bins = requireBinaries([(0, import_node_path8.join)(here, "bin"), (0, import_node_path8.join)(here, "..", "bin"), (0, import_node_path8.join)((0, import_node_path8.dirname)(process.execPath), "bin")]);
  const jobs = new JobManager();
  let stopping = false;
  process.on("SIGINT", () => {
    stopping = true;
    if (jobs.cancel()) console.error("\nCancelling\u2026");
    else process.exit(130);
  });
  let lastLine = "";
  const progress = (p) => {
    const line = `[${p.stage}] ${p.message}${p.percent !== void 0 ? ` ${p.percent.toFixed(0)}%` : ""}`;
    if (line !== lastLine && process.stderr.isTTY) process.stderr.write(`\r${line.padEnd(70)}`);
    else if (line !== lastLine && p.percent === void 0) console.error(line);
    lastLine = line;
  };
  const endLine = () => process.stderr.isTTY && process.stderr.write("\n");
  let failed = 0;
  for (const [n, item] of items.entries()) {
    if (stopping) break;
    if (items.length > 1) console.log(`
=== ${n + 1}/${items.length}: ${item.url}`);
    try {
      const analysis = await jobs.run(
        "analyze",
        (job) => analyze(bins, item.url, job, { maxResolution: maxRes, ignoreHeatmap: !!o.ignoreHeatmap, ignoreChapters: !!o.ignoreChapters }, progress)
      );
      endLine();
      const plan = computePlan(analysis, target, { pad: settings.padding, minSeg: settings.minSegment });
      console.log(`${analysis.title} (${formatTime(analysis.duration)})`);
      console.log(`Based on: ${SOURCE_LABELS[plan.source]}`);
      for (const note of analysis.notices) console.log(`Note: ${note}`);
      if (plan.wholeVideo) console.log(`Note: the video is shorter than ${target}s, so the whole video is used.`);
      plan.segments.forEach(
        (s, i) => console.log(`  ${String(i + 1).padStart(2)}. ${formatTime(s.start, 1)} \u2013 ${formatTime(s.end, 1)}  (${(s.end - s.start).toFixed(1)}s, score ${s.score.toFixed(2)})`)
      );
      console.log(`Total: ${plan.totalLength.toFixed(1)}s / ${target}s`);
      if (o.plan) continue;
      const result = await jobs.run(
        "export",
        (job) => exportClip(
          bins,
          {
            analysis,
            segments: plan.segments,
            target,
            maxResolution: maxRes,
            crossfade: o.noCrossfade || !settings.crossfade ? 0 : settings.crossfadeDuration,
            aspect,
            reframe,
            captions,
            snap,
            options: { outputDir: (0, import_node_path8.resolve)(String(o.out ?? settings.outputDir)), downloadMode, exportMode, keepSource: !!o.keepSource || settings.keepSource }
          },
          job,
          progress
        )
      );
      endLine();
      for (const c of result.snapped ?? []) {
        console.log(`Snapped segment ${c.index + 1}: ${formatTime(c.before.start, 1)}\u2013${formatTime(c.before.end, 1)} \u2192 ${formatTime(c.after.start, 1)}\u2013${formatTime(c.after.end, 1)}`);
      }
      console.log(`Saved to ${result.folder}`);
      for (const f of result.files) console.log(`  ${f}`);
    } catch (e) {
      endLine();
      const err = toAppError(e);
      if (err.code === "CANCELLED" || items.length === 1) throw err;
      failed++;
      console.error(`Failed: ${err.message}${err.hint ? ` (${err.hint})` : ""}`);
    }
  }
  if (items.length > 1) console.log(`
Batch finished: ${items.length - failed} succeeded, ${failed} failed.`);
  if (failed) process.exitCode = 1;
}
main().catch((e) => {
  const err = toAppError(e);
  console.error(`
Error: ${err.message}${err.hint ? `
${err.hint}` : ""}`);
  process.exit(err.code === "CANCELLED" ? 130 : 1);
});
