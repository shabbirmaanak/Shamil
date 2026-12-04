// Khidmat Guzar Library — client. Vanilla JS, no build step, same spirit as the
// sorter's app.js: talk to the local server over /api/library/*, render by hand.
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), 3200);
}

function isArabicish(s) {
  return /[؀-ۿݐ-ݿﭐ-﻿]/.test(String(s || ''));
}

const state = {
  info: null,
  filter: { category: '', status: '' },
  docs: [],
  searching: false,
};

// ---------------------------------------------------------------- bootstrap
async function boot() {
  let info = await api('/api/library/info');
  if (!info.open) {
    info = { ...info, ...(await api('/api/library/open', { method: 'POST', body: JSON.stringify({}) })) };
    info = await api('/api/library/info');
  }
  state.info = info;
  renderSidebar();
  await loadDocs();
}

function renderSidebar() {
  const info = state.info;
  $('#countAll').textContent = info.counts?.total ?? 0;
  const catList = $('#categoryList');
  catList.innerHTML = info.categories.map((c) => `
    <button class="side-item" data-filter-category="${c}">
      <span class="dot"></span> ${c} <b>${info.counts?.byCategory?.[c] ?? 0}</b>
    </button>`).join('');
  const statList = $('#statusList');
  statList.innerHTML = info.statuses.map((s) => `
    <button class="side-item" data-filter-status="${s}">
      <span class="dot" style="background:${s === 'Manzoor' ? '#2F6B4F' : s === 'Under review' ? '#C9A227' : '#9DB2C4'}"></span>
      ${s} <b>${info.counts?.byStatus?.[s] ?? 0}</b>
    </button>`).join('');
  $$('.side-item', $('#side')).forEach((btn) => btn.addEventListener('click', () => {
    if (btn.dataset.filterCategory !== undefined) state.filter = { category: btn.dataset.filterCategory, status: '' };
    else state.filter = { category: '', status: btn.dataset.filterStatus };
    $$('.side-item').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    clearSearch();
    loadDocs();
  }));
}

async function loadDocs() {
  const q = new URLSearchParams();
  if (state.filter.category) q.set('category', state.filter.category);
  if (state.filter.status) q.set('status', state.filter.status);
  const { docs } = await api('/api/library/docs?' + q.toString());
  state.docs = docs;
  renderDocList(docs);
  $('#browseTitle').textContent = state.filter.category || state.filter.status || 'All documents';
  $('#browseCount').textContent = docs.length + (docs.length === 1 ? ' document' : ' documents');
}

function statusClass(s) { return 'status-' + s.toLowerCase().replace(/\s+/g, '-'); }

function docCardHtml(d) {
  const sub = [d.mauze, d.tags].filter(Boolean).join(' · ') || d.filename;
  return `
  <div class="doccard" data-id="${d.id}">
    <div class="doc-ic">${iconFor(d.ext)}</div>
    <div class="doc-main">
      <div class="doc-title" dir="${isArabicish(d.title) ? 'rtl' : 'ltr'}">${escapeHtml(d.title)}</div>
      <div class="doc-sub">${escapeHtml(sub)}</div>
    </div>
    <span class="chip cat">${d.category}</span>
    <span class="chip ${statusClass(d.status)}">${d.status}</span>
    <div class="doc-hijri">${d.hijriLabel || ''}</div>
  </div>`;
}

