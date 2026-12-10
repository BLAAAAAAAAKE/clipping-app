import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { ClipApi } from '../shared/api';
import type { JobProgress } from '../core/types';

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
};

contextBridge.exposeInMainWorld('api', api);
