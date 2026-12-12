# SPEC: Clipping App ("Most Replayed" Highlight Clipper)

**Status:** Draft v0.7
**Last updated:** 2026-12-11

---

## 1. Overview

A desktop app. The user pastes a YouTube URL, and the app makes a **one-minute highlight video** from the parts viewers replay most. YouTube's "Most replayed" graph is the heatmap that shows above the progress bar. The app reads that data, picks the peak segments, cuts them out, joins them, and exports one MP4 of about 60 seconds.

### 1.1 Goals
- Go from a YouTube URL to a ~60s highlight MP4 in a single action.
- Use YouTube's own engagement data (the replay heatmap) to choose segments. No guessing.
- Run fully on the user's machine. No backend server.
- Let the user preview the chosen segments and adjust them before export.

### 1.2 Non-Goals (v1)
- Uploading or posting clips to YouTube or other platforms. (TikTok posting was added in v0.6, §4.12.)
- Accounts, cloud sync, or a hosted web version.
- Effects, and AI features beyond local auto captions (§4.8).
- Platforms other than YouTube.

### 1.3 Changes since v0.2
- **v0.7:** Trending tab: browse the most-viewed recent videos for a topic, load more, and click one to analyze it (§4.13, FR-48..FR-52).
- **v0.6:** Post to TikTok with the official Content Posting API (Direct Post) and Login Kit (§4.12, FR-41..FR-47). Replaces the "no posting features" rule in §8 and the posting non-goal in §1.2.
- **v0.5:** Vertical 9:16 export written out in full (§4.11, FR-37..FR-40). The blurred background in blur-fill mode is now darkened so the video and captions stand out. The CLI accepts `blur-fill` / `center-crop` as names for the framing modes.
- **v0.4:** Sentence-aware cuts: cut points snap to the nearest sentence break within ±2s (§4.10, FR-33..FR-36).
- **v0.3:** Auto captions with local speech-to-text (§4.8, FR-25..FR-30). Vertical 9:16 export and batch mode,
  which were already built, are now recorded in the spec (§4.9, FR-31..FR-32).

---

## 2. Users & Use Cases

| User | Use case |
|---|---|
| Casual viewer | "Give me the best minute of this 2-hour stream." |
| Content creator | Grab highlight material from long videos for review or reference. |
| Student / researcher | Find quickly which parts of a lecture or talk got the most engagement. |

---

## 3. User Flow

1. **Input:** The user pastes a YouTube URL and clicks **Analyze**.
2. **Fetch metadata:** The app gets the title, duration, thumbnail, and replay heatmap.
3. **Preview:** The app shows the heatmap as a graph, with the auto-selected segments highlighted, and the total length (e.g. "58.4s / 60s").
4. **Adjust (optional):** The user can:
   - drag segment edges to trim or extend
   - remove a segment, or add one by clicking another peak
   - change the target length (30 / 60 / 90s; default 60)
5. **Choose output:** The user picks a destination folder with a native folder picker (it remembers the last one used). They also choose:
   - **Download mode:** sections only (default) or full video (see §4.4)
   - **Export mode:** combined highlight, individual clips, or both (see §4.7)
6. **Export:** The user clicks **Create Clip**. The app downloads the video (or only the needed sections), cuts the segments, and writes the output files to the chosen folder.
7. **Done:** The app lists the files it created, with **Open** / **Show in folder** buttons.

---

## 4. Functional Requirements

### 4.1 URL Input
- **FR-1:** Accept these URL formats: `youtube.com/watch?v=`, `youtu.be/`, `youtube.com/shorts/`, `youtube.com/live/`.
- **FR-2:** Reject playlists and channel URLs with a clear error message.
- **FR-3:** Check the URL format before making any network call.

### 4.2 Heatmap Retrieval
- **FR-4:** Get "Most replayed" data with `yt-dlp` (its `heatmap` field). Each entry is `{start_time, end_time, value}`, where `value` is normalized to 0.0–1.0. There are usually about 100 evenly spaced buckets.
- **FR-5:** If the video has no heatmap (common for new, low-view, or short videos), use the fallback chain in §5.3 and tell the user which method was used.

### 4.3 Segment Selection
- **FR-6:** Pick segments with the algorithm in §5. The total must be ≤ the target length (default 60s) and ≥ 90% of it when the video is long enough.
- **FR-7:** If the video is shorter than the target length, export the whole video and show a notice.
- **FR-8:** Segments in the output stay in **chronological order**.

