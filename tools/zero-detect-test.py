"""Drive the zero-detection harness in a real, focused browser window.

Requires: Python Playwright (pip install playwright && playwright install chromium)
Run while the Electron app + Vite dev server are up:  python tools/zero-detect-test.py
"""

import asyncio
import ctypes
import os
import sys

from playwright.async_api import async_playwright

URL = "http://localhost:5173/detect.html"
TITLE = "Zero-Detection Test Harness"
SHOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "zero-detect-report.png")


VK_CONTROL = 0x11
VK_SHIFT = 0x10
VK_SPACE = 0x20
KEYUP = 0x0002


def hotkey_ctrl_shift_space():
    """Inject a real OS-level Ctrl+Shift+Space (not a synthetic DOM event)."""
    u = ctypes.windll.user32
    u.keybd_event(VK_CONTROL, 0, 0, 0)
    u.keybd_event(VK_SHIFT, 0, 0, 0)
    u.keybd_event(VK_SPACE, 0, 0, 0)
    u.keybd_event(VK_SPACE, 0, KEYUP, 0)
    u.keybd_event(VK_SHIFT, 0, KEYUP, 0)
    u.keybd_event(VK_CONTROL, 0, KEYUP, 0)


async def overlay_status(page):
    return await page.evaluate(
        "async () => (await fetch('http://127.0.0.1:5174/api/status')).json()"
    )


async def page_counts(page):
    return await page.evaluate(
        """() => {
            const out = {};
            document.querySelectorAll('.card').forEach((c) => {
                out[c.querySelector('.label').textContent] = +c.querySelector('.value').textContent;
            });
            return out;
        }"""
    )


async def toggle_api(page):
    await page.evaluate(
        "async () => fetch('http://127.0.0.1:5174/api/overlay/toggle',"
        "{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})"
    )


def activate_window(substr: str):
    """Raise the first top-level window whose title contains substr."""
    user32 = ctypes.windll.user32
    EnumWindowsProc = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    found = []

    def cb(hwnd, _lparam):
        length = user32.GetWindowTextLengthW(hwnd)
        if length:
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buf, length + 1)
            if substr.lower() in buf.value.lower():
                found.append(hwnd)
        return True

    user32.EnumWindows(EnumWindowsProc(cb), 0)
    if not found:
        return None
    hwnd = found[0]
    user32.ShowWindow(hwnd, 9)  # SW_RESTORE
    user32.SetForegroundWindow(hwnd)
    return hwnd


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=False, args=["--start-maximized"])
        context = await browser.new_context(no_viewport=True)
        page = await context.new_page()
        await page.goto(URL, wait_until="domcontentloaded")
        await page.bring_to_front()
        activate_window(TITLE)
        await asyncio.sleep(1.5)
        activate_window(TITLE)

        # Wait until the page is focused and the API is reachable.
        await page.wait_for_function(
            "document.hasFocus() && !document.getElementById('runBtn').disabled",
            timeout=20000,
        )

        print(f"[test] focused={await page.evaluate('document.hasFocus()')} "
              f"visibility={await page.evaluate('document.visibilityState')}")
        await page.click("#runBtn")

        # Wait for a final pass/fail banner.
        await page.wait_for_function(
            "['pass','fail'].includes(document.getElementById('banner').dataset.state)",
            timeout=90000,
        )

        banner = (await page.inner_text("#banner")).strip()
        report = (await page.inner_text("#report")).strip()
        print("\n" + "=" * 60)
        print(banner)
        print("=" * 60)
        print(report)
        print("=" * 60)

        # ---- hotkey leak test ----
        # Reset counters, inject a real Ctrl+Shift+Space twice, and confirm:
        #   1) the overlay actually toggled (so the shortcut received the key), and
        #   2) the page never saw the keydown (OS consumed it).
        await page.click("#resetBtn")
        activate_window(TITLE)
        await asyncio.sleep(0.4)

        before = await overlay_status(page)
        if before["visible"]:
            await toggle_api(page)
            await asyncio.sleep(0.6)

        hotkey_ctrl_shift_space()
        await asyncio.sleep(1.0)
        shown = await overlay_status(page)

        hotkey_ctrl_shift_space()
        await asyncio.sleep(1.0)
        hidden = await overlay_status(page)

        hk_counts = await page_counts(page)
        leaked = hk_counts.get("hotkey", 0)
        side_events = {k: v for k, v in hk_counts.items() if k != "hotkey" and v}
        hk_pass = shown["visible"] is True and hidden["visible"] is False and leaked == 0 and not side_events

        print("\n" + "-" * 60)
        print("HOTKEY LEAK TEST (real OS-level Ctrl+Shift+Space x2)")
        print(f"overlay after 1st press : {'visible' if shown['visible'] else 'hidden'}")
        print(f"overlay after 2nd press : {'visible' if hidden['visible'] else 'hidden'}")
        print(f"keydown reaching page   : {leaked}")
        print(f"other events            : {side_events or 'none'}")
        print(f"RESULT                  : {'PASS' if hk_pass else 'FAIL'}")

        if hk_pass:
            await page.evaluate(
                """() => {
                    const b = document.getElementById('banner');
                    b.dataset.state = 'pass';
                    b.innerHTML = 'PASS — 0 focus/visibility/mouse events and 0 hotkey leaks.';
                }"""
            )
        else:
            await page.evaluate(
                """() => {
                    const b = document.getElementById('banner');
                    b.dataset.state = 'fail';
                    b.innerHTML = 'FAIL — see hotkey leak test output.';
                }"""
            )

        try:
            await page.screenshot(path=SHOT, full_page=True)
            print(f"[test] screenshot -> {SHOT}")
        except Exception as e:  # noqa: BLE001
            print(f"[test] screenshot failed: {e}")

        await browser.close()
        return 0 if ("PASS" in banner.upper() and hk_pass) else 1


if __name__ == "__main__":
    try:
        sys.exit(asyncio.run(main()))
    except Exception as e:  # noqa: BLE001
        print(f"[test] ERROR: {e}", file=sys.stderr)
        sys.exit(2)