function iconFor(ext) {
  if (ext === 'pdf') return '📄';
  if (['doc', 'docx', 'odt', 'rtf'].includes(ext)) return '📝';
  if (['ppt', 'pptx', 'odp'].includes(ext)) return '🖼';
  if (['xls', 'xlsx', 'csv'].includes(ext)) return '📊';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff'].includes(ext)) return '🖼';
  if (['mp3', 'm4a', 'wav', 'aac', 'ogg', 'flac'].includes(ext)) return '🎙';
  if (['mp4', 'mov', 'm4v', 'webm'].includes(ext)) return '🎬';
  return '📁';
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderDocList(docs) {
  const list = $('#docList');
  $('#emptyState').hidden = !!docs.length;
  list.innerHTML = docs.map(docCardHtml).join('');
  $$('.doccard', list).forEach((card) => card.addEventListener('click', () => openDrawer(card.dataset.id)));
}

// ---------------------------------------------------------------- search
let searchTimer = null;
$('#searchInput').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  const q = e.target.value.trim();
  if (!q) return clearSearch();
  searchTimer = setTimeout(() => runSearch(q), 260);
});
$('#clearSearch').addEventListener('click', clearSearch);
function clearSearch() {
  $('#searchInput').value = '';
  $('#searchResults').hidden = true;
  $('#browse').hidden = false;
}
async function runSearch(q) {
  $('#searchHint').textContent = 'Searching…';
  try {
    const { exact, semantic } = await api('/api/library/search?q=' + encodeURIComponent(q));
    $('#searchResults').hidden = false;
    $('#browse').hidden = true;
    $('#exactList').innerHTML = exact.length ? exact.map(docCardHtml).join('') : '<p class="muted">No exact matches.</p>';
    $$('.doccard', $('#exactList')).forEach((card) => card.addEventListener('click', () => openDrawer(card.dataset.id)));
    const kind = state.info.model?.ready ? 'multilingual model' : 'word-matching';
    $('#semanticNote').textContent = `(${kind})`;
    $('#semanticList').innerHTML = semantic.length
      ? semantic.map((s) => `
        <div class="passage" data-doc="${s.docId}">
          <div class="ptitle"><span dir="${isArabicish(s.docTitle) ? 'rtl' : 'ltr'}">${escapeHtml(s.docTitle)}</span><span class="pscore">${Math.round(Math.max(0, s.score) * 100)}%</span></div>
          <div class="ptext" dir="${isArabicish(s.text) ? 'rtl' : 'ltr'}">${escapeHtml(s.text)}</div>
        </div>`).join('')
      : '<p class="muted">No matches by meaning yet.</p>';
    $$('.passage', $('#semanticList')).forEach((el) => el.addEventListener('click', () => openDrawer(el.dataset.doc)));
    $('#searchHint').textContent = '';
  } catch (err) { toast(err.message); }
}

// ---------------------------------------------------------------- add documents
const fileInput = $('#fileInput');
$('#addBtn').addEventListener('click', () => fileInput.click());
$('#emptyAddBtn').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => addFiles([...fileInput.files]));

let dragDepth = 0;
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; $('#dropzone').hidden = false; });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#dropzone').hidden = true; });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('#dropzone').hidden = true;
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length) addFiles(files);
});

async function addFiles(files) {
  if (!files.length) return;
  const category = state.filter.category && state.info.categories.includes(state.filter.category) ? state.filter.category : 'Other';
  toast(`Adding ${files.length} file${files.length > 1 ? 's' : ''}…`);
  let ok = 0, failed = 0;
  for (const file of files) {
    try {
      const q = new URLSearchParams({ category, filename: file.name });
      await fetch('/api/library/add?' + q.toString(), { method: 'POST', body: file });
      ok++;
    } catch { failed++; }
  }
  toast(failed ? `Added ${ok}, ${failed} failed` : `Added ${ok} document${ok === 1 ? '' : 's'} to ${category}`);
  fileInput.value = '';
  await loadDocs();
  renderSidebar();
}

// ---------------------------------------------------------------- drawer (doc detail)
const drawer = $('#drawer');
async function openDrawer(id) {
  const doc = await api('/api/library/doc/' + id);
  drawer.innerHTML = drawerHtml(doc);
  drawer.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');
  wireDrawer(doc);
}
function closeDrawer() {
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
}

