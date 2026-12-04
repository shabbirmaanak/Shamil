"""Film the phone-access feature: desktop part (📱 button) and phone part (PIN, browse, search, preview)."""
import asyncio, base64, json, os, time
from playwright.async_api import async_playwright

F = '/home/claude/film/phone'; os.makedirs(f'{F}/desk', exist_ok=True); os.makedirs(f'{F}/ph', exist_ok=True)
FAKE_LAN = 'http://192.168.1.20:4949'
REAL = 'http://192.0.2.2:4949'

CURSOR_JS = open('/home/claude/film/film.py').read().split('CURSOR_JS = r"""')[1].split('"""')[0]
TOUCH_JS = r"""
(() => {
  const dot = (x, y) => {
    const r = document.createElement('div');
    Object.assign(r.style, {position:'fixed', left:(x-26)+'px', top:(y-26)+'px', width:'52px', height:'52px', borderRadius:'50%',
      background:'rgba(201,162,39,.35)', border:'3px solid rgba(201,162,39,.95)', zIndex:99999, pointerEvents:'none',
      transition:'transform .5s ease, opacity .5s ease'});
    document.body.appendChild(r);
    requestAnimationFrame(() => { r.style.transform = 'scale(1.5)'; r.style.opacity = '0'; });
    setTimeout(() => r.remove(), 650);
  };
  addEventListener('touchstart', (e) => { const t = e.touches[0]; t && dot(t.clientX, t.clientY); }, {capture:true, passive:true});
})();
"""

async def fake_info(route):
    resp = await route.fetch()
    j = await resp.json()
    if j.get('lan'): j['lan'] = [FAKE_LAN]
    await route.fulfill(response=resp, json=j)

def recorder(ctxname, cdp, out):
    frames = []
    def on_frame(ev):
        fn = f'{F}/{ctxname}/f{len(frames)+1:05d}.jpg'
        open(fn, 'wb').write(base64.b64decode(ev['data']))
        frames.append((ev['metadata']['timestamp'], fn))
        asyncio.ensure_future(cdp.send('Page.screencastFrameAck', {'sessionId': ev['sessionId']}))
    cdp.on('Page.screencastFrame', on_frame)
    return frames

async def main():
    marks = []
    def mark(n): marks.append((n, time.time())); print('mark', n, flush=True)
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        # ---------- desktop ----------
        ctx = await b.new_context(viewport={'width': 1920, 'height': 1080})
        await ctx.add_init_script(CURSOR_JS)
        await ctx.route('**/api/info', fake_info)
        pg = await ctx.new_page()
        await pg.goto('http://localhost:4949/'); await pg.wait_for_timeout(1500)
        await pg.click('[data-quick]:has-text("Downloads")'); await pg.wait_for_timeout(700)
        await pg.check('#discTick'); await pg.click('#discGo')
        await pg.wait_for_selector('#progress', state='hidden', timeout=120000); await pg.wait_for_timeout(800)
        await pg.click('#sortBtn'); await pg.wait_for_timeout(5500)
        if await pg.locator('#doneClose, .done .close').count():
            await pg.locator('#doneClose, .done .close').first.click()
        else:
            await pg.keyboard.press('Escape')
        await pg.wait_for_timeout(1200)
        await pg.mouse.move(900, 700)
        cdp = await ctx.new_cdp_session(pg)
        dframes = recorder('desk', cdp, 'desk')
        await cdp.send('Page.startScreencast', {'format': 'jpeg', 'quality': 92, 'maxWidth': 1920, 'maxHeight': 1080})
        await pg.wait_for_timeout(300)
        mark('desk_start')
        await pg.wait_for_timeout(1200)
        bb = await pg.locator('#phoneBtn').bounding_box()
        await pg.mouse.move(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2, steps=40)
        await pg.wait_for_timeout(300)
        await pg.click('#phoneBtn')
        mark('desk_modal')
        await pg.wait_for_timeout(1000)
        u = await pg.locator('.url').first.bounding_box()
        await pg.mouse.move(u['x'] + u['width'] * .7, u['y'] + u['height'] / 2, steps=30)
        await pg.wait_for_timeout(1600)
        pn = await pg.locator('.pin').first.bounding_box()
        await pg.mouse.move(pn['x'] + pn['width'] * .7, pn['y'] + pn['height'] / 2, steps=25)
        await pg.wait_for_timeout(2600)
        mark('desk_end')
        await cdp.send('Page.stopScreencast')
        pin = await pg.locator('.pin').first.inner_text()

        # ---------- phone ----------
        pc = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                                 user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')
        await pc.add_init_script(TOUCH_JS)
        ph = await pc.new_page()
        cdp2 = await pc.new_cdp_session(ph)
        pframes = recorder('ph', cdp2, 'ph')
        await ph.goto('about:blank')
        await ph.set_content('<body style="margin:0;background:#0E1B2A"></body>')
        await cdp2.send('Page.startScreencast', {'format': 'jpeg', 'quality': 92, 'maxWidth': 780, 'maxHeight': 1688})
        await ph.wait_for_timeout(500)
        mark('ph_load')
        await ph.goto(REAL + '/')
        await ph.wait_for_selector('#pinInput', timeout=15000)
        await ph.wait_for_timeout(1200)
        mark('ph_pin')
        await ph.locator('#pinInput').tap()
        await ph.keyboard.type(pin, delay=260)
        await ph.wait_for_timeout(500)
        await ph.locator('#pinGo').tap()
        await ph.wait_for_timeout(3500)
        mark('ph_groups')
        await ph.wait_for_timeout(2500)
        mark('ph_search')
        await ph.locator('#search').tap(); await ph.wait_for_timeout(400)
        await ph.keyboard.type('invoice', delay=170)
        await ph.wait_for_timeout(1500)
        await ph.locator('.res').first.tap()
        mark('ph_preview')
        await ph.wait_for_timeout(2600)
        await ph.mouse.wheel(0, 500); await ph.wait_for_timeout(1500)
        await ph.locator('#drawerClose').tap(); await ph.wait_for_timeout(600)
        await ph.fill('#search', ''); await ph.locator('#search').dispatch_event('input')
        mark('ph_arabic')
        await ph.locator('#search').tap(); await ph.wait_for_timeout(300)
        await ph.keyboard.type('الدعوه', delay=220)
        await ph.wait_for_timeout(1300)
        await ph.locator('.res').first.tap()
        await ph.wait_for_timeout(3200)
        mark('ph_end')
        await cdp2.send('Page.stopScreencast')
        await b.close()
    json.dump({'desk': dframes, 'ph': pframes, 'marks': marks}, open(f'{F}/timeline.json', 'w'))
    print('desk', len(dframes), 'ph', len(pframes))

asyncio.run(main())
