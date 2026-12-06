import asyncio
from playwright.async_api import async_playwright

async def test():
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=False, args=['--start-maximized'])
        context = await browser.new_context(no_viewport=True)
        page = await context.new_page()
        await page.goto('http://localhost:5173/detect.html', wait_until='domcontentloaded')
        await page.bring_to_front()
        await asyncio.sleep(1)
        
        # Show overlay
        await page.evaluate("async () => fetch('http://127.0.0.1:5174/api/overlay/toggle',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})")
        await asyncio.sleep(0.5)
        
        # Click the page (should pass through overlay)
        await page.click('#runBtn', force=True)
        await asyncio.sleep(0.3)
        
        # Scroll
        await page.evaluate('window.scrollBy(0, 100)')
        await asyncio.sleep(0.3)
        
        # Move mouse around
        await page.mouse.move(200, 200)
        await page.mouse.move(500, 300)
        await asyncio.sleep(0.3)
        
        # Check events
        counts = await page.evaluate("""() => {
            const out = {};
            document.querySelectorAll('.card').forEach(c => {
                out[c.querySelector('.label').textContent] = +c.querySelector('.value').textContent;
            });
            return out;
        }""")
        print('Event counts during interaction:', counts)
        
        await browser.close()

asyncio.run(test())