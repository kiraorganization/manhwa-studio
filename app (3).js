'use strict';

/* =========================================================
   KIRA Manhwa Studio — واجهة استوديو مونتاج (مكتبة · معاينة · خصائص · تايم لاين)
   تخزين محلي IndexedDB · بدون مكتبات خارجية · عربي RTL
   ========================================================= */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const uid = p => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const AR = n => String(n).replace(/[0-9]/g, d => '٠١٢٣٤٥٦٧٨٩'[+d]);

const FPS = 25;
const MODES = { full: 'العرض الكامل', focus: 'التركيز على جزء', two: 'عرض لوحتين معاً', cinematic: 'الحركة السينمائية' };
const TRANS = { cut: 'قطع', fade: 'تلاشي', slide: 'انزلاق', zoom: 'تكبير' };
const MODE_COLOR = { full: '#8b5cf6', focus: '#6366f1', two: '#a855f7', cinematic: '#c026d3' };
const ASPECTS = { '16:9': { w: 1280, h: 720 }, '9:16': { w: 720, h: 1280 } };

const fmtTC = t => {
  t = Math.max(0, Number(t) || 0);
  const f = Math.floor((t % 1) * FPS);
  const s = Math.floor(t) % 60, m = Math.floor(t / 60) % 60, h = Math.floor(t / 3600);
  const p = n => String(n).padStart(2, '0');
  return p(h) + ':' + p(m) + ':' + p(s) + ':' + p(f);
};
const fmtDur = t => {
  t = Math.max(0, Number(t) || 0);
  const s = Math.floor(t) % 60, m = Math.floor(t / 60) % 60, h = Math.floor(t / 3600);
  const cs = String(Math.floor((t % 1) * 100)).padStart(2, '0');
  return (h ? h + ':' : '') + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0') + '.' + cs;
};

const S = {
  projects: [], chapters: [], rules: [],
  imgEls: new Map(), urls: new Map(),
  projectId: null, chapterId: null,
  selected: new Set(), panelId: null,
  playing: false, playT: 0, raf: null,
  pxPerSec: 14, fit: 'contain', quality: 'full',
  tab: 'props', libFilter: '',
  drag: null, scrubDrag: false
};

let db = null;

/* ---------------- IndexedDB ---------------- */
function openDB() {
  return new Promise((res, rej) => {
    const req = indexedDB.open('kira-manhwa-studio', 1);
    req.onupgradeneeded = e => {
      const d = e.target.result;
      if (!d.objectStoreNames.contains('projects')) d.createObjectStore('projects', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('chapters')) {
        const s = d.createObjectStore('chapters', { keyPath: 'id' });
        s.createIndex('projectId', 'projectId');
      }
      if (!d.objectStoreNames.contains('images')) d.createObjectStore('images', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('rules')) {
        const s = d.createObjectStore('rules', { keyPath: 'id' });
        s.createIndex('projectId', 'projectId');
      }
    };
    req.onsuccess = e => { db = e.target.result; res(db); };
    req.onerror = () => rej(req.error);
  });
}
function dbReq(store, mode, fn) {
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const st = t.objectStore(store);
    let r;
    try { r = fn(st); } catch (err) { rej(err); return; }
    t.oncomplete = () => res(r && 'result' in r ? r.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}
const dbAll = s => dbReq(s, 'readonly', st => st.getAll());
const dbPut = (s, v) => dbReq(s, 'readwrite', st => st.put(v));
const dbDel = (s, k) => dbReq(s, 'readwrite', st => st.delete(k));

function flashSaved(msg) {
  const el = $('#saveState');
  if (!el) return;
  el.textContent = 'جارٍ الحفظ…';
  el.className = 'chip chip-warn';
  clearTimeout(flashSaved._t);
  flashSaved._t = setTimeout(() => {
    el.textContent = msg || 'محفوظ · IndexedDB';
    el.className = 'chip chip-ok';
  }, 300);
}

/* ---------------- الحالة الحالية ---------------- */
const curProject = () => S.projects.find(p => p.id === S.projectId) || null;
const curChapter = () => S.chapters.find(c => c.id === S.chapterId) || null;
const curPanel = () => { const c = curChapter(); return c ? (c.panels.find(p => p.id === S.panelId) || null) : null; };
const aspectOf = () => (curProject() && curProject().aspect) || '16:9';
const durOf = p => Math.max(0.3, Number(p.duration) || 5);

function chapterTotal(ch) {
  if (!ch || !ch.panels.length) return 0;
  return ch.panels.reduce((a, p) => a + durOf(p), 0);
}
function panelStart(ch, idx) {
  let a = 0;
  for (let i = 0; i < idx; i++) a += durOf(ch.panels[i]);
  return a;
}
function timelineSpan() {
  const ch = curChapter();
  const total = chapterTotal(ch);
  return Math.max(60, Math.ceil((total + 5) / 15) * 15);
}

/* ---------------- الحفظ ---------------- */
async function saveProject() { const p = curProject(); if (p) { p.updatedAt = Date.now(); await dbPut('projects', p); flashSaved(); } }
async function saveChapter() { const c = curChapter(); if (c) { c.updatedAt = Date.now(); await dbPut('chapters', c); flashSaved(); } }
async function saveRule(r) { await dbPut('rules', r); flashSaved(); }

/* ---------------- الصور ---------------- */
function imgUrl(imageId) { return S.urls.get(imageId) || ''; }
async function loadImageEls(ch) {
  if (!ch) return;
  for (const p of ch.panels) {
    if (!p.imageId || S.imgEls.has(p.imageId)) continue;
    const rec = await dbReq('images', 'readonly', st => st.get(p.imageId));
    if (!rec || !rec.blob) continue;
    const url = URL.createObjectURL(rec.blob);
    S.urls.set(p.imageId, url);
    const img = new Image();
    img.src = url;
    await new Promise(r => { img.onload = r; img.onerror = r; });
    S.imgEls.set(p.imageId, img);
  }
}

/* ---------------- التحميل ---------------- */
async function loadAll() {
  S.projects = (await dbAll('projects')).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  S.chapters = await dbAll('chapters');
  S.rules = (await dbAll('rules')).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (!S.projects.find(p => p.id === S.projectId)) S.projectId = S.projects[0] ? S.projects[0].id : null;
  const projChapters = S.chapters.filter(c => c.projectId === S.projectId)
    .sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0));
  if (!projChapters.find(c => c.id === S.chapterId)) S.chapterId = projChapters[0] ? projChapters[0].id : null;
  const ch = curChapter();
  const ids = ch ? ch.panels.map(p => p.id) : [];
  S.selected = new Set([...S.selected].filter(id => ids.includes(id)));
  if (!ids.includes(S.panelId)) S.panelId = ids[0] || null;
  if (!S.panelId && ids.length) S.panelId = ids[0];
}

/* ---------------- التحديد ---------------- */
function selectedIds() { return [...S.selected]; }
function selCount() { return S.selected.size; }
function setSelection(ids, primary) {
  S.selected = new Set(ids);
  S.panelId = primary || ids[ids.length - 1] || null;
  if (S.panelId && !S.selected.has(S.panelId)) S.selected.add(S.panelId);
}
function toggleSelect(id) {
  if (S.selected.has(id)) { S.selected.delete(id); if (S.panelId === id) S.panelId = selectedIds()[0] || null; }
  else { S.selected.add(id); S.panelId = id; }
}
function rangeSelect(id) {
  const c = curChapter(); if (!c) return;
  const ids = c.panels.map(p => p.id);
  const a = ids.indexOf(S.panelId), b = ids.indexOf(id);
  if (a < 0 || b < 0) { setSelection([id], id); return; }
  const [lo, hi] = a < b ? [a, b] : [b, a];
  setSelection(ids.slice(lo, hi + 1), id);
}
function seekToPanel(id) {
  const c = curChapter(); if (!c) return;
  const i = c.panels.findIndex(p => p.id === id);
  if (i < 0) return;
  S.playT = panelStart(c, i) + 0.001;
}

/* ---------------- أدوات ---------------- */
function topOf(arr) {
  const m = new Map();
  arr.forEach(v => m.set(v, (m.get(v) || 0) + 1));
  let best = null, n = -1;
  m.forEach((c, k) => { if (c > n) { n = c; best = k; } });
  return { value: best, count: n, total: arr.length };
}
function closeDrops(except) {
  ['#drop-import', '#drop-edit', '#drop-export', '#drop-proj', '#drop-chap'].forEach(s => {
    const el = $(s); if (el && s !== except) el.hidden = true;
  });
}
function openModal(title, bodyHTML, footHTML) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = bodyHTML;
  $('#modalFoot').innerHTML = footHTML || '';
  $('#modal').hidden = false;
}
function closeModal() { $('#modal').hidden = true; }

