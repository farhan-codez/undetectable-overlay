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

        # Take screenshot and put it on clipboard via the main process
        # We'll use the clipboard:read IPC which goes through readClipboardPayload()
        print('Testing clipboard:read IPC (uses readClipboardPayload with downscaling)...')
        
        result = await page.evaluate("""async () => {
            return await window.electronAPI.readClipboard();
        }""")
        print('Clipboard read result:', result)

        # Now put an image on clipboard and test again
        screenshot = await page.screenshot(full_page=True)
        print(f'Screenshot: {len(screenshot)} bytes')
        b64 = base64.b64encode(screenshot).decode()
        
        # Put image on clipboard via main process
        await page.evaluate("""async (img) => {
            // Write to clipboard via main process
            const { clipboard } = require('electron');
            const buf = Buffer.from(img, 'base64');
            const nativeImage = require('electron').nativeImage;
            const img = nativeImage.createFromBuffer(buf);
            clipboard.writeImage(img);
        }""", b64)
        
        print('Image written to clipboard, reading back...')
        result = await page.evaluate("""async () => {
            return await window.electronAPI.readClipboard();
        }""")
        
        if result.get('imageDataUrl'):
            length = len(result['imageDataUrl'])
            img_type = result['imageType']
            print(f'Clipboard image length: {length} chars, type: {img_type}')
            if img_type == 'image/jpeg' and length < 111632:
                print('✓ DOWNSALED: JPEG and smaller than original PNG')
            else:
                print('✗ Not downscaled or not JPEG')
        else:
            print('No image in clipboard result:', result)

        await browser.close()

asyncio.run(test())