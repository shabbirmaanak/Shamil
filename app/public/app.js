// Shamil canvas — physics-driven sorting UI. Works with mouse and touch.
const $ = (s) => document.querySelector(s);
const KIND_COLOR = {
  document: '#6ea8fe', slides: '#f59f5b', sheet: '#4cc38a', image: '#c58af9', video: '#ff6b8a', audio: '#f2c94c',
  code: '#5ad1d9', archive: '#a3a3a3', installer: '#8d99ae', font: '#d4a373', other: '#6b7280',
};
const KIND_NAME = {
  document: 'Documents', slides: 'Slides', sheet: 'Sheets', image: 'Images', video: 'Video', audio: 'Audio',
  code: 'Code', archive: 'Archives', installer: 'Installers', font: 'Fonts', other: 'Other',
};
const CARD_W = 26, CARD_H = 32, GAP = 4;

let info = {};
let ws = { root: null, items: [], pods: [], undo: { pending: false } };
let chosenRoot = null;
const nodes = new Map(); // id -> node
let pods = []; // {id,name,x,y,r,count,size,...}
let sorted = false;
let query = '';

const binName = () => (info.platform === 'win32' ? 'Recycle Bin' : 'Trash');

// ---------------------------------------------------------------- api
async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, {
      method: opts.body ? 'POST' : 'GET',
      headers: opts.body ? { 'Content-Type': 'application/json' } : {},
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
    });
  } catch {
    offline();
    throw new Error('Shamil is not running. Keep the Terminal window open, or double-click start-mac.command again.');
  }
  if (res.status === 401 && path !== '/api/auth') {
    showPin();
    throw new Error('PIN required');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// Shown when the local Shamil program stopped (e.g. its Terminal window was closed).
let offlineTimer = null;
function offline() {
  if (offlineTimer) return;
  modal(`<h3>Shamil is not running</h3>
    <p>This page talks to the Shamil program on your computer, and it has stopped.</p>
    <p><b>On a Mac:</b> double-click <code>start-mac.command</code> again and keep its Terminal window open while you work.<br/>
    <b>On Windows:</b> double-click <code>start-windows.bat</code> and keep the black window open.<br/>
    <b>On a phone:</b> check that the computer is awake and on the same Wi-Fi.</p>
    <p>If it stopped by itself, please send the last lines of the Terminal window.</p>
    <p style="color:var(--accent)">Waiting to reconnect…</p>`);
  offlineTimer = setInterval(async () => {
    try {
      await fetch('/api/info', { cache: 'no-store' });
      clearInterval(offlineTimer);
      offlineTimer = null;
      closeModal();
      toast('Reconnected.');
      boot();
    } catch {}
  }, 2000);
}

function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), ms);
}

const fmtSize = (b) => (b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(0) + ' KB' : b < 1073741824 ? (b / 1048576).toFixed(1) + ' MB' : (b / 1073741824).toFixed(2) + ' GB');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const isRtl = (s) => /[؀-ۿ]/.test(String(s).slice(0, 400));

// ---------------------------------------------------------------- canvas & camera
const canvas = $('#canvas');
const ctx = canvas.getContext('2d');
let W = 0, H = 0, DPR = 1;
const cam = { x: 0, y: 0, z: 1 };
let camTarget = null;

function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = canvas.clientWidth;
  H = canvas.clientHeight;
  canvas.width = W * DPR;
  canvas.height = H * DPR;
  wake();
}
let wasNarrow = null;
window.addEventListener('resize', () => {
  resize();
  const narrow = W < 760;
  if (wasNarrow !== null && narrow !== wasNarrow && sorted) { const l = pods; pods = []; layoutPods(l); nodes.forEach((n) => (n._t = null)); fit(); }
  wasNarrow = narrow;
});

const toWorld = (sx, sy) => ({ x: (sx - W / 2) / cam.z + cam.x, y: (sy - H / 2) / cam.z + cam.y });

function fit(animate = true) {
  const pts = [];
  if (sorted && pods.length) pods.forEach((p) => pts.push([p.x - p.r, p.y - p.r - 40], [p.x + p.r, p.y + p.r + 30]));
  else nodes.forEach((n) => pts.push([n.tx ?? n.x, n.ty ?? n.y]));
  if (!pts.length) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  pts.forEach(([x, y]) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); });
  if (W < 760 && sorted && pods.length) {
    const maxD = Math.max(...pods.map((p) => p.r * 2));
    const z = Math.min(1.6, (W - 40) / (Math.max(maxD, 260) + 40));
    const barBottom = (document.querySelector('.bar')?.getBoundingClientRect().bottom || 120) + 16;
    const t = { x: 0, y: pods[0].y - pods[0].r - 60 + (H / 2 - barBottom) / z, z };
    if (animate) camTarget = t; else Object.assign(cam, t);
    return wake();
  }
  const pad = 80, top = (document.querySelector('.bar')?.getBoundingClientRect().bottom || 70) + 10;
  const z = Math.min(2.2, Math.max(0.12, Math.min((W - pad) / (x1 - x0 + 60), (H - pad - top) / (y1 - y0 + 60))));
  const t = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 - top / 2 / z, z };
  if (animate) camTarget = t;
  else Object.assign(cam, t);
  wake();
}

