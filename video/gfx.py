"""Render all video graphics (cards + caption overlays) at 1920x1080 with Chrome."""
import asyncio, json
from playwright.async_api import async_playwright

G = '/home/claude/film/gfx'
BASE_CSS = """
*{box-sizing:border-box;margin:0}
html,body{width:1920px;height:1080px;overflow:hidden;font-family:Inter,'Noto Sans Arabic',sans-serif;color:#E7EDF2;-webkit-font-smoothing:antialiased}
.bg{position:absolute;inset:0;background:radial-gradient(1300px 800px at 82% -10%,#2F5D7C 0%,transparent 60%),radial-gradient(1000px 700px at -10% 40%,#17324A 0%,transparent 60%),#0E1B2A}
.blob{position:absolute;border-radius:50%;filter:blur(110px)}
.glass{background:rgba(23,50,74,.5);border:1px solid rgba(231,237,242,.16);border-radius:28px;box-shadow:0 30px 80px -24px rgba(0,0,0,.6),inset 0 1px 0 rgba(255,255,255,.07)}
.gold{color:#C9A227}
.ar{font-family:'Noto Sans Arabic','Noto Naskh Arabic',sans-serif;direction:rtl}
.eyebrow{text-transform:uppercase;letter-spacing:.16em;font-size:22px;font-weight:600;color:#C9A227}
h1{font-size:96px;letter-spacing:-.03em;line-height:1.02;font-weight:700}
h2{font-size:68px;letter-spacing:-.025em;line-height:1.08;font-weight:700}
p{font-size:30px;line-height:1.45;color:rgba(231,237,242,.75)}
"""
def page(body, transparent=False):
    bg = '' if transparent else '<div class="bg"></div><div class="blob" style="width:520px;height:520px;background:#C9A227;opacity:.13;top:6%;right:8%"></div><div class="blob" style="width:640px;height:640px;background:#2F5D7C;opacity:.35;bottom:-18%;left:6%"></div>'
    t = 'html,body{background:transparent!important}' if transparent else ''
    return f'<!doctype html><html><head><meta charset="utf-8"><style>{BASE_CSS}{t}</style></head><body>{bg}<div style="position:absolute;inset:0">{body}</div></body></html>'

LOGO = '<img src="file:///home/claude/film/gfx/icon.svg" style="width:{s}px;height:{s}px;border-radius:{r}px;box-shadow:0 20px 50px -10px rgba(0,0,0,.6)">'

CARDS = {
 'title': f'''<div style="height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:34px">
   {LOGO.format(s=150,r=34)}
   <div style="display:flex;align-items:baseline;gap:30px"><h1 style="font-size:140px">Shamil</h1><span class="ar gold" style="font-size:110px;font-weight:600">شامل</span></div>
   <p style="font-size:38px;max-width:1200px">Sort any messy folder — <b style="color:#E7EDF2">privately, on your own computer.</b></p>
   <div class="eyebrow" style="margin-top:10px">Mac &nbsp;·&nbsp; Windows &nbsp;·&nbsp; Offline &nbsp;·&nbsp; Free</div></div>''',
 'problem': '''<div style="height:100%;display:flex;flex-direction:column;justify-content:center;padding:0 200px;gap:30px">
   <div class="eyebrow">Sound familiar?</div>
   <h2 style="font-size:84px">Invoices, lesson plans, scans,<br>WhatsApp photos — <span class="gold">all in one folder.</span></h2>
   <p style="font-size:36px">In English <i>and</i> <span class="ar" style="font-size:40px">عربي</span>. Shamil reads them all and puts them in order.</p></div>''',
 'phone': '''<div style="height:100%;display:flex;align-items:center;justify-content:center;gap:120px;padding:0 160px">
   <div style="flex:1;display:flex;flex-direction:column;gap:28px">
     <div class="eyebrow">Phone access</div>
     <h2>Use it from your phone.</h2>
     <p>Open the address Shamil shows, type the PIN — on your own Wi-Fi. Your files never leave your network.</p></div>
   <div style="width:400px;padding:12px;border-radius:58px;background:#0a1520;border:1px solid rgba(231,237,242,.16);box-shadow:0 50px 100px -30px rgba(0,0,0,.8)">
     <img src="file:///home/claude/film/gfx/phone.jpg" style="width:100%;border-radius:46px;display:block"></div></div>''',
 'privacy': '''<div style="height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:56px;text-align:center">
   <div class="eyebrow">Private by design</div>
   <h2 style="font-size:84px">Your files never leave your computer.</h2>
   <div style="display:flex;gap:28px">
     <div class="glass" style="padding:34px 44px;width:330px"><div class="gold" style="font-size:54px;font-weight:700">100%</div><p style="font-size:26px">offline</p></div>
     <div class="glass" style="padding:34px 44px;width:330px"><div class="gold" style="font-size:54px;font-weight:700">0</div><p style="font-size:26px">uploads or accounts</p></div>
     <div class="glass" style="padding:34px 44px;width:330px"><div class="gold" style="font-size:54px;font-weight:700">0</div><p style="font-size:26px">files deleted without asking</p></div>
     <div class="glass" style="padding:34px 44px;width:330px"><div class="gold" style="font-size:54px;font-weight:700">1 click</div><p style="font-size:26px">undo, even days later</p></div>
   </div></div>''',
}

