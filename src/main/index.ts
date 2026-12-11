import { app, BrowserWindow, globalShortcut, screen, ipcMain, nativeImage, clipboard, Tray, Menu } from 'electron';
import * as path from 'path';
import * as child_process from 'child_process';
import * as http from 'http';
import * as fs from 'fs';

// ============================================================
// .env LOADER
// Must run before CONFIG is built so keys from .env reach the app.
// Real environment variables always win (we never overwrite them).
// ============================================================
function loadDotEnv(): void {
  const candidates = [
    path.join(process.cwd(), '.env'),
    path.join(__dirname, '../../.env'), // dev:  dist/main -> project root
    path.join(__dirname, '../.env'),    // prod: next to the app bundle
  ];
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const text = fs.readFileSync(file, 'utf8');
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq === -1) continue;
        const key = line.slice(0, eq).trim();
        let value = line.slice(eq + 1).trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1);
        }
        if (key && process.env[key] === undefined) process.env[key] = value;
      }
      console.log('[env] Loaded', file);
      return;
    } catch (e: any) {
      console.warn('[env] Could not read', file, '—', e.message);
    }
  }
}
loadDotEnv();

// ============================================================
// MODEL SELECTION (single source of truth)
// ============================================================
const NIM_MODELS = [
  'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'nvidia/nemotron-3.5-lightning-30b-a3b',
];

let selectedModel = 'nvidia/nemotron-3.5-super-vl-120b-a12b';

function isGoogleModelId(id: string): boolean {
  return id.startsWith('gemini-') || id.startsWith('google/');
}

function googleConfigured(): boolean {
  return CONFIG.google.apiKey !== 'YOUR_GOOGLE_AI_API_KEY_HERE';
}

function modelCatalog(): string[] {
  const google = (googleModelCache && googleModelCache.visionModels.length)
    ? googleModelCache.visionModels
    : Array.from(GOOGLE_VISION_MODELS);
  return [...NIM_MODELS, ...google];
}

function pushToOverlay(channel: string, payload: unknown): void {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send(channel, payload);
  }
}

function setSelectedModel(model: string): void {
  if (!model) return;
  selectedModel = model;
  CONFIG.nim.model = model;
  if (isGoogleModelId(model)) CONFIG.google.model = model;
  try { updateTrayMenu(); } catch { /* tray not created yet */ }
  pushToOverlay('model:changed', model);
  console.log('[Model] selected:', model);
}

function cycleModel(): void {
  const list = modelCatalog();
  if (list.length === 0) return;
  const idx = list.indexOf(selectedModel);
  setSelectedModel(list[(idx + 1) % list.length]);
  showOverlay();
}

function currentStatus() {
  return {
    success: true,
    visible: isOverlayVisible,
    ghostMode: clickThroughEnabled,
    autoShow: CONFIG.autoShow.enabled,
    stealth: CONFIG.stealth.enabled,
    screenSharing: wasScreenSharing,
    captureProtection: captureProtectionApplied,
    model: selectedModel,
    apiConfigured: CONFIG.nim.apiKey !== 'YOUR_API_KEY_HERE',
    googleApiConfigured: googleConfigured(),
    hotkey: CONFIG.hotkey,
    hotkeyRegistered: globalShortcut.isRegistered(CONFIG.hotkey),
  };
}

// ============================================================
// HTTP API SERVER (in-process)
// Settings site runs on :5173 (Vite) and calls this on :5174.
// Running in the main process keeps PDF/model state shared with the
// overlay hotkeys, so an uploaded PDF is used by Ctrl+Shift+V too.
// ============================================================
const API_PORT = 5174;
const MAX_BODY_BYTES = 25 * 1024 * 1024;
let httpServer: http.Server | null = null;

const CORS_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function sendJson(res: http.ServerResponse, code: number, payload: unknown): void {
  res.writeHead(code, CORS_HEADERS);
  res.end(JSON.stringify(payload));
}

function readJsonBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { resolve({}); }
    });
    req.on('error', reject);
  });
}

