import asyncio
import base64
import aiohttp
from playwright.async_api import async_playwright

URL = "https://umat-student-app.vercel.app"
API_BASE = "http://127.0.0.1:5174"

async def api_post(session, path, json_data):
    async with session.post(f"{API_BASE}{path}", json=json_data) as resp:
        return await resp.json()

async def test():
    async with aiohttp.ClientSession() as session:
        async with async_playwright() as p:
            browser = await p.chromium.launch(headless=False, args=['--start-maximized'])
            context = await browser.new_context(no_viewport=True)
            page = await context.new_page()
            
            # Inject event counter script
            await page.add_init_script("""
                window.__eventCounts = { visibilitychange:0, blur:0, focus:0, focusin:0, focusout:0, mouseenter:0, mouseleave:0, hotkey:0 };
                window.addEventListener('visibilitychange', () => window.__eventCounts.visibilitychange++);
                window.addEventListener('blur', () => window.__eventCounts.blur++);
                window.addEventListener('focus', () => window.__eventCounts.focus++);
                document.addEventListener('focusin', () => window.__eventCounts.focusin++);
                document.addEventListener('focusout', () => window.__eventCounts.focusout++);
                document.documentElement.addEventListener('mouseenter', () => window.__eventCounts.mouseenter++);
                document.documentElement.addEventListener('mouseleave', () => window.__eventCounts.mouseleave++);
                window.addEventListener('keydown', e => {
                    if (e.ctrlKey && e.shiftKey && ['Space','KeyV','KeyX','KeyZ'].includes(e.code)) {
                        window.__eventCounts.hotkey++;
                    }
                });
            """)
            
            print(f"Navigating to {URL}...")
            await page.goto(URL, wait_until='domcontentloaded', timeout=60000)
            await page.bring_to_front()
            await asyncio.sleep(3)
            
            print("Page loaded.")
            
            # Show overlay via API
            print("Showing overlay...")
            await api_post(session, "/api/overlay/toggle", {})
            await asyncio.sleep(1)
            
            # Take screenshot
            print("Taking screenshot...")
            screenshot = await page.screenshot(full_page=True)
            print(f"Screenshot: {len(screenshot)} bytes")
            b64 = base64.b64encode(screenshot).decode()
            
            # Send to AI
            print("Sending to AI...")
            ai_result = await api_post(session, "/api/debug/ai-chat", {
                "prompt": "What website is this? What UI elements do you see? Be brief.",
                "imageBase64": b64,
                "imageType": "image/png"
            })
            print(f"AI Response: {ai_result}")
            
            # Interact with page while overlay is visible
            print("\nInteracting with page (click, scroll, mouse move)...")
            await page.mouse.move(200, 200)
            await asyncio.sleep(0.2)
            await page.mouse.move(500, 400)
            await asyncio.sleep(0.2)
            await page.evaluate('window.scrollBy(0, 300)')
            await asyncio.sleep(0.3)
            
            try:
                await page.click('a, button, input', { force: True, timeout: 2000 })
                print("Clicked an element")
            except:
                print("No clickable element found or click failed")
            
            await asyncio.sleep(0.5)
            
            # Check event counts
            print("\nFinal event counts:")
            counts = await page.evaluate("window.__eventCounts")
            print(counts)
            
            # Hide overlay
            print("\nHiding overlay...")
            await api_post(session, "/api/overlay/toggle", {})
            await asyncio.sleep(0.5)
            
            await browser.close()
            print("\n=== TEST COMPLETE ===")

import base64
asyncio.run(test())