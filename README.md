# Undetectable AI Overlay — Proof of Concept

A native desktop overlay that **browsers cannot detect**. Demonstrates that a floating AI assistant can exist on your screen without websites knowing — no `visibilitychange`, `blur`, `focus`, or mouse events leak to web pages.

## Why It's Undetectable

| Detection Vector | Result | Reason |
|-----------------|--------|--------|
| `document.visibilityState` | ❌ Cannot detect | Separate OS process, not a browser tab |
| `window.blur` / `focus` events | ❌ Cannot detect | Overlay is a native window, not in browser's event loop |
| `mouseenter` / `mouseleave` | ❌ Cannot detect | Click-through mode passes events to browser underneath |
| Screen Capture API | ❌ Cannot detect | Requires explicit user permission per session |
| Window enumeration | ❌ Cannot detect | Browser sandbox prevents OS window listing |
| DevTools / automation | ❌ Cannot detect | Not a browser context |

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    Electron Main Process                     │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────┐  │
│  │  Overlay    │  │  Global     │  │  NVIDIA NIM API     │  │
│  │  Window     │  │  Shortcut   │  │  (Cloud/Local)      │  │
│  │             │  │  (Ctrl+Shift│  │                     │  │
│  │ • transparent│  │  +Space)    │  │ • meta/llama-3.1    │  │
│  │ • frameless  │  │             │  │ • mistral-7b        │  │
│  │ • alwaysOnTop│  │             │  │ • nemotron-3-ultra  │  │
│  │ • skipTaskbar│  │             │  │ • Free tier: 1k/day │  │
│  │ • click-thru │  │             │  │                     │  │
│  └─────────────┘  └─────────────┘  └─────────────────────┘  │
│           │                                            │    │
│           └────────────── IPC ─────────────────────────┘    │
│                          │                                    │
│  ┌─────────────────────────────────────────────────────┐   │
│  │              Renderer (Preload + UI)                 │   │
│  │  • Chat interface  • Model selector  • Settings     │   │
│  └─────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────┘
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
- **Click-through**: Enabled by default — clicks pass through to browser
- **Interact with overlay**: Click the overlay to focus, then click-through disables automatically
- **Change model**: Open settings (gear icon) → select model

## Project Structure

```
undetectable-overlay/
├── src/
│   ├── main/
│   │   └── index.ts          # Main process - window, shortcuts, NIM API
│   ├── preload/
│   │   └── index.ts          # Secure IPC bridge
│   └── renderer/
│       └── index.html        # Self-contained UI (HTML + CSS + JS)
├── electron.vite.config.ts   # Vite config for Electron
├── tsconfig.json
├── package.json
└── README.md
```

## Key Implementation Details

### The Undetectable Window (src/main/index.ts)
```typescript
const window = new BrowserWindow({
  transparent: true,        // No window chrome
  frame: false,             // Frameless
  alwaysOnTop: true,        // Above everything
  skipTaskbar: true,        // No taskbar entry
  focusable: true,          // Can receive focus
  hasShadow: false,         // No shadow
  webPreferences: {
    preload: ...,           // Secure context bridge
    contextIsolation: true, // Isolated from page
    sandbox: true,          // Extra security
  }
});

// Click-through when unfocused
window.setIgnoreMouseEvents(true, { forward: true });

// Highest z-index level (above fullscreen browsers)
window.setAlwaysOnTop(true, 'screen-saver');
```

### NVIDIA NIM API Call
```typescript
const response = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
  method: 'POST',
  headers: {
    'Authorization': `Bearer ${API_KEY}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    model: 'meta/llama-3.1-8b-instruct',
    messages: [{ role: 'user', content: prompt }],
    max_tokens: 1024,
    temperature: 0.7,
  }),
});
```

## Available Models (Free on NIM)

| Model | Best For | Speed |
|-------|----------|-------|
| `meta/llama-3.1-8b-instruct` | General chat, coding | ⚡⚡⚡ Fast |
| `mistralai/mistral-7b-instruct-v0.3` | Reasoning, multilingual | ⚡⚡ Fast |
| `google/gemma-2-9b-it` | Efficient, good quality | ⚡⚡ Fast |
| `meta/llama-3.1-70b-instruct` | Complex tasks | ⚡ Slow |
| `nvidia/nemotron-3-ultra` | Best quality, NVIDIA flagship | ⚡ Slow |

## Build for Distribution

```bash
npm run build
# Output: dist/win-unpacked/ or installer in dist/
```

## Why Not Local Inference?

This PoC uses **NVIDIA NIM cloud API** because:
- ✅ Zero setup — no model downloads (4-40GB each)
- ✅ Runs on NVIDIA's H100s — faster than local RTX for large models
- ✅ Free tier is generous (1k requests/day)
- ✅ Always up-to-date models
- ✅ Demonstrates the *overlay concept* without GPU config friction

**To run locally instead**: Replace the `callNimApi` function with `node-llama-cpp` or `llama.cpp` bindings. Your RTX 3060 12GB+ can run 7B-8B models at q4_k_m quantization.

## Security Notes

- Overlay runs in isolated Electron context (contextIsolation + sandbox)
- No Node.js access in renderer
- API key stored in main process only
- Screen capture requires explicit user permission per session
- Click-through mode prevents input interception

## License

MIT — Use freely for learning, prototyping, or building your own undetectable assistants.