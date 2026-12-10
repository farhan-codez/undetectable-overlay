import { app, BrowserWindow, globalShortcut, screen, ipcMain, nativeImage, clipboard, Tray, Menu } from 'electron';
import * as path from 'path';
import * as child_process from 'child_process';
import robot from 'robotjs';

// ============================================================
// HTTP API SERVER - runs in plain Node.js child process
// Electron 28+ sandbox prevents main/utility process from binding ports on Windows
// ============================================================
let httpServerProcess: child_process.ChildProcess | null = null;
const pendingRequests = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
let requestId = 0;

function startHttpServer(): void {
  if (httpServerProcess) return;
  
  // In dev: __dirname = dist/main, source at ../../src/http-server.mjs
  // In prod: __dirname = dist/main, source at ../http-server.mjs (copied)
  const isDev = process.env.NODE_ENV === 'development';
  const serverEntry = isDev 
    ? path.join(__dirname, '../../src/http-server.mjs')
    : path.join(__dirname, '../http-server.mjs');
  httpServerProcess = child_process.fork(serverEntry, [], {
    env: { ...process.env, NODE_ENV: process.env.NODE_ENV || 'development', PORT: '5174' },
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  });
  
  httpServerProcess.on('spawn', () => {
    console.log('[HTTP] Child process spawned, pid:', httpServerProcess?.pid);
  });
  
  httpServerProcess.on('message', (msg: any) => {
    if (msg?.event === 'ready') {
      console.log('[HTTP] API server ready on port', msg.port);
    } else if (msg?.type === 'response' && msg.requestId) {
      const pending = pendingRequests.get(msg.requestId);
      if (pending) { pendingRequests.delete(msg.requestId); if (msg.error) pending.reject(new Error(msg.error)); else pending.resolve(msg.data); }
    } else if (msg?.type === 'forward-to-main') {
      handleHttpChildEvent(msg);
    }
  });
  
  httpServerProcess.on('error', (err) => console.error('[HTTP] Child process error:', err));
  httpServerProcess.on('exit', (code, signal) => { console.log('[HTTP] Child process exited:', code, signal); httpServerProcess = null; });
  httpServerProcess.stderr?.on('data', (data) => console.error('[HTTP] Child stderr:', data.toString()));
  httpServerProcess.stdout?.on('data', (data) => console.log('[HTTP] Child stdout:', data.toString()));
  
  setTimeout(() => {
    if (httpServerProcess) {
      httpServerProcess.send({ type: 'config', config: { nim: CONFIG.nim, google: CONFIG.google } });
    }
  }, 500);
}

function stopHttpServer(): void {
  if (httpServerProcess) { httpServerProcess.kill(); httpServerProcess = null; }
}

function sendToHttpChild(event: string, data: any): Promise<any> {
  if (!httpServerProcess) return Promise.reject(new Error('HTTP server not running'));
  const id = ++requestId;
  return new Promise((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject });
    httpServerProcess!.send({ event, data, requestId: id });
    setTimeout(() => { if (pendingRequests.has(id)) { pendingRequests.delete(id); reject(new Error('HTTP child timeout')); } }, 10000);
  });
}

function handleHttpChildEvent(msg: any): void {
  const { event, data, requestId } = msg;
  let responseData: any = null;
  let responseError: string | null = null;
  
  try {
    switch (event) {
      case 'get-status':
        responseData = {
          visible: isOverlayVisible,
          ghostMode: clickThroughEnabled,
          autoShow: CONFIG.autoShow.enabled,
          stealth: CONFIG.stealth.enabled,
          screenSharing: wasScreenSharing,
          captureProtection: captureProtectionApplied,
          model: CONFIG.nim.model,
          apiConfigured: CONFIG.nim.apiKey !== 'YOUR_API_KEY_HERE',
          googleApiConfigured: CONFIG.google.apiKey !== 'YOUR_GOOGLE_AI_API_KEY_HERE',
          hotkey: CONFIG.hotkey,
          hotkeyRegistered: globalShortcut.isRegistered(CONFIG.hotkey),
        };
        break;
      case 'overlay:toggle': toggleOverlay(); responseData = { visible: isOverlayVisible }; break;
      case 'overlay:ghost': setGhostModeOverlay(data?.enabled ?? !clickThroughEnabled); responseData = { ghostMode: clickThroughEnabled }; break;
      case 'overlay:auto-show': setAutoShow(data?.enabled ?? !CONFIG.autoShow.enabled); responseData = { autoShow: CONFIG.autoShow.enabled }; break;
      case 'overlay:stealth': setStealth(data?.enabled ?? !CONFIG.stealth.enabled); responseData = { stealth: CONFIG.stealth.enabled }; break;
      case 'app:quit': app.isQuitting = true; app.quit(); responseData = { success: true }; break;
      default: responseError = `Unknown event: ${event}`;
    }
  } catch (e: any) { responseError = e.message; }
  
  if (httpServerProcess) {
    httpServerProcess.send({ type: 'response', requestId, data: responseData, error: responseError });
  }
}