// ---------------------------------------------------------------- nodes & thumbnails
const thumbQueue = [];
let thumbsLoading = 0;
function queueThumb(n) {
  if (n.item.kind !== 'image' || n.item.size > 8 * 1048576 || !['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(n.item.ext)) return;
  thumbQueue.push(n);
  pumpThumbs();
}
function pumpThumbs() {
  while (thumbsLoading < 4 && thumbQueue.length) {
    const n = thumbQueue.shift();
    thumbsLoading++;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => { n.img = img; thumbsLoading--; pumpThumbs(); wake(); };
    img.onerror = () => { thumbsLoading--; pumpThumbs(); };
    img.src = '/api/file/' + n.item.id;
  }
}

function syncNodes(items) {
  const keep = new Set(items.map((i) => i.id));
  for (const id of nodes.keys()) if (!keep.has(id)) nodes.delete(id);
  const R = Math.sqrt(items.length) * 18 + 40;
  items.forEach((it) => {
    let n = nodes.get(it.id);
    if (!n) {
      const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * R;
      n = { id: it.id, x: Math.cos(a) * d, y: Math.sin(a) * d, vx: 0, vy: 0, item: it, img: null, rot: (Math.random() - 0.5) * 0.5 };
      nodes.set(it.id, n);
      if (nodes.size < 600) queueThumb(n);
    }
    n.item = it;
  });
}

function layoutPods(list) {
  // Pack pod circles around the centre using a golden-angle spiral.
  const placed = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  const narrow = W < 760;
  let colY = 0;
  list.forEach((p, i) => {
    if (narrow) {
      // Phones: one readable column; pan up/down to browse.
      const area = p.count * (CARD_W + GAP) * (CARD_H + GAP) * 1.35;
      p.r = Math.max(52, Math.sqrt(area / Math.PI) + 22);
      p.x = 0;
      p.y = colY + p.r + 60;
      colY = p.y + p.r + 30;
      placed.push(p);
      return;
    }
    const area = p.count * (CARD_W + GAP) * (CARD_H + GAP) * 1.35;
    p.r = Math.max(52, Math.sqrt(area / Math.PI) + 22);
    const old = pods.find((o) => o.id === p.id);
    if (old && sorted) { p.x = old.x; p.y = old.y; placed.push(p); return; }
    if (i === 0) { p.x = 0; p.y = 0; placed.push(p); return; }
    for (let s = 1; s < 4000; s++) {
      const a = s * golden, d = 14 * Math.sqrt(s) * 6;
      const x = Math.cos(a) * d, y = Math.sin(a) * d * 0.8;
      if (placed.every((q) => Math.hypot(q.x - x, q.y - y) > q.r + p.r + 60)) { p.x = x; p.y = y; break; }
    }
    placed.push(p);
  });
  pods = list;
}

function targetFor(n) {
  if (!sorted) return { x: 0, y: 0, r: Math.sqrt(nodes.size) * 16 + 30 };
  const p = pods.find((q) => q.id === n.item.pod);
  return p ? { x: p.x, y: p.y + 6, r: p.r - 20 } : { x: 0, y: 0, r: 60 };
}

// ---------------------------------------------------------------- physics
let running = false, calm = 0;
function wake() {
  calm = 0;
  if (!running) { running = true; requestAnimationFrame(frame); }
}

function step() {
  const list = [...nodes.values()];
  const cell = 34;
  const grid = new Map();
  for (const n of list) {
    const k = ((n.x / cell) | 0) + ',' + ((n.y / cell) | 0);
    (grid.get(k) || grid.set(k, []).get(k)).push(n);
  }
  let energy = 0;
  for (const n of list) {
    if (n === drag.node) continue;
    const t = n._t || (n._t = targetFor(n));
    const dx = t.x - n.x, dy = t.y - n.y;
    const d = Math.hypot(dx, dy) || 1;
    // Spring toward the pod; gentle inside the pod so cards settle naturally.
    const pull = d > t.r ? 0.012 * (d - t.r * 0.6) / d : 0.0025;
    n.vx += dx * pull;
    n.vy += dy * pull;
    // Collisions with nearby cards
    const gx = (n.x / cell) | 0, gy = (n.y / cell) | 0;
    for (let ix = -1; ix <= 1; ix++) for (let iy = -1; iy <= 1; iy++) {
      const b = grid.get(gx + ix + ',' + (gy + iy));
      if (!b) continue;
      for (const m of b) {
        if (m === n) continue;
        let ox = n.x - m.x, oy = n.y - m.y;
        const minX = CARD_W + GAP, minY = CARD_H + GAP;
        if (Math.abs(ox) < minX && Math.abs(oy) < minY) {
          if (!ox && !oy) { ox = Math.random() - 0.5; oy = Math.random() - 0.5; }
          const px = (minX - Math.abs(ox)) * Math.sign(ox), py = (minY - Math.abs(oy)) * Math.sign(oy);
          if (Math.abs(px) < Math.abs(py)) n.vx += px * 0.08; else n.vy += py * 0.08;
        }
      }
    }
    n.vx *= 0.82;
    n.vy *= 0.82;
    n.x += n.vx;
    n.y += n.vy;
    n.rot *= 0.96;
    energy = Math.max(energy, Math.abs(n.vx) + Math.abs(n.vy));
  }
  return energy;
}

function frame() {
  const e = step();
  if (camTarget) {
    cam.x += (camTarget.x - cam.x) * 0.12;
    cam.y += (camTarget.y - cam.y) * 0.12;
    cam.z += (camTarget.z - cam.z) * 0.12;
    if (Math.abs(camTarget.z - cam.z) < 0.001 && Math.abs(camTarget.x - cam.x) < 0.5) camTarget = null;
  }
  draw();
  calm = e < 0.03 && !camTarget && !drag.active ? calm + 1 : 0;
  if (calm > 40) { running = false; return; }
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- drawing
function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

let hits = null; // Set of ids from server search (names + OCR/text, LSD-aware folding)
function matches(n) {
  if (!query) return true;
  return hits ? hits.has(n.id) : (n.item.name + ' ' + n.item.rel).toLowerCase().includes(query);
}

function draw() {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.clearRect(0, 0, W, H);
  // dotted backdrop
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  const spacing = 28 * cam.z;
  if (spacing > 9) {
    const ox = (W / 2 - cam.x * cam.z) % spacing, oy = (H / 2 - cam.y * cam.z) % spacing;
    for (let x = ox; x < W; x += spacing) for (let y = oy; y < H; y += spacing) ctx.fillRect(x, y, 1.5, 1.5);
  }
  ctx.setTransform(DPR * cam.z, 0, 0, DPR * cam.z, DPR * (W / 2 - cam.x * cam.z), DPR * (H / 2 - cam.y * cam.z));

  // pods
  if (sorted) {
    for (const p of pods) {
      const hot = drag.overPod === p;
      // frosted glass bubble: soft fill, light rim, highlight on top
      const g = ctx.createRadialGradient(p.x - p.r * 0.35, p.y - p.r * 0.45, p.r * 0.1, p.x, p.y, p.r);
      g.addColorStop(0, hot ? 'rgba(201,162,39,0.22)' : 'rgba(255,255,255,0.13)');
      g.addColorStop(1, hot ? 'rgba(201,162,39,0.06)' : 'rgba(255,255,255,0.03)');
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.lineWidth = hot ? 2.5 / Math.max(cam.z, 0.4) : 1.1 / Math.max(cam.z, 0.4);
      ctx.strokeStyle = hot ? '#C9A227' : 'rgba(255,255,255,0.22)';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r - 3 / Math.max(cam.z, 0.4), Math.PI * 1.1, Math.PI * 1.65);
      ctx.strokeStyle = hot ? 'rgba(255,230,150,0.7)' : p.color + 'aa';
      ctx.lineWidth = 2.2 / Math.max(cam.z, 0.4);
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.lineCap = 'butt';
      const fs = Math.max(13, 12 / cam.z);
      ctx.font = `600 ${fs}px ${getComputedStyle(document.body).fontFamily}`;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#E7EDF2';
      ctx.fillText(p.name, p.x, p.y - p.r - fs * 0.9);
      ctx.font = `${fs * 0.78}px ${getComputedStyle(document.body).fontFamily}`;
      ctx.fillStyle = '#9DB2C4';
      ctx.fillText(`${p.count} files · ${fmtSize(p.size)}${p.dupes ? ` · ${p.dupes} duplicates` : ''}`, p.x, p.y - p.r - fs * 0.9 + fs * 1.15);
    }
  }

  // cards
  const showText = cam.z > 0.7;
  ctx.textAlign = 'center';
  ctx.font = `700 7px ui-sans-serif, sans-serif`;
  for (const n of nodes.values()) {
    const it = n.item;
    const faded = query && !matches(n);
    ctx.globalAlpha = faded ? 0.12 : 1;
    ctx.save();
    ctx.translate(n.x, n.y);
    if (n.rot) ctx.rotate(n.rot);
    const x = -CARD_W / 2, y = -CARD_H / 2;
    const col = KIND_COLOR[it.kind] || KIND_COLOR.other;
    roundRect(x, y, CARD_W, CARD_H, 5);
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fill();
    if (n.img && cam.z * CARD_W > 12) {
      ctx.save();
      ctx.clip();
      const s = Math.max(CARD_W / n.img.width, CARD_H / n.img.height);
      ctx.drawImage(n.img, -n.img.width * s / 2, -n.img.height * s / 2, n.img.width * s, n.img.height * s);
      ctx.restore();
      roundRect(x, y, CARD_W, CARD_H, 5);
    } else {
      ctx.fillStyle = col;
      ctx.fillRect(x, y, CARD_W, 5);
      if (showText) {
        ctx.fillStyle = col;
        ctx.fillText((it.ext || '?').slice(0, 4).toUpperCase(), 0, 4);
      }
    }
    const sel = selectedId === it.id;
    const hit = query && !faded;
    ctx.lineWidth = sel || hit ? 2 : 0.8;
    ctx.strokeStyle = sel ? '#C9A227' : hit ? '#ffffff' : 'rgba(255,255,255,0.28)';
    ctx.stroke();
    if (it.dup) {
      ctx.fillStyle = it.dupType === 'versions' ? '#C9A227' : '#ff6b6b';
      ctx.beginPath();
      ctx.arc(CARD_W / 2 - 3, -CARD_H / 2 + 3, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    if (it.confidence === 'low' || it.confidence === 'medium') {
      ctx.fillStyle = '#C9A227';
      ctx.beginPath();
      ctx.arc(-CARD_W / 2 + 3, -CARD_H / 2 + 3, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
    if (it.script === 'arabic' || it.script === 'lsd/urdu') {
      ctx.fillStyle = '#C9A227';
      ctx.font = `700 8px ${getComputedStyle(document.body).fontFamily}`;
      if (showText) ctx.fillText('ع', 0, CARD_H / 2 - 4);
      ctx.font = `700 7px ui-sans-serif, sans-serif`;
    }
    ctx.restore();
  }
  ctx.globalAlpha = 1;

  // label under dragged / hovered card
  const label = drag.node || hover;
  if (label) {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    const sx = (label.x - cam.x) * cam.z + W / 2, sy = (label.y - cam.y) * cam.z + H / 2 + (CARD_H / 2) * cam.z + 16;
    ctx.font = `12px ${getComputedStyle(document.body).fontFamily}`;
    const t = label.item.name.length > 46 ? label.item.name.slice(0, 44) + '…' : label.item.name;
    const w = ctx.measureText(t).width + 16;
    ctx.fillStyle = 'rgba(10,21,32,.9)';
    roundRect(sx - w / 2, sy - 12, w, 22, 6);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.fillText(t, sx, sy + 3);
  }
}

// ---------------------------------------------------------------- input (mouse + touch + pinch)
const pointers = new Map();
const drag = { active: false, node: null, pan: false, sx: 0, sy: 0, moved: false, overPod: null, pinch: null };
let hover = null;
let selectedId = null;

function nodeAt(wx, wy) {
  const arr = [...nodes.values()];
  for (let i = arr.length - 1; i >= 0; i--) {
    const n = arr[i];
    if (Math.abs(wx - n.x) < CARD_W / 2 + 2 && Math.abs(wy - n.y) < CARD_H / 2 + 2) return n;
  }
  return null;
}
function podAt(wx, wy) {
  return pods.find((p) => Math.hypot(wx - p.x, wy - p.y) < p.r) || null;
}
function podLabelAt(wx, wy) {
  const fs = Math.max(13, 12 / cam.z);
  return pods.find((p) => Math.abs(wx - p.x) < Math.max(80, p.name.length * fs * 0.3) && wy > p.y - p.r - fs * 2.2 && wy < p.y - p.r + fs * 0.6) || null;
}

canvas.addEventListener('pointerdown', (e) => {
  hideResults();
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    drag.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: cam.z };
    drag.node = null;
    drag.pan = false;
    return;
  }
  const w = toWorld(e.offsetX, e.offsetY);
  drag.active = true;
  drag.moved = false;
  drag.sx = e.offsetX;
  drag.sy = e.offsetY;
  drag.node = nodeAt(w.x, w.y);
  drag.pan = !drag.node;
  drag.cam = { ...cam };
  camTarget = null;
  canvas.classList.add('dragging');
  wake();
});

canvas.addEventListener('pointermove', (e) => {
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
  if (drag.pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    cam.z = Math.max(0.1, Math.min(4, drag.pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / drag.pinch.d));
    wake();
    return;
  }
  const w = toWorld(e.offsetX, e.offsetY);
  if (!drag.active) {
    const h = nodeAt(w.x, w.y);
    if (h !== hover) { hover = h; wake(); }
    return;
  }
  if (Math.hypot(e.offsetX - drag.sx, e.offsetY - drag.sy) > 5) drag.moved = true;
  if (drag.node && drag.moved) {
    drag.node.x = w.x;
    drag.node.y = w.y;
    drag.node.vx = drag.node.vy = 0;
    drag.overPod = sorted ? podAt(w.x, w.y) : null;
  } else if (drag.pan) {
    cam.x = drag.cam.x - (e.offsetX - drag.sx) / cam.z;
    cam.y = drag.cam.y - (e.offsetY - drag.sy) / cam.z;
  }
  wake();
});

async function endPointer(e) {
  pointers.delete(e.pointerId);
  if (drag.pinch) { if (pointers.size < 2) drag.pinch = null; return; }
  if (!drag.active) return;
  drag.active = false;
  canvas.classList.remove('dragging');
  const n = drag.node;
  const w = toWorld(e.offsetX, e.offsetY);
  if (!drag.moved) {
    if (n) openItem(n.item.id);
    else {
      const p = sorted && (podLabelAt(w.x, w.y) || podAt(w.x, w.y));
      if (p) openPod(p.id); else closeDrawer();
    }
  } else if (n && drag.overPod && drag.overPod.id !== n.item.pod) {
    const target = drag.overPod;
    drag.overPod = null;
    await moveItem(n.item.id, target.id);
  }
  drag.overPod = null;
  drag.node = null;
  wake();
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('pointerleave', () => { if (hover) { hover = null; wake(); } });

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  camTarget = null;
  const before = toWorld(e.offsetX, e.offsetY);
  const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
  cam.z = Math.max(0.1, Math.min(4, cam.z * factor));
  const after = toWorld(e.offsetX, e.offsetY);
  cam.x += before.x - after.x;
  cam.y += before.y - after.y;
  wake();
}, { passive: false });

$('#zoomIn').onclick = () => { camTarget = { ...cam, z: Math.min(4, cam.z * 1.4) }; wake(); };
$('#zoomOut').onclick = () => { camTarget = { ...cam, z: Math.max(0.1, cam.z / 1.4) }; wake(); };
$('#zoomFit').onclick = () => fit();

// ---------------------------------------------------------------- workspace
function applyWorkspace(data, { relayout = false } = {}) {
  ws = data;
  syncNodes(ws.items);
  const podList = ws.pods.map((p) => ({ ...p, color: KIND_COLOR[Object.entries(p.kinds || {}).sort((a, b) => b[1] - a[1])[0]?.[0]] || '#888' }));
  if (podList.length) {
    if (relayout) sorted = false;
    layoutPods(podList);
    sorted = true;
  } else {
    sorted = false;
    pods = [];
  }
  nodes.forEach((n) => (n._t = null));
  renderChrome();
  wake();
}

function renderChrome() {
  const has = ws.items.length > 0;
  $('#empty').hidden = has || !!scanTimer;
  $('#sortBtn').disabled = !has;
  $('#applyBtn').disabled = !sorted || ws.undo?.pending;
  $('#undoBtn').disabled = !ws.undo?.any;
  const nDup = new Set(ws.items.filter((i) => i.dup).map((i) => i.id)).size;
  $('#dupBtn').disabled = !has;
  $('#legend').hidden = !has;
  $('#newBtn').hidden = !has;
  $('#dupCount').hidden = !nDup;
  $('#dupCount').textContent = nDup;
  $('#scanBtn').disabled = !chosenRoot;
  const root = chosenRoot || ws.root;
  $('#folderName').textContent = root ? root.split(/[\\/]/).filter(Boolean).pop() || root : 'Choose folder';
  $('#folderBtn').title = root || 'Choose a folder';
  const kinds = {};
  ws.items.forEach((i) => (kinds[i.kind] = (kinds[i.kind] || 0) + 1));
  $('#legend').innerHTML = Object.entries(kinds)
    .sort((a, b) => b[1] - a[1])
    .map(([k, c]) => `<span><i style="background:${KIND_COLOR[k]}"></i>${KIND_NAME[k] || k} ${c}</span>`)
    .join('') + (ws.items.some((i) => i.dup) ? `<span><i style="background:#ff6b6b;border-radius:50%"></i>duplicate</span>` : '');
}

async function load() {
  try {
    const data = await api('/api/workspace');
    if (data.root && !chosenRoot) chosenRoot = data.root;
    $('#recursive').checked = !!data.recursive;
    applyWorkspace(data);
    setTimeout(() => fit(false), 50);
  } catch {}
}

// ---------------------------------------------------------------- scanning & sorting
let scanTimer = null;
async function startScan() {
  if (!chosenRoot) return pickFolder();
  if (!(await requireDisclaimer('sort'))) return;
  closeDrawer();
  try {
    await api('/api/scan', { body: { root: chosenRoot, recursive: $('#recursive').checked, ocr: $('#ocrToggle').checked } });
  } catch (err) {
    return toast(err.message);
  }
  nodes.clear();
  pods = [];
  sorted = false;
  $('#empty').hidden = true;
  showProgress('Looking for files…', null, $('#ocrToggle').checked ? 'Reading your files + OCR' : 'Reading your files');
  scanTimer = setInterval(async () => {
    const j = await api('/api/job').catch(() => null);
    if (!j) {
      if (offlineTimer) { clearInterval(scanTimer); scanTimer = null; hideProgress(); }
      return;
    }
    const pct = j.total ? (j.done / j.total) * 100 : 5;
    $('#progressFill').classList.toggle('indeterminate', !j.total);
    $('#progressFill').style.width = pct + '%';
    $('#progressText').textContent = j.running ? `${j.done.toLocaleString()} of ${(j.total || 0).toLocaleString()} — ${j.current || ''}` : j.phase;
    if (j.running) setEta(j.eta, j.elapsed);
    if (j.running && j.phase) $('#progressTitle').textContent = j.phase === 'Checking duplicates' ? 'Checking for duplicates' : $('#progressTitle').textContent;
    if (!j.running) {
      clearInterval(scanTimer);
      scanTimer = null;
      hideProgress(300);
      if (j.phase.startsWith('Error')) return toast(j.phase);
      const data = await api('/api/workspace');
      applyWorkspace(data);
      setTimeout(() => fit(), 30);
      toast(j.phase.startsWith('Stopped') ? `${j.phase}. You can Sort these now, or Scan again.` : `${data.items.length} files read. Press Sort to group them.`, 4500);
    }
  }, 500);
}

async function sort() {
  if (!(await requireDisclaimer('sort'))) return;
  try {
    $('#sortBtn').disabled = true;
    hideDone();
    showProgress(`Grouping ${ws.items.length.toLocaleString()} files by what they contain…`, null, 'Sorting');
    setEta(Math.max(900, (await estimateFor('sortMs')) ?? 1000));
    const t0 = Date.now();
    const r = await api('/api/sort', { body: {} });
    // keep the loader up briefly so the change of state is visible even on fast sorts
    await new Promise((ok) => setTimeout(ok, Math.max(0, 900 - (Date.now() - t0))));
    hideProgress();
    if (r.cancelled) return toast('Sorting stopped.');
    const data = await api('/api/workspace');
    sorted = false;
    pods = [];
    applyWorkspace(data);
    // kick every card outward a little for a satisfying burst
    nodes.forEach((n) => { n.vx += (Math.random() - 0.5) * 18; n.vy += (Math.random() - 0.5) * 18; n.rot = (Math.random() - 0.5) * 0.8; });
    setTimeout(() => fit(), 50);
    setTimeout(showSortDone, 1400);
  } catch (err) {
    hideProgress();
    toast(err.message);
  } finally {
    $('#sortBtn').disabled = false;
  }
}

async function moveItem(id, podId, newPodName) {
  try {
    await api('/api/move-item', { body: { id, podId, newPodName } });
    const data = await api('/api/workspace');
    applyWorkspace(data);
    if (newPodName) setTimeout(() => fit(), 50);
    if (selectedId === id) openItem(id);
  } catch (err) {
    toast(err.message);
  }
}

// ---------------------------------------------------------------- drawer
function openDrawer(html) {
  $('#drawerBody').innerHTML = html;
  $('#drawer').classList.add('open');
  $('#drawer').setAttribute('aria-hidden', 'false');
}
function closeDrawer() {
  selectedId = null;
  $('#drawer').classList.remove('open');
  $('#drawer').setAttribute('aria-hidden', 'true');
  $('#drawerBody').innerHTML = '';
  wake();
}
$('#drawerClose').onclick = closeDrawer;

function preview(d) {
  const src = '/api/file/' + d.id;
  if (d.kind === 'image' && ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'].includes(d.ext) && d.ext !== 'svg') return `<img src="${src}" alt="" />`;
  if (d.kind === 'video') return `<video src="${src}" controls playsinline preload="metadata"></video>`;
  if (d.kind === 'audio') return `<audio src="${src}" controls preload="metadata"></audio>`;
  if (d.ext === 'pdf' && window.innerWidth > 760) return `<iframe src="${src}#view=FitH" title="Preview"></iframe>`;
  if (d.text && !String(d.method).includes('ocr')) return `<pre class="${isRtl(d.text) ? 'lsd' : ''}" dir="${isRtl(d.text) ? 'rtl' : 'auto'}">${esc(d.text.slice(0, 3000))}</pre>`;
  if (d.ext === 'pdf') return `<pre>Scanned PDF — the OCR reading is below.</pre>`;
  return `<pre>No preview for this file type.</pre>`;
}

async function openItem(id) {
  selectedId = id;
  wake();
  let d;
  try { d = await api('/api/item/' + id); } catch (err) { return toast(err.message); }
  const pod = pods.find((p) => p.id === d.pod);
  const rows = [
    ['Type', `${KIND_NAME[d.kind] || d.kind} · .${d.ext}`],
    ['Size', fmtSize(d.size)],
    ['Modified', new Date(d.mtime).toLocaleString()],
    ['Read by', { ocr: 'OCR (image)', 'pdf-ocr': 'OCR (scanned PDF)', 'pdf-text': 'PDF text', text: 'Text', docx: 'Word', pptx: 'PowerPoint', xlsx: 'Excel', 'name-only': 'File name only' }[d.method] || d.method],
    d.meta?.ocrConfidence != null ? ['OCR confidence', d.meta.ocrConfidence + '%'] : null,
    d.script && d.script !== 'none' ? ['Script', d.script === 'lsd/urdu' ? 'Lisān ud-Daʿwat / Urdu' : d.script[0].toUpperCase() + d.script.slice(1)] : null,
    d.meta?.pages ? ['Pages', d.meta.pages] : null,
    d.meta?.slides ? ['Slides', d.meta.slides] : null,
    d.meta?.sheets ? ['Sheets', d.meta.sheets.join(', ')] : null,
    d.meta?.author ? ['Author', d.meta.author] : null,
    d.title ? ['Title', d.title] : null,
  ].filter(Boolean);
  const podOpts = pods.map((p) => `<option value="${p.id}" ${p.id === d.pod ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  openDrawer(`
    <h2 dir="auto">${esc(d.name)}</h2>
    <div class="sub" dir="auto">${esc(d.rel)}</div>
    <div class="preview">${preview(d)}</div>
    ${canOcr(d) ? `<div class="banner warn">The text inside this ${d.ext === 'pdf' ? 'scanned PDF' : 'image'} has not been read. <button class="btn" id="ocrOne" style="margin-left:6px;padding:4px 12px">Read text with OCR</button></div>` : ''}
    ${ocrBlock(d)}
    ${d.why?.length ? `<div class="section">Why it is in “${esc(pod?.name || '')}”</div><div class="why">${d.why.map((w) => `<span dir="auto">${esc(w)}</span>`).join('')}</div>` : ''}
    ${sorted ? `<div class="section">Group</div>
      <select id="podSelect">${podOpts}<option value="__new">+ New group…</option></select>` : ''}
    ${d.duplicates?.length ? `<div class="section">Possible duplicates</div>${d.duplicates.map((s) => `<div class="banner warn"><span class="tag ${s.type}">${DUP_LABEL[s.type]}</span> ${esc(s.reason)}<ul class="list" style="margin-top:6px">${s.others.map((r) => `<li style="cursor:default"><span dir="auto">${esc(r)}</span></li>`).join('')}</ul></div>`).join('')}<div class="row"><button class="btn" id="dupFromItem">Review duplicates</button></div>` : ''}
    <div class="section">Details</div>
    <table class="meta">${rows.map(([k, v]) => `<tr><td>${k}</td><td dir="auto">${esc(v)}</td></tr>`).join('')}</table>
    <div class="row">
      <a class="btn" href="/api/file/${d.id}" target="_blank" rel="noopener">Open</a>
      ${info.local ? `<button class="btn ghost" id="revealBtn">${info.platform === 'darwin' ? 'Show in Finder' : 'Show in folder'}</button>` : ''}
    </div>`);
  const sel = $('#podSelect');
  if (sel) sel.onchange = () => {
    if (sel.value === '__new') {
      const name = prompt('Name of the new group');
      if (name && name.trim()) moveItem(id, null, name.trim());
      else sel.value = d.pod;
    } else moveItem(id, sel.value);
  };
  wireOcr(d);
  const df = $('#dupFromItem');
  if (df) df.onclick = () => openDuplicates(d.duplicates[0]?.type);
  const one = $('#ocrOne');
  if (one) one.onclick = async () => {
    one.disabled = true;
    const avg = await estimateFor('ocrAvgMs');
    one.textContent = avg ? `Reading… about ${fmtDur(avg * (d.ext === 'pdf' ? 3 : 1))}` : 'Reading…';
    try {
      const r = await api(`/api/item/${d.id}/ocr`, { body: {} });
      toast(r.chars ? 'Text read. Press Sort to regroup with it.' : 'No text found in this file.');
      applyWorkspace(await api('/api/workspace'));
      openItem(d.id);
    } catch (err) { toast(err.message); one.disabled = false; one.textContent = 'Read text with OCR'; }
  };
  const rv = $('#revealBtn');
  if (rv) rv.onclick = () => api('/api/reveal', { body: { id } }).catch((e) => toast(e.message));
}

const OCRABLE = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff'];
function canOcr(d) {
  if (d.ocrDone || String(d.method).includes('ocr')) return false;
  return OCRABLE.includes(d.ext) || (d.ext === 'pdf' && (d.text || '').replace(/\s/g, '').length < 40);
}

const BAND = {
  high: ['good', 'High confidence — clear print.'],
  medium: ['warn', 'Medium confidence — some letters may be wrong. Please review.'],
  low: ['warn', 'Low confidence — faded or unclear page. Please check the reading carefully.'],
  verified: ['good', 'Corrected by you. The original OCR reading is kept separately.'],
};
function ocrBlock(d) {
  if (!String(d.method).includes('ocr')) return '';
  const band = d.confidence && BAND[d.confidence];
  const rtl = isRtl(d.text);
  return `
    <div class="section">OCR reading ${d.meta?.ocrConfidence != null ? `<span class="badge">${d.meta.ocrConfidence}%</span>` : ''}</div>
    ${band ? `<div class="banner ${band[0]}">${band[1]}</div>` : ''}
    ${(d.purity || []).map((w) => `<div class="banner warn">Script check: ${esc(w)}</div>`).join('')}
    <textarea class="field ocrText ${rtl ? 'lsd' : ''}" id="ocrText" dir="${rtl ? 'rtl' : 'auto'}" rows="7" spellcheck="false">${esc(d.editedText ?? d.raw ?? '')}</textarea>
    <div class="row">
      <button class="btn" id="ocrSave">Save correction</button>
      ${d.editedText ? `<button class="btn ghost" id="ocrReset">Show original reading</button>` : ''}
      ${ws.corrections ? `<a class="btn ghost" href="/api/ground-truth.jsonl">Download corrections (${ws.corrections})</a>` : ''}
    </div>`;
}
function wireOcr(d) {
  const save = $('#ocrSave');
  if (!save) return;
  save.onclick = async () => {
    try {
      const r = await api(`/api/item/${d.id}/correct`, { body: { text: $('#ocrText').value } });
      applyWorkspace(await api('/api/workspace'));
      toast(r.edited ? 'Correction saved. The original OCR reading is kept.' : 'No change from the original reading.');
      openItem(d.id);
    } catch (err) { toast(err.message); }
  };
  const reset = $('#ocrReset');
  if (reset) reset.onclick = () => { $('#ocrText').value = d.raw; toast('Original reading shown. Save to discard your correction.'); };
}

function openPod(id) {
  const p = pods.find((x) => x.id === id);
  if (!p) return;
  selectedId = null;
  const members = ws.items.filter((i) => i.pod === id);
  openDrawer(`
    <div class="section" style="margin-top:0">Group</div>
    <input class="field" id="podName" value="${esc(p.name)}" dir="auto" />
    <div class="stats" style="margin-top:12px">
      <div><b>${p.count}</b><small>files</small></div>
      <div><b>${fmtSize(p.size)}</b><small>total</small></div>
      <div><b>${p.dupes}</b><small>duplicates</small></div>
    </div>
    <div class="section">Contains</div>
    <div class="why">${Object.entries(p.kinds).map(([k, c]) => `<span style="background:#1E4060;color:${KIND_COLOR[k]};border-color:#2F5D7C">${KIND_NAME[k] || k} ${c}</span>`).join('')}</div>
    ${ws.undo?.pending && info.local ? `<div class="row"><button class="btn" id="podOpen">Open this folder</button></div>` : ''}
    <div class="section">Files</div>
    <ul class="list">${members.map((m) => `<li data-id="${m.id}"><i style="background:${KIND_COLOR[m.kind]}"></i><span dir="auto">${esc(m.name)}</span>${m.dup ? '<span class="badge warn">dup</span>' : ''}<small>${fmtSize(m.size)}</small></li>`).join('')}</ul>`);
  const po = $('#podOpen');
  if (po) po.onclick = () => openFolder(id);
  const inp = $('#podName');
  inp.onchange = async () => {
    const name = inp.value.trim();
    if (!name) return;
    try {
      await api('/api/rename-pod', { body: { podId: id, name } });
      applyWorkspace(await api('/api/workspace'));
      toast('Group renamed');
    } catch (err) { toast(err.message); }
  };
  document.querySelectorAll('.list li[data-id]').forEach((li) => (li.onclick = () => {
    const n = nodes.get(li.dataset.id);
    if (n) { camTarget = { x: n.x, y: n.y, z: Math.max(cam.z, 1.6) }; wake(); }
    openItem(li.dataset.id);
  }));
}

// ---------------------------------------------------------------- modals
function modal(html, { wide = false } = {}) {
  $('#modalBody').innerHTML = html;
  document.querySelector('#modal .sheet').classList.toggle('wide', wide);
  $('#modal').hidden = false;
}
function closeModal() { $('#modal').hidden = true; $('#modalBody').innerHTML = ''; dupOpen = false; }
$('#modalClose').onclick = closeModal;
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' && !$('#modal').dataset.locked) closeModal(); });

async function pickFolder(start) {
  let d;
  try { d = await api('/api/fs' + (start ? '?path=' + encodeURIComponent(start) : '')); } catch (err) { return toast(err.message); }
  modal(`
    <h3>Choose a folder to sort</h3>
    <p>Shamil only reads files. Nothing changes on disk until you press <b>Apply to disk</b>.</p>
    <div class="row" style="margin:0 0 10px">${d.quick.map((q) => `<button class="chip" data-go="${esc(q)}">${esc(q.split(/[\\/]/).filter(Boolean).pop() || q)}</button>`).join('')}</div>
    ${d.drives?.length ? `<div class="section" style="margin-top:4px">Drives</div><div class="drives">${d.drives.map((v) => `<button class="chip drive" data-go="${esc(v.path)}">${esc(v.name)}</button>`).join('')}</div>` : ''}
    <div class="crumbs" dir="auto">${esc(d.path)}</div>
    <div class="dirs">
      ${d.parent ? `<div data-go="${esc(d.parent)}">⬑ Up one level</div>` : ''}
      ${d.dirs.map((x) => `<div data-go="${esc(d.path + (d.path.endsWith(d.sep) ? '' : d.sep) + x)}" dir="auto">▤ ${esc(x)}</div>`).join('') || '<div style="color:var(--muted);cursor:default">No subfolders</div>'}
    </div>
    <div class="row" style="justify-content:space-between;margin-top:14px">
      ${info.local ? `<button class="btn ghost" id="sysPick">Open system folder window…</button>` : '<span></span>'}
      <button class="btn primary" id="useFolder">Use this folder</button>
    </div>`);
  const sp = $('#sysPick');
  if (sp) sp.onclick = () => { closeModal(); chooseFolder(); };
  document.querySelectorAll('[data-go]').forEach((el) => (el.onclick = () => pickFolder(el.dataset.go)));
  $('#useFolder').onclick = () => { closeModal(); selectFolder(d.path); };
}

function showPin() {
  if (!$('#modal').hidden && $('#pinInput')) return;
  $('#modal').dataset.locked = '1';
  modal(`
    <h3>Enter the PIN</h3>
    <p>Look at the Shamil window on your computer (or the terminal) for the 6-digit PIN.</p>
    <input class="field pinInput" id="pinInput" inputmode="numeric" maxlength="6" autocomplete="one-time-code" />
    <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn primary" id="pinGo">Connect</button></div>`);
  $('#modalClose').hidden = true;
  const go = async () => {
    try {
      await api('/api/auth', { body: { pin: $('#pinInput').value.trim() } });
      delete $('#modal').dataset.locked;
      $('#modalClose').hidden = false;
      closeModal();
      await boot();
    } catch (err) { toast(err.message); }
  };
  $('#pinGo').onclick = go;
  $('#pinInput').onkeydown = (e) => e.key === 'Enter' && go();
  setTimeout(() => $('#pinInput').focus(), 50);
}

$('#phoneBtn').onclick = () => {
  if (!info.local) return toast('You are already connected from another device.');
  modal(info.lan?.length ? `
    <h3>Open Shamil on your phone</h3>
    <p>Connect your phone to the <b>same Wi-Fi</b> as this computer, then open this address in the phone's browser:</p>
    ${info.lan.map((u) => `<div class="url">${esc(u)}</div>`).join('')}
    <p>Enter this PIN on the phone:</p>
    <div class="pin">${esc(info.pin)}</div>
    <p style="font-size:12.5px">Files stream straight from this computer to your phone over your own network — nothing goes through the internet. The PIN changes every time Shamil starts. Tip: on the phone, use “Add to Home Screen”.</p>`
    : `<h3>Phone access is off</h3><p>Shamil was started in local-only mode, or this computer is not on a network. Start it with the normal launcher to allow phones on the same Wi-Fi.</p>`);
};

$('#applyBtn').onclick = () => {
  modal(`
    <h3>Apply the groups to disk</h3>
    <p>${pods.length} folders will be created in <b dir="auto">${esc(ws.root)}</b>.</p>
    <label class="option sel"><input type="radio" name="mode" value="link" checked /><div><b>Shortcut folders (safest)</b><small>Files stay exactly where they are. A new “_Shamil” folder gets one folder per group, filled with shortcuts (links).</small></div></label>
    <label class="option"><input type="radio" name="mode" value="move" /><div><b>Move the files</b><small>Files are moved into one folder per group. An <code>undo_sort.json</code> file is saved so Undo can put everything back.</small></div></label>
    <div class="section">Folders</div>
    <ul class="list">${pods.map((p) => `<li style="cursor:default"><i style="background:${p.color}"></i><span dir="auto">${esc(p.name)}</span><small>${p.count}</small></li>`).join('')}</ul>
    <div class="row" style="justify-content:flex-end;margin-top:14px">
      <button class="btn ghost" id="applyCancel">Cancel</button>
      <button class="btn primary" id="applyGo">Apply</button>
    </div>`);
  document.querySelectorAll('.option').forEach((o) => (o.onclick = () => {
    document.querySelectorAll('.option').forEach((x) => x.classList.toggle('sel', x === o));
  }));
  $('#applyCancel').onclick = closeModal;
  $('#applyGo').onclick = async () => {
    const mode = document.querySelector('input[name=mode]:checked').value;
    $('#applyGo').disabled = true;
    closeModal();
    showProgress(mode === 'move' ? 'Moving files into their group folders…' : 'Creating shortcut folders…', null, 'Applying to disk');
    $('#stopBtn').disabled = true;
    setEta(await estimateFor('applyMs'));
    try {
      const r = await api('/api/apply', { body: { mode } });
      closeModal();
      applyWorkspace(await api('/api/workspace'));
      showApplyDone(r, mode);
      hideProgress();
    } catch (err) {
      hideProgress();
      toast(err.message, 5000);
    }
  };
};

$('#undoBtn').onclick = () => openUndoPanel(ws.root);

try { $('#ocrToggle').checked = localStorage.getItem('shamil.ocr') === '1'; } catch {}
$('#ocrToggle').onchange = (e) => {
  try { localStorage.setItem('shamil.ocr', e.target.checked ? '1' : '0'); } catch {}
  toast(e.target.checked ? 'OCR on — the next Scan also reads text in images and scanned PDFs (slower).' : 'OCR off — files are sorted by name, document text and type (fast).', 4500);
};
$('#stopBtn').onclick = async () => {
  $('#stopBtn').disabled = true;
  $('#progressText').textContent = 'Stopping…';
  try { await api('/api/cancel', { body: {} }); } catch {}
};
function showProgress(text, pct, title) {
  hideDone();
  $('#progress').hidden = false;
  $('#stopBtn').disabled = false;
  if (title) $('#progressTitle').textContent = title;
  $('#progressText').textContent = text;
  $('#progressFill').classList.toggle('indeterminate', pct == null);
  $('#progressFill').style.width = (pct ?? 5) + '%';
}
function hideProgress(delay = 0) {
  setTimeout(() => { $('#progress').hidden = true; $('#progressFill').classList.remove('indeterminate'); clearEta(); }, delay);
}

// ---------------------------------------------------------------- time estimates
function fmtDur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 5) return 'a few seconds';
  if (s < 60) return `${s} s`;
  if (s < 3600) {
    const m = Math.floor(s / 60), r = Math.round((s % 60) / 10) * 10;
    return r ? `${m} min ${r === 60 ? 50 : r} s` : `${m} min`;
  }
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return `${h} h ${m} min`;
}
function fmtClock(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
const eta = { end: null, start: null, timer: null, label: 'left' };
// etaMs: time left (null = still estimating); elapsedMs: time since the job started
function setEta(etaMs, elapsedMs = 0) {
  const now = Date.now();
  if (eta.start == null) eta.start = now - elapsedMs;
  if (etaMs == null) eta.end = null;
  else {
    const fresh = now + etaMs;
    // smooth the estimate so it does not jump around
    eta.end = eta.end == null ? fresh : eta.end * 0.65 + fresh * 0.35;
  }
  if (!eta.timer) eta.timer = setInterval(renderEta, 500);
  renderEta();
}
function renderEta() {
  const now = Date.now();
  const el = $('#progressEta');
  if (!el || eta.start == null) return;
  const elapsed = `<small> · ${fmtClock(now - eta.start)} elapsed</small>`;
  if (eta.end == null) el.innerHTML = `Estimating time…${elapsed}`;
  else {
    const left = eta.end - now;
    el.innerHTML = (left > 1500 ? `About ${fmtDur(left)} left` : 'Almost done…') + elapsed;
  }
}
function clearEta() {
  clearInterval(eta.timer);
  Object.assign(eta, { end: null, start: null, timer: null });
  const el = $('#progressEta');
  if (el) el.textContent = '';
}
async function estimateFor(key) {
  try { return (await api('/api/estimate'))[key]; } catch { return null; }
}

// ---------------------------------------------------------------- "finished" card
function hideDone() { $('#done').hidden = true; }
$('#doneClose').onclick = hideDone;
function showDone(html, wire) {
  $('#doneBody').innerHTML = html;
  $('#done').hidden = false;
  wire?.();
}
function folderName(p) { return (p || '').split(/[\\/]/).filter(Boolean).pop() || p; }

function showSortDone() {
  const nDup = new Set(ws.items.filter((i) => i.dup).map((i) => i.id)).size;
  showDone(`
    <h3><span class="tick">✓</span>Sort complete</h3>
    <p><b>${ws.items.length.toLocaleString()}</b> files from <b dir="auto">${esc(folderName(ws.root))}</b> are now in <b>${pods.length}</b> groups.${nDup ? ` <b>${nDup}</b> possible duplicates found.` : ''} Nothing on your disk has changed yet.</p>
    <div class="row">
      <button class="btn primary" id="dView">View groups</button>
      <button class="btn" id="dApply">Apply to disk…</button>
      ${nDup ? `<button class="btn" id="dDup">Review duplicates</button>` : ''}
      <button class="btn ghost" id="dAgain">Sort again</button>
      <button class="btn ghost" id="dNew">↺ Start over</button>
    </div>`, () => {
    $('#dView').onclick = () => { hideDone(); fit(); };
    $('#dApply').onclick = () => { hideDone(); $('#applyBtn').click(); };
    const dd = $('#dDup');
    if (dd) dd.onclick = () => { hideDone(); openDuplicates(); };
    $('#dAgain').onclick = () => { hideDone(); sort(); };
    $('#dNew').onclick = startOver;
  });
}

function showApplyDone(r, mode) {
  const base = mode === 'link' ? ws.root + (ws.sep || '/') + '_Shamil' : ws.root;
  showDone(`
    <h3><span class="tick">✓</span>Files organised</h3>
    <p><b>${r.done.toLocaleString()}</b> files ${mode === 'move' ? 'moved into' : 'linked into'} <b>${pods.length}</b> folders${r.errors.length ? ` · ${r.errors.length} skipped` : ''}. ${mode === 'move' ? 'Undo puts every file back.' : 'Your original files have not moved.'}</p>
    <div class="where" dir="auto">${esc(base)}</div>
    <div class="row">
      ${info.local ? `<button class="btn primary" id="dOpen">Open sorted folder</button>` : ''}
      <button class="btn" id="dView">View groups</button>
      <button class="btn ghost" id="dUndo">Undo</button>
      <button class="btn ghost" id="dNew">↺ Start over</button>
    </div>`, () => {
    const o = $('#dOpen');
    if (o) o.onclick = () => openFolder();
    $('#dView').onclick = () => { hideDone(); fit(); };
    $('#dUndo').onclick = () => { hideDone(); openUndoPanel(ws.root); };
    $('#dNew').onclick = startOver;
  });
}

async function openFolder(podId) {
  try {
    const r = await api('/api/open-folder', { body: { podId } });
    toast('Opened: ' + r.path, 3500);
  } catch (err) { toast(err.message); }
}

async function startOver() {
  hideDone();
  closeDrawer();
  try { await api('/api/reset', { body: {} }); } catch (err) { return toast(err.message); }
  nodes.clear();
  pods = [];
  sorted = false;
  chosenRoot = null;
  ws = { root: null, items: [], pods: [], undo: { pending: false } };
  $('#search').value = '';
  query = '';
  renderChrome();
  $('#empty').hidden = false;
  wake();
}
$('#newBtn').onclick = startOver;

// On the computer: open the system's own folder window (Finder / File Explorer),
// which shows external drives, USB sticks and network shares. Phones get the in-app browser.
async function chooseFolder() {
  if (!info.local) return pickFolder(chosenRoot);
  toast('Opening the folder window… (it may appear behind the browser)', 4000);
  try {
    const r = await api('/api/pick-folder', { body: { start: chosenRoot } });
    if (r.cancelled) return;
    if (r.error || !r.path) {
      toast('The system folder window could not open: ' + (r.error || 'unknown reason') + ' — showing the built-in list instead.', 9000);
      return pickFolder(chosenRoot);
    }
    selectFolder(r.path);
  } catch {
    pickFolder(chosenRoot);
  }
}
$('#folderBtn').onclick = chooseFolder;
$('#emptyPick').onclick = chooseFolder;
$('#scanBtn').onclick = startScan;
$('#sortBtn').onclick = sort;
let searchT = null;
$('#search').oninput = (e) => {
  query = e.target.value.trim().toLowerCase();
  hits = null;
  wake();
  clearTimeout(searchT);
  if (!query) return hideResults();
  searchT = setTimeout(async () => {
    try {
      const r = await api('/api/search?q=' + encodeURIComponent(query));
      hits = new Set([...r.byName, ...r.byText].map((x) => x.id));
      showResults(r);
      wake();
    } catch {}
  }, 220);
};
function hideResults() { const el = $('#results'); if (el) el.remove(); }
function showResults(r) {
  hideResults();
  if (!r.byName.length && !r.byText.length) return;
  const el = document.createElement('div');
  el.id = 'results';
  el.className = 'results';
  const mark = (s, [a, b]) => esc(s.slice(0, a)) + '<mark>' + esc(s.slice(a, b)) + '</mark>' + esc(s.slice(b));
  el.innerHTML =
    (r.byName.length ? `<div class="section">File names</div>` + r.byName.map((x) => `<div class="res" data-id="${x.id}" dir="auto">${esc(x.name)}</div>`).join('') : '') +
    (r.byText.length ? `<div class="section">Inside files</div>` + r.byText.map((x) => `<div class="res" data-id="${x.id}"><b dir="auto">${esc(x.name)}</b><small class="lsd" dir="auto">…${mark(x.snippet, x.mark)}…</small></div>`).join('') : '');
  document.body.appendChild(el);
  el.querySelectorAll('.res').forEach((d) => (d.onclick = () => {
    const n = nodes.get(d.dataset.id);
    if (n) { camTarget = { x: n.x, y: n.y, z: Math.max(cam.z, 1.6) }; wake(); }
    openItem(d.dataset.id);
    hideResults();
  }));
}
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea')) return;
  if (e.key === 'Escape') { closeDrawer(); closeModal(); hideResults(); }
  if (e.key === 's' && !$('#sortBtn').disabled) sort();
  if (e.key === 'f') fit();
});

// ---------------------------------------------------------------- duplicates centre
const DUP_LABEL = { identical: 'Identical', 'same-text': 'Same content', photo: 'Similar photo', versions: 'Versions' };
const DUP_HELP = {
  identical: 'Byte-for-byte the same file, saved more than once.',
  'same-text': 'Different files that contain the same text — for example a Word file and its PDF.',
  photo: 'The same picture, re-saved, resized or compressed.',
  versions: 'Files with the same name family (copy, (1), final, v2…). Their content differs — check before removing.',
};
let dupOpen = false;
let dupFilter = 'all';
let dupData = null;

async function openDuplicates(filter) {
  if (!(await requireDisclaimer('duplicates'))) return;
  if (filter) dupFilter = filter;
  dupOpen = true;
  try { dupData = await api('/api/duplicates'); } catch (err) { return toast(err.message); }
  renderDuplicates();
}

function thumbFor(it) {
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(it.ext) && it.size < 8 * 1048576) return `<img class="thumb" src="/api/file/${it.id}" alt="" loading="lazy" />`;
  return `<div class="thumb" style="color:${KIND_COLOR[it.kind] || '#999'}">${esc((it.ext || '?').toUpperCase().slice(0, 4))}</div>`;
}

function renderDuplicates() {
  const d = dupData;
  const counts = { all: d.sets.length };
  d.sets.forEach((x) => (counts[x.type] = (counts[x.type] || 0) + 1));
  const list = d.sets.filter((x) => dupFilter === 'all' || x.type === dupFilter);
  const photoNote = d.photos > 1 && !d.photosChecked
    ? `<div class="banner warn">${d.photos} photos have not been compared yet. <button class="btn" id="dupPhotos" style="margin-left:6px;padding:4px 12px">Compare photos</button> <small>(finds the same picture saved in different sizes)</small></div>`
    : '';
  modal(`
    <h3>Duplicates</h3>
    <p>Shamil never deletes anything on its own. For each group, tick the file(s) to <b>keep</b>, then choose what to do with the rest. “Move to review folder” can be undone; “Move to ${binName()}” asks you first and you can restore from the ${binName()}.</p>
    <div class="summary">
      <div><b>${d.summary.sets}</b><small>duplicate groups</small></div>
      <div><b>${d.summary.files}</b><small>files involved</small></div>
      <div><b>${fmtSize(d.summary.wasted)}</b><small>space you could free</small></div>
    </div>
    ${photoNote}
    ${d.reviewPending ? `<div class="banner good">Some duplicates are in the “_Shamil Duplicates” review folder. <button class="btn" id="dupRestore" style="margin-left:6px;padding:4px 12px">Put them all back</button></div>` : ''}
    <div class="tabs">${['all', 'identical', 'same-text', 'photo', 'versions'].map((t) => `<button data-tab="${t}" class="${dupFilter === t ? 'on' : ''}">${t === 'all' ? 'All' : DUP_LABEL[t]} ${counts[t] || 0}</button>`).join('')}</div>
    ${list.length ? list.map(renderSet).join('') : `<p style="text-align:center;padding:24px 0">No duplicates${dupFilter === 'all' ? '' : ' of this kind'} found. 🎉</p>`}
  `, { wide: true });
  document.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { dupFilter = b.dataset.tab; renderDuplicates(); }));
  const ph = $('#dupPhotos');
  if (ph) ph.onclick = comparePhotos;
  const rs = $('#dupRestore');
  if (rs) rs.onclick = restoreDuplicates;
  document.querySelectorAll('.dupset').forEach(wireSet);
}