def install(os_name, icon, steps, note):
    lis = ''.join(f'''<div class="glass" style="display:flex;gap:30px;align-items:center;padding:26px 34px;border-radius:22px">
      <div style="flex:none;width:58px;height:58px;border-radius:50%;background:#C9A227;color:#0E1B2A;display:grid;place-items:center;font-size:30px;font-weight:700">{i+1}</div>
      <div style="font-size:33px;line-height:1.35">{s}</div></div>''' for i, s in enumerate(steps))
    return f'''<div style="height:100%;display:flex;flex-direction:column;justify-content:center;padding:0 190px;gap:22px">
      <div class="eyebrow">Installation</div>
      <div style="display:flex;align-items:center;gap:24px;margin-bottom:18px">{icon}<h2>Install on {os_name}</h2></div>
      {lis}
      <p style="font-size:24px;margin-top:8px">{note}</p></div>'''

APPLE = '<svg width="74" height="74" viewBox="0 0 24 24" fill="#E7EDF2"><path d="M16.4 12.6c0-2.4 2-3.6 2.1-3.7-1.2-1.7-3-1.9-3.6-2-1.5-.2-3 .9-3.8.9-.8 0-2-.9-3.3-.9-1.7 0-3.3 1-4.1 2.5-1.8 3.1-.5 7.6 1.3 10.1.8 1.2 1.8 2.6 3.1 2.5 1.2 0 1.7-.8 3.2-.8s1.9.8 3.2.8c1.3 0 2.2-1.2 3-2.4.9-1.4 1.3-2.7 1.3-2.8-.1 0-2.4-.9-2.4-4.2zM14 5.4c.7-.8 1.1-1.9 1-3-1 0-2.1.7-2.8 1.5-.6.7-1.2 1.8-1 2.9 1 .1 2.1-.6 2.8-1.4z"/></svg>'
WIN = '<svg width="66" height="66" viewBox="0 0 24 24" fill="#E7EDF2"><path d="M3 5.5l7.4-1v7.1H3zm0 13l7.4 1v-7H3zm8.3 1.1L21 21v-8.4h-9.7zm0-15.2v7.2H21V3z"/></svg>'
CARDS['mac'] = install('Mac', APPLE, [
  'Download <b>Shamil-mac.zip</b> and double-click to unzip.',
  'Drag <b>Shamil</b> into your <b>Applications</b> folder.',
  'Open it. If macOS says it can\'t be opened, click <b>Done</b>.',
  '<b>System Settings → Privacy &amp; Security</b> → click <b class="gold">Open Anyway</b>. Only once.'],
  'Apple Silicon &amp; Intel · macOS 11 or later · about 120 MB')
CARDS['win'] = install('Windows', WIN, [
  'Download <b>Shamil-Setup.exe</b> (or the zipped installer).',
  'Run it. If SmartScreen appears: <b>More info → <span class="gold">Run anyway</span></b>.',
  'Installs just for you — <b>no administrator password</b> needed.',
  'Open <b>Shamil</b> from the Start menu or desktop shortcut.'],
  'Windows 10 &amp; 11 · 64-bit · about 40 MB')
CARDS['outro'] = f'''<div style="height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:30px">
   {LOGO.format(s=130,r=30)}
   <div style="display:flex;align-items:baseline;gap:26px"><h1 style="font-size:110px">Shamil</h1><span class="ar gold" style="font-size:88px;font-weight:600">شامل</span></div>
   <p style="font-size:40px;color:#E7EDF2">Give your folders a clear head.</p>
   <div style="display:flex;gap:20px;margin-top:14px">
     <div style="background:#C9A227;color:#0E1B2A;font-size:30px;font-weight:700;padding:20px 40px;border-radius:18px">Download for Mac</div>
     <div class="glass" style="font-size:30px;font-weight:700;padding:20px 40px;border-radius:18px">Download for Windows</div></div>
   <p style="font-size:26px;margin-top:40px">Developed by: <b style="color:#E7EDF2">Shabbir Maanak</b></p></div>'''

CAPS = json.load(open('/home/claude/film/captions.json'))

def caption(n, total, title, sub):
    return f'''<div style="position:absolute;left:64px;bottom:96px;display:flex;align-items:center;gap:26px;padding:24px 40px 24px 26px;border-radius:26px;
      background:rgba(14,27,42,.84);border:1px solid rgba(231,237,242,.18);box-shadow:0 24px 60px -16px rgba(0,0,0,.7)">
      <div style="flex:none;width:64px;height:64px;border-radius:18px;background:#C9A227;color:#0E1B2A;display:grid;place-items:center;font-size:30px;font-weight:800">{n}</div>
      <div><div style="font-size:38px;font-weight:700;letter-spacing:-.01em">{title}</div>
      <div style="font-size:25px;color:rgba(231,237,242,.72);margin-top:4px">{sub}</div></div></div>
      <div style="position:absolute;right:64px;bottom:110px;display:flex;align-items:center;gap:12px;padding:10px 18px 10px 12px;border-radius:999px;background:rgba(14,27,42,.7);border:1px solid rgba(231,237,242,.14)">
      <img src="file:///home/claude/film/gfx/icon.svg" style="width:34px;height:34px;border-radius:8px"><span style="font-size:22px;font-weight:700">Shamil</span><span class="ar gold" style="font-size:22px">شامل</span></div>'''

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--allow-file-access-from-files'])
        pg = await b.new_page(viewport={'width': 1920, 'height': 1080})
        for k, body in CARDS.items():
            open(f'{G}/{k}.html', 'w').write(page(body))
            await pg.goto(f'file://{G}/{k}.html'); await pg.wait_for_timeout(400)
            await pg.screenshot(path=f'{G}/card_{k}.png')
        for i, c in enumerate(CAPS):
            open(f'{G}/cap{i}.html', 'w').write(page(caption(i + 1, len(CAPS), c['title'], c['sub']), True))
            await pg.goto(f'file://{G}/cap{i}.html'); await pg.wait_for_timeout(250)
            await pg.screenshot(path=f'{G}/cap{i}.png', omit_background=True)
        await b.close()
asyncio.run(main())
