# Clipping App

Paste a YouTube URL and get a **~60-second highlight video** made from the parts viewers replay most
(YouTube's "Most replayed" graph). The output is **vertical 9:16 by default**, ready for TikTok and YouTube Shorts,
with **auto captions** transcribed on your own computer.
**Batch mode** handles a whole list of URLs in one go. Runs entirely on your machine. See [SPEC.md](SPEC.md) for
the original spec. Vertical export and batch mode were added on top of it.

> Personal-use tool. Downloading YouTube content with third-party tools may break YouTube's Terms of
> Service, and clips can contain copyrighted material. You are responsible for how you use it.

## Quick start

Requirements: Node.js 20+ (tested on 26).

```bash
npm install
npm run fetch-binaries   # downloads yt-dlp, ffmpeg, ffprobe, whisper.cpp + speech model (~150 MB) into ./bin
npm run dev              # desktop app with hot reload
```

### Install the desktop app (Windows)

```bash
npm run dist:win         # → dist/Clipping App Setup 0.1.0.exe
```

`npm run dist:mac` builds a `.dmg`. Run it on a Mac after `npm run fetch-binaries` there, because `bin/` must
hold binaries for the target OS. The macOS and Linux paths are untested.

### CLI (milestone M1)

```bash
npm run build
node clip.js "https://youtu.be/dQw4w9WgXcQ"                 # 60s highlight, sections mode
node clip.js <url> -t 30 -e both -o ~/Clips                  # 30s, combined + individual clips
node clip.js <url> -d full --keep-source --no-crossfade
node clip.js <url> --plan                                    # print the chosen segments only
node clip.js <url> --plan --ignore-heatmap                   # try the fallback chain
node clip.js <url> --landscape                               # keep the original shape
node clip.js <url> --reframe crop                            # vertical, cropped to fill (also: center-crop)
node clip.js <url1> <url2> <url3>                            # batch: several URLs
node clip.js --batch urls.txt                                # batch: one URL per line in a file
node clip.js <url> --no-captions                             # skip auto captions
node clip.js <url> --caption-size large --caption-pos middle
node clip.js <url> --no-snap                                 # keep the exact cut points
node clip.js <url> --snap-shift 3                            # let cuts move up to 3s to find a sentence break
```

## Using the app

Pick **Single** or **Batch** at the top.

### Single

1. Paste a URL and click **Analyze**. The app shows the replay heatmap with the auto-picked segments and the
   total length (for example "58.4s / 60s"), plus the method it used: *Most Replayed*, *Chapters*,
   *Audio peaks* or *Even sampling*.
2. Adjust the segments if you want:
   - Drag a segment's edges to trim or extend it.
   - Drag its middle to move it.
   - Click an empty spot on the graph to add a segment around the nearest peak.
   - Select a segment and press **Delete** (or click ×) to remove it.
   - Switch the target between 30, 60 and 90s.
   - **▶ Preview** opens that moment on YouTube in your browser.
3. Pick the output folder, the download mode (*Sections only* or *Full video*) and the export mode
   (*Combined*, *Individual clips* or *Both*). Then click **Create Clip**. You can cancel at any stage.
4. When it finishes, the app lists the files it made, with **Open** and **Show in folder** buttons.

### Trending

The **Trending** tab shows the most-viewed videos uploaded **today, this week or this month** for a topic
(YouTube removed its own Trending page in 2025, so this is the closest match). Pick a topic button (Podcast,
Gaming, Sports, News, Music, Comedy, Tech; change them in Settings) or search any topic. Each load takes a few
seconds; **More** adds the next 12. Click a video to open it in the Single tab and analyze it. Shorts and live
streams are left out. These are other people's videos: clips are for personal use, and don't post them
without the creator's permission.

### Batch

Paste a list of URLs (one per line). The app shows how many are ready and skips duplicates and anything that
isn't a video link. Pick the target and output options, then click **Start batch**. Each video gets the
automatic segment picks and is exported one after another. If one fails (deleted, private and so on), the rest
keep going. **Retry failed** re-runs only the ones that didn't finish, and **Cancel batch** stops the current
video and the rest of the queue. To fine-tune one video by hand, use Single mode.

### Shape (TikTok / Shorts)

- **9:16 Vertical** (default) renders 1080×1920.
  - *Fit + blurred background* (blur-fill) shows the whole frame over a blurred, slightly darkened copy of itself.
  - *Crop to fill* (center-crop) fills the screen by cropping the sides.
  - A lower max resolution makes the vertical frame smaller too (720 → 720×1280). A source that is already
    vertical (e.g. a Short) fills the frame as-is.
- **Original** keeps the source's shape, capped at 1080p.

Vertical files end in `_vertical.mp4`.

### Snap to sentences

The "Most replayed" graph knows *when* people rewatched, not *what was said*, so a picked moment can start or end
mid-sentence. With **Snap to sentences** on (the default), the app uses the same on-device transcript as the
captions to nudge each cut to the nearest sentence break. It moves a cut by at most 2 seconds (change this in
Settings), never pushes the highlight over its target length, and leaves a cut alone if there's no break that close.
The Done screen lists any cuts it moved. Your segments on the graph show the times from *before* snapping, because
the speech is only transcribed during export.

### Captions

Captions are **on by default**. During export the app transcribes the speech in each selected segment with
[whisper.cpp](https://github.com/ggml-org/whisper.cpp) (the English `base.en` model) **on your computer**. No audio
is uploaded anywhere. It then burns the captions into the video. Untick **Captions** under Output to skip it, or
change the default, text size (small / medium / large) and position (bottom / middle / top) in Settings. In
vertical video, the captions stay clear of the areas that TikTok and Shorts cover with their own buttons.

Transcribing adds a few seconds per segment. Timings are approximate, usually within about 0.2s.

Output layout:

```
<chosen folder>/<title>_<videoId>/            (_2, _3… if it already exists; nothing is overwritten)
├── <title>_highlights_60s_vertical.mp4      (no _vertical suffix with "Original" shape)
├── clip_01_00-12-34_to_00-12-46_vertical.mp4
└── <title>_full.mp4                           (full mode + "keep source" only)
```

Settings (⚙) control the defaults (including shape), max resolution, crossfade, padding and minimum segment length. They also
let you update yt-dlp from inside the app, which helps when YouTube changes break downloads. Settings are
stored in `%APPDATA%\Clipping App\settings.json` (CLI: `~/.clipping-app/settings.json`).

### Post to TikTok

After an export, **Post to TikTok…** on the Done screen uploads the video to *your* TikTok account through
TikTok's official Content Posting API. You log in on TikTok's own website in your normal browser, so the app
never sees your password. Your login is stored encrypted by Windows (Electron `safeStorage`), and
**Disconnect** (in the panel or in Settings) deletes it.

**One-time setup: your own TikTok developer app.** (You don't need TikTok Studio for this.)

1. Go to [developers.tiktok.com](https://developers.tiktok.com), log in with your TikTok account, and create an app.
2. Add the products **Login Kit** and **Content Posting API**, and turn on **Direct Post**.
3. Make sure the scope `video.publish` is enabled (`user.info.basic` comes with Login Kit).
4. Under Login Kit, choose the **Desktop** platform and add the redirect URI `http://127.0.0.1:*/callback/`.
5. Copy `.env.example` to `.env` in the project folder (or to `%APPDATA%\Clipping App\.env` for an installed
   app) and fill in the app's **Client key** and **Client secret**. `.env` is gitignored: never commit it.

TikTok may also ask for app details (an icon, a description, and sometimes privacy-policy/terms links) before
posting works.

**Until TikTok reviews ("audits") your app, every post is private ("Only me"),** your TikTok account must be
set to **private** while you post (Profile → ☰ → Settings and privacy → Privacy → Private account), and at most
5 accounts can post per day. After posting you can make your account and the video public in the TikTok app.
If TikTok approves your app later, add `TIKTOK_AUDITED=1` to `.env` to unlock the other privacy options.

Only post clips you have the rights to, for example of your own videos.

**Trying it without a TikTok account (developers):** `node tests/fakeTikTok.ts` starts a pretend TikTok server
and prints its address. Start the app from source with `TIKTOK_DEV_API_BASE=<that address>` and the whole
panel works against the fake (installed builds ignore this).

## Development

| Command | What it does |
|---|---|
| `npm test` | Unit tests: selector, fallbacks, URL table, ffmpeg arg snapshots, output folder, jobs, errors, captions, TikTok posting (against a fake TikTok server) |
| `npm run test:e2e` | Real downloads of a public video: both download modes, length ±1s, captions, cancel, deleted video. Plus a no-network captions test with the real whisper. |
| `npm run typecheck` | TypeScript check |
| `npm run build` | Builds the Electron bundles into `out/` and the CLI into `clip.js` |

Layout:

- `src/core/`: UI-agnostic core shared by the app and the CLI.
  - Pure modules: `selector.ts` (§5 algorithm), `fallback.ts`, `urls.ts`, `names.ts`, `renderer.ts` (ffmpeg args), and
    `captions.ts` (whisper JSON → timed caption lines → `.ass` file). `selector.ts` also does sentence snapping.
  - Modules that do I/O: `metadata.ts`, `downloader.ts`, `audio.ts`, `transcribe.ts` (runs whisper.cpp), `output.ts`, `jobs.ts`, `settings.ts`, and `pipeline.ts`, which runs the whole flow.
- `src/main/`: Electron main process (IPC, native folder picker). `src/preload/` is the context-isolated bridge.
- `src/renderer/`: React UI.
  - `HeatmapEditor.tsx`: the SVG graph with draggable segments.
  - `BatchView.tsx`: batch mode.
  - `OutputOptions.tsx`: output choices shared by both modes.
- `cli/clip.ts`: the CLI.
- `scripts/fetch-binaries.mjs`: downloads the sidecar binaries.

Sidecars are searched in this order: `%APPDATA%\Clipping App\bin` (where in-app updates go), the packaged
`resources/bin`, then `./bin`, then `PATH`. You can override them with `CLIP_YTDLP`, `CLIP_FFMPEG` and
`CLIP_FFPROBE`. whisper.cpp is looked up as `bin/whisper/whisper-cli` with its model in `bin/models/ggml-base.en.bin`.
`CLIP_WHISPER` and `CLIP_WHISPER_MODEL` override them. On macOS, install it with `brew install whisper-cpp` and set
`CLIP_WHISPER`, because whisper.cpp has no prebuilt macOS CLI.
