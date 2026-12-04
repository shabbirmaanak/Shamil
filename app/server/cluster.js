// Offline semantic clustering — no AI models, no network.
// Each file becomes a TF-IDF vector built from its name, extracted text and OCR
// output (English, Arabic and Lisan ud-Dawat are all tokenised). Files are then
// grouped with cosine k-means, and every group gets a readable name.

const STOP = new Set(
  (
    'the and for with that this from are was were you your our have has had not but all any can will would ' +
    'into its his her their they them then than there here what which when where who how about also more most ' +
    'such only other some may per via one two new use used using page pages file files final copy draft version ' +
    'untitled document img image screenshot screen shot whatsapp dsc pxl photo scan scanned www http https com org ' +
    'pdf docx doc xlsx pptx png jpg jpeg mp4 mov txt csv json html null true false undefined var let const function return ' +
    'whats app wa img pxl dcim sheet sheet1 sheet2 slide title click add text subtitle layout microsoft office word excel powerpoint ' +
    'في من على الى إلى عن مع هذا هذه ذلك التي الذي الذين كان كانت ما لا لم لن قد ثم او أو ان أن إن كل بين عند'
  ).split(/\s+/)
);

// Domain dictionaries give pods human names (Persona hints).
const CATEGORIES = [
  ['Finance', 'invoice receipt tax gst vat bill billing payment paid amount balance due stripe paypal bank statement salary payroll expense expenses budget quotation quote ledger razorpay upi transaction refund فاتورة'],
  ['Legal', 'agreement contract nda terms clause party parties hereby confidential lease deed affidavit notarized signature witness'],
  ['Education', 'assignment homework lesson syllabus student students class exam quiz rubric lecture course semester grade marks school madrasah curriculum module worksheet'],
  ['Research', 'abstract introduction methodology results conclusion references doi journal university study analysis et al'],
  ['Sales & Marketing', 'pitch deck leads customer customers campaign brand marketing sales proposal pricing launch social instagram linkedin'],
  ['HR & People', 'resume cv candidate interview offer appointment letter employee leave attendance onboarding'],
  ['Events', 'event programme program schedule agenda venue registration attendees invitation majlis ashara'],
  ['Travel', 'ticket boarding flight train booking hotel itinerary visa passport pnr'],
  ['Religious / LSD', 'الله محمد علي فاطمة حسين مولانا سيدنا دعوة الدعوة رسالة قرآن سورة آية بسم الرحمن الرحيم صلوات نصيحة'],
];
const CAT_INDEX = new Map();
CATEGORIES.forEach(([name, words]) => words.split(/\s+/).forEach((w) => CAT_INDEX.set(normalize(w), name)));

const KIND_LABEL = {
  document: 'Documents', slides: 'Presentations', sheet: 'Spreadsheets', image: 'Images', video: 'Videos',
  audio: 'Audio', code: 'Code', archive: 'Archives', installer: 'Installers', font: 'Fonts', other: 'Other files',
};

export function normalize(s) {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ً-ٰٟۖ-ۭـ]/g, '') // Arabic diacritics + tatweel
    .replace(/[أإآٱ]/g, 'ا')
    // al-jisr folding rules for Lisan ud-Dawat: heh family, yeh, kaf, digits
    .replace(/[ةہھۀۃ]/g, 'ه')
    .replace(/[ىی]/g, 'ي')
    .replace(/ک/g, 'ك')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

// Remember the most common original spelling of each stem, for readable pod names.
const SURFACE = new Map();
function noteSurface(stemmed, raw) {
  if (stemmed === raw) return;
  let m = SURFACE.get(stemmed);
  if (!m) SURFACE.set(stemmed, (m = new Map()));
  m.set(raw, (m.get(raw) || 0) + 1);
}
function surface(t) {
  const m = SURFACE.get(t);
  return m ? [...m.entries()].sort((a, b) => b[1] - a[1])[0][0] : t;
}

export function tokenize(text) {
  const out = [];
  const src = String(text || '').replace(/([a-z])([A-Z])/g, '$1 $2');
  // split first (keeping Arabic marks attached to their word), then normalise each word,
  // so we can remember the original spelling for display (e.g. الدعوة, not الدعوه)
  for (const piece of src.split(/[^\p{L}\p{N}\p{M}ـ]+/u)) {
    if (!piece) continue;
    const raw = normalize(piece);
    if (!raw) continue;
    if (/^\d+$/.test(raw)) {
      if (/^(19|20)\d\d$/.test(raw)) out.push('y' + raw); // years are useful
      continue;
    }
    if (raw.length < 3 && !/[؀-ۿ]/.test(raw)) continue;
    if (raw.length < 2) continue;
    if (STOP.has(raw)) continue;
    if (/^[a-z]+$/.test(raw) && raw.length > 4) {
      const st = stem(raw);
      noteSurface(st, raw);
      out.push(st);
    } else {
      if (/[؀-ۿ]/.test(raw)) noteSurface(raw, piece.normalize('NFKC').replace(/[ً-ٰٟۖ-ۭـ]/g, ''));
      out.push(raw);
    }
  }
  return out;
}

