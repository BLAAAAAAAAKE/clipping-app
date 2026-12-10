// Downloads the yt-dlp and ffmpeg/ffprobe sidecars for the current OS into ./bin.
// Usage: node scripts/fetch-binaries.mjs [--force]
// Windows is the tested path; macOS/Linux sources are best-effort (NFR-2).
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
console.log(`Binaries ready in ${BIN}`);