### 4.4 Download & Processing
- **FR-9:** Support two download modes:
  - **Sections only (default):** download only the selected time ranges (`yt-dlp --download-sections`). This is faster and uses less disk.
  - **Full video:** download the whole video once (`yt-dlp -f "bv*[height<=1080]+ba/b" --merge-output-format mp4`), then cut every segment from that local file. Use this when the user wants to keep the source, or when section downloads fail.
- **FR-9a:** In full-video mode, the user can keep the source video (it is saved to the output folder as `<sanitized-title>_full.mp4`) or have it deleted after export (default: delete).
- **FR-10:** Cut and join with `ffmpeg`. Re-encode at the cut points so cuts are frame-accurate and don't snap to keyframes.
- **FR-11:** Add a short crossfade (default 0.25s, configurable, can be off) between segments.
- **FR-12:** Output H.264 + AAC MP4. Resolution: the source's, capped at 1080p by default.
- **FR-13:** Default file name: `<sanitized-title>_highlights_<target>s.mp4`. The output goes to the folder chosen in the picker (FR-20). If none has been chosen yet, the default is the user's Videos/Downloads folder.

### 4.5 Progress & Errors
- **FR-14:** Show stage progress: Fetching info → Downloading (n/m segments, %) → Transcribing (n/m, %, only when captions or sentence snapping are on) → Processing → Done.
- **FR-15:** The user can cancel at any stage. Temp files are deleted on cancel.
- **FR-16:** Show readable messages for: invalid URL, private/age-restricted/region-locked video, live stream still in progress, no network, missing binaries, and yt-dlp extraction failure (with a hint to update yt-dlp).

### 4.6 Settings
- **FR-17:** Settings: output folder, default target length, max resolution, crossfade on/off, padding seconds (see §5), default download mode, default export mode, keep source video on/off, default shape (§4.9), captions on/off, caption size and caption position (§4.8), sentence snapping on/off and its max shift (§4.10).
- **FR-18:** Store settings in a local JSON config file.

### 4.7 Output Folder & Individual Clips
- **FR-19:** Support three export modes:
  - **Combined:** one ~60s highlight MP4 (the v0.1 behavior).
  - **Individual clips:** each selected segment saved as its own MP4, with no crossfades.
  - **Both:** the combined highlight plus the individual clips.
- **FR-20:** Before export, the user picks the destination with the OS's native folder picker (Tauri `dialog.open({ directory: true })` / Electron `dialog.showOpenDialog({ properties: ['openDirectory'] })`). The last folder used is remembered.
- **FR-21:** Inside the chosen folder, create a subfolder for each video so files from different videos don't mix:
  ```
  <chosen folder>/
  └── <sanitized-title>_<videoId>/
      ├── <sanitized-title>_highlights_60s.mp4     (combined / both)
      ├── clip_01_00-12-34_to_00-12-46.mp4         (individual / both)
      ├── clip_02_00-31-05_to_00-31-20.mp4
      ├── ...
      └── <sanitized-title>_full.mp4               (only if source is kept)
  ```
- **FR-22:** Individual clip names include the order and the source timestamps, so the user can find each moment in the original video.
- **FR-23:** If the subfolder already exists, add a numeric suffix (`_2`, `_3`, …) to the new folder name. Never overwrite existing files.
- **FR-24:** Before downloading, check that the chosen folder can be written to and has enough free space (estimate from the format size that yt-dlp reports). If either check fails, show an error.

### 4.8 Auto Captions
- **FR-25:** Transcribe speech **locally** with whisper.cpp (`whisper-cli`) and the English model `ggml-base.en.bin`. No cloud APIs; audio never leaves the machine. `scripts/fetch-binaries.mjs` downloads a pinned whisper.cpp release (currently `b5907`) and the model, and checks both against SHA-256 hashes. They live in `bin/whisper/` and `bin/models/` (gitignored) and are bundled into installers. `CLIP_WHISPER` / `CLIP_WHISPER_MODEL` override the lookup.
- **FR-26:** Only the exported pieces are transcribed, not the whole video. For each piece: ffmpeg extracts that time range as 16 kHz mono WAV, whisper writes full JSON (per-token timestamps), and the result is parsed into a `Transcript` (§6.3). Times in a `Transcript` are always **source-video seconds**: the piece's source start is added to whisper's file-relative times.
  - Tokens are joined into words: a token with a leading space starts a word; one without continues it (`capt`+`ions`).
  - whisper's markers (`[_BEG_]`, `[_TT_n]`) and non-speech labels (`[Music]`, `(laughs)`, `♪`) are dropped.
  - Zero-length words get a minimum duration (0.05s, or up to the next word).