function stem(w) {
  if (/ies$/.test(w)) return w.slice(0, -3) + 'y';
  if (/(ss|us|is|ous)$/.test(w)) return w;
  if (/ing$/.test(w) && w.length > 6) return w.slice(0, -3);
  if (/ed$/.test(w) && w.length > 5) return w.slice(0, -2);
  if (/es$/.test(w) && /(ch|sh|x|ss)es$/.test(w)) return w.slice(0, -2);
  if (/s$/.test(w)) return w.slice(0, -1);
  return w;
}

function tokensForItem(it) {
  const name = it.name.replace(/\.[^.]+$/, '');
  const tf = new Map();
  const add = (t, w) => tf.set(t, (tf.get(t) || 0) + w);
  tokenize(name).forEach((t) => add(t, 3));
  tokenize(it.title).forEach((t) => add(t, 2));
  tokenize(it.text).forEach((t) => add(t, 1));
  const parent = it.rel.split(/[\\/]/).slice(-2, -1)[0];
  if (parent) tokenize(parent).forEach((t) => add(t, 1.5));
  add('§kind:' + it.kind, 2);
  if (it.script && it.script !== 'none' && it.script !== 'latin') add('§script:' + it.script, 5);
  return tf;
}

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

export function cluster(items, { k: forcedK, overrides = {} } = {}) {
  const n = items.length;
  if (!n) return { pods: [], assign: {} };

  // ---- Vocabulary & TF-IDF ----
  const tfs = items.map(tokensForItem);
  const df = new Map();
  tfs.forEach((tf) => tf.forEach((_, t) => df.set(t, (df.get(t) || 0) + 1)));
  let vocab = [...df.entries()].filter(([t, d]) => t.startsWith('§') || (d >= 2 && d <= Math.max(2, n * 0.6)));
  vocab.sort((a, b) => b[1] - a[1]);
  vocab = vocab.slice(0, 3000).map(([t]) => t);
  const idx = new Map(vocab.map((t, i) => [t, i]));
  const D = vocab.length;
  const idf = vocab.map((t) => Math.log(1 + n / df.get(t)));
  // Sparse vectors: each file only stores the words it actually has (fast on big folders).
  const vecs = tfs.map((tf) => {
    const pairs = [];
    tf.forEach((c, t) => {
      const i = idx.get(t);
      if (i !== undefined) pairs.push([i, (1 + Math.log(c)) * idf[i]]);
    });
    pairs.sort((a, b) => a[0] - b[0]);
    const v = { i: Int32Array.from(pairs, (p) => p[0]), v: Float32Array.from(pairs, (p) => p[1]) };
    let norm = 0;
    for (let j = 0; j < v.v.length; j++) norm += v.v[j] * v.v[j];
    norm = Math.sqrt(norm) || 1;
    for (let j = 0; j < v.v.length; j++) v.v[j] /= norm;
    return v;
  });

  // ---- choose k and run k-means (cosine) ----
  let assign;
  let centroids;
  if (n < 4) {
    assign = new Array(n).fill(0);
    centroids = [mean(vecs, assign, 0, D)];
  } else {
    const base = Math.round(Math.sqrt(n / 2));
    // small folders get few groups, big folders up to 16
    const maxK = Math.min(16, n - 1, Math.max(3, Math.round(1.6 * Math.sqrt(n))));
    const cands = forcedK
      ? [forcedK]
      : [...new Set([base - 1, base, base + 1, base + 3, 3, 4, 5, 6, 7, 8, 10, 12, 16].map((k) => clamp(k, 2, maxK)))].sort((a, b) => a - b);
    const restarts = n > 3000 ? 2 : n > 800 ? 4 : 8;
    let best = null;
    for (const k of cands) {
      // several random starts per k; keep the tightest grouping
      let r = null;
      for (let seed = 1; seed <= restarts; seed++) {
        const t = kmeans(vecs, k, D, seed * 101);
        if (!r || t.inertia < r.inertia) r = t;
      }
      const score = silhouette(vecs, r.assign, k);
      if (!best || score > best.score) best = { ...r, score, k };
    }
    assign = best.assign;
    centroids = best.centroids;
  }

  // ---- build pods ----
  const groups = new Map();
  items.forEach((it, i) => {
    const g = assign[i];
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(i);
  });

  const usedNames = new Set();
  const pods = [];
  for (const [g, members] of groups) {
    const c = centroids[g] || mean(vecs, assign, g, D);
    const name = uniqueName(namePod(c, vocab, members.map((i) => items[i]), members.map((i) => tfs[i])), usedNames);
    pods.push({ id: slug(name), name, auto: true, members: members.map((i) => items[i].id), centroid: c });
  }

  // ---- user overrides ("retrain"): pinned items always land in their chosen pod ----
  const byId = new Map(pods.map((p) => [p.id, p]));
  const result = {};
  pods.forEach((p) => p.members.forEach((id) => (result[id] = p.id)));
  for (const [itemId, podName] of Object.entries(overrides)) {
    if (!(itemId in result)) continue;
    const pid = slug(podName);
    if (!byId.has(pid)) {
      const pod = { id: pid, name: podName, auto: false, members: [], centroid: null };
      pods.push(pod);
      byId.set(pid, pod);
    }
    result[itemId] = pid;
  }
  pods.forEach((p) => (p.members = []));
  items.forEach((it) => byId.get(result[it.id])?.members.push(it.id));

  // ---- explainability: why is each file in its pod ----
  const why = {};
  items.forEach((it, i) => {
    const pod = byId.get(result[it.id]);
    if (overrides[it.id]) {
      why[it.id] = ['You placed this file here'];
      return;
    }
    const c = pod?.centroid;
    if (!c) return;
    const v = vecs[i];
    const terms = [];
    for (let j = 0; j < v.i.length; j++) {
      const d = v.i[j];
      if (c[d]) terms.push([vocab[d], v.v[j] * c[d]]);
    }
    terms.sort((a, b) => b[1] - a[1]);
    why[it.id] = terms.slice(0, 6).map(([t]) => prettyTerm(t));
  });

  return {
    pods: pods
      .filter((p) => p.members.length)
      .map(({ centroid, ...p }) => p)
      .sort((a, b) => b.members.length - a.members.length),
    assign: result,
    why,
  };
}

