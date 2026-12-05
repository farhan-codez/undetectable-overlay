# Handoff — Undetectable AI Overlay

Keep this file current. It is the recovery point if the chat is compacted or the
model is switched. The latest session checkpoint lives in OpenCode; this file
lives on disk and survives everything.

## Objective

Desktop AI overlay (Electron + Vite + TypeScript) that floats over browsers,
is invisible to screen capture, and answers text/image questions via NVIDIA NIM.
Settings live in a separate web page. Overlay is hotkey-driven only.

## Hard requirements

- Zero browser events on show/hide: `visibilitychange`, `blur`, `focus`,
  `focusin`, `focusout`, `mouseenter`, `mouseleave` must all stay 0.
- Overlay excluded from screenshots/recordings (WDA_EXCLUDEFROMCAPTURE).
- Overlay: no buttons/settings, always click-through.
- Settings page: `localhost:5173`. Overlay must not contain settings.
- Settings page has no stealth controls.
- Clipboard (text + image) must work while the overlay is hidden.
- Autoscroll so the newest answer is visible.

## Status: done and verified

- `GetWindowDisplayAffinity -> 0x11` (capture exclusion). User confirmed it works.
- No focus steal: `WS_EX_NOACTIVATE` + `focusable:false` + `SW_SHOWNOACTIVATE`.
- Always click-through; hidden by default; single-instance lock.
- Clipboard read in MAIN process (`clipboard`), pushed to renderer via IPC.
- Autoscroll (scroll + MutationObserver + image load).
- Settings split; HTTP API bound to `127.0.0.1:5174` (loopback only).
- Model: `nvidia/nemotron-3.5-super-vl-120b-a12b` (vision + fast).
  `maxTokens = 4096`; reasoning stays ON (disabling broke vision accuracy).
- Removed dead UI: input bar, send, mic (they were unclickable/click-through,
  and Web Speech is not usable in Electron anyway). Overlay is now
  title bar + chat + status only.
- **Shows on launch** (`CONFIG.showOnStart = true`) via the same Win32
  `SW_SHOWNOACTIVATE` path. `/api/status` now reports `hotkey` and
  `hotkeyRegistered` so registration can be checked instantly.
- **Hotkey did not fire after a restart** because the electron-vite watcher had
  died and the old build was still running (no rebuild, stale registration).
  A clean dev restart re-registered it (`hotkeyRegistered: true`) and the real
  OS-level Ctrl+Shift+Space test toggled the overlay correctly.
- **Zero-detection verified 2026-12-05** in a real focused Chromium 153 window:
  5 overlay show/hide cycles produced `0` for visibilitychange, blur, focus,
  focusin, focusout, mouseenter, mouseleave. A real OS-level
  Ctrl+Shift+Space (x2) toggled the overlay and delivered `0` keydowns to the
  page. Window focus/visibility stayed true/visible the whole time.
  Harness: `web/detect.html`. Runner: `tools/zero-detect-test.py`.

## Remaining work (in order)

1. **Image downscale before send** — cap longest side ~1280–1600px, JPEG/WebP
   q~0.85. Faster + more accurate on small text than raw full-res screenshots.
2. **NIM retry + fallback model** — retry once on 503/timeout, then fall back
   (e.g. `nvidia/nemotron-3.5-lightning-30b-a3b`). Kimi k3.1-pro 503s often.
3. **Packaging polish (only if shipping)** — tray icon is
   `nativeImage.createEmpty()`; `assets/icon.ico` is referenced by electron-builder
   but does NOT exist (installer build will fail). No auto-start. No updater.
4. Optional cleanup: `robotjs` is a native dep used only by the disabled
   auto-show path. Remove both if auto-show stays off.

## Verification

```powershell
# zero-detection (needs Electron app + Vite dev server running)
python tools/zero-detect-test.py

# or open the page and click Run manually
# http://localhost:5173/detect.html
```

## Key files

- `src/main/index.ts` — CONFIG, NIM call, vision routing, clipboard, Win32
  stealth, capture protection, HTTP API, shortcuts, window load.
- `src/renderer/index.html` — overlay UI, markdown/LaTeX render, autoscroll,
  clipboard handler, status.
- `web/index.html` — settings page (models, ghost, auto-show). No stealth UI.
- `src/preload/index.ts` — IPC bridge (`aiChat`, `readClipboard`, `onClipboardData`).
- `electron.vite.config.ts` — renderer root = `web`, port 5173.

## Commands

```powershell
# dev (rebuilds + restarts Electron)
npm run dev

# build (type/bundle check)
npm run build

# status
Invoke-RestMethod http://127.0.0.1:5174/api/status

# toggle overlay (for testing; does not focus)
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:5174/api/overlay/toggle -ContentType 'application/json' -Body '{}'

# current context usage (Big Pickle: 160k input window, compacts ~136k)
$id=$env:OPENCODE_SESSION_ID
$m=(opencode api get "/api/session/$id/message?limit=6" | ConvertFrom-Json).data |
   Where-Object tokens | Select-Object -First 1
"context ~ {0:N0} / 160,000" -f ([int]$m.tokens.input + [int]$m.tokens.cache.read)
```

## Gotchas

- Overlay loads `src/renderer/index.html` via `loadFile`; HTML edits need a
  restart (`Stop-Process -Name electron`) then `npm run dev`.
- `npm run dev` watcher can die while Electron stays up; restart it.
- Vite is now `strictPort: true` on 5173. If a stale Vite holds 5173, dev fails
  loudly instead of moving to 5174 — 5174 belongs to the Electron API, and a
  collision leaves the API unreachable. Kill the stale dev tree and restart.
- Do not use `taskkill /IM node.exe` (kills the dev server and other node work).
- Reasoning models need `max_tokens >= 4096`; lower values produced empty/odd answers.
- Vision routing: if selected model is text-only, image requests auto-switch.
- `NVIDIA_API_KEY` must be present in env (`nvapi-` prefix).
- `webSecurity` is now `true`; DevTools only with `OVERLAY_DEVTOOLS=1`.

## Hotkeys

- `Ctrl+Shift+Space` — toggle overlay
- `Ctrl+Shift+V` — send clipboard (works while hidden)
- `Ctrl+Shift+X` — ghost mode
- `Ctrl+Shift+Z` — toggle (secondary)
- `F1` / `F2` — debug