function renderSet(set) {
  return `<section class="dupset" data-set="${set.id}">
    <header><span class="tag ${set.type}">${DUP_LABEL[set.type]}</span><b>${set.items.length} files</b>
      ${set.wasted ? `<small>· ${fmtSize(set.wasted)} could be freed</small>` : ''}<small>· ${esc(DUP_HELP[set.type])}</small></header>
    ${set.items.map((it) => `<div class="duprow" data-id="${it.id}">
      <label class="keep"><input type="checkbox" ${it.id === set.keep ? 'checked' : ''} /> Keep</label>
      ${thumbFor(it)}
      <div class="nm"><b dir="auto">${esc(it.name)}</b><small dir="auto">${esc(it.rel)}</small>${it.id === set.keep ? `<span class="suggest">Suggested to keep — ${esc(set.keepWhy)}</span>` : ''}</div>
      <div class="side">${fmtSize(it.size)}<br/>${new Date(it.mtime).toLocaleDateString()}<br/><a href="/api/file/${it.id}" target="_blank" rel="noopener" style="color:var(--accent)">Open</a></div>
    </div>`).join('')}
    <div class="row">
      <button class="btn ghost" data-act="ignore">Not duplicates — keep all</button>
      <button class="btn" data-act="review">Move others to review folder</button>
      <button class="btn danger" data-act="trash">Move others to ${binName()}…</button>
    </div>
  </section>`;
}

