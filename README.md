# Undetectable AI Overlay

A native desktop overlay that **browsers cannot detect**. A floating AI assistant that exists on your screen without websites knowing — no `visibilitychange`, `blur`, `focus`, or mouse events leak to web pages.

## Why It's Undetectable

| Detection Vector | Result | Reason |
|-----------------|--------|--------|
| `document.visibilityState` | Cannot detect | Separate OS process, not a browser tab |
| `window.blur` / `focus` events | Cannot detect | Overlay is a native window, not in browser's event loop |
| `mouseenter` / `mouseleave` | Cannot detect | Click-through mode passes events to browser underneath |
| Screen Capture (OBS/Zoom/Teams/Discord/Game Bar) | Cannot detect | `setContentProtection(true)` → WDA_EXCLUDEFROMCAPTURE |
| Hotkey (`Ctrl+Shift+Space`) | OS consumes it | Global shortcut registered via Electron's `globalShortcut` |
| DevTools / automation | Cannot detect | Not a browser context |

**Verified**: Zero detection events across 5 show/hide cycles and real OS-level hotkey presses.

## Features

- **Zero detection** — Zero browser events leaked (verified by automated harness)
- **Screen capture exclusion** — Invisible to OBS, Zoom, Teams, Discord, Xbox Game Bar
- **Hotkey-driven** — `Ctrl+Shift+Space` toggles, `Ctrl+Shift+V` sends clipboard to AI (works hidden)
- **Click-through** — Passes clicks to browser underneath; auto-disables when overlay focused
- **PDF RAG** — Upload PDFs, AI answers using document as context (client-side parsing)
- **Image downscale** — Auto-resizes clipboard images to max 1600px, JPEG q=0.85
- **NIM retry/fallback** — Retries once on 503/504/429/timeout, falls back to lightning-30b
- **Image + text vision** — Nemotron 3.5 Super VL reads screenshots & text
- **Shows on launch** — Overlay appears immediately on startup (via `SW_SHOWNOACTIVATE`)
- **Smooth cursor** — Click-through only active when overlay visible
- **Stealth monitor** — Auto-hides during screen share (configurable)

## Architecture

```
Electron Main Process
├── Overlay Window (transparent, frameless, alwaysOnTop, skipTaskbar)
├── Global Shortcuts (Ctrl+Shift+Space/V/X/Z)
├── NVIDIA NIM API (cloud vision + text models)
├── PDF RAG (chunk storage + keyword retrieval)
├── HTTP API (localhost:5174) for web UI
└── IPC Bridge → Renderer (secure, contextIsolation + sandbox)

Web Settings UI (localhost:5173)
├── Model selection
├── Overlay controls (ghost mode, auto-show, stealth)
└── PDF Knowledge Base (upload, test, clear)
```

## Quick Start

### 1. Get NVIDIA API Key (Free)
1. Go to https://build.nvidia.com/explore/discover
2. Sign in with NVIDIA account
3. Generate API key
4. Free tier: 1,000 requests/day for most models

### 2. Configure
```bash
cd undetectable-overlay

# Option A: Set environment variable (recommended)
set NVIDIA_API_KEY=your_key_here        # Windows CMD
$env:NVIDIA_API_KEY="your_key_here"     # PowerShell
export NVIDIA_API_KEY=your_key_here     # Linux/Mac

# Option B: Edit src/main/index.ts and replace YOUR_API_KEY_HERE
```

### 3. Install & Run
```bash
npm install
npm run dev
```

### 4. Use
- **Toggle overlay**: `Ctrl+Shift+Space` (global, works anywhere)
- **Send clipboard to AI**: `Ctrl+Shift+V` (works hidden, no overlay show)
- **Toggle ghost mode**: `Ctrl+Shift+X` (click-through on/off)
- **Alternative toggle**: `Ctrl+Shift+Z`
- **Open settings**: `http://localhost:5173` in browser

## PDF Knowledge Base (RAG)

1. Open `http://localhost:5173` → **PDF Knowledge Base** section
2. Click **Upload PDF** → select a PDF (textbooks, notes, past papers)
3. AI now answers using the PDF as context
4. **Test Query** button to verify retrieval
5. Press `Ctrl+Shift+V` on any page → AI answers using PDF context

## Available Models (Free on NIM)

| Model | Type | Best For |
|-------|------|----------|
| `nvidia/nemotron-3.5-super-vl-120b-a12b` | Vision + text | **Default** — fast, high quality, reads screenshots |
| `nvidia/nemotron-3.5-lightning-30b-a3b` | Text-only | Fallback — fastest for plain questions |
| `nvidia/nemotron-3-ultra-550b-a55b` | Text-only | Highest quality, slower |
| `mistralai/mistral-large-4-1t-a52b` | Vision + text | Powerful reasoning, slower |
| `moonshotai/kimi-k3.1-pro` | Vision + text | 1M context (may be busy) |

