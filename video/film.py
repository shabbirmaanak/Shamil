"""Film the real Omnisort app with a CDP screencast. Writes frames + scene markers."""
import asyncio, base64, json, os, time
from playwright.async_api import async_playwright

OUT = '/home/claude/film/frames'
os.makedirs(OUT, exist_ok=True)
frames = []   # (timestamp, filename)
marks = []    # (name, t)

CURSOR_JS = r"""
(() => {
  const c = document.createElement('div');
  c.id = '__cur';
  c.innerHTML = '<svg width="30" height="30" viewBox="0 0 24 24"><path d="M4 2 L4 19 L8.5 14.8 L11.6 21.5 L14.4 20.3 L11.4 13.7 L17.5 13.7 Z" fill="#fff" stroke="#0E1B2A" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  Object.assign(c.style, {position:'fixed', left:'0px', top:'0px', zIndex: 99999, pointerEvents:'none', filter:'drop-shadow(0 3px 6px rgba(0,0,0,.45))', transform:'translate(-4px,-2px)'});
  const add = () => document.body && !document.getElementById('__cur') && document.body.appendChild(c);
  document.addEventListener('DOMContentLoaded', add); add();
  addEventListener('mousemove', (e) => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; add(); }, true);
  addEventListener('mousedown', (e) => {
    const r = document.createElement('div');
    Object.assign(r.style, {position:'fixed', left:(e.clientX-22)+'px', top:(e.clientY-22)+'px', width:'44px', height:'44px', borderRadius:'50%', border:'3px solid #C9A227', zIndex:99998, pointerEvents:'none', transition:'transform .45s ease, opacity .45s ease', opacity:'1'});
    document.body.appendChild(r);
    requestAnimationFrame(() => { r.style.transform = 'scale(1.8)'; r.style.opacity = '0'; });
    setTimeout(() => r.remove(), 600);
  }, true);
})();
"""

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--force-device-scale-factor=1'])
        ctx = await b.new_context(viewport={'width': 1920, 'height': 1080}, device_scale_factor=1)
        await ctx.add_init_script(CURSOR_JS)
        pg = await ctx.new_page()
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        cdp = await ctx.new_cdp_session(pg)

        n = [0]
        def on_frame(ev):
            n[0] += 1
            fn = f'{OUT}/f{n[0]:05d}.jpg'
            with open(fn, 'wb') as fh:
                fh.write(base64.b64decode(ev['data']))
            frames.append((ev['metadata']['timestamp'], fn))
            asyncio.ensure_future(cdp.send('Page.screencastFrameAck', {'sessionId': ev['sessionId']}))
        cdp.on('Page.screencastFrame', on_frame)

        async def mark(name):
            marks.append((name, time.time()))
            print('mark', name, len(frames), flush=True)

        cur = {'x': 960, 'y': 600}
        async def move_to(sel=None, x=None, y=None, steps=28):
            if sel:
                bb = await pg.locator(sel).first.bounding_box()
                x, y = bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2
            await pg.mouse.move(x, y, steps=steps)
            cur['x'], cur['y'] = x, y
        async def click(sel, wait=600):
            await move_to(sel)
            await pg.wait_for_timeout(180)
            await pg.mouse.down(); await pg.wait_for_timeout(70); await pg.mouse.up()
            await pg.locator(sel).first.click(force=True, no_wait_after=True, timeout=3000) if False else None
            await pg.wait_for_timeout(wait)

        await pg.goto('http://localhost:4848/')
        await pg.wait_for_timeout(1500)
        await pg.mouse.move(960, 700)
        await cdp.send('Page.startScreencast', {'format': 'jpeg', 'quality': 92, 'maxWidth': 1920, 'maxHeight': 1080, 'everyNthFrame': 1})
        await pg.wait_for_timeout(300)

        # 1. start screen
        await mark('start')
        await move_to(x=960, y=640, steps=20)
        await pg.wait_for_timeout(1800)
        # 2. turn on OCR, pick Downloads
        await mark('pick')
        await click('#ocrToggle', 500)
        await click('[data-quick]:has-text("Downloads")', 900)
        # 3. disclaimer
        await mark('disclaimer')
        await pg.wait_for_timeout(1400)
        await click('#discTick', 500)
        await click('#discGo', 300)
        # 4. scanning with OCR + time estimate
        await mark('scan')
        await move_to(x=1200, y=820, steps=20)
        await pg.wait_for_selector('#progress', state='hidden', timeout=180000)
        await mark('pile')
        await move_to(x=960, y=900, steps=25)
        await pg.wait_for_timeout(2200)
        # 5. sort
        await mark('sort')
        await click('#sortBtn', 0)
        await pg.wait_for_timeout(5200)
        await mark('done')
        await pg.wait_for_timeout(2200)
        await click('#dView', 1600)
        # 6. open an Arabic scan: OCR + confidence
        await mark('ocr')
        await pg.fill('#search', '')
        await click('#search', 200)
        await pg.keyboard.type('الدعوه', delay=140)
        await pg.wait_for_timeout(900)
        await mark('search')
        await pg.wait_for_timeout(1300)
        await click('.res >> nth=0', 1800)
        await mark('inspector')
        await move_to(x=1500, y=640, steps=30)
        await pg.wait_for_timeout(1800)
        await click('#drawerClose', 600)
        await pg.fill('#search', ''); await pg.locator('#search').dispatch_event('input'); await pg.wait_for_timeout(400)
        # 7. duplicates
        await mark('dups')
        await click('#dupBtn', 900)
        await click('#discTick', 400)
        await click('#discGo', 1500)
        await mark('dups_panel')
        await move_to(x=760, y=470, steps=30)
        await pg.wait_for_timeout(1200)
        await pg.mouse.wheel(0, 380); await pg.wait_for_timeout(1400)
        await pg.mouse.wheel(0, 380); await pg.wait_for_timeout(1400)
        await click('#modalClose', 600)
        # 8. apply to disk (shortcut folders, safest)
        await mark('apply')
        await click('#applyBtn', 1400)
        await click('#applyGo', 1800)
        await mark('applied')
        await move_to('#dOpen', steps=30)
        await pg.wait_for_timeout(1800)
        # 9. undo
        await mark('undo')
        await click('#dUndo', 1600)
        await move_to('#uGo', steps=30)
        await pg.wait_for_timeout(900)
        await click('#uGo', 0)
        await mark('undo_anim')
        await pg.wait_for_selector('#rShow', timeout=60000)
        await pg.wait_for_timeout(1500)
        await mark('undo_report')
        await pg.wait_for_timeout(1800)
        await mark('end')

        await cdp.send('Page.stopScreencast')
        await pg.wait_for_timeout(300)

        # phone stills
        ph = await b.new_page(viewport={'width': 390, 'height': 844}, device_scale_factor=3, is_mobile=True, has_touch=True)
        await ph.goto('http://localhost:4848/'); await ph.wait_for_timeout(3500)
        await ph.screenshot(path='/home/claude/film/phone.png')
        await b.close()

    json.dump({'frames': frames, 'marks': marks}, open('/home/claude/film/timeline.json', 'w'))
    print('frames', len(frames))

asyncio.run(main())