function wireSet(el) {
  const set = dupData.sets.find((x) => x.id === el.dataset.set);
  const keepIds = () => [...el.querySelectorAll('.duprow')].filter((r) => r.querySelector('input').checked).map((r) => r.dataset.id);
  const refresh = () => el.querySelectorAll('.duprow').forEach((r) => r.classList.toggle('gone', !r.querySelector('input').checked));
  el.querySelectorAll('.duprow input').forEach((i) => (i.onchange = refresh));
  refresh();
  el.querySelectorAll('[data-act]').forEach((b) => (b.onclick = async () => {
    const act = b.dataset.act;
    const keep = keepIds();
    if (act !== 'ignore' && !keep.length) return toast('Tick at least one file to keep.');
    const others = set.items.filter((it) => !keep.includes(it.id));
    if (act !== 'ignore' && !others.length) return toast('Every file is ticked Keep — untick the ones you do not need.');
    if (act === 'trash') return confirmTrash(set, keep, others);
    await resolveSet(set, keep, act);
  }));
}

function confirmTrash(set, keep, others) {
  modal(`
    <h3>Move ${others.length} file${others.length > 1 ? 's' : ''} to the ${binName()}?</h3>
    <p>These files will go to the ${binName()}. They are <b>not</b> erased — you can restore them from there.</p>
    <div class="confirmList">${others.map((o) => `<div dir="auto">🗑 ${esc(o.rel)} <small style="color:var(--muted)">(${fmtSize(o.size)})</small></div>`).join('')}</div>
    <p>Kept:</p>
    <div class="confirmList">${set.items.filter((it) => keep.includes(it.id)).map((o) => `<div dir="auto">✓ ${esc(o.rel)}</div>`).join('')}</div>
    <label class="consent"><input type="checkbox" id="consentBox" /><span>I have checked the list. Move these files to the ${binName()}.</span></label>
    <div class="row" style="justify-content:flex-end">
      <button class="btn ghost" id="trashCancel">Cancel</button>
      <button class="btn danger" id="trashGo" disabled>Move to ${binName()}</button>
    </div>`);
  $('#consentBox').onchange = (e) => ($('#trashGo').disabled = !e.target.checked);
  $('#trashCancel').onclick = () => openDuplicates();
  $('#trashGo').onclick = async () => {
    if (!$('#consentBox').checked) return;
    $('#trashGo').disabled = true;
    await resolveSet(set, keep, 'trash', 'MOVE_TO_TRASH');
  };
}