async function handleApi(route: string, method: string, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  // ---- GET routes ----
  if (route === '/api/status') { sendJson(res, 200, currentStatus()); return; }
  if (route === '/api/model' && method === 'GET') { sendJson(res, 200, { success: true, model: selectedModel }); return; }
  if (route === '/api/pdf/status') { sendJson(res, 200, { success: true, ...getPDFStatus() }); return; }
  if (route === '/api/models/google') {
    if (!googleConfigured()) { sendJson(res, 200, { success: false, error: 'Google API key not configured' }); return; }
    try {
      const { models, visionModels } = await fetchGoogleModels(CONFIG.google.apiKey);
      sendJson(res, 200, { success: true, models, visionModels, current: selectedModel });
    } catch (e: any) {
      sendJson(res, 200, { success: false, error: e.message });
    }
    return;
  }

  // ---- POST routes ----
  const data = await readJsonBody(req);
  switch (route) {
    case '/api/model':
      setSelectedModel(String(data.model || ''));
      sendJson(res, 200, { success: true, model: selectedModel });
      return;
    case '/api/overlay/toggle':
      toggleOverlay();
      sendJson(res, 200, { success: true, visible: isOverlayVisible });
      return;
    case '/api/overlay/ghost':
      setGhostModeOverlay(typeof data.enabled === 'boolean' ? data.enabled : !clickThroughEnabled);
      sendJson(res, 200, { success: true, ghostMode: clickThroughEnabled });
      return;
    case '/api/overlay/auto-show':
      setAutoShow(typeof data.enabled === 'boolean' ? data.enabled : !CONFIG.autoShow.enabled);
      sendJson(res, 200, { success: true, autoShow: CONFIG.autoShow.enabled });
      return;
    case '/api/overlay/stealth':
      setStealth(typeof data.enabled === 'boolean' ? data.enabled : !CONFIG.stealth.enabled);
      sendJson(res, 200, { success: true, stealth: CONFIG.stealth.enabled });
      return;
    case '/api/quit':
      sendJson(res, 200, { success: true });
      setTimeout(() => { (app as any).isQuitting = true; app.quit(); }, 100);
      return;
    case '/api/debug/ai-chat': {
      if (!data.imageBase64) { sendJson(res, 200, { success: false, error: 'imageBase64 required' }); return; }
      const response = await callAiApi(data.prompt || 'What do you see? Be brief.', data.imageBase64, data.imageType || 'image/png');
      sendJson(res, 200, { success: true, response });
      return;
    }
    case '/api/pdf/upload': {
      if (!Array.isArray(data.pages) || !data.filename) { sendJson(res, 200, { success: false, error: 'pages and filename required' }); return; }
      sendJson(res, 200, handlePDFUpload(data.pages, String(data.filename)));
      return;
    }
    case '/api/pdf/clear':
      sendJson(res, 200, clearPDF());
      return;
    case '/api/pdf/test': {
      if (!data.query) { sendJson(res, 200, { success: false, error: 'query required' }); return; }
      const chunks = findRelevantChunks(String(data.query));
      sendJson(res, 200, { success: true, chunks: chunks.map(c => ({ page: c.page, preview: c.text.slice(0, 200) })) });
      return;
    }
    default:
      sendJson(res, 404, { success: false, error: 'Not found' });
      return;
  }
}

function startHttpServer(): void {
  if (httpServer) return;
  httpServer = http.createServer((req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    void handleApi(url.pathname, req.method || 'GET', req, res)
      .catch((e: any) => {
        console.error('[HTTP] handler error:', e?.message || e);
        try { sendJson(res, 500, { success: false, error: e?.message || 'internal error' }); } catch { /* already sent */ }
      });
  });
  // Loopback only: the settings API must never be reachable from the LAN.
  httpServer.listen(API_PORT, '127.0.0.1', () => {
    console.log(`[HTTP] API listening on http://127.0.0.1:${API_PORT}`);
  });
  httpServer.on('error', (e: any) => console.error('[HTTP] Server error:', e.message));
}

function stopHttpServer(): void {
  if (httpServer) { httpServer.close(); httpServer = null; }
}


// ============================================================
// CONFIGURATION
// ============================================================
const CONFIG = {
  window: {
    width: 420,
    height: 600,
    minWidth: 340,
    minHeight: 400,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    roundedCorners: false,
    thickFrame: false,
  },
  hotkey: 'CommandOrControl+Shift+Space',
  showOnStart: false,
  
  autoShow: {
    enabled: false,
    pollInterval: 500,
    browserKeywords: ['chrome', 'edge', 'firefox', 'brave', 'opera', 'safari', 'chromium'],
    hideOnBlur: false,
  },
  
  stealth: {
    enabled: true,
    scanInterval: 1000,
    screenShareProcesses: [
      'zoom', 'teams', 'discord', 'obs', 'obs64', 'streamlabs', 'xsplit',
      'gam bar', 'gamebar', 'nvidia share', 'shadowplay', 'geforce experience',
      'webex', 'gotomeeting', 'bluejeans', 'skype', 'slack', 'teamviewer',
      'anydesk', 'parsec', 'moonlight', 'steam', 'xbox', 'camtasia',
      'bandicam', 'fraps', 'dxtory', 'mirillis', 'sharex', 'greenshot',
      'snippingtool', 'snip', 'screenpresso', 'picpick', 'lightshot',
      'proctor', 'proctoring', 'examity', 'proctorio', 'respondus',
      'honorlock', 'proctortrack', 'smartview', 'testmonitor'
    ],
    screenShareWindowKeywords: [
      'sharing', 'recording', 'broadcast', 'streaming', 'capture',
      'screen share', 'share screen', 'presenting', 'presentation',
      'proctor', 'exam', 'monitoring', 'surveillance'
    ],
  },
  
  nim: {
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    apiKey: process.env.NVIDIA_API_KEY || 'YOUR_API_KEY_HERE',
    maxTokens: 4096,
    temperature: 0.7,
    topP: 0.95,
  },
  
  google: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-4-hydrogen',
    apiKey: process.env.GOOGLE_AI_API_KEY || 'YOUR_GOOGLE_AI_API_KEY_HERE',
    maxTokens: 4096,
    temperature: 0.7,
    topP: 0.95,
  },
};

// ============================================================
// WIN32 CONSTANTS
// ============================================================
const WIN32 = {
  SW_HIDE: 0, SW_SHOW: 5, SW_SHOWNOACTIVATE: 4, SW_MINIMIZE: 6,
  GWL_EXSTYLE: -20,
  WS_EX_LAYERED: 0x00080000,
  WS_EX_TOPMOST: 0x00000008,
  WS_EX_TOOLWINDOW: 0x00000080,
  WS_EX_NOACTIVATE: 0x08000000,
  WS_EX_TRANSPARENT: 0x00000020,
  HWND_TOPMOST: -1,
  SWP_NOMOVE: 0x0002, SWP_NOSIZE: 0x0001, SWP_NOACTIVATE: 0x0010, SWP_NOZORDER: 0x0004, SWP_SHOWWINDOW: 0x0040,
  DWMWA_EXCLUDED_FROM_CAPTURE: 20,
};