function prettyTerm(t) {
  if (t.startsWith('§kind:')) return 'type: ' + t.slice(6);
  if (t.startsWith('§script:')) return 'script: ' + t.slice(8);
  if (/^y\d{4}$/.test(t)) return t.slice(1);
  return '“' + surface(t) + '”';
}

function namePod(c, vocab, members, memberTfs = []) {
  // Dominant kind
  const kinds = {};
  members.forEach((m) => (kinds[m.kind] = (kinds[m.kind] || 0) + 1));
  const [topKind, topKindN] = Object.entries(kinds).sort((a, b) => b[1] - a[1])[0];
  // A word may name the group only if most of its files contain it (so one receipt
  // among nine photos can't turn the group into "Finance").
  const n = members.length;
  const minCover = n <= 2 ? 1 : Math.ceil(n * 0.5);
  const cover = (t) => (memberTfs.length ? memberTfs.filter((tf) => tf.has(t)).length : n);
  const catScore = {};
  const terms = [];
  for (let d = 0; d < c.length; d++) {
    if (!c[d]) continue;
    const t = vocab[d];
    if (t.startsWith('§')) continue;
    if (cover(t) < minCover) continue;
    terms.push([t, c[d]]);
    const cat = CAT_INDEX.get(t);
    if (cat) catScore[cat] = (catScore[cat] || 0) + c[d];
  }
  terms.sort((a, b) => b[1] - a[1]);
  const scripts = members.filter((m) => m.script === 'arabic' || m.script === 'lsd/urdu').length;
  let cat = Object.entries(catScore).sort((a, b) => b[1] - a[1])[0];
  if (cat && cat[1] < 0.08) cat = null;
  const top = terms.filter(([t]) => !/^y\d{4}$/.test(t)).slice(0, 2).map(([t]) => title(surface(t)));
  // Add a year only when most files in the pod mention it.
  const yearTerm = terms.find(([t]) => /^y\d{4}$/.test(t));
  const year = yearTerm && members.filter((m) => `${m.name} ${m.title} ${m.text}`.includes(yearTerm[0].slice(1))).length / members.length >= 0.75 ? yearTerm : null;
  const kindLabel = KIND_LABEL[topKind] || 'Files';
  const mostlyKind = topKindN / members.length >= 0.7;
  let name;
  if (cat) name = `${cat[0]}${top.length ? ' — ' + top.join(', ') : ''}`;
  else if (top.length && terms[0][1] > 0.12) name = `${top.join(' & ')}${mostlyKind ? ' · ' + kindLabel : ''}`;
  else name = scripts / members.length > 0.6 ? 'Arabic & LSD ' + kindLabel : kindLabel;
  if (year && !name.includes(year[0].slice(1))) name += ` (${year[0].slice(1)})`;
  return name.slice(0, 60);
}