/* =========================================================
   الرسم
   ========================================================= */
function renderAll() {
  renderAppbar();
  renderCtx();
  renderLibrary();
  renderMonitorBar();
  renderInspector();
  renderRules();
  renderModules();
  renderTimeline();
  setupCanvas();
  drawScene(S.playT);
}

function renderAppbar() {
  const p = curProject();
  $('#appTitle').textContent = (p ? p.name : 'استوديو المانهوا') + ' — تحرير';
  const el = $('#saveState');
  if (el && !flashSaved._t) { el.textContent = 'جاهز'; el.className = 'chip'; }
}

function renderCtx() {
  const p = curProject(), c = curChapter(), pan = curPanel();
  $('#projName').textContent = p ? p.name : 'لا مشروع';
  $('#chapName').textContent = c ? ('فصل ' + (c.number || '—')) : 'لا فصل';
  $('#libCount').textContent = 'المكتبة: ' + AR(c ? c.panels.length : 0);
  $('#projFileName').textContent = (p ? p.name.replace(/\s+/g, '-') : 'MANHWA') + '.pyprj';
  $('#progName').textContent = c ? (c.title || ('فصل ' + (c.number || '—'))) : '—';
  $('#srcName').textContent = pan ? (pan.name || '—') : '—';
  const grid = $('#libGrid');
  if (grid) grid.dataset.project = p ? p.id : '';
  $('#libFolder').textContent = S.libFilter ? 'بحث' : 'اللوحات';
}

/* ---------------- المكتبة ---------------- */
function renderLibrary() {
  const grid = $('#libGrid');
  const c = curChapter();
  const q = S.libFilter.trim().toLowerCase();
  const list = c ? c.panels.filter(p => !q || (p.name || '').toLowerCase().includes(q)) : [];
  const total = c ? c.panels.length : 0;
  $('#libSelInfo').textContent = AR(selCount()) + ' من ' + AR(total) + ' عنصرًا محددًا';
  const items = list.map((p, i) => {
    const idx = c.panels.indexOf(p);
    const url = imgUrl(p.imageId);
    const sel = S.selected.has(p.id);
    const cls = 'lib-item' + (sel ? ' sel' : '') + (p.id === S.panelId ? ' primary' : '');
    return `<div class="${cls}" data-id="${p.id}" title="${esc(p.name || '')}">
      <span class="ord">${AR(idx + 1)}</span>
      ${url ? `<img class="thumb" src="${url}" alt="">` : '<span class="thumb empty">▢</span>'}
      <div class="cap"><b>${esc(p.name || 'لوحة ' + (idx + 1))}</b><span>${fmtDur(durOf(p))} · ${esc(MODES[p.mode] || '')}</span></div>
    </div>`;
  }).join('');
  grid.innerHTML = items + `<div class="lib-item add" data-add="1" title="إضافة صور">＋</div>`;
  if (!list.length && !q) {
    grid.innerHTML = `<div class="lib-empty">لا لوحات بعد — اضغط ＋ لإضافة صور الفصل</div>` + `<div class="lib-item add" data-add="1" title="إضافة صور">＋</div>`;
  }
  if (!list.length && q) {
    grid.innerHTML = `<div class="lib-empty">لا نتائج للبحث «${esc(S.libFilter)}»</div>`;
  }
}

/* ---------------- شريط المعاينة ---------------- */
function renderMonitorBar() {
  const ch = curChapter();
  const total = chapterTotal(ch);
  $('#tcTotal').textContent = fmtTC(total);
  $('#tcCurrent').textContent = fmtTC(S.playT);
  $('#fitBtn').innerHTML = (S.fit === 'contain' ? 'ملاءمة' : 'تعبئة') + ' <span class="caret">⌄</span>';
  $('#qualityBtn').innerHTML = (S.quality === 'full' ? 'كاملة' : 'سريعة') + ' <span class="caret">⌄</span>';
  const sc = $('#scrub');
  sc.max = String(Math.max(0.01, total));
  if (!S.scrubDrag) sc.value = String(clamp(S.playT, 0, total));
  $('#playInfo').textContent = S.playing ? 'تشغيل' : 'متوقف';
  $('#playBtn').textContent = S.playing ? '⏸' : '▶';
  $('#tlTC').textContent = fmtTC(S.playT);
}

/* ---------------- الخصائص ---------------- */
function rangeField(label, key, val, min, max, step, fmt) {
  const f = fmt || (v => Number(v).toFixed(2) + '×');
  return `<div class="field"><label>${label}<output>${f(val)}</output></label>
    <input type="range" data-p="${key}" min="${min}" max="${max}" step="${step}" value="${val}"></div>`;
}

function renderInspector() {
  const box = $('#panelFields');
  const head = $('#inspHead');
  const c = curChapter();
  const n = selCount();
  if (!c || n === 0) {
    const pr = curProject();
    head.innerHTML = pr
      ? `<span>بيانات العمل والفصل</span><b>${esc(pr.name)}</b>`
      : '<span>بيانات العمل والفصل</span><span></span>';
    box.dataset.pid = ''; box.dataset.bulk = '';
    if (!pr) {
      box.innerHTML = `<div class="empty-note">ابدأ بمشروع جديد من ＋ في الشريط العلوي، أو استخدم «استيراد ← صور تجريبية».</div>`;
      return;
    }
    box.innerHTML = `
      <div class="field wide"><label>اسم العمل</label>
        <input type="text" data-proj="name" value="${esc(pr.name)}"></div>
      <div class="field wide"><label>الموقع المصدر</label>
        <input type="text" data-proj="source" value="${esc(pr.source || '')}" placeholder="موقع مرخّص أو ملف تملك حقه"></div>
      <div class="field"><label>مقاس الفيديو</label>
        <select data-proj="aspect">
          <option value="16:9" ${pr.aspect !== '9:16' ? 'selected' : ''}>16:9 — يوتيوب</option>
          <option value="9:16" ${pr.aspect === '9:16' ? 'selected' : ''}>9:16 — شورتس</option>
        </select></div>
      <div class="field"><label>طريقة العرض الافتراضية</label>
        <select data-chap="defaultMode">${Object.keys(MODES).map(k => `<option value="${k}" ${c && c.defaultMode === k ? 'selected' : ''}>${MODES[k]}</option>`).join('')}</select></div>
      <div class="field"><label>رقم الفصل</label>
        <input type="text" data-chap="number" value="${esc(c ? c.number : '')}" ${c ? '' : 'disabled'}></div>
      <div class="field"><label>عنوان الفصل</label>
        <input type="text" data-chap="title" value="${esc(c ? c.title || '' : '')}" ${c ? '' : 'disabled'}></div>
      <div class="field wide"><label>طريقة السرد</label>
        <input type="text" data-chap="narration" value="${esc(c ? c.narration || '' : '')}" placeholder="راوي مانهوا / فصحى" ${c ? '' : 'disabled'}></div>
      <div class="field wide"><div class="empty-note">اختر لوحة من المكتبة أو من التايم لاين لعرض خصائصها وإعدادات عرضها.</div></div>`;
    bindMetaFields(box);
    return;
  }
  if (n > 1) {
    const list = c.panels.filter(p => S.selected.has(p.id));
    head.innerHTML = `<span>${AR(n)} لوحة محددة</span><b>تحكم جماعي</b>`;
    box.dataset.pid = '';
    box.dataset.bulk = '1';
    box.dataset.selids = list.map(x => x.id).join(',');
    box.innerHTML = `
      <div class="field"><label>طريقة العرض</label>
        <select data-bulk="mode"><option value="">— بدون تغيير —</option>${Object.keys(MODES).map(k => `<option value="${k}">${MODES[k]}</option>`).join('')}</select></div>
      <div class="field"><label>المدة (ثانية)</label>
        <input type="number" data-bulk="duration" min="0.3" max="30" step="0.5" placeholder="—"></div>
      <div class="field"><label>الانتقال</label>
        <select data-bulk="transition"><option value="">— بدون تغيير —</option>${Object.keys(TRANS).map(k => `<option value="${k}">${TRANS[k]}</option>`).join('')}</select></div>
      <div class="field"><label>المدة الكلية للمحدد</label>
        <input type="text" value="${fmtDur(list.reduce((a, p) => a + durOf(p), 0))}" disabled></div>
      <div class="field wide"><button class="btn btn-danger btn-sm" id="bulkDeleteBtn">حذف ${AR(n)} لوحة محددة</button></div>`;
    return;
  }
  const p = curPanel();
  if (!p) {
    head.innerHTML = '<span>[لم تُحدَّد لوحة]</span><span></span>';
    box.innerHTML = `<div class="empty-note">اختر لوحة من المكتبة أو من التايم لاين لعرض خصائصها</div>`;
    return;
  }
  const idx = c.panels.findIndex(x => x.id === p.id);
  head.innerHTML = `<span>اللوحة المحددة</span><b>${esc(p.name || 'لوحة ' + (idx + 1))}</b>`;
  box.dataset.pid = p.id;
  box.dataset.bulk = '';
  box.innerHTML = `
    <div class="field"><label>طريقة العرض</label>
      <select data-p="mode">${Object.keys(MODES).map(k => `<option value="${k}" ${p.mode === k ? 'selected' : ''}>${MODES[k]}</option>`).join('')}</select></div>
    <div class="field"><label>المدة (ثانية)</label>
      <input type="number" data-p="duration" min="0.3" max="30" step="0.5" value="${p.duration}"></div>
    <div class="field"><label>الانتقال</label>
      <select data-p="transition">${Object.keys(TRANS).map(k => `<option value="${k}" ${p.transition === k ? 'selected' : ''}>${TRANS[k]}</option>`).join('')}</select></div>
    <div class="field"><label>الموضع</label>
      <div class="row"><input type="number" data-p="posX" min="-50" max="50" value="${p.posX}" title="أفقي %"><input type="number" data-p="posY" min="-50" max="50" value="${p.posY}" title="رأسي %"></div></div>
    ${rangeField('بداية التكبير', 'zoomStart', p.zoomStart, 1, 3, 0.05)}
    ${rangeField('نهاية التكبير', 'zoomEnd', p.zoomEnd, 1, 3, 0.05)}
    ${rangeField('سرعة الحركة', 'speed', p.speed, 0.5, 2.5, 0.1, v => Number(v).toFixed(1) + '×')}
    <div class="field"><label>توقيت الترجمة (ث)</label>
      <input type="number" data-p="subtitleAt" min="0" max="30" step="0.1" value="${p.subtitleAt}"></div>
    <div class="field wide"><label>نص الترجمة</label>
      <textarea data-p="subtitle" placeholder="الترجمة التي تظهر مع هذه اللوحة">${esc(p.subtitle || '')}</textarea></div>
    <div class="field wide"><label>الجملة الصوتية المرتبطة</label>
      <input type="text" data-p="voice" value="${esc(p.voice || '')}" placeholder="الجملة من السرد المرتبطة بهذه اللوحة"></div>
    <div class="field wide"><button class="btn btn-danger btn-sm" id="delPanelBtn">حذف هذه اللوحة</button></div>`;
  bindPanelFields(box, p);
}

