import { app, BrowserWindow, globalShortcut, screen, ipcMain, nativeImage, clipboard, Tray, Menu } from 'electron';
import * as path from 'path';
import * as child_process from 'child_process';
import * as http from 'http';
import robot from 'robotjs';

// ============================================================
// HTTP API SERVER for Web UI (localhost:5173)
// ============================================================
let httpServer: http.Server | null = null;

function startHttpServer(): void {
  if (httpServer) return;
  
  httpServer = http.createServer(async (req, res) => {
    // CORS headers
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Content-Type', 'application/json');
    
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    
    const url = new URL(req.url || '', `http://localhost:5173`);
    const pathname = url.pathname;
    
    try {
      const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB
      let body = '';
      let received = 0;
      for await (const chunk of req) {
        received += chunk.length;
        if (received > MAX_BODY_BYTES) {
          res.writeHead(413);
          res.end(JSON.stringify({ success: false, error: 'Request body too large' }));
          req.destroy();
          return;
        }
        body += chunk;
      }
      const data = body ? JSON.parse(body) : {};
      
      let result: any = { success: false, error: 'Not found' };
      
      switch (pathname) {
        case '/api/status':
          result = {
            success: true,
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
          
        case '/api/overlay/toggle':
          toggleOverlay();
          result = { success: true, visible: isOverlayVisible };
          break;
          
        case '/api/overlay/ghost':
          setGhostModeOverlay(data.enabled ?? !clickThroughEnabled);
          result = { success: true, ghostMode: clickThroughEnabled };
          break;
          
        case '/api/overlay/auto-show':
          setAutoShow(data.enabled ?? !CONFIG.autoShow.enabled);
          result = { success: true, autoShow: CONFIG.autoShow.enabled };
          break;
          
        case '/api/overlay/stealth':
          setStealth(data.enabled ?? !CONFIG.stealth.enabled);
          result = { success: true, stealth: CONFIG.stealth.enabled };
          break;
          
        case '/api/model':
          if (req.method === 'GET') {
            result = { success: true, model: CONFIG.nim.model };
          } else {
            CONFIG.nim.model = data.model || CONFIG.nim.model;
            result = { success: true, model: CONFIG.nim.model };
          }
          break;
          
        case '/api/quit':
          app.isQuitting = true;
          app.quit();
          result = { success: true };
          break;
          
        case '/api/debug/window':
          if (overlayWindow) {
            const bounds = overlayWindow.getBounds();
            const hwnd = overlayWindow.getNativeWindowHandle();
            const visible = overlayWindow.isVisible();
            const focused = overlayWindow.isFocused();
            result = { success: true, bounds, hwnd: hwnd ? hwnd.toString() : null, visible, focused, isOverlayVisible };
          } else {
            result = { success: false, error: 'No overlay window' };
          }
          break;
          
        case '/api/debug/force-visible':
          if (overlayWindow) {
            // Force a visible background and ensure window is shown
            overlayWindow.webContents.executeJavaScript(`
              document.body.style.background = '#ff0000';
              document.body.style.opacity = '1';
            `);
            showOverlay();
            result = { success: true, message: 'Forced red background + show' };
          } else {
            result = { success: false, error: 'No overlay window' };
          }
          break;
          
        case '/api/debug/force-solid':
          if (overlayWindow) {
            const hwnd = overlayWindow.getNativeWindowHandle();
            if (hwnd) {
              const hwndStr = '0x' + (Buffer.isBuffer(hwnd) ? hwnd.toString('hex') : hwnd.toString(16));
              console.log('[Debug] force-solid: hwnd=', hwndStr);
              // Remove TRANSPARENT, keep LAYERED but set alpha to 255 (opaque)
              const script = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WinAPI {
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr", SetLastError = true)]
  public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr", SetLastError = true)]
  public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetLayeredWindowAttributes(IntPtr hWnd, uint crKey, byte bAlpha, uint dwFlags);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
$hwndStr = "${hwndStr}".TrimStart('0x')
$hwnd = [IntPtr]::new([Convert]::ToInt64($hwndStr, 16))
$GWL_EXSTYLE = -20
$WS_EX_TRANSPARENT = 0x00000020
$WS_EX_LAYERED = 0x00080000
$WS_EX_TOPMOST = 0x00000008
$LWA_ALPHA = 0x00000002
$HWND_TOPMOST = [IntPtr](-1)
$SWP_NOSIZE = 0x0001
$SWP_NOACTIVATE = 0x0010
$SW_SHOW = 5

$exStyle = [WinAPI]::GetWindowLongPtr($hwnd, $GWL_EXSTYLE)
# Remove TRANSPARENT and LAYERED entirely - make it a normal opaque window
$newStyle = $exStyle.ToInt64() -band (-bnot $WS_EX_TRANSPARENT) -band (-bnot $WS_EX_LAYERED)
[WinAPI]::SetWindowLongPtr($hwnd, $GWL_EXSTYLE, [IntPtr]$newStyle) | Out-Null
# Ensure TOPMOST
[WinAPI]::SetWindowPos($hwnd, $HWND_TOPMOST, 0, 0, 0, 0, $SWP_NOMOVE -bor $SWP_NOSIZE -bor $SWP_NOACTIVATE) | Out-Null
# Move to center of primary screen as fallback
$screen = Add-Type -AssemblyName System.Windows.Forms; $scr = [System.Windows.Forms.Screen]::PrimaryScreen; $x = ($scr.WorkingArea.Width - 800) / 2; $y = ($scr.WorkingArea.Height - 600) / 2
[WinAPI]::SetWindowPos($hwnd, $HWND_TOPMOST, $x, $y, 800, 600, $SWP_NOACTIVATE) | Out-Null
# Force show and bring to front
[WinAPI]::ShowWindow($hwnd, $SW_SHOW) | Out-Null
[WinAPI]::SetForegroundWindow($hwnd) | Out-Null
Write-Host "[Win32] BIG RED OPAQUE window at $x,$y (normal, no layered, no transparent)"
`;
              runPowerShell(script).then(r => console.log('[Debug] force-solid PS result:', r.output));
            }
            overlayWindow.webContents.executeJavaScript(`
              document.body.style.background = '#ff0000';
              document.body.style.opacity = '1';
              document.body.style.width = '800px';
              document.body.style.height = '600px';
            `);
            showOverlay();
            result = { success: true, message: 'Forced BIG RED opaque window at screen center (no layered, no transparent)' };
          } else {
            result = { success: false, error: 'No overlay window' };
          }
          break;
          
        case '/api/debug/test-window':
          // Create a completely fresh BrowserWindow using Electron's normal show()
          const { BrowserWindow } = require('electron');
          console.log('[Debug] Creating test window...');
          const testWin = new BrowserWindow({
            width: 800,
            height: 600,
            x: 100,
            y: 100,
            title: 'TEST WINDOW',
            show: false, // We'll show manually
            frame: true,
            webPreferences: { nodeIntegration: false, contextIsolation: true }
          });
          testWin.loadURL('data:text/html,<html><body style="background:#00ffff;margin:0"><h1 style="color:#000;font-family:sans-serif;text-align:center;margin-top:200px">TEST WINDOW - IF YOU SEE THIS, ELECTRON WINDOWS WORK</h1></body></html>');
          testWin.once('ready-to-show', () => {
            console.log('[Debug] Test window ready-to-show, calling show()...');
            testWin.show();
            testWin.focus();
            console.log('[Debug] Test window shown, bounds:', testWin.getBounds(), 'visible:', testWin.isVisible());
          });
          testWin.webContents.on('did-fail-load', (e, code, desc) => {
            console.error('[Debug] Test window load failed:', code, desc);
          });
          testWin.webContents.on('did-finish-load', () => {
            console.log('[Debug] Test window finished load');
          });
          result = { success: true, message: 'Created separate test window at 100,100' };
          break;

        case '/api/debug/ai-chat':
          // Test AI chat with image (for verifying downscaling + retry)
          if (data.imageBase64) {
            const response = await callAiApi(data.prompt || 'What do you see? Be brief.', data.imageBase64, data.imageType || 'image/png');
            result = { success: true, response };
          } else {
            result = { success: false, error: 'imageBase64 required' };
          }
          break;
          
        case '/api/pdf/upload':
          if (req.method !== 'POST') {
            result = { success: false, error: 'POST required' };
            break;
          }
          // Expect JSON: { filename, pages: [{ page, text }] }
          if (!Array.isArray(data.pages) || !data.filename) {
            result = { success: false, error: 'pages and filename required' };
            break;
          }
          try {
            result = handlePDFUpload(data.pages, data.filename);
          } catch (e: any) {
            console.error('[HTTP] PDF upload error:', e);
            result = { success: false, error: e.message };
          }
          break;
          
        case '/api/pdf/status':
          result = { success: true, ...getPDFStatus() };
          break;
          
        case '/api/pdf/clear':
          clearPDF();
          result = { success: true, message: 'PDF cleared' };
          break;
          
        case '/api/pdf/test':
          // Test query with current PDF context
          if (!data.query) {
            result = { success: false, error: 'query required' };
            break;
          }
          const chunks = findRelevantChunks(data.query);
          result = { success: true, chunks: chunks.map(c => ({ page: c.page, preview: c.text.slice(0, 200) })) };
          break;
          
        default:
          res.writeHead(404);
          res.end(JSON.stringify({ success: false, error: 'Not found' }));
          return;
      }
      
      res.writeHead(200);
      res.end(JSON.stringify(result));
    } catch (error: any) {
      res.writeHead(500);
      res.end(JSON.stringify({ success: false, error: error.message }));
    }
  });
  
  // Bind to loopback only — the settings API must not be reachable from the LAN.
  httpServer.listen(5174, '127.0.0.1', () => {
    console.log('[HTTP] API server running on http://localhost:5174');
  });
  
  httpServer.on('error', (err) => {
    console.error('[HTTP] Server error:', err);
  });
}

function stopHttpServer(): void {
  if (httpServer) {
    httpServer.close();
    httpServer = null;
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
    focusable: false,        // CRITICAL: Window should never be focusable
    hasShadow: false,
    roundedCorners: false,
    thickFrame: false,
  },
  hotkey: 'CommandOrControl+Shift+Space',
  // Show the overlay as soon as the window is ready. The reveal still goes
  // through Win32 SW_SHOWNOACTIVATE, which was verified not to steal focus.
  showOnStart: false,
  
  autoShow: {
    enabled: false,           // DISABLED by default - prevents unexpected focus events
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
    // Reasoning models spend most of the budget on hidden chain-of-thought.
    // 1024 was too small: many answers came back empty (finish_reason=length).
    maxTokens: 4096,
    temperature: 0.7,
    topP: 0.95,
  },
  google: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-1.5-flash',
    apiKey: process.env.GOOGLE_AI_API_KEY || 'YOUR_GOOGLE_AI_API_KEY_HERE',
    maxTokens: 4096,
    temperature: 0.7,
    topP: 0.95,
  },
};

// ============================================================
// WIN32 CONSTANTS (match Aura-AI exactly)
// ============================================================
const WIN32 = {
  // ShowWindow commands
  SW_HIDE: 0,
  SW_SHOW: 5,
  SW_SHOWNOACTIVATE: 4,        // CRITICAL: Show without focus
  SW_MINIMIZE: 6,
  
  // Window styles
  GWL_EXSTYLE: -20,
  WS_EX_LAYERED: 0x00080000,
  WS_EX_TOPMOST: 0x00000008,
  WS_EX_TOOLWINDOW: 0x00000080,    // Hide from Alt+Tab & taskbar
  WS_EX_NOACTIVATE: 0x08000000,    // Never steal focus
  WS_EX_TRANSPARENT: 0x00000020,   // Click-through (ghost mode)
  
  // SetWindowPos flags
  HWND_TOPMOST: -1,
  SWP_NOMOVE: 0x0002,
  SWP_NOSIZE: 0x0001,
  SWP_NOACTIVATE: 0x0010,
  SWP_NOZORDER: 0x0004,
  SWP_SHOWWINDOW: 0x0040,
  
  // DWM
  DWMWA_EXCLUDED_FROM_CAPTURE: 20,
};

// ============================================================
// STATE
// ============================================================
let overlayWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isOverlayVisible = false;
let clickThroughEnabled = false;     // Ghost mode (click-through) - OFF by default (no lag)
let autoShowInterval: NodeJS.Timer | null = null;
let stealthInterval: NodeJS.Timer | null = null;
let lastActiveWindow = '';
let wasBrowserFocused = false;
let wasScreenSharing = false;
let captureProtectionApplied = false;

// ============================================================
// WIN32 API via PowerShell (no native compilation needed)
// ============================================================
function runPowerShell(script: string): Promise<{ success: boolean; output: string }> {
  return new Promise((resolve) => {
    const fs = require('fs');
    const os = require('os');
    const tmpPath = path.join(os.tmpdir(), `win32-${Date.now()}.ps1`);
    
    try {
      fs.writeFileSync(tmpPath, script);
      const result = child_process.execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${tmpPath}"`, {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 5000,
        encoding: 'utf8',
      });
      fs.unlinkSync(tmpPath);
      resolve({ success: true, output: result.toString() });
    } catch (error: any) {
      try { fs.unlinkSync(tmpPath); } catch {}
      resolve({ 
        success: false, 
        output: error.stdout?.toString() || error.stderr?.toString() || error.message 
      });
    }
  });
}

function applyWindowStyles(hwnd: string): Promise<void> {
  const script = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WinAPI {
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr", SetLastError = true)]
  public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);
  
  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr", SetLastError = true)]
  public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);
  
  [DllImport("user32.dll", SetLastError = true)]
  public static extern IntPtr SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);
}
"@
$hwndStr = "${hwnd}".TrimStart('0x')
$hwnd = [IntPtr]::new([Convert]::ToInt64($hwndStr, 16))
$GWL_EXSTYLE = -20

$WS_EX_NOACTIVATE = 0x08000000
$WS_EX_LAYERED = 0x00080000
$WS_EX_TOPMOST = 0x00000008
$WS_EX_TOOLWINDOW = 0x00000080
$WS_EX_TRANSPARENT = 0x00000020

$HWND_TOPMOST = [IntPtr](-1)
$SWP_NOMOVE = 0x0002
$SWP_NOSIZE = 0x0001
$SWP_NOACTIVATE = 0x0010
$SWP_NOZORDER = 0x0004

# Get current style
$exStyle = [WinAPI]::GetWindowLongPtr($hwnd, $GWL_EXSTYLE)

# Apply stealth styles: NOACTIVATE | LAYERED | TOPMOST | TOOLWINDOW | TRANSPARENT
$newStyle = $exStyle.ToInt64() -bor $WS_EX_NOACTIVATE -bor $WS_EX_LAYERED -bor $WS_EX_TOPMOST -bor $WS_EX_TOOLWINDOW -bor $WS_EX_TRANSPARENT
[WinAPI]::SetWindowLongPtr($hwnd, $GWL_EXSTYLE, [IntPtr]$newStyle) | Out-Null

# Ensure topmost without activating
[WinAPI]::SetWindowPos($hwnd, $HWND_TOPMOST, 0, 0, 0, 0, $SWP_NOMOVE -bor $SWP_NOSIZE -bor $SWP_NOACTIVATE -bor $SWP_NOZORDER) | Out-Null

# NOTE: Screen-capture exclusion is applied from the Electron main process via
# BrowserWindow.setContentProtection(true) -> SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE).
# It must run in the process that owns the window; this PowerShell helper is a
# separate process and cannot set affinity on our window, so it is not done here.
Write-Host "[Win32] Stealth styles applied successfully"
`;
  
  return runPowerShell(script);
}

function showWindowStealth(hwnd: string): Promise<void> {
  // Use SW_SHOWNOACTIVATE (4) - CRITICAL: show WITHOUT focus
  const script = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WinAPI {
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
$hwndStr = "${hwnd}".TrimStart('0x')
$hwnd = [IntPtr]::new([Convert]::ToInt64($hwndStr, 16))
$SW_SHOWNOACTIVATE = 4
[WinAPI]::ShowWindow($hwnd, $SW_SHOWNOACTIVATE) | Out-Null
Write-Host "[Win32] Window shown via SW_SHOWNOACTIVATE (no focus)"
`;
  return runPowerShell(script);
}

function hideWindowStealth(hwnd: string): Promise<void> {
  const script = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WinAPI {
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
$hwndStr = "${hwnd}".TrimStart('0x')
$hwnd = [IntPtr]::new([Convert]::ToInt64($hwndStr, 16))
$SW_HIDE = 0
[WinAPI]::ShowWindow($hwnd, $SW_HIDE) | Out-Null
Write-Host "[Win32] Window hidden via SW_HIDE"
`;
  return runPowerShell(script);
}

function moveWindowStealth(hwnd: string, x: number, y: number): Promise<void> {
  const script = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WinAPI {
  [DllImport("user32.dll", SetLastError = true)]
  public static extern IntPtr SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
}
"@
$hwndStr = "${hwnd}".TrimStart('0x')
$hwnd = [IntPtr]::new([Convert]::ToInt64($hwndStr, 16))
$SWP_NOSIZE = 0x0001
$SWP_NOACTIVATE = 0x0010
$SWP_NOZORDER = 0x0004
[WinAPI]::SetWindowPos($hwnd, 0, ${x}, ${y}, 0, 0, $SWP_NOSIZE -bor $SWP_NOACTIVATE -bor $SWP_NOZORDER) | Out-Null
Write-Host "[Win32] Window moved to ${x}, ${y} (no focus)"
`;
  return runPowerShell(script);
}

function setGhostMode(hwnd: string, enabled: boolean): Promise<void> {
  const script = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WinAPI {
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr", SetLastError = true)]
  public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr", SetLastError = true)]
  public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern IntPtr SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
}
"@
$hwndStr = "${hwnd}".TrimStart('0x')
$hwnd = [IntPtr]::new([Convert]::ToInt64($hwndStr, 16))
$GWL_EXSTYLE = -20
$WS_EX_TRANSPARENT = 0x00000020
$SWP_NOMOVE = 0x0002
$SWP_NOSIZE = 0x0001
$SWP_NOACTIVATE = 0x0010
$SWP_NOZORDER = 0x0004
$HWND_TOPMOST = [IntPtr](-1)

$exStyle = [WinAPI]::GetWindowLongPtr($hwnd, $GWL_EXSTYLE)
if (${enabled}) {
  $newStyle = $exStyle.ToInt64() -bor $WS_EX_TRANSPARENT
  Write-Host "[Win32] Ghost mode ENABLED (click-through)"
} else {
  $newStyle = $exStyle.ToInt64() -band (-bnot $WS_EX_TRANSPARENT)
  Write-Host "[Win32] Ghost mode DISABLED (clickable)"
}
[WinAPI]::SetWindowLongPtr($hwnd, $GWL_EXSTYLE, [IntPtr]$newStyle) | Out-Null
# Re-assert topmost without activating
[WinAPI]::SetWindowPos($hwnd, $HWND_TOPMOST, 0, 0, 0, 0, $SWP_NOMOVE -bor $SWP_NOSIZE -bor $SWP_NOACTIVATE -bor $SWP_NOZORDER) | Out-Null
`;
  return runPowerShell(script);
}

// ============================================================
// NVIDIA NIM API (supports text + images for vision models)
// ============================================================
// Vision-capable models. If an image is sent while a non-vision model is
// selected, we fall back to a vision model so clipboard images "just work".
// Only models that are actually accessible on this NIM account. (Gemma 3 is
// listed by /models but returns 404 for this account, so it is excluded.)
const VISION_MODELS = new Set<string>([
  'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'mistralai/mistral-large-4-1t-a52b',
  'moonshotai/kimi-k3.1-pro',
]);
const DEFAULT_VISION_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
const FALLBACK_VISION_MODEL = 'nvidia/nemotron-3.5-lightning-30b-a3b'; // fast fallback

// ============================================================
// PDF RAG (Retrieval-Augmented Generation) - state only
// ============================================================
// Parsing happens in renderer (web UI) where pdf-parse works.
// Main process only stores chunks and does retrieval.

interface PDFChunk {
  text: string;
  page: number;
  index: number;
}

interface PDFState {
  chunks: PDFChunk[];
  filename: string;
  pages: number;
  totalChars: number;
  uploadedAt: number;
}

let pdfState: PDFState | null = null;

const CHUNK_SIZE = 1500;
const CHUNK_OVERLAP = 200;
const MAX_CONTEXT_CHUNKS = 5;

function chunkText(text: string, page: number): PDFChunk[] {
  const chunks: PDFChunk[] = [];
  const content = text.trim();
  if (content.length === 0) return chunks;

  // Whole page fits in one chunk.
  if (content.length <= CHUNK_SIZE) {
    if (content.length > 100) {
      chunks.push({ text: content, page, index: 0 });
    }
    return chunks;
  }

  let start = 0;
  while (start < content.length) {
    const end = Math.min(start + CHUNK_SIZE, content.length);
    const piece = content.slice(start, end);
    if (piece.length > 100) {
      chunks.push({ text: piece, page, index: chunks.length });
    }
    // Reached the end: stop. Without this the overlap would pin `start`
    // at (length - CHUNK_OVERLAP) forever and loop until the heap dies.
    if (end >= content.length) break;
    start = end - CHUNK_OVERLAP;
  }
  return chunks;
}

function chunkPages(pages: { page: number; text: string }[]): PDFChunk[] {
  const allChunks: PDFChunk[] = [];
  for (const { page, text } of pages) {
    allChunks.push(...chunkText(text, page));
  }
  return allChunks;
}

function clearPDF(): void {
  pdfState = null;
  console.log('[PDF] Cleared');
}

function getPDFStatus() {
  if (!pdfState) return { loaded: false };
  return {
    loaded: true,
    filename: pdfState.filename,
    pages: pdfState.pages,
    chunks: pdfState.chunks.length,
    totalChars: pdfState.totalChars,
    uploadedAt: pdfState.uploadedAt,
  };
}

function handlePDFUpload(pages: { page: number; text: string }[], filename: string): { success: boolean; error?: string; state?: any } {
  try {
    const chunks: PDFChunk[] = [];
    for (const { page, text } of pages) {
      const pageChunks = chunkText(text, page);
      chunks.push(...pageChunks);
    }
    pdfState = {
      chunks,
      filename,
      pages: pages.length,
      totalChars: pages.reduce((sum, p) => sum + p.text.length, 0),
      uploadedAt: Date.now(),
    };
    console.log(`[PDF] Stored ${pages.length} pages, ${chunks.length} chunks`);
    return { success: true, state: getPDFStatus() };
  } catch (e: any) {
    console.error('[PDF] Upload failed:', e.message);
    return { success: false, error: e.message };
  }
}

// Simple keyword search (BM25-lite) to find relevant chunks
function findRelevantChunks(query: string, maxChunks = 5): any[] {
  if (!pdfState || pdfState.chunks.length === 0) return [];
  const queryWords = query.toLowerCase().split(/\s+/).filter(w => w.length > 2);
  if (queryWords.length === 0) return [];
  
  const scored = pdfState.chunks.map(chunk => {
    const text = chunk.text.toLowerCase();
    let score = 0;
    for (const word of queryWords) {
      const matches = text.split(word).length - 1;
      score += matches;
    }
    return { chunk, score };
  });
  
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 5).filter(s => s.score > 0).map(s => s.chunk);
}

// ============================================================
// NIM API CALL (with PDF context injection)
// ============================================================
async function callNimApi(
  prompt: string,
  imageBase64?: string,
  imageType?: string,
  attempt = 0
): Promise<string> {
  const { nim } = CONFIG;
  if (nim.apiKey === 'YOUR_API_KEY_HERE') {
    return `⚠️ NVIDIA API key not set. Get free key at: https://build.nvidia.com/explore/discover`;
  }

  // Determine model: use fallback on retry
  const isVisionModel = VISION_MODELS.has(nim.model);
  let effectiveModel = imageBase64 && !isVisionModel ? DEFAULT_VISION_MODEL : nim.model;
  if (attempt > 0 && imageBase64) effectiveModel = FALLBACK_VISION_MODEL;
  if (imageBase64 && !isVisionModel && attempt === 0) {
    console.log(`[NIM] Image request — using vision model ${effectiveModel} (selected: ${nim.model})`);
  }
  if (attempt > 0) {
    console.log(`[NIM] Retry ${attempt} — using fallback model ${effectiveModel}`);
  }

  // Inject PDF context if available
  const relevantChunks = findRelevantChunks(prompt);
  let systemPrompt =
    'You are a fast, accurate assistant. Read the question (and image, if any) carefully and answer it directly. ' +
    'Start with the final answer, then a brief explanation. Be concise and correct. ' +
    'Use plain text: do not use LaTeX, Markdown code fences, or heavy formatting. ' +
    'For multiple-choice questions, state the correct option letter and its text.';

  if (relevantChunks.length > 0) {
    const context = relevantChunks.map(c => `[Page ${c.page}] ${c.text}`).join('\n\n---\n\n');
    systemPrompt += `\n\nUse the following reference material from the uploaded PDF to answer:\n\n${context}\n\nIf the question is not covered by the reference material, say so and answer from general knowledge.`;
  }

  const messages: any[] = [
    { role: 'system', content: systemPrompt }
  ];

  if (imageBase64) {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: prompt || 'Read the question in this image and answer it.' },
        { type: 'image_url', image_url: { url: imageBase64 } }
      ]
    });
  } else {
    messages.push({ role: 'user', content: prompt });
  }

  try {
    const response = await fetch(`${nim.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${nim.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: effectiveModel,
        messages,
        max_tokens: nim.maxTokens,
        temperature: nim.temperature,
        top_p: nim.topP,
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      // Retry on 503/504/429/timeout (attempt 0 only)
      if (attempt === 0 && (response.status === 503 || response.status === 504 || response.status === 429)) {
        console.log(`[NIM] ${response.status} — retrying with fallback...`);
        return callNimApi(prompt, imageBase64, imageType, 1);
      }
      throw new Error(`NIM API ${response.status}: ${errText}`);
    }

    const data = await response.json();
    const choice = data.choices?.[0];
    const content = (choice?.message?.content || '').trim();

    if (!content) {
      console.log(`[NIM] Empty content from ${effectiveModel} (finish=${choice?.finish_reason})`);
      return choice?.finish_reason === 'length'
        ? '⚠️ The model ran out of tokens before it could answer. Try a shorter question, or pick a different model in settings.'
        : '⚠️ The model returned an empty response. Try again, or pick a different model in settings.';
    }

    console.log(`[NIM] ${effectiveModel} → ${content.length} chars (finish=${choice?.finish_reason})`);
    return content;
  } catch (error: any) {
    // Retry on network/timeout errors (attempt 0 only)
    if (attempt === 0 && (error.code === 'ETIMEDOUT' || error.code === 'ECONNRESET' || error.message.includes('timeout'))) {
      console.log(`[NIM] Network error — retrying with fallback...`);
      return callNimApi(prompt, imageBase64, imageType, 1);
    }
    console.log('[NIM] Error:', error.message);
    return `Error: ${error.message}`;
  }
}

// ============================================================
// GOOGLE AI (GEMINI) API CALL
// ============================================================
async function callGoogleAi(
  prompt: string,
  imageBase64?: string,
  imageType?: string,
  attempt = 0
): Promise<string> {
  const { google } = CONFIG;
  if (google.apiKey === 'YOUR_GOOGLE_AI_API_KEY_HERE') {
    return `⚠️ Google AI API key not set. Get free key at: https://aistudio.google.com/apikey`;
  }

  // Determine model
  let effectiveModel = google.model;
  const isVisionModel = GOOGLE_VISION_MODELS.has(google.model);
  if (imageBase64 && !isVisionModel) {
    effectiveModel = GOOGLE_DEFAULT_VISION_MODEL;
    console.log(`[Google] Image request — using vision model ${effectiveModel} (selected: ${google.model})`);
  }
  if (attempt > 0) {
    console.log(`[Google] Retry ${attempt} — using fallback model ${effectiveModel}`);
  }

  // Inject PDF context if available
  const relevantChunks = findRelevantChunks(prompt);
  let systemPrompt =
    'You are a fast, accurate assistant. Read the question (and image, if any) carefully and answer it directly. ' +
    'Start with the final answer, then a brief explanation. Be concise and correct. ' +
    'Use plain text: do not use LaTeX, Markdown code fences, or heavy formatting. ' +
    'For multiple-choice questions, state the correct option letter and its text.';

  if (relevantChunks.length > 0) {
    const context = relevantChunks.map(c => `[Page ${c.page}] ${c.text}`).join('\n\n---\n\n');
    systemPrompt += `\n\nUse the following reference material from the uploaded PDF to answer:\n\n${context}\n\nIf the question is not covered by the reference material, say so and answer from general knowledge.`;
  }

  // Build Gemini contents format
  const contents = [];
  if (systemPrompt) {
    contents.push({ role: 'user', parts: [{ text: systemPrompt }] });
    contents.push({ role: 'model', parts: [{ text: 'Understood. I will answer concisely and accurately.' }] });
  }

  const userParts: any[] = [{ text: prompt || 'Read the question in this image and answer it.' }];
  if (imageBase64) {
    // Convert base64 to inline data format for Gemini
    const mimeType = imageType || 'image/jpeg';
    const base64Data = imageBase64.replace(/^data:image\/[a-z]+;base64,/, '');
    userParts.push({ inline_data: { mime_type: mimeType, data: base64Data } });
  }
  contents.push({ role: 'user', parts: userParts });

  try {
    const response = await fetch(`${google.baseUrl}/models/${effectiveModel}:generateContent?key=${google.apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents,
        generationConfig: {
          maxOutputTokens: google.maxTokens,
          temperature: google.temperature,
          topP: google.topP,
        },
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      // Retry on 503/504/429/timeout (attempt 0 only)
      if (attempt === 0 && (response.status === 503 || response.status === 504 || response.status === 429)) {
        console.log(`[Google] ${response.status} — retrying with fallback...`);
        return callGoogleAi(prompt, imageBase64, imageType, 1);
      }
      throw new Error(`Google AI API ${response.status}: ${errText}`);
    }

    const data = await response.json();
    const content = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';

    if (!content) {
      console.log(`[Google] Empty content from ${effectiveModel}`);
      return '⚠️ The model returned an empty response. Try again, or pick a different model in settings.';
    }

    console.log(`[Google] ${effectiveModel} → ${content.length} chars`);
    return content;
  } catch (error: any) {
    if (attempt === 0 && (error.code === 'ETIMEDOUT' || error.code === 'ECONNRESET' || error.message.includes('timeout'))) {
      console.log(`[Google] Network error — retrying with fallback...`);
      return callGoogleAi(prompt, imageBase64, imageType, 1);
    }
    console.log('[Google] Error:', error.message);
    return `Error: ${error.message}`;
  }
}

// ============================================================
// PROVIDER ROUTING
// ============================================================
// Google models (available in v1beta API)
const GOOGLE_VISION_MODELS = new Set([
  'gemini-1.5-pro',
  'gemini-1.5-flash',
  'gemini-1.5-flash-8b',
  'gemini-1.0-pro-vision',
]);
const GOOGLE_DEFAULT_VISION_MODEL = 'gemini-1.5-flash';

// Unified call function
async function callAiApi(
  prompt: string,
  imageBase64?: string,
  imageType?: string,
  attempt = 0
): Promise<string> {
  const { nim, google } = CONFIG;
  const selectedModel = nim.model;
  
  // Determine provider from model ID prefix
  const isGoogleModel = selectedModel.startsWith('gemini-') || selectedModel.startsWith('google/');
  const isNimModel = !isGoogleModel;
  
  if (isGoogleModel) {
    // Temporarily set google.model to selected model for this call
    const originalModel = google.model;
    google.model = selectedModel;
    const result = await callGoogleAi(prompt, imageBase64, imageType, attempt);
    google.model = originalModel;
    return result;
  } else {
    return callNimApi(prompt, imageBase64, imageType, attempt);
  }
}

// ============================================================
// OVERLAY WINDOW
// ============================================================
function createOverlayWindow(): BrowserWindow {
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width: screenWidth, height: screenHeight } = primaryDisplay.workAreaSize;

  // Use a normal Electron window (not transparent, not frameless) that reliably shows.
  // We'll add stealth features back incrementally using Electron's native APIs.
  const window = new BrowserWindow({
    width: CONFIG.window.width,
    height: CONFIG.window.height,
    minWidth: CONFIG.window.minWidth,
    minHeight: CONFIG.window.minHeight,
    x: screenWidth - CONFIG.window.width - 20,
    y: 20,
    show: true,                  // Show immediately via Electron
    frame: false,                // Keep frameless for overlay look
    transparent: true,           // Translucent background (Electron native)
    alwaysOnTop: true,           // Electron native topmost
    skipTaskbar: true,           // No taskbar entry
    focusable: false,            // Never steal focus
    hasShadow: false,
    roundedCorners: false,
    thickFrame: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  window.setMenuBarVisibility(false);

  // SCREEN-CAPTURE EXCLUSION via Electron (in-process, works reliably)
  window.setContentProtection(true);
  captureProtectionApplied = true;

  // GHOST MODE (click-through) — only enabled when overlay is visible
  // to avoid cursor lag from permanent hit-testing through always-on-top window
  clickThroughEnabled = false;

  // The overlay is a standalone static page.
  const fs = require('fs');
  const overlayCandidates = [
    path.join(__dirname, '../../src/renderer/index.html'), // dev / unpackaged
    path.join(__dirname, '../renderer/index.html'),       // packaged fallback
  ];
  const overlayHtml = overlayCandidates.find((p) => fs.existsSync(p)) || overlayCandidates[0];
  window.loadFile(overlayHtml);

  if (process.env.OVERLAY_DEVTOOLS === '1') {
    window.webContents.openDevTools({ mode: 'detach' });
  }

  console.log('[Init] Overlay window created at', window.getBounds(), '| visible:', window.isVisible(), '| capture-protected:', captureProtectionApplied, '| click-through:', clickThroughEnabled);

  overlayWindow = window;
  return window;
}

function showOverlay(): void {
  if (!overlayWindow) createOverlayWindow();
  
  console.log('[showOverlay] Showing overlay via Electron');
  overlayWindow!.show(); // Electron native show
  
  // Enable click-through only when visible to avoid cursor lag
  if (clickThroughEnabled && overlayWindow) {
    overlayWindow.setIgnoreMouseEvents(true, { forward: true });
  }
  
  isOverlayVisible = true;
  updateTrayMenu();
}

function hideOverlay(): void {
  if (overlayWindow) {
    console.log('[hideOverlay] Hiding overlay via Electron');
    
    // Disable click-through when hidden to restore normal cursor
    overlayWindow.setIgnoreMouseEvents(false);
    
    overlayWindow!.hide(); // Electron native hide
    isOverlayVisible = false;
    updateTrayMenu();
  }
}

function toggleOverlay(): void {
  if (isOverlayVisible) hideOverlay();
  else showOverlay();
}

function moveOverlay(x: number, y: number): void {
  if (overlayWindow) {
    const hwnd = overlayWindow.getNativeWindowHandle();
    if (hwnd) {
      const hwndStr = '0x' + (Buffer.isBuffer(hwnd) ? hwnd.toString('hex') : hwnd.toString(16));
      moveWindowStealth(hwndStr, x, y);
    }
  }
}

function setGhostModeOverlay(enabled: boolean): void {
  clickThroughEnabled = enabled;
  if (overlayWindow && isOverlayVisible) {
    // Only apply click-through when overlay is actually visible
    if (enabled) {
      overlayWindow.setIgnoreMouseEvents(true, { forward: true });
    } else {
      overlayWindow.setIgnoreMouseEvents(false);
    }
  }
  updateTrayMenu();
}

function setAutoShow(enabled: boolean): void {
  CONFIG.autoShow.enabled = enabled;
  if (enabled) startAutoShowMonitor();
  else stopAutoShowMonitor();
}

function setStealth(enabled: boolean): void {
  CONFIG.stealth.enabled = enabled;
  if (enabled) startStealthMonitor();
  else stopStealthMonitor();
  updateTrayMenu();
}

// ============================================================
// BROWSER DETECTION (Auto-show)
// ============================================================
function getActiveWindowTitle(): string {
  try {
    const activeWindow = robot.getActiveWindow();
    return activeWindow?.title || '';
  } catch { return ''; }
}

function isBrowserWindow(title: string): boolean {
  const lower = title.toLowerCase();
  return CONFIG.autoShow.browserKeywords.some(kw => lower.includes(kw));
}

function startAutoShowMonitor(): void {
  if (autoShowInterval) clearInterval(autoShowInterval);
  autoShowInterval = setInterval(() => {
    if (!CONFIG.autoShow.enabled) return;
    const title = getActiveWindowTitle();
    const isBrowser = isBrowserWindow(title);
    if (isBrowser && !wasBrowserFocused && !isOverlayVisible) {
      console.log('[AutoShow] Browser focused:', title);
      showOverlay();
      wasBrowserFocused = true;
    } else if (!isBrowser && wasBrowserFocused && CONFIG.autoShow.hideOnBlur) {
      console.log('[AutoShow] Browser blurred:', title);
      hideOverlay();
      wasBrowserFocused = false;
    } else if (isBrowser !== wasBrowserFocused) {
      wasBrowserFocused = isBrowser;
    }
    lastActiveWindow = title;
  }, CONFIG.autoShow.pollInterval);
}

function stopAutoShowMonitor(): void {
  if (autoShowInterval) { clearInterval(autoShowInterval); autoShowInterval = null; }
}

// ============================================================
// SCREEN SHARING DETECTION
// ============================================================
function checkScreenSharing(): boolean {
  try {
    const { execSync } = require('child_process');
    const processes = execSync('tasklist /FO CSV /NH', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const lower = processes.toLowerCase();
    return CONFIG.stealth.screenShareProcesses.some(p => lower.includes(p.toLowerCase()));
  } catch { return false; }
}

function startStealthMonitor(): void {
  if (stealthInterval) clearInterval(stealthInterval);
  if (!CONFIG.stealth.enabled) return;
  stealthInterval = setInterval(() => {
    const isSharing = checkScreenSharing();
    if (isSharing && !wasScreenSharing && isOverlayVisible) {
      console.log('[Stealth] Screen sharing detected - hiding overlay');
      hideOverlay();
      wasScreenSharing = true;
    } else if (!isSharing && wasScreenSharing) {
      console.log('[Stealth] Screen sharing stopped');
      wasScreenSharing = false;
      if (CONFIG.autoShow.enabled && wasBrowserFocused && !isOverlayVisible) showOverlay();
    } else if (isSharing !== wasScreenSharing) {
      wasScreenSharing = isSharing;
    }
  }, CONFIG.stealth.scanInterval);
}

function stopStealthMonitor(): void {
  if (stealthInterval) { clearInterval(stealthInterval); stealthInterval = null; }
}

// ============================================================
// SYSTEM TRAY
// ============================================================
function createTray(): void {
  const icon = nativeImage.createEmpty();
  tray = new Tray(icon.resize({ width: 16, height: 16 }));
  updateTrayMenu();
}

function updateTrayMenu(): void {
  if (!tray) return;
  const stealthStatus = CONFIG.stealth.enabled 
    ? (wasScreenSharing ? '🔴 Screen Sharing Detected' : '🟢 Stealth Active')
    : '⚪ Stealth Disabled';
  const ghostStatus = clickThroughEnabled ? '👻 Ghost (Click-Through)' : '🖱️ Clickable';
  
  const menu = Menu.buildFromTemplate([
    { label: isOverlayVisible ? 'Hide Overlay' : 'Show Overlay', click: toggleOverlay, accelerator: CONFIG.hotkey },
    { type: 'separator' },
    { label: clickThroughEnabled ? 'Disable Ghost Mode' : 'Enable Ghost Mode', click: () => setGhostModeOverlay(!clickThroughEnabled) },
    { label: CONFIG.autoShow.enabled ? 'Disable Auto-Show' : 'Enable Auto-Show', click: () => setAutoShow(!CONFIG.autoShow.enabled) },
    { label: CONFIG.stealth.enabled ? 'Disable Stealth Monitor' : 'Enable Stealth Monitor', click: () => setStealth(!CONFIG.stealth.enabled) },
    { type: 'separator' },
    { label: stealthStatus, enabled: false },
    { label: ghostStatus, enabled: false },
    { label: `Model: ${CONFIG.nim.model}`, enabled: false },
    { label: CONFIG.nim.apiKey !== 'YOUR_API_KEY_HERE' ? '✓ API Key' : '�-- API Key Missing', enabled: false },
    { type: 'separator' },
    { label: 'Quit', click: () => { app.isQuitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(`Undetectable AI Overlay - ${stealthStatus} | ${ghostStatus}`);
}

// ============================================================
// GLOBAL SHORTCUTS (OS-level, undetectable)
// ============================================================
// Reads the OS clipboard in the MAIN process. Electron's clipboard API works
// regardless of window focus/visibility, unlike navigator.clipboard in the
// renderer (which fails when the overlay is hidden or unfocused).
// ============================================================
// IMAGE DOWNSCALING (max 1600px longest side, JPEG q=0.85)
// ============================================================
function downscaleImage(dataUrl: string, maxDim = 1600, quality = 0.85): string {
  try {
    const base64 = dataUrl.split(',')[1];
    if (!base64) return dataUrl;
    const buf = Buffer.from(base64, 'base64');
    const img = nativeImage.createFromBuffer(buf);
    if (img.isEmpty()) return dataUrl;

    const { width, height } = img.getSize();
    const scale = Math.min(1, maxDim / Math.max(width, height));
    if (scale >= 1) return dataUrl; // already small enough

    const newW = Math.round(width * scale);
    const newH = Math.round(height * scale);
    const resized = img.resize({ width: newW, height: newH, quality: 'good' });
    const jpeg = resized.toJPEG(Math.round(quality * 100));
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  } catch (e: any) {
    console.log('[Downscale] Failed, using original:', e.message);
    return dataUrl;
  }
}

function readClipboardPayload(): { text?: string; imageDataUrl?: string; imageType?: string } {
  const text = clipboard.readText() || '';
  const image = clipboard.readImage();
  if (image && !image.isEmpty()) {
    const dataUrl = image.toDataURL();
    const downscaled = downscaleImage(dataUrl);
    return { text, imageDataUrl: downscaled, imageType: 'image/jpeg' };
  }
  return { text };
}

function registerGlobalShortcuts(): void {
  // Toggle overlay visibility
  const ret1 = globalShortcut.register(CONFIG.hotkey, () => {
    console.log('[Shortcut] Ctrl+Shift+Space pressed');
    toggleOverlay();
  });
  
  // Clipboard - DOES NOT SHOW OVERLAY, just sends to existing window
  // This prevents ANY focus events from showing/hiding
  const ret2 = globalShortcut.register('CommandOrControl+Shift+V', () => {
    console.log('[Shortcut] Ctrl+Shift+V pressed');
    if (!overlayWindow) return;
    // Read clipboard in the MAIN process (works even when the overlay is
    // hidden/unfocused — the renderer's navigator.clipboard cannot).
    const payload = readClipboardPayload();
    console.log(
      '[Clipboard] Payload:',
      payload.imageDataUrl ? `image (${payload.imageDataUrl.length} chars)` : `text (${(payload.text || '').length} chars)`
    );
    // Send clipboard data WITHOUT showing or focusing the overlay
    overlayWindow.webContents.send('clipboard-data', payload);
  });
  
  // Ghost mode toggle
  const ret3 = globalShortcut.register('CommandOrControl+Shift+X', () => {
    console.log('[Shortcut] Ctrl+Shift+X pressed');
    setGhostModeOverlay(!clickThroughEnabled);
  });
  
  // Alternative toggle
  const ret4 = globalShortcut.register('CommandOrControl+Shift+Z', () => {
    console.log('[Shortcut] Ctrl+Shift+Z pressed');
    toggleOverlay();
  });
  
  // DEBUG: Force show with Win32 (F1)
  const ret5 = globalShortcut.register('F1', () => {
    console.log('[Shortcut] F1 pressed - FORCE SHOW');
    if (!overlayWindow) createOverlayWindow();
    const hwnd = overlayWindow!.getNativeWindowHandle();
    if (hwnd) {
      const hwndStr = '0x' + (Buffer.isBuffer(hwnd) ? hwnd.toString('hex') : hwnd.toString(16));
      showWindowStealth(hwndStr);
      setTimeout(() => applyWindowStyles(hwndStr), 100);
    }
    overlayWindow!.setBounds({ x: 100, y: 100, width: 420, height: 600 });
    isOverlayVisible = true;
    updateTrayMenu();
  });
  
  // DEBUG: Log window state (F2)
  const ret6 = globalShortcut.register('F2', () => {
    console.log('[Shortcut] F2 pressed - DEBUG WINDOW STATE');
    if (overlayWindow) {
      const bounds = overlayWindow.getBounds();
      const hwnd = overlayWindow.getNativeWindowHandle();
      const visible = overlayWindow.isVisible();
      console.log('[Debug] Bounds:', bounds, 'HWND:', hwnd, 'Visible:', visible, 'isOverlayVisible:', isOverlayVisible);
    } else {
      console.log('[Debug] No overlayWindow');
    }
  });
  
  if (!ret1 || !ret2 || !ret3 || !ret4 || !ret5 || !ret6) {
    console.error('[Shortcuts] Some hotkeys failed to register:', { ret1, ret2, ret3, ret4, ret5, ret6 });
  } else {
    console.log('[Shortcuts] All registered: Toggle(Space), Clipboard(V-no-show), Ghost(X), Toggle(Z), Debug(F1,F2)');
  }
}

// ============================================================
// IPC HANDLERS
// ============================================================
function setupIpc(): void {
  ipcMain.handle('ai:chat', async (_e, prompt: string, imageBase64?: string, imageType?: string) =>
    callAiApi(prompt, imageBase64, imageType)
  );

  // Clipboard read from the main process (focus-independent)
  ipcMain.handle('clipboard:read', () => readClipboardPayload());
  
  ipcMain.handle('overlay:get-status', () => ({
    visible: isOverlayVisible,
    ghostMode: clickThroughEnabled,
    autoShow: CONFIG.autoShow.enabled,
    stealth: CONFIG.stealth.enabled,
    screenSharing: wasScreenSharing,
    captureProtection: captureProtectionApplied,
    model: CONFIG.nim.model,
    apiConfigured: CONFIG.nim.apiKey !== 'YOUR_API_KEY_HERE',
    hotkey: CONFIG.hotkey,
    hotkeyRegistered: globalShortcut.isRegistered(CONFIG.hotkey),
  }));

  ipcMain.handle('overlay:move', (_e, x: number, y: number) => {
    if (overlayWindow) {
      const hwnd = overlayWindow.getNativeWindowHandle();
      if (hwnd) moveWindowStealth('0x' + hwnd.toString(16), x, y);
    }
  });

  ipcMain.handle('overlay:set-ghost', (_e, enabled: boolean) => setGhostModeOverlay(enabled));
  ipcMain.handle('overlay:set-auto-show', (_e, enabled: boolean) => setAutoShow(enabled));
  ipcMain.handle('overlay:set-stealth', (_e, enabled: boolean) => setStealth(enabled));

  ipcMain.handle('screen:capture', async () => {
    const sources = await require('electron').desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1920, height: 1080 } });
    return sources.map((s: any) => ({ id: s.id, name: s.name, thumbnail: s.thumbnail.toDataURL() }));
  });

  ipcMain.handle('nim:set-model', (_e, model: string) => { CONFIG.nim.model = model; return { success: true, model }; });
}

// ============================================================
// APP LIFECYCLE
// ============================================================
app.whenReady().then(() => {
  createTray();
  registerGlobalShortcuts();
  setupIpc();
  startAutoShowMonitor();
  startStealthMonitor();
  startHttpServer();  // HTTP API for web UI at localhost:5174
  createOverlayWindow(); // Creates but doesn't show
  
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createOverlayWindow(); });
});

app.on('will-quit', () => {
  stopAutoShowMonitor();
  stopStealthMonitor();
  stopHttpServer();
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) app.quit();
else app.on('second-instance', () => { if (overlayWindow) { if (isOverlayVisible) hideOverlay(); else showOverlay(); } });
