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

        # Take screenshot
        screenshot = await page.screenshot(full_page=True)
        print(f'Screenshot: {len(screenshot)} bytes')

        # Convert to base64
        b64 = base64.b64encode(screenshot).decode()
        print(f'Original base64 length: {len(b64)} chars')

        # Show overlay
        await page.evaluate("async () => fetch('http://127.0.0.1:5174/api/overlay/toggle',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})")
        await asyncio.sleep(0.5)

        # Send to AI via debug endpoint
        print('Sending to AI via debug endpoint...')
        result = await page.evaluate("""async (img) => {
            const r = await fetch('http://127.0.0.1:5174/api/debug/ai-chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ prompt: 'What do you see? Be brief.', imageBase64: img, imageType: 'image/png' })
            });
            return r.json();
        }""", b64)
        print('AI Response:', result)

        await browser.close()

asyncio.run(test())