function bindMetaFields(box) {
  const run = async el => {
    const pr = curProject(), ch = curChapter();
    if (el.dataset.proj) {
      if (!pr) return;
      const k = el.dataset.proj;
      pr[k] = el.value;
      await saveProject();
      if (k === 'aspect') { setupCanvas(); drawScene(S.playT); }
      renderAppbar(); renderCtx(); renderLibrary();
      return;
    }
    if (el.dataset.chap) {
      if (!ch) return;
      const k = el.dataset.chap;
      ch[k] = el.value;
      await saveChapter();
      renderCtx(); renderTimeline();
    }
  };
  $$('[data-proj],[data-chap]', box).forEach(el => {
    el.addEventListener('change', () => run(el));
    if (el.tagName === 'INPUT' && el.type === 'text') el.addEventListener('blur', () => run(el));
  });
}

function bindPanelFields(box, p) {
  $$('[data-p]', box).forEach(el => {
    const handler = async () => {
      const ch0 = curChapter();
      const target = ch0 && ch0.panels.find(x => x.id === p.id);
      if (!target) return;
      const key = el.dataset.p;
      const heavy = applyField(target, key, el.value);
      if (el.type === 'range') {
        const out = el.parentElement.querySelector('output');
        if (out) out.textContent = (key === 'speed' ? Number(el.value).toFixed(1) + '×' : Number(el.value).toFixed(2) + '×');
      }
      if (heavy) { renderLibrary(); renderTimeline(); }
      await saveChapter();
      drawScene(S.playT); syncTimeUI(); renderMonitorBar();
    };
    el.addEventListener('input', handler);
    el.addEventListener('change', handler);
  });
}

/* ---------------- القواعد ---------------- */
function renderRules() {
  const ul = $('#ruleList');
  if (!ul) return;
  const pr = curProject();
  const list = pr ? S.rules.filter(r => r.projectId === pr.id) : [];
  if (!list.length) { ul.innerHTML = '<li class="empty-note">لا قواعد بعد</li>'; return; }
  ul.innerHTML = list.map(r => {
    const cls = r.status === 'approved' ? 'chip-ok' : (r.status === 'rejected' ? '' : 'chip-warn');
    const label = r.status === 'approved' ? 'معتمدة' : (r.status === 'rejected' ? 'متجاهلة' : 'مقترحة');
    return `<li data-id="${r.id}">
      <span class="rule-text">${esc(r.text)}</span>
      <div class="rule-meta"><span class="chip ${cls}">${label}</span><span>${esc(r.evidence || '')}</span></div>
      ${r.status === 'pending' ? `<div class="rule-actions">
        <button class="btn btn-sm" data-rule-act="approve">اعتماد</button>
        <button class="btn btn-sm" data-rule-act="reject">تجاهل</button></div>` : ''}
    </li>`;
  }).join('');
}

/* ---------------- الوحدات ---------------- */
const MODULES = [
  ['Source Hub', 'البحث عن المصادر', 'لاحقًا'],
  ['Import Engine', 'استيراد الفصول واللوحات', 'تم'],
  ['Work Intelligence', 'فهم الأعمال والشخصيات', 'لاحقًا'],
  ['Story Engine', 'السيناريو والسرد', 'لاحقًا'],
  ['Panel Director', 'التحكم في عرض الصور', 'تم'],
  ['Voice Engine', 'الصوت والترجمة والمزامنة', 'لاحقًا'],
  ['Learning Engine', 'التعلم من التعديلات', 'جزئيًا'],
  ['Production Engine', 'تجهيز الفيديو والتصدير', 'لاحقًا']
];
function renderModules() {
  const ul = $('#moduleList');
  if (!ul) return;
  ul.innerHTML = MODULES.map(([en, ar, st]) => {
    const cls = st === 'تم' ? 'ok' : (st === 'جزئيًا' ? 'part' : '');
    return `<li><span><b>${en}</b> — ${ar}</span><span class="st ${cls}">${st}</span></li>`;
  }).join('');
}

/* ---------------- التايم لاين ---------------- */
const LANES = [
  { id: 'img', name: 'عرض الصور', color: '#8b5cf6' },
  { id: 'clip', name: 'الكليب', color: '#6366f1' },
  { id: 'a1', name: 'صوت ١ — التعليق', color: '#7c3aed' },
  { id: 'a2', name: 'صوت ٢ — الموسيقى', color: '#4c1d95' }
];

function tickStep() {
  const pps = S.pxPerSec;
  const cands = [1, 2, 5, 10, 15, 30, 60, 120, 300];
  for (const c of cands) if (c * pps >= 62) return c;
  return 600;
}

function waveCanvas(w, h, seed) {
  const cv = document.createElement('canvas');
  const scale = 2;
  cv.width = Math.max(40, Math.round(w * scale));
  cv.height = Math.round(h * scale);
  const x = cv.getContext('2d');
  x.scale(scale, scale);
  let s = seed;
  const rnd = () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
  const mid = h / 2;
  const g = x.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, 'rgba(167,139,250,.85)');
  g.addColorStop(1, 'rgba(109,40,217,.55)');
  x.fillStyle = g;
  const bars = Math.max(20, Math.round(w / 2));
  const bw = w / bars;
  for (let i = 0; i < bars; i++) {
    const env = 0.35 + 0.65 * Math.abs(Math.sin(i / 11 + seed));
    const amp = (0.25 + rnd() * 0.75) * env * (h * 0.46);
    const bx = i * bw;
    x.fillRect(bx, mid - amp, Math.max(1, bw - 0.8), amp * 2);
  }
  return cv;
}