async function resolveSet(set, keep, action, confirm) {
  try {
    const r = await api('/api/duplicates/resolve', { body: { setId: set.id, keep, action, confirm } });
    if (action === 'ignore') toast('Marked as not duplicates.');
    if (action === 'review') toast(`${r.moved} file(s) moved to “${r.folder}”. You can put them back any time.`, 5000);
    if (action === 'trash') toast(`${r.trashed} file(s) moved to the ${binName()}.${r.errors?.length ? ' ' + r.errors.length + ' could not be moved.' : ''}`, 5000);
    if (r.errors?.length) console.warn(r.errors);
    applyWorkspace(await api('/api/workspace'));
    openDuplicates();
  } catch (err) {
    toast(err.message, 5000);
    openDuplicates();
  }
}

async function restoreDuplicates() {
  try {
    showProgress(`Bringing duplicates back from the review folder and the ${binName()}…`, null, 'Putting duplicates back');
    $('#stopBtn').disabled = true;
    const r = await api('/api/duplicates/restore', { body: {} }).finally(() => hideProgress());
    applyWorkspace(await api('/api/workspace'));
    showUndoReport(r, ws.root, { duplicatesOnly: true });
  } catch (err) { toast(err.message); }
}

async function comparePhotos() {
  try { await api('/api/duplicates/photos', { body: {} }); } catch (err) { return toast(err.message); }
  closeModal();
  showProgress('Starting…', 3, 'Comparing photos');
  const t = setInterval(async () => {
    const j = await api('/api/job').catch(() => null);
    if (!j) return;
    $('#progressFill').style.width = (j.total ? (j.done / j.total) * 100 : 5) + '%';
    $('#progressText').textContent = j.running ? `${j.done} of ${j.total} — ${j.current}` : j.phase;
    if (j.running) setEta(j.eta, j.elapsed);
    if (!j.running) {
      clearInterval(t);
      hideProgress(300);
      applyWorkspace(await api('/api/workspace'));
      openDuplicates('photo');
    }
  }, 500);
}