function title(t) {
  return /^[a-z]/.test(t) ? t[0].toUpperCase() + t.slice(1) : t;
}

function uniqueName(name, used) {
  let n = name;
  let i = 2;
  while (used.has(n)) n = `${name} ${i++}`;
  used.add(n);
  return n;
}

export function slug(s) {
  return (
    'pod-' +
    normalize(s)
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 50)
  );
}

function l2(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  s = Math.sqrt(s) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= s;
  return v;
}

// sparse · dense
function dotSD(a, c) {
  let s = 0;
  for (let j = 0; j < a.i.length; j++) s += a.v[j] * c[a.i[j]];
  return s;
}

// sparse · sparse (both index lists sorted)
function dotSS(a, b) {
  let s = 0, x = 0, y = 0;
  while (x < a.i.length && y < b.i.length) {
    if (a.i[x] === b.i[y]) s += a.v[x++] * b.v[y++];
    else if (a.i[x] < b.i[y]) x++;
    else y++;
  }
  return s;
}

function toDense(a, D) {
  const c = new Float32Array(D);
  for (let j = 0; j < a.i.length; j++) c[a.i[j]] = a.v[j];
  return c;
}

function mean(vecs, assign, g, D) {
  const c = new Float32Array(D);
  vecs.forEach((v, i) => {
    if (assign[i] === g) for (let j = 0; j < v.i.length; j++) c[v.i[j]] += v.v[j];
  });
  return l2(c);
}

function means(vecs, assign, k, D) {
  const cs = Array.from({ length: k }, () => new Float32Array(D));
  vecs.forEach((v, i) => {
    const c = cs[assign[i]];
    for (let j = 0; j < v.i.length; j++) c[v.i[j]] += v.v[j];
  });
  return cs.map(l2);
}

function kmeans(vecs, k, D, seed = 7) {
  const n = vecs.length;
  const rand = rng(seed + k);
  // k-means++ seeding
  const cents = [toDense(vecs[Math.floor(rand() * n)], D)];
  const dist = new Float64Array(n).fill(Infinity);
  while (cents.length < k) {
    let sum = 0;
    const last = cents[cents.length - 1];
    for (let i = 0; i < n; i++) {
      dist[i] = Math.min(dist[i], 1 - dotSD(vecs[i], last));
      sum += dist[i];
    }
    let r = rand() * sum;
    let pick = 0;
    for (let i = 0; i < n; i++) {
      r -= dist[i];
      if (r <= 0) { pick = i; break; }
    }
    cents.push(toDense(vecs[pick], D));
  }
  let assign = new Int32Array(n);
  let centroids = cents;
  for (let iter = 0; iter < 25; iter++) {
    let changed = 0;
    for (let i = 0; i < n; i++) {
      let best = 0, bs = -Infinity;
      for (let c = 0; c < k; c++) {
        const s = dotSD(vecs[i], centroids[c]);
        if (s > bs) { bs = s; best = c; }
      }
      if (assign[i] !== best || iter === 0) { changed++; assign[i] = best; }
    }
    centroids = means(vecs, assign, k, D);
    if (!changed) break;
  }
  let inertia = 0;
  for (let i = 0; i < n; i++) inertia += 1 - dotSD(vecs[i], centroids[assign[i]]);
  return { assign: Array.from(assign), centroids, inertia };
}

function silhouette(vecs, assign, k) {
  const n = vecs.length;
  const sample = n > 250 ? Array.from({ length: 250 }, (_, i) => Math.floor((i * n) / 250)) : [...Array(n).keys()];
  let total = 0;
  for (const i of sample) {
    const sums = new Float64Array(k), counts = new Float64Array(k);
    for (const j of sample) {
      if (i === j) continue;
      sums[assign[j]] += 1 - dotSS(vecs[i], vecs[j]);
      counts[assign[j]]++;
    }
    const a = counts[assign[i]] ? sums[assign[i]] / counts[assign[i]] : 0;
    let b = Infinity;
    for (let c = 0; c < k; c++) if (c !== assign[i] && counts[c]) b = Math.min(b, sums[c] / counts[c]);
    if (b === Infinity) continue;
    total += (b - a) / Math.max(a, b, 1e-9);
  }
  return total / sample.length;
}

function clamp(x, a, b) {
  return Math.max(a, Math.min(b, x));
}