function renderTimeline() {
  const c = curChapter();
  const span = timelineSpan();
  const pps = S.pxPerSec;
  const innerW = Math.max(240, span * pps);
  $('#tlInner').style.width = innerW + 'px';
  $('#tlTitle').textContent = c ? (c.title || ('فصل ' + (c.number || '—'))) : 'لا فصل';
  $('#tlZoomLabel').textContent = AR(pps) + ' بكسل/ث';

  /* المسطرة */
  const step = tickStep();
  const ruler = $('#ruler');
  let rh = '';
  for (let t = 0; t <= span; t += step) {
    rh += `<div class="tick" style="left:${t * pps}px">${fmtTC(t)}</div>`;
    const sub = step / 5;
    if (sub >= 0.5) for (let k = 1; k < 5; k++) rh += `<div class="tick minor" style="left:${(t + k * sub) * pps}px"></div>`;
  }
  ruler.innerHTML = rh;

  /* أسماء المسارات */
  $('#trackLabels').innerHTML = LANES.map(l => `
    <div class="tl-lab" data-lane="${l.id}">
      <span class="dot" style="background:${l.color}"></span>
      <span class="lane-name">${l.name}</span>
      <span class="lane-btns"><span class="on" title="ظاهر">◉</span><span title="مقفل">⚿</span></span>
    </div>`).join('');

  /* المسارات */
  const lanes = $('#lanes');
  const total = chapterTotal(c);
  let html = '';
  for (const l of LANES) {
    if (l.id === 'img') {
      html += `<div class="lane" data-lane="img">`;
      if (c) {
        let acc = 0;
        c.panels.forEach((p, i) => {
          const w = Math.max(5, durOf(p) * pps - 1);
          const sel = S.selected.has(p.id);
          const cls = 'blk' + (sel ? ' sel' : '') + (p.id === S.panelId ? ' primary' : '') + (S.drag && S.drag.id === p.id ? ' dragging' : '');
          html += `<div class="${cls}" data-id="${p.id}" style="left:${acc * pps}px;width:${w}px;background:linear-gradient(180deg,${MODE_COLOR[p.mode] || '#8b5cf6'},${MODE_COLOR[p.mode] || '#8b5cf6'}aa)">
            <span class="blk-num">${AR(i + 1)}</span></div>`;
          acc += durOf(p);
        });
      }
      html += `</div>`;
    } else if (l.id === 'clip') {
      html += `<div class="lane" data-lane="clip">`;
      if (c && total > 0) {
        html += `<div class="blk clip" style="left:0;width:${total * pps}px"><span>${esc(c.title || ('فصل ' + (c.number || '—')))} · ${fmtDur(total)}</span></div>`;
      }
      html += `</div>`;
    } else {
      html += `<div class="lane" data-lane="${l.id}">`;
      html += `<div class="blk audio" style="left:0;width:${Math.max(innerW - 2, 10)}px"></div>`;
      html += `</div>`;
    }
  }
  lanes.innerHTML = html;

  /* الموجات الصوتية */
  $$('.blk.audio', lanes).forEach((el, i) => {
    const w = el.clientWidth || (innerW - 2);
    const cv = waveCanvas(w, 34, i === 0 ? 7 : 23);
    cv.style.width = '100%';
    cv.style.height = '100%';
    el.appendChild(cv);
  });

  updatePlayhead();
}

function updatePlayhead() {
  const ph = $('#playhead');
  if (!ph) return;
  ph.style.left = Math.max(0, S.playT * S.pxPerSec) + 'px';
}

/* =========================================================
   المعاينة
   ========================================================= */
function setupCanvas() {
  const cv = $('#previewCanvas');
  if (!cv) return;
  const a = ASPECTS[aspectOf()] || ASPECTS['16:9'];
  const scale = S.quality === 'full' ? 1 : 0.6;
  const w = Math.round(a.w * scale), h = Math.round(a.h * scale);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
}

function drawPlaceholder(ctx, W, H) {
  ctx.fillStyle = '#050409'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(167,139,250,.55)';
  ctx.font = '600 ' + Math.round(W / 34) + 'px "Segoe UI",Tahoma,sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('أضف صور الفصل لتبدأ المعاينة', W / 2, H / 2);
  ctx.strokeStyle = 'rgba(139,92,246,.25)';
  ctx.lineWidth = 3;
  ctx.strokeRect(20, 20, W - 40, H - 40);
}

function drawPanel(ctx, p, W, H, opt) {
  const o = Object.assign({ alpha: 1, prog: 1, dx: 0, dz: 1, region: null }, opt || {});
  const img = S.imgEls.get(p.imageId);
  if (!img || !img.width) return;
  const R = o.region || { x: 0, y: 0, w: W, h: H };
  const zs = Number(p.zoomStart) || 1, ze = Number(p.zoomEnd) || 1;
  const prog = clamp(o.prog, 0, 1);
  const eased = prog < 0.5 ? 2 * prog * prog : 1 - Math.pow(-2 * prog + 2, 2) / 2;
  const z = (zs + (ze - zs) * eased) * o.dz;
  const cover = p.mode !== 'full' || S.fit === 'cover';
  const base = cover
    ? Math.max(R.w / img.width, R.h / img.height)
    : Math.min(R.w / img.width, R.h / img.height);
  const s = base * z, dw = img.width * s, dh = img.height * s;
  const cx = R.x + R.w / 2 + (Number(p.posX) || 0) / 100 * R.w + o.dx;
  const cy = R.y + R.h / 2 + (Number(p.posY) || 0) / 100 * R.h;
  ctx.save();
  ctx.beginPath(); ctx.rect(R.x, R.y, R.w, R.h); ctx.clip();
  ctx.globalAlpha = clamp(o.alpha, 0, 1);
  ctx.drawImage(img, cx - dw / 2, cy - dh / 2, dw, dh);
  ctx.restore();
}

function drawCurrent(ctx, p, ch, idx, W, H, prog) {
  if (p.mode === 'two' && ch.panels[idx + 1]) {
    drawPanel(ctx, p, W, H, { prog: 0, region: { x: W / 2, y: 0, w: W / 2, h: H } });
    drawPanel(ctx, ch.panels[idx + 1], W, H, { prog: 0, region: { x: 0, y: 0, w: W / 2, h: H } });
    ctx.fillStyle = 'rgba(139,92,246,.6)';
    ctx.fillRect(W / 2 - 1.5, 0, 3, H);
  } else {
    drawPanel(ctx, p, W, H, { prog });
  }
}

function wrapText(ctx, text, maxWidth) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; }
    else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

function drawSubtitle(ctx, p, W, H, local) {
  if (!p.subtitle) return;
  if (local < (Number(p.subtitleAt) || 0)) return;
  const fs = Math.round(W / 32);
  ctx.font = '600 ' + fs + 'px "Segoe UI",Tahoma,sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const lines = wrapText(ctx, p.subtitle, W * 0.82);
  const lh = fs * 1.35;
  const boxH = lines.length * lh + fs * 0.5;
  const y0 = H - boxH - H * 0.05;
  ctx.fillStyle = 'rgba(5,4,9,.72)';
  ctx.fillRect(W * 0.06, y0, W * 0.88, boxH);
  ctx.strokeStyle = 'rgba(139,92,246,.4)';
  ctx.lineWidth = 2;
  ctx.strokeRect(W * 0.06, y0, W * 0.88, boxH);
  ctx.fillStyle = '#f4f1fb';
  lines.forEach((ln, i) => ctx.fillText(ln, W / 2, y0 + fs * 0.75 + i * lh + lh / 2));
  ctx.textBaseline = 'alphabetic';
}

function drawScene(t) {
  const cv = $('#previewCanvas');
  if (!cv) return;
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  const ch = curChapter();
  ctx.fillStyle = '#050409'; ctx.fillRect(0, 0, W, H);
  if (!ch || !ch.panels.length) { drawPlaceholder(ctx, W, H); return; }
  const durs = ch.panels.map(durOf);
  const total = durs.reduce((a, b) => a + b, 0);
  t = clamp(t, 0, total - 0.001);
  let idx = 0, acc = 0;
  for (let i = 0; i < durs.length; i++) { if (t < acc + durs[i]) { idx = i; break; } acc += durs[i]; idx = i; }
  const start = panelStart(ch, idx);
  const dur = durs[idx], local = t - start, prog = clamp(local / dur, 0, 1);
  const p = ch.panels[idx];
  const TR = 0.45;
  if (idx > 0 && local < TR && p.transition !== 'cut') {
    const prev = ch.panels[idx - 1], e = local / TR;
    if (p.transition === 'slide') {
      drawPanel(ctx, prev, W, H, { prog: 1, dx: -e * W * 0.4 });
      drawPanel(ctx, p, W, H, { prog, dx: (1 - e) * W });
    } else if (p.transition === 'zoom') {
      drawPanel(ctx, prev, W, H, { prog: 1, dz: 1 + 0.3 * e, alpha: 1 - e });
      drawPanel(ctx, p, W, H, { prog, dz: 1.3 - 0.3 * e, alpha: e });
    } else {
      drawPanel(ctx, prev, W, H, { prog: 1 });
      drawPanel(ctx, p, W, H, { prog, alpha: e });
    }
  } else {
    drawCurrent(ctx, p, ch, idx, W, H, prog);
  }
  drawSubtitle(ctx, p, W, H, local);
}