$('#dupBtn').onclick = () => openDuplicates();

// ---------------------------------------------------------------- disclaimers
const DISCLAIMERS = {
  sort: {
    title: 'Before you sort',
    body: `<ul class="terms">
      <li>Shamil reads your files <b>on this computer only</b>. Nothing is uploaded.</li>
      <li>Groups are made automatically and <b>can be wrong</b>. Look at them before you apply anything.</li>
      <li>Nothing changes on disk until you press <b>Apply to disk</b>. Every change is written to <code>undo_sort.json</code> in the folder, so it can be undone later.</li>
      <li>Moving files can break links that other apps keep to them (shortcuts, project files, music or photo libraries). If unsure, choose <b>Shortcut folders</b>.</li>
      <li>Keep a backup of important files. Shamil is provided as-is; you are responsible for the changes you approve.</li>
    </ul>`,
    tick: 'I have read this and want to continue.',
  },
  duplicates: {
    title: 'Before you handle duplicates',
    body: `<ul class="terms">
      <li>Duplicates are <b>suggestions</b>. Files can look alike and still differ — open them and compare before you decide.</li>
      <li><b>Versions</b> (copy, final, v2…) contain <b>different</b> content. Keep every version you might need.</li>
      <li>Nothing is removed without your consent. “Move to Trash” uses the computer's Trash / Recycle Bin and is recorded in <code>undo_sort.json</code>.</li>
      <li>Undo can bring files back from the Trash <b>only while they are still in it</b>. If the Trash is emptied, they cannot be recovered by Shamil.</li>
      <li>USB sticks, memory cards and network drives may have no Trash — there Shamil only offers the review folder.</li>
    </ul>`,
    tick: 'I understand. Show me the duplicates.',
  },
};
const accepted = {}; // asked once each time Shamil is opened
function requireDisclaimer(kind) {
  if (accepted[kind]) return Promise.resolve(true);
  const d = DISCLAIMERS[kind];
  return new Promise((resolve) => {
    modal(`
      <h3>${d.title}</h3>
      ${d.body}
      <label class="consent"><input type="checkbox" id="discTick" /><span>${d.tick}</span></label>
      <div class="row" style="justify-content:flex-end">
        <button class="btn ghost" id="discCancel">Cancel</button>
        <button class="btn primary" id="discGo" disabled>Continue</button>
      </div>`);
    $('#discTick').onchange = (e) => ($('#discGo').disabled = !e.target.checked);
    const done = (ok) => { closeModal(); resolve(ok); };
    $('#discCancel').onclick = () => done(false);
    $('#modalClose').onclick = () => { $('#modalClose').onclick = closeModal; done(false); };
    $('#discGo').onclick = () => { accepted[kind] = true; $('#modalClose').onclick = closeModal; done(true); };
  });
}