- **FR-27:** Caption times are remapped from source time to output time. In a combined video, piece *k* starts at `outStart(k) = d0 + … + d(k−1) − k × xf`, where `xf` is the effective crossfade (as clamped by the renderer). A word at source time *t* in piece *k* appears at `outStart(k) + (t − piece.start)`.
  - A word cut by a segment edge is kept only if at least half of it is inside the piece.
  - Inside a crossfade, captions switch from one piece to the next at the overlap's midpoint.
  - Captions never run across a cut. Individual clips use the same mapping with one piece and no crossfade.
- **FR-28:** Captions are burned in with ffmpeg's `subtitles` filter from a generated `.ass` file whose `PlayResX/PlayResY` equal the output frame, so font size and margins are in output pixels for any shape.
  - In a combined render the filter runs **after** the join (xfade/concat), so its times are output times.
  - The `.ass` file is written to the job's temp folder and referenced by a bare, pattern-checked name (`[A-Za-z0-9_-]+.ass`), with ffmpeg run in that folder. No path is ever placed in a filter string (NFR-6).
  - Caption text is escaped so speech can't inject ASS commands (`{}` → `()`, `\` → `＼`).
- **FR-29:** Caption lines ("cues") break at sentence ends, at pauses over 0.8s, after 3s, and when the line would exceed the characters that fit the frame width; they also break after a comma once the line is half full. Short cues stay up at least 0.6s unless the next cue starts sooner.
  - Style is white bold Arial with a black outline. Size is small / medium / large = 5% / 6.5% / 8% of the frame's shorter side. Position is bottom / middle / top.
  - In vertical output, bottom captions sit 20% up and top captions 12% down, clear of the TikTok/Shorts UI. In landscape the margin is 6%.
- **FR-30:** Captions are **on by default**.
  - If they are on but whisper or the model is missing, the export fails **before downloading**, with a hint to run `npm run fetch-binaries` or turn captions off.
  - A video with no audio track, or a piece with no speech, is rendered without captions.

### 4.9 Shape & Batch
- **FR-31:** Output shape is `original` (source aspect, capped at max resolution) or `vertical` 9:16 (1080×1920, or smaller if max resolution is lower). Vertical framing is `blur` (whole frame over a blurred, cropped copy of itself) or `crop` (centre crop to fill). Vertical files end in `_vertical.mp4`. Default: vertical + blur. Details in §4.11.
- **FR-32:** Batch mode takes many URLs (one per line, duplicates and non-video links skipped) and exports each with the automatic segment picks, one after another. A failure doesn't stop the rest; failed items can be retried.

### 4.10 Sentence-Aware Cuts
- **FR-33:** When **Snap to sentences** is on (default: on, max shift 2s, settable 0.5–5s), each segment's start and end move to the nearest sentence break found in the transcript (FR-26), by at most the max shift. A cut with no break in range stays where it is. A cut at the video's very start or end never moves. It runs during export and needs whisper (FR-30 applies: missing whisper fails before download).
- **FR-34:** Each segment gets a **window**: its range widened by the max shift, plus 0.15s before and 0.3s after for context, capped at the midpoint to each neighbouring segment and at the video's start and end. The export downloads (sections mode) or reads (full mode) and transcribes exactly these windows. A snapped segment always stays inside its window, so snapped segments never overlap and never need video that wasn't downloaded. With snapping off, window = segment (v0.3 behaviour).
- **FR-35:** A sentence break is:
  - after a word ending in `.` `?` `!`, or at a pause of at least 0.5s between words;
  - at a window edge, only if there are at least 0.3s of silence there, since whisper can't hear past the edge and tends to add a "." there. The video's own start and end don't need the silence.
  A clip starts 0.15s before the break's first word and ends 0.3s after its last word, but never more than halfway into the silence.