function drawerHtml(d) {
  const info = state.info;
  const hy = d.hijri?.year || '', hm = d.hijri?.month || '', hd = d.hijri?.day || '';
  return `
  <div class="drawer-head">
    <h2 dir="${isArabicish(d.title) ? 'rtl' : 'ltr'}">${escapeHtml(d.title)}</h2>
    <button class="drawer-close" id="drawerCloseBtn">×</button>
  </div>
  <p class="muted" style="margin:4px 0 0;font-size:12px;">${d.filename} · ${(d.size / 1024).toFixed(0)} KB</p>

  <label>Title</label><input id="fTitle" value="${escapeHtml(d.title)}" dir="${isArabicish(d.title) ? 'rtl' : 'ltr'}" />

  <label>Category</label>
  <select id="fCategory">${info.categories.map((c) => `<option ${c === d.category ? 'selected' : ''}>${c}</option>`).join('')}</select>

  <label>Status</label>
  <div class="status-steps">${info.statuses.map((s) => `<button data-status="${s}" class="${s === d.status ? 'active' : ''}">${s}</button>`).join('')}</div>

  <label>Language</label>
  <select id="fLanguage">${info.languages.map((l) => `<option ${l === d.language ? 'selected' : ''}>${l}</option>`).join('')}</select>

  <label>Hijri date</label>
  <div style="display:flex;gap:6px;">
    <input id="fHDay" type="number" min="1" max="30" placeholder="Day" value="${hd}" style="width:70px" />
    <select id="fHMonth" style="flex:1"><option value="">Month</option>${info.hijriMonths.map((m, i) => `<option value="${i + 1}" ${i + 1 === hm ? 'selected' : ''}>${m}</option>`).join('')}</select>
    <input id="fHYear" type="number" placeholder="Year AH" value="${hy}" style="width:90px" />
  </div>

  <label>Mauze / Majlis</label><input id="fMauze" value="${escapeHtml(d.mauze || '')}" />
  <label>Tags</label><input id="fTags" value="${escapeHtml(d.tags || '')}" placeholder="comma, separated" />
  <label>Notes</label><textarea id="fNotes" dir="${isArabicish(d.notes) ? 'rtl' : 'ltr'}">${escapeHtml(d.notes || '')}</textarea>

  ${d.excerpt ? `<label>Extracted text</label><p class="muted" style="font-size:12.5px;line-height:1.5" dir="${isArabicish(d.excerpt) ? 'rtl' : 'ltr'}">${escapeHtml(d.excerpt)}</p>` : ''}

  <label>Share links</label>
  <div style="display:flex;gap:6px;">
    <select id="shareDays"><option value="1">1 day</option><option value="7" selected>7 days</option><option value="30">30 days</option></select>
    <button class="btn small" id="shareCreateBtn">Create link</button>
  </div>
  <div class="share-list" id="shareList">${shareListHtml(d.shareLinks || [])}</div>

  <div class="drawer-actions">
    <button class="btn primary" id="saveBtn">Save changes</button>
    <a class="btn" href="/api/library/file/${d.id}" target="_blank">Open file</a>
    <button class="btn danger" id="deleteBtn">Delete</button>
  </div>`;
}

function shareListHtml(links) {
  if (!links.length) return '<p class="muted" style="font-size:12px;margin:0">No share links yet.</p>';
  return links.map((l) => `
    <div class="share-row" data-token="${l.token}">
      <code>${location.origin}/api/library/share/${l.token}</code>
      <span class="muted">${l.expired ? 'expired' : 'until ' + new Date(l.expiresAt).toLocaleDateString()}</span>
      <button class="btn small" data-copy="${l.token}">Copy</button>
      <button class="btn small danger" data-revoke="${l.token}">✕</button>
    </div>`).join('');
}

function wireDrawer(doc) {
  $('#drawerCloseBtn').addEventListener('click', closeDrawer);
  let status = doc.status;
  $$('.status-steps button', drawer).forEach((b) => b.addEventListener('click', () => {
    status = b.dataset.status;
    $$('.status-steps button', drawer).forEach((x) => x.classList.toggle('active', x === b));
  }));
  $('#saveBtn').addEventListener('click', async () => {
    const hy = +$('#fHYear').value || null, hm = +$('#fHMonth').value || null, hd = +$('#fHDay').value || null;
    const fields = {
      title: $('#fTitle').value.trim(), category: $('#fCategory').value, status,
      language: $('#fLanguage').value, mauze: $('#fMauze').value.trim(), tags: $('#fTags').value.trim(), notes: $('#fNotes').value,
      hijri: hy && hm && hd ? { year: hy, month: hm, day: hd } : null,
    };
    try {
      await api('/api/library/doc/' + doc.id, { method: 'PATCH', body: JSON.stringify(fields) });
      toast('Saved');
      closeDrawer();
      await loadDocs();
      renderSidebar();
    } catch (err) { toast(err.message); }
  });
  $('#deleteBtn').addEventListener('click', async () => {
    if (!confirm(`Delete "${doc.title}"? The file will be removed from the Library.`)) return;
    try {
      await api('/api/library/doc/' + doc.id, { method: 'DELETE', body: JSON.stringify({ confirm: 'DELETE' }) });
      toast('Deleted');
      closeDrawer();
      await loadDocs();
      renderSidebar();
    } catch (err) { toast(err.message); }
  });
  $('#shareCreateBtn').addEventListener('click', async () => {
    try {
      await api('/api/library/share', { method: 'POST', body: JSON.stringify({ docId: doc.id, days: +$('#shareDays').value }) });
      const fresh = await api('/api/library/doc/' + doc.id);
      $('#shareList').innerHTML = shareListHtml(fresh.shareLinks || []);
      wireShareButtons(doc.id);
      toast('Share link created');
    } catch (err) { toast(err.message); }
  });
  wireShareButtons(doc.id);
}

