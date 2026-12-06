import asyncio
import base64
from playwright.async_api import async_playwright

async def test():
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=False, args=['--start-maximized'])
        context = await browser.new_context(no_viewport=True)
        page = await context.new_page()
        await page.goto('http://localhost:5173/detect.html', wait_until='domcontentloaded')
        await page.bring_to_front()
        await asyncio.sleep(1)
        
        print("=== 1. Initial state ===")
        counts = await page.evaluate("""() => {
            const out = {};
            document.querySelectorAll('.card').forEach(c => {
                out[c.querySelector('.label').textContent] = +c.querySelector('.value').textContent;
            });
            return out;
        }""")
        print(counts)
        
        # 2. Take a screenshot of the page
        print("\n=== 2. Taking screenshot ===")
        screenshot = await page.screenshot(full_page=True)
        print(f"Screenshot: {len(screenshot)} bytes")
        
        # 3. Show overlay
        print("\n=== 3. Showing overlay ===")
        await page.evaluate("async () => fetch('http://127.0.0.1:5174/api/overlay/toggle',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})")
        await asyncio.sleep(0.5)
        
        # 4. Simulate clipboard image paste via API (since we can't do real clipboard in Playwright easily)
        print("\n=== 4. Sending image to AI via clipboard API ===")
        b64 = base64.b64encode(screenshot).decode()
        await page.evaluate("""async (img) => {
            await fetch('http://127.0.0.1:5174/api/ai/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ prompt: 'What is in this screenshot? Be brief.', imageBase64: img, imageType: 'image/png' })
            }).then(r => r.json()).then(d => console.log('AI response:', d));
        }""", b64)
        await asyncio.sleep(3)  # Wait for AI response
        
        # 5. Check overlay has response
        print("\n=== 5. Checking overlay content ===")
        overlay_content = await page.evaluate("""async () => {
            // We can't see the overlay from here since it's a separate window
            // But we can check if the page still works
            return 'overlay not inspectable from page context';
        }""")
        print(overlay_content)
        
        # 6. Continue interacting with page
        print("\n=== 6. Interacting with page after AI ===")
        await page.click('#runBtn', force=True)
        await asyncio.sleep(0.3)
        await page.evaluate('window.scrollBy(0, 200)')
        await asyncio.sleep(0.3)
        await page.mouse.move(300, 300)
        await page.mouse.move(600, 400)
        await asyncio.sleep(0.3)
        
        # 7. Final event counts
        print("\n=== 7. Final event counts ===")
        counts = await page.evaluate("""() => {
            const out = {};
            document.querySelectorAll('.card').forEach(c => {
                out[c.querySelector('.label').textContent] = +c.querySelector('.value').textContent;
            });
            return out;
        }""")
        print(counts)
        
        await browser.close()
        print("\n=== DONE ===")

asyncio.run(test())