- **FR-36:** `snapToSentences(segments, transcripts, {maxShift, target, minSeg, duration})` in `selector.ts` is a pure function.
  - The total stays ≤ max(target, original total). Auto-picked plans usually fill the target exactly, so if snapping overshoots:
    1. a cut that moved outward first switches to the nearest break in the shorter direction (within the max shift), if one exists. The cut stays clean and the highlight gets slightly shorter (still ≥ 90% of the target in practice, FR-6);
    2. only then are outward moves undone, the ones that added the most time first.
  - No segment becomes shorter than min(minSeg, its original length).
  - Order is preserved.
  - Moved segments are returned in `ExportResult.snapped` and listed on the Done screen and in the CLI as "before → after".


### 4.11 Vertical 9:16 Export
(Expands FR-31.)
- **FR-37: Frame size.** `original` keeps the source's aspect and is capped at the max resolution (height), never upscaled. `vertical` is always 9:16: width = min(max resolution, 1080), height = width × 16/9; both rounded to even numbers (H.264 needs them). Examples: 1080 → 1080×1920, 720 → 720×1280, 480 → 480×854. Vertical output *is* upscaled from small sources, because platforms expect 1080×1920.
- **FR-38: Framing modes.** In the settings, files and code they are called `blur` and `crop`; the CLI also accepts `blur-fill` and `center-crop`.
  - **center-crop** (`crop`): scale the source until it covers the whole frame, then cut off the sides (or top/bottom) evenly: `scale=W:H:force_original_aspect_ratio=increase,crop=W:H`. Nothing is blurred; the edges of a wide shot are lost.
  - **blur-fill** (`blur`): the whole source, scaled to fit (`force_original_aspect_ratio=decrease`), centred over a background made from the same video, zoomed to cover the frame, blurred and **darkened** (`eq=brightness=-0.15`, `BLUR_BACKGROUND_BRIGHTNESS` in `renderer.ts`). For speed the background is blurred at ¼ size and scaled back up. Only the background is darkened, never the video on top.
  - A source that is already 9:16 (e.g. a Short) fills the frame exactly in both modes.
- **FR-39: Captions in vertical.** The caption file is made for the actual output frame (FR-28), so the same layout rules work in every shape: bottom captions sit 20% of the height above the bottom edge, top captions 12% below the top, clear of the TikTok/Shorts buttons and description. In blur-fill the captions are drawn over the final picture, so they may sit on the darkened background; that is intended.
- **FR-40: Tests.** Snapshot tests cover every combination of shape (original / blur / crop) × captions on/off × combined/individual render. An E2E test renders each shape with captions from a test pattern and checks the frame size and that the caption pixels fall inside the expected band.