function stopPlay() {
  S.playing = false;
  if (S.raf) cancelAnimationFrame(S.raf);
  S.raf = null;
  const b = $('#playBtn');
  if (b) b.textContent = '▶';
  const inf = $('#playInfo');
  if (inf) inf.textContent = 'متوقف';
}

function play() {
  const ch = curChapter();
  if (!ch || !ch.panels.length) { openModal('تنبيه', '<p>أضف لوحات للفصل أولًا.</p>'); return; }
  const total = chapterTotal(ch);
  if (S.playT >= total - 0.05) S.playT = 0;
  S.playing = true;
  $('#playBtn').textContent = '⏸';
  $('#playInfo').textContent = 'تشغيل';
  let last = performance.now();
  const step = now => {
    if (!S.playing) return;
    const dt = (now - last) / 1000;
    last = now;
    S.playT += dt;
    if (S.playT >= total) { S.playT = total; stopPlay(); drawScene(total - 0.001); syncTimeUI(); return; }
    drawScene(S.playT);
    syncTimeUI();
    S.raf = requestAnimationFrame(step);
  };
  S.raf = requestAnimationFrame(step);
}

function syncTimeUI() {
  const ch = curChapter();
  const total = chapterTotal(ch);
  const tc = $('#tcCurrent');
  if (tc) tc.textContent = fmtTC(S.playT);
  const t2 = $('#tlTC');
  if (t2) t2.textContent = fmtTC(S.playT);
  const sc = $('#scrub');
  if (sc && !S.scrubDrag) sc.value = String(clamp(S.playT, 0, total));
  updatePlayhead();
}

function seek(t, keepSel) {
  const ch = curChapter();
  const total = chapterTotal(ch);
  S.playT = clamp(Number(t) || 0, 0, Math.max(0, total));
  if (!keepSel) {
    const durs = ch ? ch.panels.map(durOf) : [];
    let acc = 0, hit = null;
    for (let i = 0; i < durs.length; i++) { if (S.playT < acc + durs[i]) { hit = ch.panels[i].id; break; } acc += durs[i]; }
    if (hit && !S.selected.has(hit)) setSelection([hit], hit);
  }
  drawScene(S.playT);
  syncTimeUI();
  renderMonitorBar();
}

/* =========================================================
   استيراد الصور
   ========================================================= */
function defaultPanel(name, imageId) {
  const c = curChapter();
  return {
    id: uid('panel'), imageId, name,
    mode: (c && c.defaultMode) || 'full',
    duration: 5, zoomStart: 1, zoomEnd: 1.08, speed: 1,
    posX: 0, posY: 0, transition: 'fade',
    subtitle: '', subtitleAt: 0, voice: ''
  };
}

async function addFiles(files) {
  const c = curChapter();
  if (!c) { openModal('تنبيه', '<p>أنشئ مشروعًا وفصلًا أولًا من الشريط العلوي، ثم أضف الصور.</p>'); return; }
  const list = Array.from(files || []).filter(f => f && f.type && f.type.startsWith('image/'));
  if (!list.length) return;
  const added = [];
  for (const f of list) {
    const imageId = uid('img');
    await dbPut('images', { id: imageId, name: f.name, type: f.type, blob: f, at: Date.now() });
    const p = defaultPanel(f.name.replace(/\.[^.]+$/, ''), imageId);
    c.panels.push(p);
    added.push(p.id);
  }
  await saveChapter();
  await loadImageEls(c);
  setSelection(added, added[added.length - 1]);
  seekToPanel(added[added.length - 1]);
  renderAll();
}

function makeDemoImage(index, total) {
  const cv = document.createElement('canvas');
  cv.width = 820; cv.height = 1160;
  const x = cv.getContext('2d');
  const g = x.createLinearGradient(0, 0, 820, 1160);
  g.addColorStop(0, '#1b1030'); g.addColorStop(0.55, '#2a1a4d'); g.addColorStop(1, '#0b0714');
  x.fillStyle = g; x.fillRect(0, 0, 820, 1160);
  x.strokeStyle = 'rgba(167,139,250,.35)'; x.lineWidth = 6;
  for (let i = 0; i < 5; i++) {
    const y = 140 + i * 200;
    x.beginPath(); x.moveTo(60, y); x.lineTo(760, y - 40); x.stroke();
  }
  x.fillStyle = 'rgba(139,92,246,.55)';
  x.beginPath(); x.arc(410, 520, 190, 0, Math.PI * 2); x.fill();
  x.fillStyle = '#0b0714';
  x.beginPath(); x.arc(410, 470, 120, 0, Math.PI * 2); x.fill();
  x.fillStyle = '#ece9f5';
  x.font = 'bold 150px "Segoe UI",Tahoma,sans-serif';
  x.textAlign = 'center';
  x.fillText(String(index + 1), 410, 880);
  x.font = '600 40px "Segoe UI",Tahoma,sans-serif';
  x.fillStyle = '#a78bfa';
  x.fillText('لوحة تجريبية ' + (index + 1) + ' / ' + total, 410, 950);
  return new Promise(r => cv.toBlob(b => r(b), 'image/jpeg', 0.9));
}

async function addDemoPanels() {
  let p = curProject(), c = curChapter();
  if (!p) {
    p = { id: uid('proj'), name: 'عالم المانهوا', source: 'ملفات تجريبية', aspect: '16:9', createdAt: Date.now(), updatedAt: Date.now() };
    await dbPut('projects', p);
    S.projects.unshift(p); S.projectId = p.id; S.chapterId = null;
  }
  if (!c) {
    c = {
      id: uid('chap'), projectId: S.projectId, number: '1', title: 'الفصل التجريبي',
      narration: 'راوي مانهوا — فصحى', defaultMode: 'cinematic',
      panels: [], createdAt: Date.now(), updatedAt: Date.now()
    };
    await dbPut('chapters', c);
    S.chapters.push(c); S.chapterId = c.id;
  }
  const modes = ['full', 'focus', 'cinematic', 'two'];
  const added = [];
  for (let i = 0; i < 4; i++) {
    const blob = await makeDemoImage(i, 4);
    const imageId = uid('img');
    await dbPut('images', { id: imageId, name: 'demo-' + (i + 1) + '.jpg', type: 'image/jpeg', blob, at: Date.now() });
    const panel = defaultPanel('لوحة تجريبية ' + (i + 1), imageId);
    panel.mode = modes[i];
    panel.duration = [4, 5, 6, 4.5][i];
    panel.zoomStart = 1; panel.zoomEnd = [1.06, 1.35, 1.2, 1.1][i];
    panel.transition = ['fade', 'zoom', 'slide', 'cut'][i];
    panel.subtitle = 'سطر ترجمة تجريبي ' + (i + 1);
    panel.subtitleAt = 0.4;
    c.panels.push(panel);
    added.push(panel.id);
  }
  await saveChapter();
  await loadImageEls(c);
  setSelection(added, added[0]);
  seekToPanel(added[0]);
  renderAll();
}

/* =========================================================
   النوافذ والعمليات
   ========================================================= */
function newProjectDialog() {
  openModal('مشروع جديد',
    `<div class="field"><label>اسم العمل</label><input id="np-name" placeholder="مثال: العمل الجديد"></div>
     <div class="field"><label>الموقع المصدر</label><input id="np-src" placeholder="موقع مرخّص أو ملف تملك حقه"></div>
     <div class="field"><label>مقاس الفيديو</label>
       <select id="np-asp"><option value="16:9">16:9 — يوتيوب</option><option value="9:16">9:16 — شورتس</option></select></div>`,
    `<button class="btn btn-primary btn-sm" id="np-ok">إنشاء</button>
     <button class="btn btn-sm" id="np-cancel">إلغاء</button>`);
  $('#np-cancel').onclick = closeModal;
  $('#np-ok').onclick = async () => {
    const name = $('#np-name').value.trim() || 'مشروع بدون اسم';
    const p = { id: uid('proj'), name, source: $('#np-src').value.trim(), aspect: $('#np-asp').value, createdAt: Date.now(), updatedAt: Date.now() };
    await dbPut('projects', p);
    S.projects.unshift(p);
    S.projectId = p.id; S.chapterId = null; S.panelId = null; S.selected = new Set();
    await loadAll();
    closeModal();
    renderAll();
  };
}