// ============================================================
// STATE
// ============================================================
let overlayWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isOverlayVisible = false;
let clickThroughEnabled = false;
let autoShowInterval: NodeJS.Timeout | null = null;
let stealthInterval: NodeJS.Timeout | null = null;
let lastActiveWindow = '';
let wasBrowserFocused = false;
let wasScreenSharing = false;
let captureProtectionApplied = false;

// ============================================================
// WIN32 API via PowerShell
// ============================================================
function runPowerShell(script: string): Promise<{ success: boolean; output: string }> {
  return new Promise((resolve) => {
    const fs = require('fs');
    const os = require('os');
    const tmpPath = path.join(os.tmpdir(), `win32-${Date.now()}.ps1`);
    try {
      fs.writeFileSync(tmpPath, script);
      const result = child_process.execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${tmpPath}"`, { encoding: 'utf8', timeout: 5000 });
      fs.unlinkSync(tmpPath);
      resolve({ success: true, output: result.toString() });
    } catch (e: any) {
      try { fs.unlinkSync(tmpPath); } catch {}
      resolve({ success: false, output: e.message });
    }
  });
}

function applyStealth(hwnd: Buffer | string): void {
  const hwndStr = '0x' + (Buffer.isBuffer(hwnd) ? hwnd.toString('hex') : hwnd.toString(16));
  const script = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public class WinAPI {
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr", SetLastError = true)] public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr", SetLastError = true)] public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("dwmapi.dll", SetLastError = true)] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, IntPtr pvAttribute, int cbAttribute);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
$hwndStr = "${hwndStr}".TrimStart('0x')
$hwnd = [IntPtr]::new([Convert]::ToInt64($hwndStr, 16))
$GWL_EXSTYLE = -20
$WS_EX_LAYERED = 0x00080000
$WS_EX_TOPMOST = 0x00000008
$WS_EX_TOOLWINDOW = 0x00000080
$WS_EX_NOACTIVATE = 0x08000000
$WS_EX_TRANSPARENT = 0x00000020
$HWND_TOPMOST = [IntPtr](-1)
$SWP_NOMOVE = 0x0002
$SWP_NOSIZE = 0x0001
$SWP_NOACTIVATE = 0x0010
$SWP_NOZORDER = 0x0004
$DWMWA_EXCLUDED_FROM_CAPTURE = 20
$TRUE_VAL = 1

$exStyle = [WinAPI]::GetWindowLongPtr($hwnd, $GWL_EXSTYLE)
$newStyle = $exStyle.ToInt64() -bor $WS_EX_LAYERED -bor $WS_EX_TOPMOST -bor $WS_EX_TOOLWINDOW -bor $WS_EX_NOACTIVATE
if ($clickThroughEnabled) { $newStyle = $newStyle -bor $WS_EX_TRANSPARENT } else { $newStyle = $newStyle -band (-bnot $WS_EX_TRANSPARENT) }
[WinAPI]::SetWindowLongPtr($hwnd, $GWL_EXSTYLE, [IntPtr]$newStyle) | Out-Null
[WinAPI]::SetWindowPos($hwnd, $HWND_TOPMOST, 0, 0, 0, 0, $SWP_NOMOVE -bor $SWP_NOSIZE -bor $SWP_NOACTIVATE -bor $SWP_NOZORDER) | Out-Null
$val = [IntPtr]::new($TRUE_VAL)
[WinAPI]::DwmSetWindowAttribute($hwnd, $DWMWA_EXCLUDED_FROM_CAPTURE, $val, [IntPtr]::Size) | Out-Null
Write-Host "[Win32] Stealth applied: layered, topmost, toolwindow, noactivate, clickThrough=$clickThroughEnabled, captureProtection=true"
`;
  runPowerShell(script).then(r => console.log('[Win32] applyStealth:', r.success ? 'OK' : r.output));
}

function removeStealth(hwnd: Buffer | string): void {
  const hwndStr = '0x' + (Buffer.isBuffer(hwnd) ? hwnd.toString('hex') : hwnd.toString(16));
  const script = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public class WinAPI {
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr", SetLastError = true)] public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr", SetLastError = true)] public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);
  [DllImport("user32.dll", SetLastError = true)] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("dwmapi.dll", SetLastError = true)] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, IntPtr pvAttribute, int cbAttribute);
}
"@
$hwndStr = "${hwndStr}".TrimStart('0x')
$hwnd = [IntPtr]::new([Convert]::ToInt64($hwndStr, 16))
$GWL_EXSTYLE = -20
$WS_EX_LAYERED = 0x00080000
$WS_EX_TOPMOST = 0x00000008
$WS_EX_TOOLWINDOW = 0x00000080
$WS_EX_NOACTIVATE = 0x08000000
$WS_EX_TRANSPARENT = 0x00000020
$HWND_TOPMOST = [IntPtr](-1)
$SWP_NOMOVE = 0x0002
$SWP_NOSIZE = 0x0001
$SWP_NOACTIVATE = 0x0010
$SWP_NOZORDER = 0x0004
$DWMWA_EXCLUDED_FROM_CAPTURE = 20
$FALSE_VAL = 0

$exStyle = [WinAPI]::GetWindowLongPtr($hwnd, $GWL_EXSTYLE)
$newStyle = $exStyle.ToInt64() -band (-bnot $WS_EX_LAYERED) -band (-bnot $WS_EX_TOPMOST) -band (-bnot $WS_EX_TOOLWINDOW) -band (-bnot $WS_EX_NOACTIVATE) -band (-bnot $WS_EX_TRANSPARENT)
[WinAPI]::SetWindowLongPtr($hwnd, $GWL_EXSTYLE, [IntPtr]$newStyle) | Out-Null
$val = [IntPtr]::new($FALSE_VAL)
[WinAPI]::DwmSetWindowAttribute($hwnd, $DWMWA_EXCLUDED_FROM_CAPTURE, $val, [IntPtr]::Size) | Out-Null
Write-Host "[Win32] Stealth removed"
`;
  runPowerShell(script).then(r => console.log('[Win32] removeStealth:', r.success ? 'OK' : r.output));
}