function notifyHttpServerModelChange(model: string) {
  if (httpServerProcess) {
    httpServerProcess.send({ type: 'config', config: { nim: { ...CONFIG.nim, model } } });
  }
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
    if (clipboard.availableFormats().includes('image/png') || clipboard.availableFormats().includes('image/jpeg')) {
      const img = clipboard.readImage();
      if (!img.isEmpty()) {
        const png = img.toPNG();
        let base64 = png.toString('base64');
        if (img.getSize().width > MAX_IMAGE_DIM || img.getSize().height > MAX_IMAGE_DIM) {
          const sharp = require('sharp');
          const resized = sharp(png).resize(MAX_IMAGE_DIM, MAX_IMAGE_DIM, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: Math.round(IMAGE_QUALITY * 100) }).toBuffer();
          base64 = resized.toString('base64');
        }
        return { imageBase64: `data:image/jpeg;base64,${base64}`, imageType: 'image/jpeg' };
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
    const response = await fetch(`${nim.baseUrl}/chat/completions`, { method: 'POST', headers: { 'Authorization': `Bearer ${nim.apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: effectiveModel, messages, max_tokens: nim.maxTokens, temperature: nim.temperature, top_p: nim.topP }) });
    if (!response.ok) { const errText = await response.text(); if (attempt === 0 && (response.status === 503 || response.status === 504 || response.status === 429)) return callNimApi(prompt, imageBase64, imageType, 1); throw new Error(`NIM API ${response.status}: ${errText}`); }
    const data = await response.json(); const content = (data.choices?.[0]?.message?.content || '').trim(); if (!content) return '⚠️ The model returned an empty response. Try again.'; console.log(`[NIM] ${effectiveModel} → ${content.length} chars`); return content;
  } catch (error: any) { if (attempt === 0 && (error.code === 'ETIMEDOUT' || error.code === 'ECONNRESET' || error.message.includes('timeout'))) return callNimApi(prompt, imageBase64, imageType, 1); console.log('[NIM] Error:', error.message); return `Error: ${error.message}`; }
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
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`); if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json(); const allModels: string[] = []; const visionModels: string[] = [];
    for (const m of data.models || []) { const baseId = m.baseModelId || m.name?.replace('models/', ''); if (!baseId) continue; allModels.push(baseId); const methods = m.supportedGenerationMethods || []; if (methods.includes('generateContent')) { const isVision = !baseId.includes('embedding') && !baseId.includes('gemma') && !baseId.includes('lyria') && !baseId.includes('veo') && !baseId.includes('imagen') && !baseId.includes('transcribe') && !baseId.includes('tts'); if (isVision) visionModels.push(baseId); } }
    googleModelCache = { models: allModels, visionModels, fetchedAt: Date.now() }; console.log(`[Google] Fetched ${allModels.length} models, ${visionModels.length} vision-capable`); return { models: allModels, visionModels };
  } catch (e: any) { console.log('[Google] Model fetch failed:', e.message); return { models: Array.from(GOOGLE_VISION_MODELS), visionModels: Array.from(GOOGLE_VISION_MODELS) }; }
}

async function callGoogleAi(prompt: string, imageBase64?: string, imageType?: string, attempt = 0): Promise<string> {
  const { google } = CONFIG; if (google.apiKey === 'YOUR_GOOGLE_AI_API_KEY_HERE') return '⚠️ Google AI API key not set. Get free key at: https://aistudio.google.com/apikey';
  const { visionModels } = await fetchGoogleModels(google.apiKey); let effectiveModel = google.model; if (imageBase64 && !visionModels.includes(google.model)) effectiveModel = visionModels[0] || GOOGLE_DEFAULT_VISION_MODEL; if (attempt > 0) effectiveModel = visionModels.find(m => m !== effectiveModel) || GOOGLE_DEFAULT_VISION_MODEL;
  const relevantChunks = findRelevantChunks(prompt); let systemPrompt = 'You are a fast, accurate assistant. Read the question (and image, if any) carefully and answer it directly. Start with the final answer, then a brief explanation. Be concise and correct. Use plain text: do not use LaTeX, Markdown code fences, or heavy formatting. For multiple-choice questions, state the correct option letter and its text.'; if (relevantChunks.length > 0) { const context = relevantChunks.map(c => `[Page ${c.page}] ${c.text}`).join('\n\n---\n\n'); systemPrompt += `\n\nUse the following reference material from the uploaded PDF to answer:\n\n${context}\n\nIf the question is not covered by the reference material, say so and answer from general knowledge.`; }
  const contents = []; if (systemPrompt) { contents.push({ role: 'user', parts: [{ text: systemPrompt }] }); contents.push({ role: 'model', parts: [{ text: 'Understood. I will answer concisely and accurately.' }] }); } const userParts: any[] = [{ text: prompt || 'Read the question in this image and answer it.' }]; if (imageBase64) { const mimeType = imageType || 'image/jpeg'; const base64Data = imageBase64.replace(/^data:image\/[a-z]+;base64,/, ''); userParts.push({ inline_data: { mime_type: mimeType, data: base64Data } }); } contents.push({ role: 'user', parts: userParts });
  try {
    const response = await fetch(`${google.baseUrl}/models/${effectiveModel}:generateContent?key=${google.apiKey}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents, generationConfig: { maxOutputTokens: google.maxTokens, temperature: google.temperature, topP: google.topP } }) });
    if (!response.ok) { const errText = await response.text(); if (attempt === 0 && (response.status === 503 || response.status === 504 || response.status === 429)) return callGoogleAi(prompt, imageBase64, imageType, 1); throw new Error(`Google AI API ${response.status}: ${errText}`); }
    const data = await response.json(); const content = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || ''; if (!content) return '⚠️ The model returned an empty response. Try again.'; console.log(`[Google] ${effectiveModel} → ${content.length} chars`); return content;
  } catch (error: any) { if (attempt === 0 && (error.code === 'ETIMEDOUT' || error.code === 'ECONNRESET' || error.message.includes('timeout'))) return callGoogleAi(prompt, imageBase64, imageType, 1); console.log('[Google] Error:', error.message); return `Error: ${error.message}`; }
}

async function callAiApi(prompt: string, imageBase64?: string, imageType?: string, attempt = 0): Promise<string> {
  const selectedModel = CONFIG.nim.model; const isGoogleModel = selectedModel.startsWith('gemini-') || selectedModel.startsWith('google/');
  if (isGoogleModel) { const originalModel = CONFIG.google.model; CONFIG.google.model = selectedModel; const result = await callGoogleAi(prompt, imageBase64, imageType, attempt); CONFIG.google.model = originalModel; return result; } else { return callNimApi(prompt, imageBase64, imageType, attempt); }
}

// ============================================================
// OVERLAY WINDOW
// ============================================================
function createOverlayWindow(): BrowserWindow {
  const primaryDisplay = screen.getPrimaryDisplay(); const { width: screenWidth, height: screenHeight } = primaryDisplay.workAreaSize;
  const window = new BrowserWindow({
    width: CONFIG.window.width, height: CONFIG.window.height, minWidth: CONFIG.window.minWidth, minHeight: CONFIG.window.minHeight,
    x: screenWidth - CONFIG.window.width - 20, y: 20, show: true, frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, focusable: false, hasShadow: false, roundedCorners: false, thickFrame: false,
    webPreferences: { preload: path.join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
  });
  window.loadFile(path.join(__dirname, '../renderer/index.html'));
  window.setContentProtection(true);
  const hwnd = window.getNativeWindowHandle(); if (hwnd) applyStealth(hwnd);
  window.on('close', (e) => { if (!app.isQuitting) { e.preventDefault(); hideOverlay(); } });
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

function toggleOverlay(): void { if (isOverlayVisible) hideOverlay(); else showOverlay(); }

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
  const ghostStatus = clickThroughEnabled ? '👻 Ghost (Click-Through)' : '🖱️ Clickable';
  const menu = Menu.buildFromTemplate([
    { label: isOverlayVisible ? 'Hide Overlay' : 'Show Overlay', click: toggleOverlay, accelerator: CONFIG.hotkey },
    { type: 'separator' },
    { label: clickThroughEnabled ? 'Disable Ghost Mode' : 'Enable Ghost Mode', click: () => setGhostModeOverlay(!clickThroughEnabled) },
    { label: CONFIG.autoShow.enabled ? 'Disable Auto-Show' : 'Enable Auto-Show', click: () => setAutoShow(!CONFIG.autoShow.enabled) },
    { label: CONFIG.stealth.enabled ? 'Disable Stealth Monitor' : 'Enable Stealth Monitor', click: () => setStealth(!CONFIG.stealth.enabled) },
    { type: 'separator' },
    { label: `Model: ${CONFIG.nim.model}`, enabled: false },
    { label: CONFIG.nim.apiKey !== 'YOUR_API_KEY_HERE' ? '✓ NVIDIA API Key' : '✗ NVIDIA API Key Missing', enabled: false },
    { label: CONFIG.google.apiKey !== 'YOUR_GOOGLE_AI_API_KEY_HERE' ? '✓ Google AI API Key' : '✗ Google AI API Key Missing', enabled: false },
    { type: 'separator' }, { label: 'Quit', click: () => { app.isQuitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(`Undetectable AI Overlay - ${clickThroughEnabled ? 'Ghost' : 'Normal'} | ${CONFIG.stealth.enabled ? 'Stealth On' : 'Stealth Off'}`);
}

// ============================================================
// IPC HANDLERS
// ============================================================
function setupIpc(): void {
  ipcMain.handle('ai:chat', async (_e, prompt: string, imageBase64?: string, imageType?: string) => callAiApi(prompt, imageBase64, imageType));
  ipcMain.handle('clipboard:read', () => readClipboardPayload());
  ipcMain.handle('overlay:get-status', () => ({ visible: isOverlayVisible, ghostMode: clickThroughEnabled, autoShow: CONFIG.autoShow.enabled, stealth: CONFIG.stealth.enabled, screenSharing: wasScreenSharing, captureProtection: captureProtectionApplied, model: CONFIG.nim.model, apiConfigured: CONFIG.nim.apiKey !== 'YOUR_API_KEY_HERE', googleApiConfigured: CONFIG.google.apiKey !== 'YOUR_GOOGLE_AI_API_KEY_HERE', hotkey: CONFIG.hotkey, hotkeyRegistered: globalShortcut.isRegistered(CONFIG.hotkey) }));
  ipcMain.handle('overlay:toggle', () => { toggleOverlay(); return { visible: isOverlayVisible }; });
  ipcMain.handle('overlay:set-ghost', (_e, enabled: boolean) => { setGhostModeOverlay(enabled); return { ghostMode: clickThroughEnabled }; });
  ipcMain.handle('overlay:set-auto-show', (_e, enabled: boolean) => { setAutoShow(enabled); return { autoShow: CONFIG.autoShow.enabled }; });
  ipcMain.handle('overlay:set-stealth', (_e, enabled: boolean) => { setStealth(enabled); return { stealth: CONFIG.stealth.enabled }; });
  ipcMain.handle('nim:set-model', (_e, model: string) => { CONFIG.nim.model = model; notifyHttpServerModelChange(model); return { success: true, model }; });
  ipcMain.handle('nim:get-config', () => ({ model: CONFIG.nim.model, apiConfigured: CONFIG.nim.apiKey !== 'YOUR_API_KEY_HERE' }));
  ipcMain.handle('google:set-model', (_e, model: string) => { CONFIG.google.model = model; return { success: true, model }; });
  ipcMain.handle('google:get-config', () => ({ model: CONFIG.google.model, apiConfigured: CONFIG.google.apiKey !== 'YOUR_GOOGLE_AI_API_KEY_HERE' }));
}

// ============================================================
// GLOBAL SHORTCUTS
// ============================================================
function registerShortcuts(): void {
  globalShortcut.register(CONFIG.hotkey, () => toggleOverlay());
  globalShortcut.register('CommandOrControl+Shift+V', () => { const payload = readClipboardPayload(); if (!payload) return; if (payload.imageBase64) { callAiApi('What do you see? Be brief.', payload.imageBase64, payload.imageType).then(r => { if (overlayWindow) overlayWindow.webContents.send('ai:response', r); }); } else if (payload.text) { callAiApi(payload.text).then(r => { if (overlayWindow) overlayWindow.webContents.send('ai:response', r); }); } });
  globalShortcut.register('CommandOrControl+Shift+X', () => setGhostModeOverlay(!clickThroughEnabled));
  globalShortcut.register('CommandOrControl+Shift+Z', () => toggleOverlay());
  globalShortcut.register('F1', () => { if (overlayWindow) overlayWindow.webContents.openDevTools({ mode: 'detach' }); });
  globalShortcut.register('F2', () => { if (overlayWindow) overlayWindow.webContents.closeDevTools(); });
  console.log('[Shortcuts] All registered: Toggle(Space), Clipboard(V-no-show), Ghost(X), Toggle(Z), Debug(F1,F2)');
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
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createOverlayWindow(); });
});

app.on('will-quit', () => { stopAutoShowMonitor(); stopStealthMonitor(); stopHttpServer(); globalShortcut.unregisterAll(); });

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) app.quit();
else app.on('second-instance', () => { if (overlayWindow) { if (isOverlayVisible) hideOverlay(); else showOverlay(); } });