### 4.12 Post to TikTok
- **FR-41: Official API only.** Posting uses TikTok's **Content Posting API (Direct Post)** and **Login Kit for Desktop**. No browser automation, no scraping, no unofficial endpoints. The user needs their own TikTok developer app (developers.tiktok.com) with Login Kit + Content Posting API (Direct Post enabled), scope `video.publish`, and redirect URI `http://127.0.0.1:*/callback/`.
- **FR-42: Credentials.** `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET` are read from a `.env` file (gitignored; `.env.example` shows the names). Looked up in the app's data folder first, then (running from source only) the project folder. They are read fresh for each action, kept in memory only, and never copied into `process.env`, so child processes (yt-dlp, ffmpeg) never see them. Installers never contain `.env` (only `out/**` and `package.json` are packaged). `TIKTOK_AUDITED=1` is set only after TikTok approves the app.
- **FR-43: Privacy.** Until the app is audited, TikTok only accepts **SELF_ONLY** ("Only me") posts, from accounts set to private, and at most 5 accounts per 24 h. The privacy menu therefore offers only "Only me"; following TikTok's guidelines it has **no preselected value**, so the user picks it. A note in the panel explains this and how to make the video public later in the TikTok app. TikTok's "account must be private" error is shown with step-by-step instructions.
- **FR-44: Login and tokens.**
  - Login: the app starts a temporary HTTP server on `127.0.0.1` (random port), opens TikTok's authorize page in the user's **own browser** (`shell.openExternal`), and waits up to 5 minutes for the redirect. A random `state` must match; PKCE uses a 64-character verifier and a **hex** SHA-256 challenge (TikTok's desktop variant). The code is exchanged at `/v2/oauth/token/` with the verifier. The server closes afterwards.
  - Tokens are stored only encrypted with Electron `safeStorage` (`tiktok-login.enc` in the app's data folder, written via temp file + rename). If encryption is unavailable, saving fails; there is no plain-text fallback. An undecryptable file counts as logged out.
  - The access token (about 2 h) is refreshed 5 minutes before it expires; only one refresh runs at a time. TikTok rotates the refresh token on every refresh, so the new pair is saved immediately. If the refresh token is expired or rejected, the user must connect again.
  - **Disconnect** deletes the local file first, then asks TikTok to revoke the token.
- **FR-45: The panel.** "Post to TikTok…" on the Done screen opens a panel; nothing contacts TikTok until then. Following TikTok's Content Sharing Guidelines it shows:
  - the creator's nickname (from `creator_info`, fetched when the panel opens and again right before posting), and a preview of the video (served via a `clip-media://` scheme that only serves files exported in this session);
  - caption (max 2200 characters), the privacy menu (FR-43), and Comments / Duet / Stitch switches that start **off**, greyed out if the creator disabled them;
  - a commercial-content switch (off) with "Your brand" / "Branded content" (at least one required; branded content can't be private) and the label TikTok will add;
  - the consent line ("By posting, you agree to TikTok's Music Usage Confirmation", or the Branded Content version) and a note that processing can take a few minutes.
  The Post button stays disabled while anything is wrong; the problems are listed in plain language.
- **FR-46: Posting.** Before uploading, the video is checked against TikTok's limits: duration ≤ the creator's `max_video_post_duration_sec`, each side 360–4096 px, 23–60 fps, ≤ 4 GB. Then `/v2/post/publish/video/init/` (FILE_UPLOAD), and the file is uploaded with `PUT` in 10 MB chunks (`count = floor(size / 10 MB)`; the last chunk takes the leftover; files ≤ 10 MB go whole), in order, with `Content-Range`; 5xx responses are retried twice. The upload can be cancelled. Then `/v2/post/publish/status/fetch/` is polled every 15 s (TikTok allows 6 requests a minute per token) for up to 10 minutes. The panel shows Checking → Uploading n% → Processing → Posted, or TikTok's error in plain language.
- **FR-47: Scope.** Only files exported in the current session can be previewed or posted; the main process checks every path. One post at a time. Posting is not available from the CLI (safeStorage only exists inside Electron) or in batch mode.


### 4.13 Trending Tab
- **FR-48: What "trending" means.** YouTube removed its Trending page in 2025. The tab shows the **most-viewed videos uploaded today / this week / this month** for a topic, from YouTube's search page with the filter "videos only, sorted by view count". The filter value (`sp=`) is built from its parts in `searchFilter()` (sort = 3, upload date = 2/3/4, type = 1); "this week" = `CAMSBAgDEAE`.
- **FR-49: Fetching.** `yt-dlp -J --flat-playlist --no-warnings --playlist-items <a>-<b> -- <search URL>` reads one page of 12 results without downloading anything (about 4–5 s). The topic is placed only inside the URL (URL-encoded, after `--`), cleaned (spaces collapsed, max 40 characters), and the period and page number are validated in the main process (NFR-6). A new request cancels the one in flight. Searches are separate from the job queue.
- **FR-50: What's shown.** Each video: thumbnail (always `https://i.ytimg.com/vi/<id>/mqdefault.jpg`, built from the validated ID), title, channel, length, view count, and a "Past live" label for finished streams. Left out: entries without a valid 11-character video ID (shelf links, channels, playlists), `/shorts/` links, streams that are live, upcoming or still processing, and videos under 60 s. Topic buttons come from settings (`trendingTopics`, default Podcast, Gaming, Sports, News, Music, Comedy, Tech; up to 12, no duplicates; editable in Settings). A search box searches any topic. The last topic and period are remembered.
- **FR-51: More and picking.** **More** loads the next 12 (items 13–24, …) and adds only videos not already shown, since YouTube's pages overlap. When yt-dlp returns fewer than 12 entries there is nothing more. Clicking a video switches to the Single tab, fills in its URL and starts Analyze (FR-3 validation applies). The Trending list stays loaded when switching tabs.
- **FR-52: Limits.** Results depend on YouTube's search page and the user's region; when YouTube changes it, updating yt-dlp (NFR-4) fixes it. Trending videos may lack "Most replayed" data; the normal fallback chain (§5.3) applies. Clips of other people's videos are for personal use (§8).

---

## 5. Segment Selection Algorithm

### 5.1 Inputs
- `heatmap`: list of `{start, end, value}` buckets
- `duration`: video length (s)
- `target`: desired total length (default 60s)
- `min_seg`: shortest segment allowed (default 4s)
- `pad`: seconds added before each peak for context (default 1.5s)

### 5.2 Steps
1. **Smooth:** Run a 3-bucket moving average over `value` so one-bucket spikes count less.
2. **Skip the intro:** Lower the weight of buckets in the first 3% of the video. Viewers often replay the start just because it auto-plays, not because it's a highlight.
3. **Rank:** Sort buckets by smoothed value, highest first.
4. **Greedy pick:** Go through the buckets in ranked order. Add a bucket's range if the total stays ≤ `target`. Stop once the total is ≥ 90% of `target`.
5. **Merge:** Join picked ranges that touch or are within 2s of each other.
6. **Pad & clamp:** Extend each range by `pad` at the start. Clamp to `[0, duration]`. Merge again if ranges now overlap.
7. **Trim to fit:** If padding pushed the total over `target`, trim the lowest-value segment first.
8. **Enforce `min_seg`:** Drop or extend any segment shorter than `min_seg`.
9. **Sort** the final segments by start time.

### 5.3 Fallback Chain (no heatmap)
1. **Chapters:** If the video has chapters, take the middle part of the most evenly spread chapters.
2. **Audio energy:** Download the audio only. Compute RMS loudness per second. Treat loud peaks the way heatmap peaks are treated.
3. **Even sampling:** As a last resort, take 6 × 10s slices spread evenly across the video.

The UI always shows which method was used ("Based on: Most Replayed" / "Chapters" / "Audio peaks" / "Even sampling").

---

## 6. Architecture

```
┌──────────────────────────────────────────────┐
│               Desktop UI (renderer)          │
│  URL input · heatmap graph · segment editor  │
└──────────────────┬───────────────────────────┘
                   │ IPC
┌──────────────────▼───────────────────────────┐
│               Core (main process)            │
│  ┌───────────┐ ┌────────────┐ ┌───────────┐  │
│  │ Metadata  │ │ Selector   │ │ Renderer  │  │
│  │ (yt-dlp)  │ │ (§5 algo)  │ │ (ffmpeg)  │  │
│  └───────────┘ └────────────┘ └───────────┘  │
│        Job queue · temp dir · settings       │
└──────────────────┬───────────────────────────┘
                   │ child processes
        ┌──────────▼─────────┐  ┌─────────────┐
        │   yt-dlp binary    │  │ ffmpeg bin  │
        └────────────────────┘  └─────────────┘
```

### 6.1 Proposed Stack
| Layer | Choice | Why |
|---|---|---|
| Shell | **Tauri** (Rust) or **Electron** (Node) | Tauri is smaller and lighter; Electron is easier if you stay all-JS. |
| UI | React + TypeScript | Familiar, with good charting libraries. |
| Heatmap graph | Recharts or a custom canvas | Simple area chart with draggable range overlays. |
| Download | `yt-dlp` (bundled as a sidecar binary) | The only reliable way to get the heatmap and sections. |
| Video processing | `ffmpeg` (bundled sidecar) | Cutting, joining, crossfades, encoding. |
| Selector | TypeScript module (pure function) | Easy to unit test without the app running. |

### 6.2 Key Modules
- **`metadata.ts`**: runs `yt-dlp -J <url>` and parses `duration`, `title`, `heatmap`, `chapters`, `thumbnail`.
- **`selector.ts`**: `selectSegments(heatmap, duration, opts) → Segment[]`. Pure, with no I/O.
- **`downloader.ts`**: in sections mode, runs `yt-dlp --download-sections "*start-end"` for each segment; in full mode, downloads the whole video once. Reports progress and supports cancel.
- **`renderer.ts`**: builds the ffmpeg commands: one per segment for individual clips (`-ss <start> -to <end>`), and trim + `xfade`/`acrossfade` + concat for the combined highlight.
- **`output.ts`**: shows the folder picker, creates the per-video subfolder, resolves name conflicts, and checks permissions and free space.
- **`jobs.ts`**: one active job at a time in v1. Tracks state, temp dir, and cancellation.
- **`transcribe.ts`**: runs ffmpeg (audio → 16 kHz WAV) and whisper-cli for each piece, with progress and cancel (FR-25, FR-26).
- **`selector.ts`** also holds `snapWindows`, `cutPoints` and `snapToSentences` (§4.10), all pure.
- **`discover.ts`**: pure. Trending search URL/filter, yt-dlp arguments, parsing and filtering flat results, merging pages (FR-48..FR-51). `fetchTrending` (in `metadata.ts`) runs yt-dlp.
- **`tiktok.ts`**: pure. Login link, chunk plan, post body, form checks, consent text, error messages (FR-41..FR-46).
- **`tiktokApi.ts`**: TikTok network calls, the loopback login (FR-44) and `postVideo` (FR-46). `fetch` and the browser opener are injectable for tests.
- **`tiktokTokens.ts`**: encrypted token file and access-token refresh (FR-44). The encryptor (safeStorage) is injected.
- **`src/main/tiktok.ts`**: Electron wiring: `.env`, safeStorage, `shell.openExternal`, IPC, the `clip-media://` preview scheme.
- **`captions.ts`**: pure. Parses whisper JSON, remaps source → output time, builds cues and the `.ass` file (FR-26..FR-29).

### 6.3 Data Types
```ts
type HeatBucket = { start: number; end: number; value: number }; // value 0..1
type Segment    = { start: number; end: number; score: number };
type Source     = 'heatmap' | 'chapters' | 'audio' | 'even';

interface ClipPlan {
  videoId: string;
  title: string;
  duration: number;
  target: number;
  source: Source;
  segments: Segment[];
  totalLength: number;
}

type DownloadMode = 'sections' | 'full';
type ExportMode   = 'combined' | 'individual' | 'both';
type Aspect       = 'original' | 'vertical';
type Reframe      = 'blur' | 'crop';

// Captions (§4.8). Word/segment times are source-video seconds.
type Word = { start: number; end: number; text: string };
type TranscriptSegment = { start: number; end: number; text: string; words: Word[] };
type Transcript = { segments: TranscriptSegment[] };
interface CaptionOptions { enabled: boolean; size: 'small' | 'medium' | 'large'; position: 'bottom' | 'middle' | 'top' }

// Sentence-aware cuts (§4.10).
interface SnapOptions { enabled: boolean; maxShift: number }
interface SnapChange { index: number; before: { start: number; end: number }; after: { start: number; end: number } }

interface ExportOptions {
  outputDir: string;      // chosen via folder picker
  downloadMode: DownloadMode;
  exportMode: ExportMode;
  keepSource: boolean;    // only applies to 'full'
}
```

---

## 7. Non-Functional Requirements

- **NFR-1 Performance:** For a 1-hour 1080p video on a ~50 Mbps connection, URL → finished MP4 takes under 60s. Analyzing alone takes under 5s.
- **NFR-2 Platforms:** Windows 10+, macOS 12+. Linux is best-effort.
- **NFR-3 Disk:** Temp files go in an app temp folder and are deleted after each job, including on failure or cancel.
- **NFR-4 Updates:** YouTube changes often and breaks yt-dlp. The app should let the user update the yt-dlp binary in-app (`yt-dlp -U` or replacing the sidecar).
- **NFR-5 Privacy:** No telemetry, no accounts of our own. The only network traffic goes to YouTube (through yt-dlp), update checks, and — only when the user uses "Post to TikTok" — TikTok's API. Speech-to-text runs locally (FR-25). TikTok tokens are stored encrypted (FR-44).
- **NFR-6 Security:** Never build shell commands by joining strings. Pass args as arrays to `spawn`. Validate the URL and video ID with a regex before passing them to yt-dlp. Sanitize output file names.

---

## 8. Legal / Policy Considerations

- Downloading YouTube content with third-party tools may break **YouTube's Terms of Service**. The highlight clips can also contain copyrighted material.
- Mitigations for v1:
  - Present the app as a **personal-use tool** (study, reference, fair-use commentary).
  - Show a one-time notice on first launch that the user is responsible for following YouTube's ToS and copyright law.
  - Posting is limited to TikTok's official API (§4.12), to the user's own account, after the user logs in on TikTok's own site and presses Post. Nothing is posted automatically.
  - The panel and README remind the user to post only clips they have the rights to (e.g. of their own videos). TikTok's Terms of Service and Community Guidelines apply to every post.
- If this ever becomes a public or commercial product, get a real legal review first.

---

## 9. Testing Plan

| Area | Approach |
|---|---|
| `selector.ts` | Unit tests with synthetic heatmaps: a single peak, flat line, many tiny spikes, peak at the very start or end, video < target, adjacent peaks that should merge. |
| URL parsing | A table of valid and invalid URLs. |
| ffmpeg command builder | Snapshot tests of the generated arg arrays for every shape (original / vertical blur-fill / vertical center-crop) × captions on/off × combined/individual. Frame sizes for 4K, Shorts, square, ultra-wide and low max resolutions; even dimensions. Only safe subtitle file names are accepted. |
| Sentence snapping (pure) | Synthetic transcripts: snapping outward to breaks; nothing in range; staying within the target (undo the largest additions first); video start/end never move; the minimum length; neighbours never overlap; edge-of-window rules. Plus 300 random cases checking every invariant. |
| Sentence snapping (e2e) | Real whisper on the spoken fixture: mid-sentence cuts move, by at most 2s, to points that don't cut through any word. YouTube export with captions + snapping: length matches the snapped plan. |
| Captions (pure) | Parsing a real whisper JSON fixture. Source → output remapping with hard cuts, crossfades and words cut at edges. Cue breaking, `.ass` formatting and escaping, layout for vertical and landscape. |
| Captions (e2e, no network) | A spoken fixture is cut into two pieces with a crossfade, transcribed with the real whisper, and rendered vertical. Check: words carry source times, output length matches, and caption text is drawn at the cue's time. |
| Vertical export (e2e, no network) | A test pattern with speech is rendered in each shape with captions (landscape original, blur-fill, center-crop, 720p crop, a 9:16 source in original and vertical). Check frame size, and that the caption pixels are inside the expected band (none under the platform UI). |
| TikTok (pure) | Login link parameters, hex PKCE challenge, token parsing, chunk plans (tiny, <10 MB, leftover, 4 GB ≤ 1000 chunks), form checks (no default privacy, unaudited = only SELF_ONLY, caption length, commercial rules, video limits), consent text, error messages. |
| TikTok (flow, no network) | A fake TikTok server on 127.0.0.1 (`tests/fakeTikTok.ts`) checks PKCE, state, single-use codes, refresh rotation, Bearer tokens, init body, chunk order and `Content-Range`. Tests: login through the local callback; forged state ignored; denied login; timeout; 25 MB post in two chunks with progress; unaudited public post → "set to private" message; FAILED status; wrong secret; cancel mid-upload. Token store: never plain text, no fallback without encryption, single refresh for concurrent calls, rotation saved. Running the app from source with `TIKTOK_DEV_API_BASE` points it at the fake server for manual testing (ignored in installed builds). |
| Trending (pure) | The filter value matches YouTube's ("CAMSBAgDEAE") and only the upload-date byte changes per period; topic encoded inside the URL after `--`; page ranges; a real saved flat result (shelf link dropped, fields read, past live marked); filtering of Shorts, live/upcoming, channels, playlists; merging overlapping pages; view counts; settings validation. |
| Trending (e2e) | Live search: page 1 and More return new, long-enough videos; today/month filters work; a picked video analyzes. |
| End-to-end | A small fixed list of public, long-lived test videos. Check output length is within ±1s of the planned total and the file plays. |
| Output folder | Each export mode writes the expected files; an existing subfolder gets a suffix and nothing is overwritten; a read-only folder and a full disk show errors before download starts. |
| Download modes | Sections and full mode produce clips with the same timing (±1 frame). |
| Failure cases | Private video, deleted video, no network, missing ffmpeg, cancel mid-download. |

---

## 10. Milestones

| # | Milestone | Done when |
|---|---|---|
| M1 | CLI prototype | `node clip.js <url>` produces a 60s MP4 from heatmap data. |
| M2 | Selector hardened | All selector unit tests pass, including the fallbacks. |
| M3 | Desktop shell | Tauri/Electron app with URL input → export, plus progress and cancel, folder picker, and the export modes. |
| M4 | Preview & editor | Heatmap graph with draggable segments; edits change the export. |
| M5 | Polish | Settings, error messages, yt-dlp updater, first-run notice, installers. |

---

## 11. Open Questions

1. **Tauri vs. Electron?** Pick based on whether you want to write Rust for the core.
2. **Crossfade or hard cuts by default?** Crossfades look smoother; hard cuts render faster.
3. **Fallback behavior:** When there's no heatmap, auto-fallback silently, or ask the user first?
4. ~~**Vertical (9:16) export** for Shorts/TikTok: v2, or worth adding to v1?~~ Added (FR-31).
5. **Batch mode:** Queue several URLs at once? (Out of scope for v1 as written.)