// ============================================================
// CLIPBOARD PAYLOAD (text + image, downscaled)
// ============================================================
const MAX_IMAGE_DIM = 1600;
const IMAGE_QUALITY = 0.85;

function readClipboardPayload(): { text?: string; imageBase64?: string; imageType?: string } | null {
  try {
    // Electron's nativeImage handles resize + JPEG encoding itself, so no
    // external image library is needed (sharp was never a dependency).
    const formats = clipboard.availableFormats();
    if (formats.some((f) => f.startsWith('image/'))) {
      const img = clipboard.readImage();
      if (!img.isEmpty()) {
        let out = img;
        const { width, height } = img.getSize();
        const longest = Math.max(width, height);
        if (longest > MAX_IMAGE_DIM) {
          const scale = MAX_IMAGE_DIM / longest;
          out = img.resize({
            width: Math.max(1, Math.round(width * scale)),
            height: Math.max(1, Math.round(height * scale)),
            quality: 'good',
          });
        }
        const jpeg = out.toJPEG(Math.round(IMAGE_QUALITY * 100));
        return {
          imageBase64: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
          imageType: 'image/jpeg',
        };
      }
    }
    const text = clipboard.readText();
    if (text && text.trim().length > 0) return { text: text.trim() };
    return null;
  } catch (e: any) { console.error('[Clipboard] read error:', e.message); return null; }
}

// ============================================================
// PDF RAG
// ============================================================
interface PDFChunk { text: string; page: number; index: number; }
interface PDFState { chunks: PDFChunk[]; filename: string; pages: number; totalChars: number; uploadedAt: number; }
let pdfState: PDFState | null = null;
const CHUNK_SIZE = 1500; const CHUNK_OVERLAP = 200; const MAX_CONTEXT_CHUNKS = 5;

function chunkText(text: string, page: number): PDFChunk[] {
  const chunks: PDFChunk[] = []; const content = text.trim(); if (content.length === 0) return chunks;
  if (content.length <= CHUNK_SIZE) { if (content.length > 100) chunks.push({ text: content, page, index: 0 }); return chunks; }
  let start = 0; while (start < content.length) { const end = Math.min(start + CHUNK_SIZE, content.length); const piece = content.slice(start, end); if (piece.length > 100) chunks.push({ text: piece, page, index: chunks.length }); if (end >= content.length) break; start = end - CHUNK_OVERLAP; } return chunks;
}

function findRelevantChunks(query: string, maxChunks = 5): PDFChunk[] {
  if (!pdfState || pdfState.chunks.length === 0) return [];
  const queryWords = query.toLowerCase().split(/\s+/).filter(w => w.length > 2); if (queryWords.length === 0) return [];
  const scored = pdfState.chunks.map(chunk => { const text = chunk.text.toLowerCase(); let score = 0; for (const word of queryWords) score += text.split(word).length - 1; return { chunk, score }; });
  scored.sort((a, b) => b.score - a.score); return scored.slice(0, maxChunks).filter(s => s.score > 0).map(s => s.chunk);
}

function getPDFStatus() { if (!pdfState) return { loaded: false }; return { loaded: true, filename: pdfState.filename, pages: pdfState.pages, chunks: pdfState.chunks.length, totalChars: pdfState.totalChars, uploadedAt: pdfState.uploadedAt }; }

function handlePDFUpload(pages: { page: number; text: string }[], filename: string) { try { const chunks: PDFChunk[] = []; for (const { page, text } of pages) chunks.push(...chunkText(text, page)); pdfState = { chunks, filename, pages: pages.length, totalChars: pages.reduce((s, p) => s + p.text.length, 0), uploadedAt: Date.now() }; console.log(`[PDF] Stored ${pages.length} pages, ${chunks.length} chunks`); return { success: true, state: getPDFStatus() }; } catch (e: any) { return { success: false, error: e.message }; } }

function clearPDF() { pdfState = null; console.log('[PDF] Cleared'); return { success: true }; }

// ============================================================
// NETWORK HELPERS
// Node's fetch throws a generic "TypeError: fetch failed"; the real reason
// (ENOTFOUND, ECONNRESET, TLS failure, timeout) is hidden in error.cause.
// ============================================================
const API_TIMEOUT_MS = 120_000;

function describeFetchError(error: any): string {
  if (!error) return 'Unknown error';
  if (error.name === 'TimeoutError') return `Request timed out after ${Math.round(API_TIMEOUT_MS / 1000)}s`;
  const cause = error.cause;
  const code = cause?.code || error.code;
  const host = cause?.hostname || cause?.host;
  const base = error.message || String(error);
  if (!code) return base;
  return `${base} [${code}${host ? ` @ ${host}` : ''}]`;
}