function wireShareButtons(docId) {
  $$('[data-copy]', drawer).forEach((b) => b.addEventListener('click', () => {
    navigator.clipboard?.writeText(`${location.origin}/api/library/share/${b.dataset.copy}`);
    toast('Link copied');
  }));
  $$('[data-revoke]', drawer).forEach((b) => b.addEventListener('click', async () => {
    await api('/api/library/share/' + b.dataset.revoke, { method: 'DELETE' });
    const fresh = await api('/api/library/doc/' + docId);
    $('#shareList').innerHTML = shareListHtml(fresh.shareLinks || []);
    wireShareButtons(docId);
  }));
}

// ---------------------------------------------------------------- modal (smart search / phone / backup)
const modal = $('#modal'), modalBody = $('#modalBody');
$('#modalClose').addEventListener('click', () => (modal.hidden = true));
function openModal(html) { modalBody.innerHTML = html; modal.hidden = false; }

$('#smartSearchBtn').addEventListener('click', async () => {
  const { model, ragJob } = await api('/api/library/rag/status');
  renderSmartSearchModal(model, ragJob);
});
function renderSmartSearchModal(model, ragJob) {
  if (model.ready) {
    openModal(`<h2>✨ Smarter search is on</h2><p>Search by meaning now uses a local multilingual model. Nothing you search or store ever leaves this computer.</p>`);
    return;
  }
  if (ragJob?.running) {
    openModal(`<h2>✨ Setting up smarter search…</h2><p>${escapeHtml(ragJob.phase)}</p><div class="progressbar"><i style="width:${ragJob.pct}%"></i></div>`);
    const poll = setInterval(async () => {
      const r = await api('/api/library/rag/status');
      if (modal.hidden) return clearInterval(poll);
      if (r.ragJob.running) renderSmartSearchModal(r.model, r.ragJob);
      else { clearInterval(poll); renderSmartSearchModal(r.model, r.ragJob); toast(r.ragJob.phase); await loadDocs(); }
    }, 1200);
    return;
  }
  openModal(`
    <h2>✨ Smarter search</h2>
    <p>Right now, "search by meaning" matches shared words and roots — it already works fully offline, in English, Arabic and LSD.</p>
    <p>Turning this on downloads a small multilingual model <b>once</b> (needs internet, one time only) so search understands synonyms and related ideas, not just shared words. Your documents and searches are still never sent anywhere — only the generic model file is downloaded.</p>
    <button class="btn primary" id="enableSmartBtn">Download model &amp; enable</button>`);
  $('#enableSmartBtn')?.addEventListener('click', async () => {
    try {
      await api('/api/library/rag/enable', { method: 'POST' });
      const r = await api('/api/library/rag/status');
      renderSmartSearchModal(r.model, r.ragJob);
    } catch (err) { toast(err.message); }
  });
}

$('#phoneToolBtn').addEventListener('click', async () => {
  const info = await api('/api/info');
  const lanHtml = (info.lan || []).map((u) => `<div class="share-row"><code>${u}/library</code></div>`).join('') || '<p class="muted">Phone access is off.</p>';
  openModal(`<h2>📱 Phone access</h2><p>On your phone, on the same Wi-Fi, open one of these and enter the PIN.</p>${lanHtml}${info.pin ? `<p>PIN: <b style="font-size:18px">${info.pin}</b></p>` : ''}`);
});

$('#backupToolBtn').addEventListener('click', () => {
  openModal(`<h2>🗄 Backup the Library</h2><p>Zips every document and detail into one file in your Documents folder.</p>
    <button class="btn primary" id="runBackupBtn">Back up now</button><p id="backupResult" class="muted"></p>`);
  $('#runBackupBtn').addEventListener('click', async () => {
    $('#backupResult').textContent = 'Working…';
    try {
      const r = await api('/api/library/backup', { method: 'POST', body: JSON.stringify({}) });
      $('#backupResult').textContent = `Saved to ${r.path} (${(r.size / 1024 / 1024).toFixed(1)} MB)`;
    } catch (err) { $('#backupResult').textContent = err.message; }
  });
});

// ---------------------------------------------------------------- responsive sidebar
$('#hamburger').addEventListener('click', () => $('#side').classList.toggle('open'));

boot().catch((err) => toast('Could not open the Library: ' + err.message));

// In the --app desktop window, the server exits 45s after the last /api/ping (it thinks
// the window was closed). The sorter's own page pings itself every 15s to stay alive; this
// page needs to as well, or the server quietly kills itself while someone is still using
// the Library — every request then fails with "connection refused" out of nowhere.
setInterval(() => { fetch('/api/ping', { cache: 'no-store' }).catch(() => {}); }, 15000);
fetch('/api/ping', { cache: 'no-store' }).catch(() => {});