## Verified Zero-Detection

Automated harness (`tools/zero-detect-test.py`) confirms:
- 5 overlay show/hide cycles → **0 events** (focus, visibility, mouse, hotkey)
- Real OS-level `Ctrl+Shift+Space` �--2 → overlay toggles, **0 keydowns** reach page
- Page interaction (click, scroll, mouse move) with overlay visible → **0 events**

Run it yourself:
```bash
python tools/zero-detect-test.py
```

## Project Structure

```
undetectable-overlay/
├── src/
│   ├── main/
│   │   └── index.ts          # Main process - window, shortcuts, NIM, PDF RAG, HTTP API
│   ├── preload/
│   │   └── index.ts          # Secure IPC bridge
│   └── renderer/
│       └── index.html        # Self-contained overlay UI (HTML + CSS + JS)
├── web/
│   ├── index.html            # Settings page (localhost:5173)
│   └── detect.html           # Zero-detection harness
├── tools/
│   ├── zero-detect-test.py   # Automated Playwright test
│   ├── interaction-test.py   # Page interaction test
│   ├── full-flow-test.py     # Screenshot → AI → interact test
│   ├── test-adesua.py        # Live site test: adesua.app
│   ├── test-umat.py          # Live site test: umat-student-app.vercel.app
│   └── run-dev.cmd           # Detached dev server launcher
├── electron.vite.config.ts   # Vite config (strictPort: 5173)
├── tsconfig.json
├── package.json
├── HANDOFF.md                # Development state log
└── README.md
```

## Key Implementation Details

### Undetectable Window (`src/main/index.ts`)
```typescript
const window = new BrowserWindow({
  transparent: true,
  frame: false,
  alwaysOnTop: true,
  skipTaskbar: true,
  focusable: false,      // Never steals focus
  hasShadow: false,
  webPreferences: {
    preload: ...,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
  },
});

// Click-through only when visible (prevents cursor lag)
window.setIgnoreMouseEvents(true, { forward: true });

// Screen capture exclusion (in-process)
window.setContentProtection(true);  // WDA_EXCLUDEFROMCAPTURE
```

### NIM API Call with PDF Context + Retry/Fallback
```typescript
async function callNimApi(prompt, imageBase64, imageType, attempt = 0) {
  // 1. Find relevant PDF chunks via keyword search
  const chunks = findRelevantChunks(prompt);
  
  // 2. Inject into system prompt
  const systemPrompt = basePrompt + (chunks.length ? `\n\nReference:\n${chunks}` : '');
  
  // 3. Call NIM with retry on 503/504/429/timeout
  const response = await fetch(..., { body: JSON.stringify({ model, messages, ... }) });
  
  // 4. Fallback to lightning-30b on retry
  if (!response.ok && attempt === 0 && [503,504,429].includes(response.status)) {
    return callNimApi(prompt, imageBase64, imageType, 1);
  }
}
```

### PDF Parsing (Renderer-Side)
```typescript
const pdfParse = (await import('pdf-parse')).default;
const data = await pdfParse(buffer);
const pages = data.text.split(/\f/).map((text, idx) => ({
  page: idx + 1,
  text: text.trim()
}));
await apiCall('/pdf/upload', { method: 'POST', body: { filename, pages } });
```

## Live Site Tests

Automated tests verify zero detection on real sites:
- `python tools/test-adesua.py` — adesua.app
- `python tools/test-umat.py` — umat-student-app.vercel.app

Both pass with **zero events** during screenshot → AI → interaction workflow.

## Build for Distribution

```bash
npm run build
# Output: dist/win-unpacked/ or installer in dist/
```

## Why NVIDIA NIM Cloud API?

- **Zero setup** — no model downloads (4-40GB each)
- **Runs on H100s** — faster than local RTX for large models
- **Free tier** — 1,000 requests/day
- **Always up-to-date** models
- **Demonstrates overlay concept** without GPU config friction

**To run locally instead**: Replace `callNimApi` with `node-llama-cpp` or `llama.cpp` bindings. RTX 3060 12GB+ runs 7B-8B models at q4_k_m.

## Security Notes

- Overlay runs in isolated Electron context (`contextIsolation + sandbox`)
- No Node.js access in renderer
- API key stored in main process only
- Screen capture requires explicit user permission per session
- Click-through mode prevents input interception
- HTTP API bound to loopback (`127.0.0.1:5174`) only

## License

MIT — Use freely for learning, prototyping, or building your own undetectable assistants.

---

**Repository**: https://github.com/farhan-codez/undetectable-overlay
