// Downloads the yt-dlp and ffmpeg/ffprobe sidecars for the current OS into ./bin, plus whisper.cpp
// and its English speech model for auto captions (bin/whisper/, bin/models/).
// Usage: node scripts/fetch-binaries.mjs [--force]
// Windows is the tested path; macOS/Linux sources are best-effort (NFR-2).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = fileURLToPath(new URL('../bin/', import.meta.url));
const force = process.argv.includes('--force');
const exe = (n) => (process.platform === 'win32' ? `${n}.exe` : n);

const SOURCES = {
  win32: {
    ytdlp: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
    ffmpeg: { url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip', kind: 'zip' },
  },
  darwin: {
    ytdlp: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos',
    ffmpeg: { url: 'https://evermeet.cx/ffmpeg/getrelease/zip', kind: 'zip' },
    ffprobe: { url: 'https://evermeet.cx/ffmpeg/getrelease/ffprobe/zip', kind: 'zip' },
  },
  linux: {
    ytdlp: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux',
    ffmpeg: { url: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-linux64-gpl.tar.xz', kind: 'tar.xz' },
  },
};

const src = SOURCES[process.platform];
if (!src) {
  console.error(`Unsupported platform ${process.platform}. Put yt-dlp, ffmpeg and ffprobe in ./bin manually.`);
  process.exit(1);
}
mkdirSync(BIN, { recursive: true });

async function download(url, dest) {
  console.log(`↓ ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

function extract(archive, kind, dir) {
  const args = kind === 'zip' && process.platform !== 'win32' ? ['unzip', ['-q', archive, '-d', dir]] : ['tar', [kind === 'tar.xz' ? '-xJf' : '-xf', archive, '-C', dir]];
  const r = spawnSync(args[0], args[1], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`Failed to extract ${archive}`);
}

function findFile(dir, name) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) {
      const f = findFile(p, name);
      if (f) return f;
    } else if (e === name) return p;
  }
  return null;
}

async function fetchArchive({ url, kind }, names) {
  const tmp = mkdtempSync(join(tmpdir(), 'clip-bin-'));
  try {
    const archive = join(tmp, `a.${kind}`);
    await download(url, archive);
    extract(archive, kind, tmp);
    for (const n of names) {
      const f = findFile(tmp, exe(n));
      if (!f) throw new Error(`${exe(n)} not found in ${url}`);
      renameSync(f, join(BIN, exe(n)));
      if (process.platform !== 'win32') chmodSync(join(BIN, exe(n)), 0o755);
      console.log(`✓ ${exe(n)}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const need = (n) => force || !existsSync(join(BIN, exe(n)));

if (need('yt-dlp')) {
  await download(src.ytdlp, join(BIN, exe('yt-dlp')));
  if (process.platform !== 'win32') chmodSync(join(BIN, exe('yt-dlp')), 0o755);
  console.log(`✓ ${exe('yt-dlp')}`);
}
if (src.ffprobe) {
  if (need('ffmpeg')) await fetchArchive(src.ffmpeg, ['ffmpeg']);
  if (need('ffprobe')) await fetchArchive(src.ffprobe, ['ffprobe']);
} else if (need('ffmpeg') || need('ffprobe')) {
  await fetchArchive(src.ffmpeg, ['ffmpeg', 'ffprobe']);
}
// --- whisper.cpp (auto captions) -------------------------------------------------------------
// Pinned to one release and checked by SHA-256, so an upstream change can't silently swap the
// program we run. To upgrade: change the tag, download the new zips, and update the hashes.
const WHISPER_TAG = 'b5907';
const WHISPER_SOURCES = {
  win32: { asset: 'whisper-bin-x64.zip', kind: 'zip', sha256: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b' },
  linux: { asset: 'whisper-bin-ubuntu-x64.tar.gz', kind: 'tar.gz', sha256: 'a6199027fe5b4239c84171d2bca4c0ff44ec86a515494d5a39b237b212d429bd' },
};
const MODEL = {
  name: 'ggml-base.en.bin',
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin',
  sha256: 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002',
};
const WHISPER_DIR = join(BIN, 'whisper');
const MODELS_DIR = join(BIN, 'models');

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function verify(file, expected) {
  const actual = sha256(file);
  if (actual !== expected) {
    rmSync(file, { force: true });
    throw new Error(`Checksum mismatch for ${file}\n  expected ${expected}\n  got      ${actual}`);
  }
}

/** whisper-cli and the shared libraries it loads (whisper + ggml). Other tools in the zip are skipped. */
const isWhisperFile = (name) =>
  name === exe('whisper-cli') || /^(lib)?(whisper|ggml)[\w.-]*\.(dll|so(\.\d+)*|dylib)$/.test(name);

async function fetchWhisper() {
  const w = WHISPER_SOURCES[process.platform];
  if (!w) {
    console.log('! whisper.cpp has no prebuilt CLI for this OS. For captions, install it (macOS: `brew install whisper-cpp`)');
    console.log('  and set CLIP_WHISPER to the whisper-cli path, or copy it into bin/whisper/.');
    return;
  }
  const tmp = mkdtempSync(join(tmpdir(), 'clip-whisper-'));
  try {
    const archive = join(tmp, `w.${w.kind}`);
    await download(`https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_TAG}/${w.asset}`, archive);
    verify(archive, w.sha256);
    const out = join(tmp, 'x');
    mkdirSync(out);
    extract(archive, w.kind, out);
    rmSync(WHISPER_DIR, { recursive: true, force: true });
    mkdirSync(WHISPER_DIR, { recursive: true });
    const copyMatching = (dir) => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) copyMatching(p);
        else if (isWhisperFile(e)) {
          copyFileSync(p, join(WHISPER_DIR, e));
          if (process.platform !== 'win32') chmodSync(join(WHISPER_DIR, e), 0o755);
        }
      }
    };
    copyMatching(out);
    if (!existsSync(join(WHISPER_DIR, exe('whisper-cli')))) throw new Error(`${exe('whisper-cli')} not found in ${w.asset}`);
    console.log(`✓ whisper/${exe('whisper-cli')} (${WHISPER_TAG})`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (force || !existsSync(join(WHISPER_DIR, exe('whisper-cli')))) await fetchWhisper();

const modelPath = join(MODELS_DIR, MODEL.name);
if (force || !existsSync(modelPath)) {
  mkdirSync(MODELS_DIR, { recursive: true });
  const part = `${modelPath}.part`;
  await download(MODEL.url, part); // ~148 MB
  verify(part, MODEL.sha256);
  renameSync(part, modelPath);
  console.log(`✓ models/${MODEL.name}`);
}

console.log(`Binaries ready in ${BIN}`);
