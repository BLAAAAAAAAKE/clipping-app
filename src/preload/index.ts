import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { ClipApi } from '../shared/api';
import type { JobProgress } from '../core/types';
import type { PostProgress } from '../core/tiktokApi';

const api: ClipApi = {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  analyze: (url) => ipcRenderer.invoke('job:analyze', url),
  exportClip: (req) => ipcRenderer.invoke('job:export', req),
  cancel: () => ipcRenderer.invoke('job:cancel'),
  pickFolder: (current) => ipcRenderer.invoke('dialog:pickFolder', current),
  openPath: (p) => ipcRenderer.invoke('shell:openPath', p),
  showInFolder: (p) => ipcRenderer.invoke('shell:showInFolder', p),
  openOnYouTube: (id, s) => ipcRenderer.invoke('shell:openYouTube', id, s),
  binaryStatus: () => ipcRenderer.invoke('bin:status'),
  updateYtDlp: () => ipcRenderer.invoke('bin:updateYtDlp'),
  onProgress: (cb) => {
    const listener = (_e: IpcRendererEvent, p: JobProgress) => cb(p);
    ipcRenderer.on('job:progress', listener);
    return () => ipcRenderer.removeListener('job:progress', listener);
  },
  listTrending: (topic, period, page) => ipcRenderer.invoke('discover:list', topic, period, page),
  tiktokStatus: () => ipcRenderer.invoke('tiktok:status'),
  tiktokConnect: () => ipcRenderer.invoke('tiktok:connect'),
  tiktokCancelConnect: () => ipcRenderer.invoke('tiktok:cancelConnect'),
  tiktokDisconnect: () => ipcRenderer.invoke('tiktok:disconnect'),
  tiktokPrepare: (file) => ipcRenderer.invoke('tiktok:prepare', file),
  tiktokPost: (file, form) => ipcRenderer.invoke('tiktok:post', file, form),
  tiktokCancelPost: () => ipcRenderer.invoke('tiktok:cancelPost'),
  onTikTokProgress: (cb) => {
    const listener = (_e: IpcRendererEvent, p: PostProgress) => cb(p);
    ipcRenderer.on('tiktok:progress', listener);
    return () => ipcRenderer.removeListener('tiktok:progress', listener);
  },
};

contextBridge.exposeInMainWorld('api', api);