// ---------------------------------------------------------------- folder selection + previous sort
const EXT_KIND = {};
Object.entries({
  document: 'pdf doc docx odt rtf pages epub txt md', slides: 'ppt pptx odp key', sheet: 'xls xlsx ods csv tsv numbers parquet',
  image: 'png jpg jpeg webp gif bmp tif tiff heic svg psd', video: 'mp4 mov m4v avi mkv webm', audio: 'mp3 m4a wav aac ogg flac opus',
  code: 'js ts jsx tsx py json sql html css java c cpp h cs go rs rb php sh yml yaml xml swift kt', archive: 'zip rar 7z tar gz tgz',
  installer: 'dmg pkg exe msi apk appimage deb', font: 'ttf otf woff woff2',
}).forEach(([k, v]) => v.split(' ').forEach((e) => (EXT_KIND[e] = k)));
const kindOfName = (n) => EXT_KIND[(n.split('.').pop() || '').toLowerCase()] || 'other';

async function selectFolder(path) {
  chosenRoot = path;
  renderChrome();
  try {
    const info2 = await api('/api/undo-info?root=' + encodeURIComponent(path));
    if (info2.pending) return openUndoPanel(path, info2);
  } catch {}
  startScan();
}

function ago(iso) {
  if (!iso) return '';
  const ms = Date.now() - new Date(iso).getTime();
  const d = Math.floor(ms / 86400000), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000);
  return d ? `${d} day${d > 1 ? 's' : ''} ago` : h ? `${h} hour${h > 1 ? 's' : ''} ago` : m ? `${m} min ago` : 'just now';
}

