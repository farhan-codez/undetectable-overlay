import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  aiChat: (prompt: string, imageBase64?: string, imageType?: string) =>
    ipcRenderer.invoke('ai:chat', prompt, imageBase64, imageType),
  getStatus: () => ipcRenderer.invoke('overlay:get-status'),
  setGhostMode: (enabled: boolean) => ipcRenderer.invoke('overlay:set-ghost', enabled),
  setAutoShow: (enabled: boolean) => ipcRenderer.invoke('overlay:set-auto-show', enabled),
  setStealth: (enabled: boolean) => ipcRenderer.invoke('overlay:set-stealth', enabled),
  setModel: (model: string) => ipcRenderer.invoke('nim:set-model', model),
  setGoogleModel: (model: string) => ipcRenderer.invoke('google:set-model', model),
  listModels: () => ipcRenderer.invoke('models:list'),
  cycleModel: () => ipcRenderer.invoke('models:cycle'),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  onClipboardData: (
    callback: (payload: { text?: string; imageDataUrl?: string; imageType?: string } | null) => void
  ) => ipcRenderer.on('clipboard-data', (_e, payload) => callback(payload)),
  onModelChanged: (callback: (model: string) => void) =>
    ipcRenderer.on('model:changed', (_e, model: string) => callback(model)),
});

declare global {
  interface Window {
    electronAPI: {
      aiChat: (prompt: string, imageBase64?: string, imageType?: string) => Promise<string>;
      getStatus: () => Promise<{
        visible: boolean;
        ghostMode: boolean;
        autoShow: boolean;
        stealth: boolean;
        screenSharing: boolean;
        captureProtection: boolean;
        model: string;
        apiConfigured: boolean;
        googleApiConfigured: boolean;
      }>;
      setGhostMode: (enabled: boolean) => Promise<void>;
      setAutoShow: (enabled: boolean) => Promise<void>;
      setStealth: (enabled: boolean) => Promise<void>;
      setModel: (model: string) => Promise<{ success: boolean; model: string }>;
      setGoogleModel: (model: string) => Promise<{ success: boolean; model: string }>;
      listModels: () => Promise<{ success: boolean; current: string; models: string[] }>;
      cycleModel: () => Promise<{ success: boolean; model: string }>;
      readClipboard: () => Promise<{ text?: string; imageBase64?: string; imageType?: string } | null>;
      onClipboardData: (
        callback: (payload: { text?: string; imageDataUrl?: string; imageType?: string } | null) => void
      ) => void;
      onModelChanged: (callback: (model: string) => void) => void;
    };
  }
}