function newChapterDialog() {
  const p = curProject();
  if (!p) { openModal('فصل جديد', '<p>أنشئ مشروعًا أولًا.</p>'); return; }
  const next = String((S.chapters.filter(c => c.projectId === p.id).length || 0) + 1);
  openModal('فصل جديد',
    `<div class="field"><label>رقم الفصل</label><input id="nc-num" value="${next}"></div>
     <div class="field"><label>عنوان الفصل</label><input id="nc-title" placeholder="اختياري"></div>
     <div class="field"><label>طريقة السرد</label><input id="nc-narr" placeholder="راوي مانهوا — فصحى"></div>
     <div class="field"><label>طريقة عرض الصور الافتراضية</label>
       <select id="nc-mode">${Object.keys(MODES).map(k => `<option value="${k}">${MODES[k]}</option>`).join('')}</select></div>`,
    `<button class="btn btn-primary btn-sm" id="nc-ok">إنشاء</button>
     <button class="btn btn-sm" id="nc-cancel">إلغاء</button>`);
  $('#nc-cancel').onclick = closeModal;
  $('#nc-ok').onclick = async () => {
    const c = {
      id: uid('chap'), projectId: p.id,
      number: $('#nc-num').value.trim() || next,
      title: $('#nc-title').value.trim(),
      narration: $('#nc-narr').value.trim(),
      defaultMode: $('#nc-mode').value,
      panels: [], createdAt: Date.now(), updatedAt: Date.now()
    };
    await dbPut('chapters', c);
    S.chapters.push(c);
    S.chapterId = c.id; S.panelId = null; S.selected = new Set();
    closeModal();
    await loadAll();
    renderAll();
  };
}

function confirmDialog(title, text, onYes) {
  openModal(title, '<p>' + esc(text) + '</p>',
    `<button class="btn btn-danger btn-sm" id="cf-yes">حذف</button>
     <button class="btn btn-sm" id="cf-no">إلغاء</button>`);
  $('#cf-no').onclick = closeModal;
  $('#cf-yes').onclick = async () => { closeModal(); await onYes(); };
}

async function deletePanels(ids) {
  const c = curChapter();
  if (!c || !ids.length) return;
  const keep = [];
  for (const p of c.panels) {
    if (ids.includes(p.id)) {
      if (p.imageId) { await dbDel('images', p.imageId); S.imgEls.delete(p.imageId); const u = S.urls.get(p.imageId); if (u) URL.revokeObjectURL(u); S.urls.delete(p.imageId); }
    } else keep.push(p);
  }
  c.panels = keep;
  S.selected = new Set([...S.selected].filter(id => !ids.includes(id)));
  if (ids.includes(S.panelId)) S.panelId = keep[0] ? keep[0].id : null;
  await saveChapter();
  S.playT = clamp(S.playT, 0, Math.max(0, chapterTotal(c)));
  renderAll();
}

async function deleteProject(id) {
  const chs = S.chapters.filter(c => c.projectId === id);
  for (const c of chs) {
    for (const p of c.panels) if (p.imageId) await dbDel('images', p.imageId);
    await dbDel('chapters', c.id);
  }
  for (const r of S.rules.filter(r => r.projectId === id)) await dbDel('rules', r.id);
  await dbDel('projects', id);
  S.projects = S.projects.filter(p => p.id !== id);
  S.chapters = S.chapters.filter(c => c.projectId !== id);
  S.rules = S.rules.filter(r => r.projectId !== id);
  if (S.projectId === id) { S.projectId = S.projects[0] ? S.projects[0].id : null; S.chapterId = null; S.panelId = null; S.selected = new Set(); }
  await loadAll();
  await loadImageEls(curChapter());
  renderAll();
}

async function deleteChapter(id) {
  const c = S.chapters.find(x => x.id === id);
  if (!c) return;
  for (const p of c.panels) if (p.imageId) await dbDel('images', p.imageId);
  await dbDel('chapters', id);
  S.chapters = S.chapters.filter(x => x.id !== id);
  if (S.chapterId === id) {
    const rest = S.chapters.filter(x => x.projectId === S.projectId).sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0));
    S.chapterId = rest[0] ? rest[0].id : null;
    S.panelId = null; S.selected = new Set();
  }
  await loadAll();
  await loadImageEls(curChapter());
  renderAll();
}

/* ---------------- قواعد التعلم ---------------- */
async function proposeRules() {
  const c = curChapter(), pr = curProject();
  if (!c || !c.panels.length || !pr) {
    openModal('قواعد التعلم', '<p>أضف لوحات للفصل أولًا حتى تقترح الأداة قواعد من تعديلاتك.</p>');
    return;
  }
  const d = topOf(c.panels.map(durOf));
  const t = topOf(c.panels.map(p => p.transition));
  const mo = topOf(c.panels.map(p => p.mode));
  const cands = [
    { text: 'مدة اللوحة الافتراضية في هذا العمل: ' + d.value + ' ثانية', kind: 'duration' },
    { text: 'الانتقال المفضل: ' + (TRANS[t.value] || t.value), kind: 'transition' },
    { text: 'طريقة العرض الغالبة: ' + (MODES[mo.value] || mo.value), kind: 'mode' }
  ];
  let added = 0;
  for (const cand of cands) {
    if (S.rules.find(r => r.projectId === pr.id && r.text === cand.text)) continue;
    const rule = {
      id: uid('rule'), projectId: pr.id, chapterId: c.id, text: cand.text, kind: cand.kind,
      status: 'pending', evidence: 'من ' + c.panels.length + ' لوحة في فصل ' + (c.number || '—'), createdAt: Date.now()
    };
    await saveRule(rule);
    S.rules.unshift(rule);
    added++;
  }
  renderRules();
  setTab('rules');
  openModal('قواعد التعلم', added
    ? '<p>اقترحت الأداة ' + added + ' قاعدة من تعديلاتك. اعتمدها أو تجاهلها من تبويب «القواعد».</p>'
    : '<p>كل القواعد المقترحة موجودة بالفعل في القائمة.</p>');
}