function isRetryableNetworkError(error: any): boolean {
  if (!error) return false;
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return true;
  const code = error?.cause?.code || error?.code;
  return new Set([
    'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'EAI_AGAIN', 'ENOTFOUND',
    'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
    'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN',
  ]).has(code);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ============================================================
// NVIDIA NIM API
// ============================================================
const VISION_MODELS = new Set(['nvidia/nemotron-3.5-super-vl-120b-a12b', 'mistralai/mistral-large-4-1t-a52b', 'moonshotai/kimi-k3.1-pro']);
const DEFAULT_VISION_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
const FALLBACK_VISION_MODEL = 'nvidia/nemotron-3.5-lightning-30b-a3b';

async function callNimApi(prompt: string, imageBase64?: string, imageType?: string, attempt = 0): Promise<string> {
  const { nim } = CONFIG; if (nim.apiKey === 'YOUR_API_KEY_HERE') return '⚠️ NVIDIA API key not set. Get free key at: https://build.nvidia.com/explore/discover';
  const isVisionModel = VISION_MODELS.has(nim.model); let effectiveModel = imageBase64 && !isVisionModel ? DEFAULT_VISION_MODEL : nim.model; if (attempt > 0 && imageBase64) effectiveModel = FALLBACK_VISION_MODEL;
  const relevantChunks = findRelevantChunks(prompt);
  let systemPrompt = 'You are a fast, accurate assistant. Read the question (and image, if any) carefully and answer it directly. Start with the final answer, then a brief explanation. Be concise and correct. Use plain text: do not use LaTeX, Markdown code fences, or heavy formatting. For multiple-choice questions, state the correct option letter and its text.';
  if (relevantChunks.length > 0) { const context = relevantChunks.map(c => `[Page ${c.page}] ${c.text}`).join('\n\n---\n\n'); systemPrompt += `\n\nUse the following reference material from the uploaded PDF to answer:\n\n${context}\n\nIf the question is not covered by the reference material, say so and answer from general knowledge.`; }
  const messages: any[] = [{ role: 'system', content: systemPrompt }]; if (imageBase64) messages.push({ role: 'user', content: [{ type: 'text', text: prompt || 'Read the question in this image and answer it.' }, { type: 'image_url', image_url: { url: imageBase64 } }] }); else messages.push({ role: 'user', content: prompt });
  try {
    const response = await fetch(`${nim.baseUrl}/chat/completions`, { method: 'POST', headers: { 'Authorization': `Bearer ${nim.apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: effectiveModel, messages, max_tokens: nim.maxTokens, temperature: nim.temperature, top_p: nim.topP }), signal: AbortSignal.timeout(API_TIMEOUT_MS) });
    if (!response.ok) { const errText = await response.text(); if (attempt === 0 && (response.status === 503 || response.status === 504 || response.status === 429)) { await sleep(800); return callNimApi(prompt, imageBase64, imageType, 1); } throw new Error(`NIM API ${response.status}: ${errText.slice(0, 300)}`); }
    const data = await response.json(); const content = (data.choices?.[0]?.message?.content || '').trim(); if (!content) return '⚠️ The model returned an empty response. Try again.'; console.log(`[NIM] ${effectiveModel} → ${content.length} chars`); return content;
  } catch (error: any) {
    const detail = describeFetchError(error);
    const retryable = isRetryableNetworkError(error);
    console.log(`[NIM] Error (attempt ${attempt}${retryable ? ', retryable' : ''}):`, detail);
    if (attempt === 0 && retryable) { await sleep(800); return callNimApi(prompt, imageBase64, imageType, 1); }
    return `Error: ${detail}${retryable ? '\n\nNetwork error — check your internet/VPN, then try again.' : ''}`;
  }
}

// ============================================================
// GOOGLE AI (GEMINI) API
// ============================================================
const GOOGLE_VISION_MODELS = new Set(['gemini-2.5-pro','gemini-2.5-flash','gemini-2.5-flash-lite','gemini-2.0-flash','gemini-2.0-flash-lite','gemini-1.5-pro','gemini-1.5-flash','gemini-1.5-flash-8b','gemini-1.0-pro-vision']);
const GOOGLE_DEFAULT_VISION_MODEL = 'gemini-2.5-flash';
let googleModelCache: { models: string[]; visionModels: string[]; fetchedAt: number } | null = null;
const GOOGLE_MODEL_CACHE_TTL = 60 * 60 * 1000;

async function fetchGoogleModels(apiKey: string) {
  if (googleModelCache && Date.now() - googleModelCache.fetchedAt < GOOGLE_MODEL_CACHE_TTL) return { models: googleModelCache.models, visionModels: googleModelCache.visionModels };
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`, { signal: AbortSignal.timeout(15_000) }); if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json(); const allModels: string[] = []; const visionModels: string[] = [];
    for (const m of data.models || []) { const baseId = m.baseModelId || m.name?.replace('models/', ''); if (!baseId) continue; allModels.push(baseId); const methods = m.supportedGenerationMethods || []; if (methods.includes('generateContent')) { const isVision = !baseId.includes('embedding') && !baseId.includes('gemma') && !baseId.includes('lyria') && !baseId.includes('veo') && !baseId.includes('imagen') && !baseId.includes('transcribe') && !baseId.includes('tts'); if (isVision) visionModels.push(baseId); } }
    googleModelCache = { models: allModels, visionModels, fetchedAt: Date.now() }; console.log(`[Google] Fetched ${allModels.length} models, ${visionModels.length} vision-capable`); return { models: allModels, visionModels };
  } catch (e: any) { console.log('[Google] Model fetch failed:', e.message); return { models: Array.from(GOOGLE_VISION_MODELS), visionModels: Array.from(GOOGLE_VISION_MODELS) }; }
}

async function callGoogleAi(prompt: string, imageBase64?: string, imageType?: string, attempt = 0): Promise<string> {
  const { google } = CONFIG; if (google.apiKey === 'YOUR_GOOGLE_AI_API_KEY_HERE') return '⚠️ Google AI API key not set. Get free key at: https://aistudio.google.com/apikey';
  const { visionModels } = await fetchGoogleModels(google.apiKey); let effectiveModel = google.model; if (imageBase64 && !visionModels.includes(google.model)) effectiveModel = visionModels[0] || GOOGLE_DEFAULT_VISION_MODEL; if (attempt > 0) effectiveModel = effectiveModel === GOOGLE_DEFAULT_VISION_MODEL ? (visionModels.find(m => m !== effectiveModel) || effectiveModel) : GOOGLE_DEFAULT_VISION_MODEL;
  const relevantChunks = findRelevantChunks(prompt); let systemPrompt = 'You are a fast, accurate assistant. Read the question (and image, if any) carefully and answer it directly. Start with the final answer, then a brief explanation. Be concise and correct. Use plain text: do not use LaTeX, Markdown code fences, or heavy formatting. For multiple-choice questions, state the correct option letter and its text.'; if (relevantChunks.length > 0) { const context = relevantChunks.map(c => `[Page ${c.page}] ${c.text}`).join('\n\n---\n\n'); systemPrompt += `\n\nUse the following reference material from the uploaded PDF to answer:\n\n${context}\n\nIf the question is not covered by the reference material, say so and answer from general knowledge.`; }
  const contents = []; if (systemPrompt) { contents.push({ role: 'user', parts: [{ text: systemPrompt }] }); contents.push({ role: 'model', parts: [{ text: 'Understood. I will answer concisely and accurately.' }] }); } const userParts: any[] = [{ text: prompt || 'Read the question in this image and answer it.' }]; if (imageBase64) { const mimeType = imageType || 'image/jpeg'; const base64Data = imageBase64.replace(/^data:image\/[a-z]+;base64,/, ''); userParts.push({ inline_data: { mime_type: mimeType, data: base64Data } }); } contents.push({ role: 'user', parts: userParts });
  try {
    const response = await fetch(`${google.baseUrl}/models/${effectiveModel}:generateContent?key=${google.apiKey}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents, generationConfig: { maxOutputTokens: google.maxTokens, temperature: google.temperature, topP: google.topP } }), signal: AbortSignal.timeout(API_TIMEOUT_MS) });
    if (!response.ok) { const errText = await response.text(); if (attempt === 0 && (response.status === 503 || response.status === 504 || response.status === 429)) { await sleep(800); return callGoogleAi(prompt, imageBase64, imageType, 1); } throw new Error(`Google AI API ${response.status}: ${errText.slice(0, 300)}`); }
    const data = await response.json(); const content = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || ''; if (!content) return '⚠️ The model returned an empty response. Try again.'; console.log(`[Google] ${effectiveModel} → ${content.length} chars`); return content;
  } catch (error: any) {
    const detail = describeFetchError(error);
    const retryable = isRetryableNetworkError(error);
    console.log(`[Google] Error (attempt ${attempt}${retryable ? ', retryable' : ''}):`, detail);
    if (attempt === 0 && retryable) { await sleep(800); return callGoogleAi(prompt, imageBase64, imageType, 1); }
    const hint = /429|quota|exceeded/i.test(error.message)
      ? '\n\nGoogle AI quota exceeded — check your plan/billing, or switch model with Ctrl+Shift+M.'
      : retryable ? '\n\nNetwork error — check your internet/VPN, then try again.' : '';
    return `Error: ${detail}${hint}`;
  }
}

async function callAiApi(prompt: string, imageBase64?: string, imageType?: string, attempt = 0): Promise<string> {
  // `selectedModel` is the single source of truth for provider routing.
  if (isGoogleModelId(selectedModel)) {
    CONFIG.google.model = selectedModel;
    return callGoogleAi(prompt, imageBase64, imageType, attempt);
  }
  CONFIG.nim.model = selectedModel;
  return callNimApi(prompt, imageBase64, imageType, attempt);
}

// ============================================================
// OVERLAY WINDOW
// ============================================================
function createOverlayWindow(): BrowserWindow {
  const primaryDisplay = screen.getPrimaryDisplay(); const { width: screenWidth, height: screenHeight } = primaryDisplay.workAreaSize;
  const window = new BrowserWindow({
    width: CONFIG.window.width, height: CONFIG.window.height, minWidth: CONFIG.window.minWidth, minHeight: CONFIG.window.minHeight,
    // Created hidden, then shown through showOverlay() so the window becomes
    // visible only after stealth + content protection are applied.
    x: screenWidth - CONFIG.window.width - 20, y: 20, show: false, frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, focusable: false, hasShadow: false, roundedCorners: false, thickFrame: false,
    webPreferences: { preload: path.join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
  });
  // THE critical line: without this, every hotkey handler sees overlayWindow
  // as null and silently does nothing.
  overlayWindow = window;
  // The overlay is a self-contained HTML file. In development it must be
  // loaded straight from src/ (otherwise dist/renderer holds a stale copy);
  // production uses the copy emitted into dist/renderer at build time.
  const overlayHtml = app.isPackaged
    ? path.join(__dirname, '../renderer/index.html')
    : path.join(__dirname, '../../src/renderer/index.html');
  window.loadFile(overlayHtml);
  window.setContentProtection(true);
  const hwnd = window.getNativeWindowHandle(); if (hwnd) applyStealth(hwnd);
  window.on('close', (e) => { if (!(app as any).isQuitting) { e.preventDefault(); hideOverlay(); } });
  window.on('closed', () => { if (overlayWindow === window) overlayWindow = null; });
  window.webContents.on('did-fail-load', (e, code, desc) => console.error('[Overlay] Load failed:', code, desc));
  window.webContents.on('did-finish-load', () => console.log('[Overlay] Finished load'));
  return window;
}

function showOverlay(): void {
  if (!overlayWindow) return;
  if (!isOverlayVisible) { overlayWindow.showInactive(); isOverlayVisible = true; console.log('[showOverlay] Showing overlay via Electron'); }
  const hwnd = overlayWindow.getNativeWindowHandle(); if (hwnd) applyStealth(hwnd);
  updateTrayMenu();
}

function hideOverlay(): void {
  if (!overlayWindow) return;
  if (isOverlayVisible) { overlayWindow.hide(); isOverlayVisible = false; console.log('[hideOverlay] Hiding overlay via Electron'); }
  updateTrayMenu();
}

function toggleOverlay(): void { if (!overlayWindow) return; if (isOverlayVisible) hideOverlay(); else showOverlay(); }

function setClickThrough(enabled: boolean): void { clickThroughEnabled = enabled; if (overlayWindow) { const hwnd = overlayWindow.getNativeWindowHandle(); if (hwnd) applyStealth(hwnd); } updateTrayMenu(); }

function setGhostModeOverlay(enabled: boolean): void { setClickThrough(enabled); }

function setAutoShow(enabled: boolean): void { CONFIG.autoShow.enabled = enabled; if (enabled) startAutoShowMonitor(); else stopAutoShowMonitor(); updateTrayMenu(); }

function setStealth(enabled: boolean): void { CONFIG.stealth.enabled = enabled; if (enabled) startStealthMonitor(); else stopStealthMonitor(); updateTrayMenu(); }

function startAutoShowMonitor(): void { if (autoShowInterval) return; autoShowInterval = setInterval(() => { const wins = BrowserWindow.getAllWindows(); let browserActive = false; for (const w of wins) { if (w === overlayWindow) continue; const title = w.getTitle().toLowerCase(); if (CONFIG.autoShow.browserKeywords.some(k => title.includes(k))) { browserActive = true; break; } } if (browserActive && !wasBrowserFocused && !isOverlayVisible) showOverlay(); else if (!browserActive && wasBrowserFocused && isOverlayVisible && CONFIG.autoShow.hideOnBlur) hideOverlay(); wasBrowserFocused = browserActive; }, CONFIG.autoShow.pollInterval); }

function stopAutoShowMonitor(): void { if (autoShowInterval) { clearInterval(autoShowInterval); autoShowInterval = null; } }

function startStealthMonitor(): void { if (stealthInterval) return; stealthInterval = setInterval(() => { const processes = child_process.execSync('tasklist /fo csv /nh', { encoding: 'utf8' }).toLowerCase(); const sharing = CONFIG.stealth.screenShareProcesses.some(p => processes.includes(p.toLowerCase() + '.exe')); if (sharing !== wasScreenSharing) { wasScreenSharing = sharing; console.log('[Stealth] Screen sharing detected:', sharing); if (sharing && isOverlayVisible) { overlayWindow?.setContentProtection(true); captureProtectionApplied = true; console.log('[Stealth] Content protection re-enabled'); } } }, CONFIG.stealth.scanInterval); }

function stopStealthMonitor(): void { if (stealthInterval) { clearInterval(stealthInterval); stealthInterval = null; } }

// ============================================================
// TRAY
// ============================================================
function createTray(): void { const icon = nativeImage.createEmpty(); tray = new Tray(icon.resize({ width: 16, height: 16 })); updateTrayMenu(); }

function updateTrayMenu(): void {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: isOverlayVisible ? 'Hide Overlay' : 'Show Overlay', click: toggleOverlay, accelerator: CONFIG.hotkey },
    { type: 'separator' },
    { label: clickThroughEnabled ? 'Disable Ghost Mode' : 'Enable Ghost Mode', click: () => setGhostModeOverlay(!clickThroughEnabled) },
    { label: CONFIG.autoShow.enabled ? 'Disable Auto-Show' : 'Enable Auto-Show', click: () => setAutoShow(!CONFIG.autoShow.enabled) },
    { label: CONFIG.stealth.enabled ? 'Disable Stealth Monitor' : 'Enable Stealth Monitor', click: () => setStealth(!CONFIG.stealth.enabled) },
    { label: 'Next Model', click: cycleModel },
    { type: 'separator' },
    { label: `Model: ${selectedModel}`, enabled: false },
    { label: CONFIG.nim.apiKey !== 'YOUR_API_KEY_HERE' ? '✓ NVIDIA API Key' : '✗ NVIDIA API Key Missing', enabled: false },
    { label: googleConfigured() ? '✓ Google AI API Key' : '✗ Google AI API Key Missing', enabled: false },
    { type: 'separator' },
    {
      label: 'Open DevTools',
      click: () => {
        if (!overlayWindow) return;
        if (overlayWindow.webContents.isDevToolsOpened()) overlayWindow.webContents.closeDevTools();
        else overlayWindow.webContents.openDevTools({ mode: 'detach' });
      },
    },
    { label: 'Quit', click: () => { (app as any).isQuitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(`Undetectable AI Overlay — ${selectedModel} — ${clickThroughEnabled ? 'Ghost' : 'Normal'}`);
}

// ============================================================
// IPC HANDLERS
// ============================================================
function setupIpc(): void {
  ipcMain.handle('ai:chat', async (_e, prompt: string, imageBase64?: string, imageType?: string) => callAiApi(prompt, imageBase64, imageType));
  ipcMain.handle('clipboard:read', () => readClipboardPayload());
  ipcMain.handle('overlay:get-status', () => currentStatus());
  ipcMain.handle('overlay:toggle', () => { toggleOverlay(); return { visible: isOverlayVisible }; });
  ipcMain.handle('overlay:set-ghost', (_e, enabled: boolean) => { setGhostModeOverlay(enabled); return { ghostMode: clickThroughEnabled }; });
  ipcMain.handle('overlay:set-auto-show', (_e, enabled: boolean) => { setAutoShow(enabled); return { autoShow: CONFIG.autoShow.enabled }; });
  ipcMain.handle('overlay:set-stealth', (_e, enabled: boolean) => { setStealth(enabled); return { stealth: CONFIG.stealth.enabled }; });
  // Both setters write the same selected-model slot; the model id decides the provider.
  ipcMain.handle('nim:set-model', (_e, model: string) => { setSelectedModel(model); return { success: true, model: selectedModel }; });
  ipcMain.handle('nim:get-config', () => ({ model: selectedModel, apiConfigured: CONFIG.nim.apiKey !== 'YOUR_API_KEY_HERE' }));
  ipcMain.handle('google:set-model', (_e, model: string) => { setSelectedModel(model); return { success: true, model: selectedModel }; });
  ipcMain.handle('google:get-config', () => ({ model: CONFIG.google.model, apiConfigured: googleConfigured() }));
  ipcMain.handle('models:list', () => ({ success: true, current: selectedModel, models: modelCatalog() }));
  ipcMain.handle('models:cycle', () => { cycleModel(); return { success: true, model: selectedModel }; });
}

// ============================================================
// GLOBAL SHORTCUTS
// ============================================================
const registeredShortcuts: Record<string, boolean> = {};

function registerOne(accelerator: string, handler: () => void): void {
  try {
    const ok = globalShortcut.register(accelerator, handler);
    registeredShortcuts[accelerator] = ok;
    console.log(`[Shortcuts] ${ok ? 'OK  ' : 'FAIL'} ${accelerator}`);
  } catch (e: any) {
    registeredShortcuts[accelerator] = false;
    console.log(`[Shortcuts] THROW ${accelerator}: ${e.message}`);
  }
}

function registerShortcuts(): void {
  registerOne(CONFIG.hotkey, () => toggleOverlay());

  // Clipboard → AI. Send the payload to the renderer so it renders the
  // question, the answer, and auto-scrolls. Doing the AI call in the renderer
  // means the existing sendVoiceMessage() path is reused instead of a
  // second, unlistened 'ai:response' channel.
  registerOne('CommandOrControl+Shift+V', () => {
    const payload = readClipboardPayload();
    console.log('[Clipboard] hotkey fired:', payload ? (payload.imageBase64 ? 'image' : 'text') : 'empty');
    showOverlay();
    if (!payload) {
      pushToOverlay('clipboard-data', null);
      return;
    }
    pushToOverlay('clipboard-data', {
      text: payload.text ?? '',
      imageDataUrl: payload.imageBase64,
      imageType: payload.imageType,
    });
  });

  registerOne('CommandOrControl+Shift+X', () => setGhostModeOverlay(!clickThroughEnabled));
  registerOne('CommandOrControl+Shift+Z', () => toggleOverlay());

  // Cycle through available models (no DevTools needed).
  registerOne('CommandOrControl+Shift+M', () => cycleModel());

  // DevTools. Deliberately NOT bare F1/F2: global F1 steals the key from every
  // other app. Ctrl+Shift+D also works from the tray menu.
  registerOne('CommandOrControl+Shift+D', () => {
    if (!overlayWindow) return;
    if (overlayWindow.webContents.isDevToolsOpened()) overlayWindow.webContents.closeDevTools();
    else overlayWindow.webContents.openDevTools({ mode: 'detach' });
  });

  console.log('[Shortcuts] Registered:', JSON.stringify(registeredShortcuts));
}

// ============================================================
// APP LIFECYCLE
// ============================================================
app.whenReady().then(() => {
  setupIpc();
  createOverlayWindow();
  createTray();
  registerShortcuts();
  startHttpServer();
  showOverlay(); // starts visible; stealth + capture protection are already applied
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) { createOverlayWindow(); showOverlay(); }
    else showOverlay();
  });
});

app.on('will-quit', () => { stopAutoShowMonitor(); stopStealthMonitor(); stopHttpServer(); globalShortcut.unregisterAll(); });

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) app.quit();
else app.on('second-instance', () => { if (overlayWindow) { if (isOverlayVisible) hideOverlay(); else showOverlay(); } });