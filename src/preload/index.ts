import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  aiChat: (prompt: string, imageBase64?: string, imageType?: string) =>
    ipcRenderer.invoke('ai:chat', prompt, imageBase64, imageType),
  getStatus: () => ipcRenderer.invoke('overlay:get-status'),
  moveWindow: (x: number, y: number) => ipcRenderer.invoke('overlay:move', x, y),
  setGhostMode: (enabled: boolean) => ipcRenderer.invoke('overlay:set-ghost', enabled),
  setAutoShow: (enabled: boolean) => ipcRenderer.invoke('overlay:set-auto-show', enabled),
  setStealth: (enabled: boolean) => ipcRenderer.invoke('overlay:set-stealth', enabled),
  captureScreen: () => ipcRenderer.invoke('screen:capture'),
  setModel: (model: string) => ipcRenderer.invoke('nim:set-model', model),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  onClipboardData: (
    callback: (payload: { text?: string; imageDataUrl?: string; imageType?: string }) => void
  ) => ipcRenderer.on('clipboard-data', (_e, payload) => callback(payload)),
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
      }>;
      moveWindow: (x: number, y: number) => Promise<void>;
      setGhostMode: (enabled: boolean) => Promise<void>;
      setAutoShow: (enabled: boolean) => Promise<void>;
      setStealth: (enabled: boolean) => Promise<void>;
      captureScreen: () => Promise<Array<{ id: string; name: string; thumbnail: string }>>;
      setModel: (model: string) => Promise<{ success: boolean; model: string }>;
      readClipboard: () => Promise<{ text?: string; imageDataUrl?: string; imageType?: string }>;
      onClipboardData: (
        callback: (payload: { text?: string; imageDataUrl?: string; imageType?: string }) => void
      ) => void;
    };
  }
}