async function openUndoPanel(root, summary) {
  if (!root) return;
  try { summary ||= await api('/api/undo-info?root=' + encodeURIComponent(root)); } catch (err) { return toast(err.message); }
  if (!summary.pending) return toast('There is nothing to undo in this folder.');
  const s = summary;
  const nDup = s.duplicates.review + s.duplicates.trash;
  const modeText = s.mode === 'move' ? 'Files were <b>moved</b> into group folders.' : s.mode === 'link' ? 'Shortcut folders were made in <b>_Shamil</b>; the original files did not move.' : 'Only duplicates were handled.';
  modal(`
    <h3>This folder was organised by Shamil</h3>
    <p dir="auto">${esc(root)}<br/>Recorded in <code>undo_sort.json</code> · ${new Date(s.updatedAt || s.createdAt).toLocaleString()} (${ago(s.updatedAt || s.createdAt)}). ${modeText}</p>
    <div class="summary">
      <div><b>${s.count.toLocaleString()}</b><small>files sorted</small></div>
      <div><b>${s.groups.length}</b><small>group folders</small></div>
      <div><b>${nDup}</b><small>duplicates removed${s.duplicates.trash ? ` (${s.duplicates.trash} in Trash)` : ''}</small></div>
    </div>
    ${s.groups.length ? `<div class="section">Groups</div>
      ${s.groups.map((g) => `<details class="jgroup"><summary><span dir="auto">${esc(g.name)}</span><small>${g.count} file${g.count === 1 ? '' : 's'}</small></summary>
        <ul class="list">${g.files.map((f) => `<li style="cursor:default"><i style="background:${KIND_COLOR[kindOfName(f.name)]}"></i><span dir="auto">${esc(f.from)}</span></li>`).join('')}${g.count > g.files.length ? `<li style="cursor:default"><small>… and ${g.count - g.files.length} more</small></li>` : ''}</ul></details>`).join('')}` : ''}
    ${nDup ? `<div class="section">Duplicates</div>
      <details class="jgroup"><summary><span>${s.duplicates.trash} in the ${binName()}, ${s.duplicates.review} in the review folder</span><small>${nDup} files</small></summary>
      <ul class="list">${s.duplicates.files.map((f) => `<li style="cursor:default"><span class="tag ${f.op === 'trash' ? 'identical' : 'versions'}">${f.op === 'trash' ? binName() : 'Review'}</span><span dir="auto">${esc(f.from)}</span></li>`).join('')}</ul></details>` : ''}
    <p style="margin-top:14px">Undo puts every file back where it was${s.duplicates.trash ? `, including the files in the ${binName()} (if they are still there)` : ''}. Anything that cannot be restored is listed afterwards.</p>
    <div class="row" style="justify-content:flex-end">
      <button class="btn ghost" id="uCancel">Cancel</button>
      <button class="btn" id="uScan">Scan the folder as it is now</button>
      <button class="btn primary" id="uGo">↶ Undo everything</button>
    </div>`, { wide: true });
  $('#uCancel').onclick = closeModal;
  $('#uScan').onclick = () => {
    closeModal();
    if (s.mode === 'move') { $('#recursive').checked = true; toast('Subfolders turned on — the sorted files are inside the group folders.', 5000); }
    startScan();
  };
  $('#uGo').onclick = () => { closeModal(); runUndo(root, s); };
}

// The sort, played backwards: the groups appear, then every file flies back into one pile.
async function runUndo(root, s) {
  hideDone();
  closeDrawer();
  $('#empty').hidden = true;
  // Draw the recorded groups (and removed duplicates) as they are now.
  let i = 0;
  const items = [], podList = [];
  s.groups.forEach((g, gi) => {
    const pid = 'u' + gi;
    const members = g.files.map((f) => ({ id: 'g' + i++, name: f.name, rel: f.from, ext: (f.name.split('.').pop() || '').toLowerCase(), kind: kindOfName(f.name), size: 0, pod: pid }));
    items.push(...members);
    const kinds = {};
    members.forEach((m) => (kinds[m.kind] = (kinds[m.kind] || 0) + 1));
    podList.push({ id: pid, name: g.name, members: members.map((m) => m.id), count: g.count, size: 0, kinds, dupes: 0 });
  });
  if (s.duplicates.files.length) {
    const members = s.duplicates.files.map((f) => ({ id: 'g' + i++, name: f.name, rel: f.from, ext: (f.name.split('.').pop() || '').toLowerCase(), kind: kindOfName(f.name), size: 0, pod: 'udup', dup: 1, dupType: 'identical' }));
    items.push(...members);
    podList.push({ id: 'udup', name: info.platform === 'win32' ? 'Recycle Bin & review folder' : 'Trash & review folder', members: members.map((m) => m.id), count: members.length, size: 0, kinds: { other: members.length }, dupes: members.length });
  }
  nodes.clear();
  pods = [];
  sorted = false;
  applyWorkspace({ root, items, pods: podList, undo: { pending: true, any: true } });
  // start in the groups
  nodes.forEach((n) => { const p = pods.find((q) => q.id === n.item.pod); if (p) { n.x = p.x + (Math.random() - 0.5) * p.r; n.y = p.y + (Math.random() - 0.5) * p.r; } });
  fit(false);
  const undoReq = api('/api/undo', { body: { root } }).then((r) => ({ r }), (err) => ({ err }));
  await new Promise((ok) => setTimeout(ok, 1100));
  // disperse: every file leaves its group and joins one big pile
  sorted = false;
  nodes.forEach((n) => { n._t = null; n.item.pod = null; n.vx += (Math.random() - 0.5) * 24; n.vy += (Math.random() - 0.5) * 24; n.rot = (Math.random() - 0.5) * 1.2; });
  wake();
  setTimeout(() => fit(), 700);
  let shown = false;
  const slow = setTimeout(async () => {
    shown = true;
    showProgress('Putting every file back where it was…', null, 'Undoing');
    $('#stopBtn').disabled = true;
    try { setEta((await api(`/api/estimate?n=${s.count + s.duplicates.review}&trash=${s.duplicates.trash}`)).undoMs); } catch {}
  }, 1800);
  const res = await undoReq;
  clearTimeout(slow);
  await new Promise((ok) => setTimeout(ok, shown ? 0 : 1300));
  hideProgress();
  if (res.err) return toast(res.err.message, 6000);
  showUndoReport(res.r, root);
}

const REASON = {
  missing: () => `Not found in the ${binName()} — it was probably emptied or restored by hand.`,
  conflict: () => 'A file with this name is already at the original place. Nothing was overwritten.',
  'drive-missing': () => 'The drive this file was on is not connected. Plug it in and press Undo again.',
  'moved-away': (d) => `It is no longer where Shamil put it${d ? ` (${d})` : ''} — it may have been moved or deleted by hand.`,
  error: (d) => d || 'Unexpected error.',
};

function showUndoReport(r, root, { duplicatesOnly = false } = {}) {
  const probs = r.problems || [];
  modal(`
    <h3>${probs.length ? 'Undo finished — with some differences' : 'Undo complete'}</h3>
    <div class="summary">
      <div><b>${r.restored.toLocaleString()}</b><small>files back in place</small></div>
      <div><b>${r.fromTrash || 0}</b><small>restored from the ${binName()}</small></div>
      <div><b>${probs.length}</b><small>could not be restored</small></div>
    </div>
    ${probs.length ? `<div class="section">What could not be restored</div>
      <div class="confirmList" style="max-height:38vh">${probs.map((p) => `<div style="padding:6px 0;border-bottom:1px solid var(--line)"><b dir="auto">${esc(p.file)}</b><br/><small style="color:var(--muted)">${esc((REASON[p.reason] || REASON.error)(p.detail))}</small></div>`).join('')}</div>
      <p>These entries stay in <code>undo_sort.json</code>, so you can press Undo again later (for example after plugging a drive back in).</p>` : `<p>Every file is back where it was${duplicatesOnly ? '' : ', and the group folders Shamil created have been removed'}.</p>`}
    <div class="row" style="justify-content:flex-end">
      ${probs.length ? `<button class="btn ghost" id="rForget" title="Remove the remaining entries from undo_sort.json">Forget these entries</button>` : ''}
      <button class="btn primary" id="rShow">${duplicatesOnly ? 'Close' : 'Show the folder now'}</button>
    </div>`);
  const fg = $('#rForget');
  if (fg) fg.onclick = async () => {
    if (!confirm('Remove the remaining entries from undo_sort.json? Shamil will no longer try to restore these files.')) return;
    try { await api('/api/undo/forget', { body: { root, confirm: 'FORGET' } }); fg.disabled = true; fg.textContent = 'Forgotten'; toast('undo_sort.json cleared.'); } catch (err) { toast(err.message); }
  };
  $('#rShow').onclick = async () => {
    closeModal();
    if (duplicatesOnly) return openDuplicates();
    chosenRoot = root;
    $('#recursive').checked = !!ws.recursive;
    startScan();
  };
}

// ---------------------------------------------------------------- app window: keep-alive + quit
setInterval(() => { fetch('/api/ping', { cache: 'no-store' }).catch(() => {}); }, 15000);
fetch('/api/ping').catch(() => {});
$('#quitBtn').onclick = async () => {
  if (!confirm('Close Shamil?')) return;
  try { await fetch('/api/quit', { method: 'POST' }); } catch {}
  document.body.innerHTML = '<div style="height:100vh;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:8px;font:16px var(--font);color:#E7EDF2"><b style="font-size:22px">Shamil has closed.</b><span style="color:#9DB2C4">You can close this window.</span></div>';
  setTimeout(() => window.close(), 400);
};

// ---------------------------------------------------------------- boot
async function boot() {
  try {
    info = await fetch('/api/info').then((r) => r.json());
  } catch {
    return offline();
  }
  if (!info.authed) return showPin();
  $('#phoneBtn').hidden = !info.local;
  $('#quitBtn').hidden = !(info.app && info.local);
  try {
    const d = await api('/api/fs');
    $('#quick').innerHTML = d.quick.map((q) => `<button class="chip" data-quick="${esc(q)}">${esc(q.split(/[\\/]/).pop())}</button>`).join('') +
      (d.drives || []).map((v) => `<button class="chip drive" data-quick="${esc(v.path)}">${esc(v.name)}</button>`).join('');
    document.querySelectorAll('[data-quick]').forEach((b) => (b.onclick = () => selectFolder(b.dataset.quick)));
  } catch {}
  await load();
}
resize();
boot();