/* ---------------- التصدير ---------------- */
function chapterJSON() {
  const p = curProject(), c = curChapter();
  if (!p || !c) return null;
  let acc = 0;
  const panels = c.panels.map((x, i) => {
    const start = acc; acc += durOf(x);
    return {
      order: i + 1, image: x.name, duration: durOf(x),
      start: Number(start.toFixed(2)), mode: x.mode, modeLabel: MODES[x.mode],
      zoom: { start: Number(x.zoomStart), end: Number(x.zoomEnd) },
      speed: Number(x.speed), position: { x: Number(x.posX), y: Number(x.posY) },
      transition: x.transition, subtitle: x.subtitle || '',
      subtitleAt: Number(x.subtitleAt) || 0, voiceLine: x.voice || ''
    };
  });
  return {
    app: 'KIRA Manhwa Studio', stage: 'phase-1+3', exportedAt: new Date().toISOString(),
    project: { name: p.name, source: p.source || '', aspect: p.aspect || '16:9' },
    chapter: { number: c.number, title: c.title || '', narration: c.narration || '', defaultMode: c.defaultMode },
    panels, totalDuration: Number(acc.toFixed(2)),
    styleRules: S.rules.filter(r => r.projectId === p.id && r.status === 'approved').map(r => r.text)
  };
}
function projectJSON() {
  const p = curProject();
  if (!p) return null;
  const chapters = S.chapters.filter(c => c.projectId === p.id)
    .sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0))
    .map(c => ({
      number: c.number, title: c.title || '', narration: c.narration || '',
      panels: c.panels.map((x, i) => ({
        order: i + 1, image: x.name, duration: durOf(x), mode: x.mode,
        zoom: { start: Number(x.zoomStart), end: Number(x.zoomEnd) },
        position: { x: Number(x.posX), y: Number(x.posY) },
        transition: x.transition, subtitle: x.subtitle || '', voiceLine: x.voice || ''
      })),
      totalDuration: Number(chapterTotal(c).toFixed(2))
    }));
  return {
    app: 'KIRA Manhwa Studio', stage: 'phase-1+3', exportedAt: new Date().toISOString(),
    project: { name: p.name, source: p.source || '', aspect: p.aspect || '16:9' },
    chapters,
    styleRules: S.rules.filter(r => r.projectId === p.id && r.status === 'approved').map(r => r.text)
  };
}
function showJSON(title, obj, filename) {
  if (!obj) { openModal(title, '<p>اختر مشروعًا وفصلًا أولًا.</p>'); return; }
  const text = JSON.stringify(obj, null, 2);
  openModal(title,
    `<p class="hint">ملف الـTimeline الذي سيُستخدم في مرحلة الإنتاج.</p><pre id="jsonOut">${esc(text)}</pre>`,
    `<button class="btn btn-primary btn-sm" id="dlJSON">تنزيل الملف</button>
     <button class="btn btn-sm" id="copyJSON">نسخ</button>`);
  $('#dlJSON').onclick = () => {
    const blob = new Blob([text], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  $('#copyJSON').onclick = async () => {
    try { await navigator.clipboard.writeText(text); $('#copyJSON').textContent = 'تم النسخ ✓'; }
    catch (e) { $('#copyJSON').textContent = 'تعذّر النسخ'; }
  };
}

function shortcutsDialog() {
  openModal('اختصارات لوحة المفاتيح',
    `<ul class="shortcuts">
      <li><b>مسافة</b> تشغيل / إيقاف</li>
      <li><b>→ / ←</b> اللوحة التالية / السابقة</li>
      <li><b>Home / End</b> البداية / النهاية</li>
      <li><b>Ctrl + A</b> تحديد كل اللوحات</li>
      <li><b>Delete</b> حذف اللوحات المحددة</li>
      <li><b>Esc</b> إغلاق النافذة</li>
    </ul>`);
}

function setTab(tab) {
  S.tab = tab;
  $$('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  $('#tabProps').hidden = tab !== 'props';
  $('#tabRules').hidden = tab !== 'rules';
  $('#tabModules').hidden = tab !== 'modules';
}

/* =========================================================
   الأحداث
   ========================================================= */
function buildProjectDrop() {
  const d = $('#drop-proj');
  d.innerHTML = `<div class="drop-head">المشاريع</div>` +
    S.projects.map(p => `<button data-proj="${p.id}">${p.id === S.projectId ? '✓ ' : ''}${esc(p.name)}</button>`).join('') +
    `<div class="drop-sep"></div><button data-proj-new="1">＋ مشروع جديد</button>` +
    (S.projectId ? `<button data-proj-del="1">🗑 حذف المشروع الحالي</button>` : '');
}

function buildChapterDrop() {
  const d = $('#drop-chap');
  const p = curProject();
  const list = p ? S.chapters.filter(c => c.projectId === p.id).sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0)) : [];
  d.innerHTML = `<div class="drop-head">الفصول</div>` +
    (list.length ? list.map(c => `<button data-chap="${c.id}">${c.id === S.chapterId ? '✓ ' : ''}فصل ${esc(c.number)}${c.title ? ' — ' + esc(c.title) : ''}</button>`).join('') : '<div class="drop-head">لا فصول</div>') +
    `<div class="drop-sep"></div><button data-chap-new="1">＋ فصل جديد</button>` +
    (S.chapterId ? `<button data-chap-del="1">🗑 حذف الفصل الحالي</button>` : '');
}

function applyField(p, key, raw) {
  if (key === 'duration') { p.duration = clamp(Number(raw) || 5, 0.3, 30); return true; }
  if (key === 'mode' || key === 'transition' || key === 'subtitle' || key === 'voice') { p[key] = raw; return key === 'mode'; }
  if (key === 'subtitleAt') { p.subtitleAt = clamp(Number(raw) || 0, 0, 30); return false; }
  if (['zoomStart', 'zoomEnd', 'speed', 'posX', 'posY'].includes(key)) { p[key] = Number(raw); return false; }
  return false;
}

function wireEvents() {
  /* --- القوائم --- */
  $$('.menu-item').forEach(b => b.addEventListener('click', e => {
    e.stopPropagation();
    const id = '#drop-' + b.dataset.menu;
    const d = $(id);
    const wasHidden = d.hidden;
    closeDrops(id);
    d.hidden = !wasHidden;
  }));
  $('#mainMenu').addEventListener('click', async e => {
    const act = e.target.closest('[data-act]');
    if (!act) return;
    closeDrops();
    const a = act.dataset.act;
    if (a === 'add-images') {
      if (!curChapter()) { openModal('تنبيه', '<p>أنشئ فصلًا أولًا من قائمة «الفصل» في الشريط العلوي.</p>'); return; }
      $('#fileInput').click();
    } else if (a === 'demo-images') {
      await addDemoPanels();
    } else if (a === 'select-all') {
      const c = curChapter();
      if (c) { setSelection(c.panels.map(p => p.id), S.panelId); renderAll(); }
    } else if (a === 'clear-sel') {
      S.selected = new Set(); S.panelId = null; renderAll();
    } else if (a === 'propose-rule') {
      await proposeRules();
    } else if (a === 'del-selected') {
      const ids = selectedIds();
      if (!ids.length) { openModal('حذف', '<p>لا لوحة محددة.</p>'); return; }
      confirmDialog('حذف اللوحات', 'سيتم حذف ' + ids.length + ' لوحة من الفصل.', () => deletePanels(ids));
    } else if (a === 'export-chapter') {
      const c = curChapter();
      showJSON('تصدير Timeline JSON', chapterJSON(), 'kira-timeline-' + ((c && c.number) || '1') + '.json');
    } else if (a === 'export-project') {
      showJSON('تصدير المشروع كامل', projectJSON(), 'kira-project.json');
    }
  });

  /* --- الشريط العلوي --- */
  $('#homeBtn').onclick = () => { location.href = 'https://kiraorganization.github.io/'; };
  $('#newProjectBtn').onclick = newProjectDialog;
  $('#modulesBtn').onclick = () => setTab('modules');
  $('#shortcutsBtn').onclick = shortcutsDialog;

  /* --- قوائم المشاريع والفصول --- */
  $('#projBtn').addEventListener('click', e => {
    e.stopPropagation();
    buildProjectDrop();
    const d = $('#drop-proj');
    const wasHidden = d.hidden;
    closeDrops('#drop-proj');
    d.hidden = !wasHidden;
  });
  $('#drop-proj').addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    closeDrops();
    if (b.dataset.projNew) { newProjectDialog(); return; }
    if (b.dataset.projDel) {
      const id = S.projectId, pr = curProject();
      if (id) confirmDialog('حذف المشروع', 'سيُحذف «' + (pr ? pr.name : '') + '» وكل فصوله وصوره من هذا الجهاز.', () => deleteProject(id));
      return;
    }
    const id = b.dataset.proj;
    if (id && id !== S.projectId) {
      S.projectId = id;
      const chs = S.chapters.filter(c => c.projectId === id).sort((a, b2) => (Number(a.number) || 0) - (Number(b2.number) || 0));
      S.chapterId = chs[0] ? chs[0].id : null;
      S.panelId = null; S.selected = new Set(); S.playT = 0;
      stopPlay();
      await loadImageEls(curChapter());
      renderAll();
    }
  });
  $('#chapBtn').addEventListener('click', e => {
    e.stopPropagation();
    buildChapterDrop();
    const d = $('#drop-chap');
    const wasHidden = d.hidden;
    closeDrops('#drop-chap');
    d.hidden = !wasHidden;
  });
  $('#drop-chap').addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    closeDrops();
    if (b.dataset.chapNew) { newChapterDialog(); return; }
    if (b.dataset.chapDel) {
      const id = S.chapterId, ch = curChapter();
      if (id) confirmDialog('حذف الفصل', 'سيُحذف فصل ' + (ch ? ch.number : '') + ' وكل لوحاته.', () => deleteChapter(id));
      return;
    }
    const id = b.dataset.chap;
    if (id && id !== S.chapterId) {
      S.chapterId = id; S.panelId = null; S.selected = new Set(); S.playT = 0;
      stopPlay();
      await loadImageEls(curChapter());
      renderAll();
    }
  });

  /* --- المكتبة --- */
  const grid = $('#libGrid');
  grid.addEventListener('click', async e => {
    if (e.target.closest('[data-add]')) {
      if (!curChapter()) { openModal('تنبيه', '<p>أنشئ فصلًا أولًا من قائمة «الفصل» في الشريط العلوي.</p>'); return; }
      $('#fileInput').click();
      return;
    }
    const it = e.target.closest('.lib-item[data-id]');
    if (!it) return;
    const id = it.dataset.id;
    if (e.shiftKey && S.panelId) rangeSelect(id);
    else if (e.ctrlKey || e.metaKey) toggleSelect(id);
    else { setSelection([id], id); stopPlay(); seekToPanel(id); }
    renderAll();
  });
  grid.addEventListener('dragover', e => { e.preventDefault(); grid.classList.add('drop-hover'); });
  grid.addEventListener('dragleave', () => grid.classList.remove('drop-hover'));
  grid.addEventListener('drop', async e => {
    e.preventDefault(); grid.classList.remove('drop-hover');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) await addFiles(e.dataTransfer.files);
  });
  $('#libSearch').addEventListener('input', e => {
    S.libFilter = e.target.value;
    renderLibrary(); renderCtx();
  });
  $('#fileInput').addEventListener('change', async e => {
    await addFiles(e.target.files);
    e.target.value = '';
  });

  /* --- المعاينة --- */
  $('#playBtn').onclick = () => { if (S.playing) { stopPlay(); syncTimeUI(); } else play(); };
  $('#toStartBtn').onclick = () => { stopPlay(); seek(0); };
  $('#toEndBtn').onclick = () => { stopPlay(); const ch = curChapter(); seek(chapterTotal(ch) - 0.001); };
  $('#prevBtn').onclick = () => stepPanel(-1);
  $('#nextBtn').onclick = () => stepPanel(1);
  $('#fitBtn').onclick = () => { S.fit = S.fit === 'contain' ? 'cover' : 'contain'; renderMonitorBar(); drawScene(S.playT); };
  $('#qualityBtn').onclick = () => { S.quality = S.quality === 'full' ? 'fast' : 'full'; setupCanvas(); renderMonitorBar(); drawScene(S.playT); };
  $('#zoomInBtn').onclick = () => { S.pxPerSec = clamp(Math.round(S.pxPerSec * 1.35), 4, 90); renderTimeline(); };
  $('#zoomOutBtn').onclick = () => { S.pxPerSec = clamp(Math.round(S.pxPerSec / 1.35), 4, 90); renderTimeline(); };
  const sc = $('#scrub');
  sc.addEventListener('pointerdown', () => { S.scrubDrag = true; stopPlay(); });
  sc.addEventListener('input', e => { S.scrubDrag = true; S.playT = Number(e.target.value); drawScene(S.playT); syncTimeUI(); });
  sc.addEventListener('change', () => { S.scrubDrag = false; });
  sc.addEventListener('pointerup', () => { S.scrubDrag = false; });

  /* --- التبويبات --- */
  $$('.tab').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));

  /* --- الخصائص --- */
  const fields = $('#panelFields');
  fields.addEventListener('input', async e => {
    if (e.target.closest('[data-p]')) return;
    const bulk = e.target.closest('[data-bulk]');
    if (bulk && fields.dataset.bulk !== '1') return;
    if (bulk && bulk.tagName === 'INPUT' && bulk.value !== '') {
      const c = curChapter(); if (!c) return;
      const v = bulk.dataset.bulk;
      const ids = (fields.dataset.selids || '').split(',').filter(Boolean);
      c.panels.forEach(p => { if (ids.includes(p.id)) applyField(p, v, bulk.value); });
      await saveChapter();
      renderLibrary(); renderTimeline(); drawScene(S.playT); syncTimeUI(); renderMonitorBar();
    }
  });
  fields.addEventListener('change', async e => {
    if (e.target.closest('[data-p]')) return;
    const bulk = e.target.closest('[data-bulk]');
    if (bulk && fields.dataset.bulk !== '1') return;
    if (bulk && bulk.value !== '') {
      const c = curChapter(); if (!c) return;
      const v = bulk.dataset.bulk;
      const ids = (fields.dataset.selids || '').split(',').filter(Boolean);
      c.panels.forEach(p => { if (ids.includes(p.id)) applyField(p, v, bulk.value); });
      await saveChapter();
      renderLibrary(); renderTimeline(); drawScene(S.playT); syncTimeUI(); renderMonitorBar();
    }
  });
  fields.addEventListener('click', e => {
    if (e.target.closest('#delPanelBtn')) {
      const id = S.panelId;
      if (id) confirmDialog('حذف اللوحة', 'سيتم حذف اللوحة المحددة من الفصل.', () => deletePanels([id]));
    }
    if (e.target.closest('#bulkDeleteBtn')) {
      const ids = selectedIds();
      confirmDialog('حذف اللوحات', 'سيتم حذف ' + ids.length + ' لوحة محددة.', () => deletePanels(ids));
    }
  });

  /* --- القواعد --- */
  $('#proposeRuleBtn').onclick = proposeRules;
  $('#ruleList').addEventListener('click', async e => {
    const btn = e.target.closest('[data-rule-act]');
    if (!btn) return;
    const li = btn.closest('li[data-id]');
    const r = S.rules.find(x => x.id === li.dataset.id);
    if (!r) return;
    r.status = btn.dataset.ruleAct === 'approve' ? 'approved' : 'rejected';
    await saveRule(r);
    renderRules();
  });

  /* --- التايم لاين --- */
  const lanes = $('#lanes');
  lanes.addEventListener('pointerdown', e => {
    const blk = e.target.closest('.blk[data-id]');
    const ch = curChapter();
    if (!ch) return;
    if (blk) {
      const id = blk.dataset.id;
      if (e.shiftKey && S.panelId) rangeSelect(id);
      else if (e.ctrlKey || e.metaKey) toggleSelect(id);
      else if (!S.selected.has(id)) setSelection([id], id);
      else S.panelId = id;
      stopPlay();
      seekToPanel(id);
      S.drag = { id, moved: false, x0: e.clientX };
      renderAll();
      return;
    }
    if (e.target.closest('.blk.clip') || e.target.closest('.blk.audio')) {
      const r = lanes.getBoundingClientRect();
      stopPlay();
      seek((e.clientX - r.left) / S.pxPerSec);
      return;
    }
    const r = lanes.getBoundingClientRect();
    stopPlay();
    seek((e.clientX - r.left) / S.pxPerSec);
  });
  document.addEventListener('pointermove', e => {
    if (!S.drag) return;
    if (!S.drag.moved && Math.abs(e.clientX - S.drag.x0) < 4) return;
    S.drag.moved = true;
    const ch = curChapter(); if (!ch) return;
    const r = lanes.getBoundingClientRect();
    const t = (e.clientX - r.left) / S.pxPerSec;
    let acc = 0, target = ch.panels.length - 1;
    for (let i = 0; i < ch.panels.length; i++) { if (t < acc + durOf(ch.panels[i]) / 2) { target = i; break; } acc += durOf(ch.panels[i]); }
    const from = ch.panels.findIndex(p => p.id === S.drag.id);
    if (from < 0 || from === target) return;
    const [m] = ch.panels.splice(from, 1);
    ch.panels.splice(target, 0, m);
    renderTimeline(); renderLibrary(); renderCtx();
    saveChapter();
  });
  document.addEventListener('pointerup', () => {
    if (!S.drag) return;
    const moved = S.drag.moved;
    S.drag = null;
    if (moved) { renderTimeline(); renderLibrary(); saveChapter(); }
  });

  /* --- المسطرة --- */
  const ruler = $('#ruler');
  let rulerDrag = false;
  ruler.addEventListener('pointerdown', e => {
    rulerDrag = true;
    stopPlay();
    const r = $('#lanes').getBoundingClientRect();
    seek((e.clientX - r.left) / S.pxPerSec, true);
  });
  document.addEventListener('pointermove', e => {
    if (!rulerDrag) return;
    const r = $('#lanes').getBoundingClientRect();
    seek((e.clientX - r.left) / S.pxPerSec, true);
  });
  document.addEventListener('pointerup', () => { rulerDrag = false; });

  /* --- النافذة --- */
  $('#modalClose').onclick = closeModal;
  $('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('click', () => closeDrops());

  /* --- لوحة المفاتيح --- */
  document.addEventListener('keydown', e => {
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
    if (e.key === 'Escape' && !$('#modal').hidden) { closeModal(); return; }
    if (typing) return;
    if (e.code === 'Space') { e.preventDefault(); if (S.playing) { stopPlay(); syncTimeUI(); } else play(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); stepPanel(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); stepPanel(-1); }
    else if (e.key === 'Home') { e.preventDefault(); stopPlay(); seek(0); }
    else if (e.key === 'End') { e.preventDefault(); stopPlay(); seek(chapterTotal(curChapter()) - 0.001); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      const c = curChapter();
      if (c) { setSelection(c.panels.map(p => p.id), S.panelId); renderAll(); }
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      const ids = selectedIds();
      if (ids.length) { e.preventDefault(); deletePanels(ids); }
    }
  });

  window.addEventListener('resize', () => { renderTimeline(); });
}

function stepPanel(dir) {
  const c = curChapter();
  if (!c || !c.panels.length) return;
  const i = c.panels.findIndex(p => p.id === S.panelId);
  const j = clamp((i < 0 ? 0 : i) + dir, 0, c.panels.length - 1);
  const id = c.panels[j].id;
  stopPlay();
  setSelection([id], id);
  seekToPanel(id);
  renderAll();
}

/* ---------------- الإقلاع ---------------- */
async function init() {
  try { await openDB(); }
  catch (err) {
    const el = $('#saveState');
    if (el) { el.textContent = 'تعذّر فتح التخزين'; el.className = 'chip chip-warn'; }
    return;
  }
  await loadAll();
  const c = curChapter();
  if (c && c.panels.length && !S.panelId) setSelection([c.panels[0].id], c.panels[0].id);
  await loadImageEls(c);
  renderAll();
  wireEvents();
  flashSaved('محفوظ · IndexedDB');
}

init();
