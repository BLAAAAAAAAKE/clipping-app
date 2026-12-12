// Electron main process: window, IPC, and the bridge into the shared core.
import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from 'electron';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { binaryVersion, findBinary, findWhisper, requireBinaries, updateYtDlp } from '../core/binaries';
import type { TrendingPeriod } from '../core/discover';
import { fetchTrending } from '../core/metadata';
import { AppError, toAppError } from '../core/errors';
import { JobManager } from '../core/jobs';
import { analyze, exportClip } from '../core/pipeline';
import { SettingsStore } from '../core/settings';
import type { ExportRequest, JobProgress, Settings } from '../core/types';
import { VIDEO_ID_RE } from '../core/urls';
import type { BinaryStatus, Result } from '../shared/api';
import { registerMediaScheme, registerTikTok } from './tiktok';

// The preview player's clip-media:// scheme has to be declared before the app is ready.
registerMediaScheme();

const isDev = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL;

let win: BrowserWindow | null = null;
let settings: SettingsStore;
const jobs = new JobManager();
/** Files this session created — the only paths the renderer may ask us to open/reveal. */
const producedPaths = new Set<string>();

function userBinDir(): string {
  return join(app.getPath('userData'), 'bin');
}

/** Sidecar search order: updated copy in userData → packaged resources → project bin (dev). */
function binDirs(): string[] {
  return [
    userBinDir(),
    join(process.resourcesPath ?? '', 'bin'),
    join(app.getAppPath(), 'bin'),
    join(dirname(app.getAppPath()), 'bin'),
    join(process.cwd(), 'bin'),
  ];
}

async function wrap<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    const err = toAppError(e);
    if (err.code !== 'CANCELLED') console.error('[job]', err.code, err.message, (err as AppError).detail ?? '');
    return { ok: false, error: err.toInfo() };
  }
}

const sendProgress = (p: JobProgress) => win?.webContents.send('job:progress', p);
/** The Trending search in flight, if any. Separate from `jobs`, so browsing works during an export. */
let trendingAbort: AbortController | null = null;

function registerIpc(): void {
  ipcMain.handle('settings:get', () => settings.get());
  ipcMain.handle('settings:update', (_e, patch: Partial<Settings>) => settings.update(patch ?? {}));

  ipcMain.handle('job:analyze', (_e, url: unknown) =>
    wrap(() => {
      if (typeof url !== 'string') throw new AppError('INVALID_URL', 'Invalid URL.');
      const bins = requireBinaries(binDirs());
      return jobs.run('analyze', (job) => analyze(bins, url, job, { maxResolution: settings.get().maxResolution }, sendProgress));
    }),
  );

  ipcMain.handle('job:export', (_e, req: ExportRequest) =>
    wrap(async () => {
      const bins = requireBinaries(binDirs());
      if (typeof req?.options?.outputDir !== 'string' || !isAbsolute(req.options.outputDir)) throw new AppError('NOT_WRITABLE', 'Choose an output folder first.');
      const outputDir = resolve(req.options.outputDir);
      settings.update({ outputDir }); // FR-20: remember the last folder used
      const result = await jobs.run('export', (job) => exportClip(bins, { ...req, options: { ...req.options, outputDir } }, job, sendProgress));
      producedPaths.add(result.folder);
      result.files.forEach((f) => producedPaths.add(f));
      return result;
    }),
  );

  ipcMain.handle('discover:list', (_e, topic: unknown, period: unknown, page: unknown) =>
    wrap(async () => {
      trendingAbort?.abort(); // only the latest search matters
      const ac = new AbortController();
      trendingAbort = ac;
      try {
        const bins = requireBinaries(binDirs());
        // fetchTrending validates topic, period and page (they come from the window, so never trusted).
        return await fetchTrending(bins.ytdlp, String(topic ?? ''), period as TrendingPeriod, Number(page), ac.signal);
      } finally {
        if (trendingAbort === ac) trendingAbort = null;
      }
    }),
  );

  ipcMain.handle('job:cancel', () => {
    const cancelled = jobs.cancel();
    if (cancelled) sendProgress({ stage: 'cancelled', message: 'Cancelling…' });
    return cancelled;
  });

  ipcMain.handle('dialog:pickFolder', async (_e, current?: string) => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Choose output folder',
      properties: ['openDirectory', 'createDirectory', 'promptToCreate'],
      defaultPath: typeof current === 'string' && existsSync(current) ? current : settings.get().outputDir,
    };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (r.canceled || !r.filePaths[0]) return null;
    settings.update({ outputDir: r.filePaths[0] });
    return r.filePaths[0];
  });

  ipcMain.handle('shell:openPath', async (_e, p: string) => {
    if (producedPaths.has(p)) await shell.openPath(p);
  });
  ipcMain.handle('shell:showInFolder', (_e, p: string) => {
    if (producedPaths.has(p)) shell.showItemInFolder(p);
  });
  ipcMain.handle('shell:openYouTube', async (_e, id: string, seconds: number) => {
    if (typeof id === 'string' && VIDEO_ID_RE.test(id)) {
      const t = Math.max(0, Math.floor(Number(seconds) || 0));
      await shell.openExternal(`https://www.youtube.com/watch?v=${id}&t=${t}s`);
    }
  });

  ipcMain.handle('bin:status', async (): Promise<BinaryStatus> => {
    const dirs = binDirs();
    const ytdlp = findBinary('ytdlp', dirs);
    const ffmpeg = findBinary('ffmpeg', dirs);
    const ffprobe = findBinary('ffprobe', dirs);
    const ver = (p: string | null, k: 'ytdlp' | 'ffmpeg') => (p ? binaryVersion(p, k).catch(() => null) : Promise.resolve(null));
    return {
      ytdlp: { path: ytdlp, version: await ver(ytdlp, 'ytdlp') },
      ffmpeg: { path: ffmpeg, version: await ver(ffmpeg, 'ffmpeg') },
      ffprobe: { path: ffprobe },
      whisper: (() => {
        const w = findWhisper(dirs);
        return w ? { path: w.cli, model: w.model } : null;
      })(),
    };
  });

  ipcMain.handle('bin:updateYtDlp', () =>
    wrap(async () => {
      if (jobs.busy) throw new AppError('BUSY', 'Wait for the current job to finish before updating.');
      const current = findBinary('ytdlp', binDirs());
      if (!current) throw new AppError('MISSING_BINARY', 'yt-dlp was not found.');
      const r = await updateYtDlp(current, userBinDir());
      return { version: r.version, output: r.output };
    }),
  );
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1100,
    height: 820,
    minWidth: 820,
    minHeight: 620,
    title: 'Clipping App',
    backgroundColor: '#0f1115',
    // Packaged builds get their icon from electron-builder; in dev use the source PNG.
    icon: app.isPackaged ? undefined : join(__dirname, '../../build/icon.png'),
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once('ready-to-show', () => win?.show());
  // The UI never navigates or opens windows; links go to the system browser via IPC.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('closed', () => {
    win = null;
  });

  if (isDev) win.loadURL(process.env.ELECTRON_RENDERER_URL!);
  else win.loadFile(join(__dirname, '../renderer/index.html'));
}

app.whenReady().then(async () => {
  settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'));
  await jobs.cleanupStale();
  if (!isDev) {
    session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
      cb({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://i.ytimg.com https://*.ytimg.com; media-src 'self' clip-media:; connect-src 'none'",
          ],
        },
      });
    });
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      { role: 'fileMenu' },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ]),
  );
  registerIpc();
  registerTikTok({ getWin: () => win, producedPaths, binDirs });
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  jobs.cancel(); // kills child processes; the job's finally{} removes its temp dir
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
