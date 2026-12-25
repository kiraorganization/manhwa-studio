'use strict';

/* =========================================================
   KIRA Manhwa Studio — المرحلة ١ (الأساس) + المرحلة ٣ (Panel Director)
   تخزين محلي IndexedDB · بدون مكتبات خارجية · عربي RTL
   ========================================================= */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const uid = p => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = t => {
  t = Math.max(0, t || 0);
  const m = Math.floor(t / 60), s = Math.floor(t % 60);
  return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
};

const MODES = {
  full: 'العرض الكامل',
  focus: 'التركيز على جزء',
  two: 'عرض لوحتين معاً',
  cinematic: 'الحركة السينمائية'
};
const TRANS = { cut: 'قطع', fade: 'تلاشي', slide: 'انزلاق', zoom: 'تكبير' };
const ASPECTS = { '16:9': { w: 1280, h: 720 }, '9:16': { w: 720, h: 1280 } };

const S = {
  projects: [], chapters: [], rules: [],
  imgEls: new Map(), urls: new Map(),
  projectId: null, chapterId: null, panelId: null,
  playing: false, playT: 0, raf: null, drag: null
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
  el.className = 'chip';
  clearTimeout(flashSaved._t);
  flashSaved._t = setTimeout(() => {
    el.textContent = msg || 'محفوظ تلقائيًا · IndexedDB';
    el.className = 'chip chip-ok';
  }, 320);
}

/* ---------------- الحالة الحالية ---------------- */
const curProject = () => S.projects.find(p => p.id === S.projectId) || null;
const curChapter = () => S.chapters.find(c => c.id === S.chapterId) || null;
const curPanel = () => { const c = curChapter(); return c ? (c.panels.find(p => p.id === S.panelId) || null) : null; };
const aspectOf = () => (curProject() && curProject().aspect) || '16:9';

function chapterTotal(ch) {
  if (!ch || !ch.panels.length) return 0;
  return ch.panels.reduce((a, p) => a + Math.max(0.3, Number(p.duration) || 5), 0);
}

/* ---------------- حفظ ---------------- */
async function saveProject() { const p = curProject(); if (p) { p.updatedAt = Date.now(); await dbPut('projects', p); flashSaved(); } }
async function saveChapter() { const c = curChapter(); if (c) { c.updatedAt = Date.now(); await dbPut('chapters', c); flashSaved(); } }
async function saveRule(r) { await dbPut('rules', r); flashSaved(); }

/* ---------------- الصور ---------------- */
function imgUrl(imageId) {
  if (S.urls.has(imageId)) return S.urls.get(imageId);
  return '';
}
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

/* ---------------- المشاريع والفصول ---------------- */
async function loadAll() {
  S.projects = (await dbAll('projects')).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  S.chapters = await dbAll('chapters');
  S.rules = (await dbAll('rules')).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (!S.projects.find(p => p.id === S.projectId)) S.projectId = S.projects[0] ? S.projects[0].id : null;
  const projChapters = S.chapters.filter(c => c.projectId === S.projectId)
    .sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0));
  if (!projChapters.find(c => c.id === S.chapterId)) S.chapterId = projChapters[0] ? projChapters[0].id : null;
  const ch = curChapter();
  if (!ch || !ch.panels.find(p => p.id === S.panelId)) S.panelId = ch && ch.panels[0] ? ch.panels[0].id : null;
}

function renderProjects() {
  const ul = $('#projectList');
  if (!S.projects.length) {
    ul.innerHTML = '<li class="empty">لا مشاريع بعد — ابدأ بمشروع جديد</li>';
    return;
  }
  ul.innerHTML = S.projects.map(p => {
    const n = S.chapters.filter(c => c.projectId === p.id).length;
    return `<li data-id="${p.id}" class="${p.id === S.projectId ? 'active' : ''}">
      <div class="li-main">
        <span class="li-title">${esc(p.name)}</span>
        <span class="li-sub">${n} فصل · ${esc(p.source || 'بدون مصدر')}</span>
      </div>
      <button class="li-x" data-act="del-project" title="حذف المشروع">✕</button>
    </li>`;
  }).join('');
}

function renderChapters() {
  const ul = $('#chapterList');
  const hint = $('#chapterHint');
  const p = curProject();
  if (!p) { ul.innerHTML = '<li class="empty">اختر مشروعًا أولًا</li>'; hint.textContent = ''; return; }
  hint.textContent = 'فصول «' + p.name + '»';
  const list = S.chapters.filter(c => c.projectId === p.id)
    .sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0));
  if (!list.length) { ul.innerHTML = '<li class="empty">لا فصول — أضف فصلًا</li>'; return; }
  ul.innerHTML = list.map(c => `<li data-id="${c.id}" class="${c.id === S.chapterId ? 'active' : ''}">
      <div class="li-main">
        <span class="li-title">فصل ${esc(c.number)}${c.title ? ' — ' + esc(c.title) : ''}</span>
        <span class="li-sub">${c.panels.length} لوحة · ${fmtTime(chapterTotal(c))}</span>
      </div>
      <button class="li-x" data-act="del-chapter" title="حذف الفصل">✕</button>
    </li>`).join('');
}

function renderMeta() {
  const box = $('#metaFields');
  const chip = $('#metaChip');
  const p = curProject(), c = curChapter();
  if (!p) {
    box.innerHTML = `<div class="field span2"><div class="empty">ابدأ بمشروع جديد من العمود الجانبي، أو استخدم «صور تجريبية» لتجربة سريعة.</div></div>`;
    chip.textContent = 'لا مشروع';
    return;
  }
  chip.textContent = c ? 'فصل ' + (c.number || '—') : 'بدون فصل';
  box.innerHTML = `
    <div class="field"><label for="f-projName">اسم العمل</label>
      <input id="f-projName" data-f="proj.name" value="${esc(p.name)}"></div>
    <div class="field"><label for="f-projSource">الموقع المصدر</label>
      <input id="f-projSource" data-f="proj.source" value="${esc(p.source || '')}" placeholder="مثال: موقع مرخّص / ملف تملك حقه"></div>
    <div class="field"><label for="f-chNumber">رقم الفصل</label>
      <input id="f-chNumber" data-f="ch.number" value="${esc(c ? c.number : '')}" ${c ? '' : 'disabled'}></div>
    <div class="field"><label for="f-chTitle">عنوان الفصل</label>
      <input id="f-chTitle" data-f="ch.title" value="${esc(c ? c.title || '' : '')}" ${c ? '' : 'disabled'}></div>
    <div class="field"><label for="f-chNarr">طريقة السرد</label>
      <input id="f-chNarr" data-f="ch.narration" value="${esc(c ? c.narration || '' : '')}" placeholder="راوي مانهوا / فصحى / إنجليزي" ${c ? '' : 'disabled'}></div>
    <div class="field"><label for="f-chMode">طريقة عرض الصور (الافتراضية)</label>
      <select id="f-chMode" data-f="ch.defaultMode" ${c ? '' : 'disabled'}>
        ${Object.keys(MODES).map(k => `<option value="${k}" ${c && c.defaultMode === k ? 'selected' : ''}>${MODES[k]}</option>`).join('')}
      </select></div>
    <div class="field"><label for="f-projAspect">مقاس الفيديو</label>
      <select id="f-projAspect" data-f="proj.aspect">
        <option value="16:9" ${p.aspect !== '9:16' ? 'selected' : ''}>16:9 — يوتيوب</option>
        <option value="9:16" ${p.aspect === '9:16' ? 'selected' : ''}>9:16 — شورتس</option>
      </select></div>
    <div class="field"><label for="f-chStatus">حالة الفصل</label>
      <input id="f-chStatus" value="${c ? (c.panels.length ? 'جاهز للمعاينة' : 'بانتظار الصور') : '—'}" disabled></div>
  `;
}

/* ---------------- جدول اللوحات ---------------- */
function renderPanels() {
  const body = $('#panelBody');
  const c = curChapter();
  const sum = $('#panelSummary');
  if (!c || !c.panels.length) {
    body.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:18px;color:#a29cb8">لا لوحات — أضف صور الفصل</td></tr>`;
    sum.textContent = 'لا لوحات بعد';
    return;
  }
  body.innerHTML = c.panels.map((p, i) => {
    const url = imgUrl(p.imageId);
    return `<tr data-id="${p.id}" class="${p.id === S.panelId ? 'selected' : ''}">
      <td>
        <div class="cell-order">
          <span class="handle" title="اسحب للترتيب">⋮⋮</span>
          <span class="idx">${i + 1}</span>
        </div>
      </td>
      <td>
        <div class="cell-img">
          ${url ? `<img class="thumb" src="${url}" alt="">` : '<span class="thumb"></span>'}
          <span class="pname" title="${esc(p.name)}">${esc(p.name || 'لوحة ' + (i + 1))}</span>
        </div>
      </td>
      <td>
        <select data-f="mode">
          ${Object.keys(MODES).map(k => `<option value="${k}" ${p.mode === k ? 'selected' : ''}>${MODES[k]}</option>`).join('')}
        </select>
      </td>
      <td><input type="number" data-f="duration" value="${p.duration}" min="0.3" max="30" step="0.5"> ث</td>
      <td>
        <div class="acts">
          <button data-act="up" title="لأعلى">▲</button>
          <button data-act="down" title="لأسفل">▼</button>
          <button data-act="del" class="del" title="حذف">✕</button>
        </div>
      </td>
    </tr>`;
  }).join('');
  sum.textContent = `${c.panels.length} لوحة · المدة الكلية ${fmtTime(chapterTotal(c))}`;
}

function renderEditor() {
  const box = $('#panelFields');
  const chip = $('#editChip');
  const p = curPanel();
  if (!p) {
    box.innerHTML = `<div class="field span2"><div class="empty">اختر لوحة من الجدول للتحكم الدقيق</div></div>`;
    chip.textContent = 'اختر لوحة';
    return;
  }
  chip.textContent = p.name || 'لوحة';
  box.innerHTML = `
    <div class="field"><label>طريقة العرض</label>
      <select data-p="mode">
        ${Object.keys(MODES).map(k => `<option value="${k}" ${p.mode === k ? 'selected' : ''}>${MODES[k]}</option>`).join('')}
      </select></div>
    <div class="field"><label>مدة الظهور (ثانية)</label>
      <input type="number" data-p="duration" value="${p.duration}" min="0.3" max="30" step="0.5"></div>

    <div class="field"><label>نقطة بداية التكبير <output>${Number(p.zoomStart).toFixed(2)}×</output></label>
      <div class="range-row"><input type="range" data-p="zoomStart" min="1" max="3" step="0.05" value="${p.zoomStart}"><output>${Number(p.zoomStart).toFixed(2)}×</output></div></div>
    <div class="field"><label>نقطة نهاية التكبير</label>
      <div class="range-row"><input type="range" data-p="zoomEnd" min="1" max="3" step="0.05" value="${p.zoomEnd}"><output>${Number(p.zoomEnd).toFixed(2)}×</output></div></div>

    <div class="field"><label>سرعة الحركة</label>
      <div class="range-row"><input type="range" data-p="speed" min="0.5" max="2.5" step="0.1" value="${p.speed}"><output>${Number(p.speed).toFixed(1)}×</output></div></div>
    <div class="field"><label>الانتقال بين الصور</label>
      <select data-p="transition">
        ${Object.keys(TRANS).map(k => `<option value="${k}" ${p.transition === k ? 'selected' : ''}>${TRANS[k]}</option>`).join('')}
      </select></div>

    <div class="field"><label>موضع الصورة — أفقي</label>
      <div class="range-row"><input type="range" data-p="posX" min="-50" max="50" step="1" value="${p.posX}"><output>${p.posX}%</output></div></div>
    <div class="field"><label>موضع الصورة — رأسي</label>
      <div class="range-row"><input type="range" data-p="posY" min="-50" max="50" step="1" value="${p.posY}"><output>${p.posY}%</output></div></div>

    <div class="field span2"><label>نص الترجمة</label>
      <textarea data-p="subtitle" placeholder="الترجمة التي تظهر مع هذه اللوحة">${esc(p.subtitle || '')}</textarea></div>
    <div class="field"><label>توقيت ظهور الترجمة (ثانية من بداية اللوحة)</label>
      <input type="number" data-p="subtitleAt" min="0" max="30" step="0.1" value="${p.subtitleAt}"></div>
    <div class="field"><label>الجملة الصوتية المرتبطة</label>
      <input data-p="voice" value="${esc(p.voice || '')}" placeholder="الجملة من السرد المرتبطة بهذه اللوحة"></div>
  `;
}

/* ---------------- استيراد الصور ---------------- */
function defaultPanel(name, imageId) {
  const c = curChapter();
  return {
    id: uid('panel'), imageId, name,
    mode: (c && c.defaultMode) || 'full',
    duration: 5, zoomStart: 1, zoomEnd: 1.0, speed: 1,
    posX: 0, posY: 0, transition: 'fade',
    subtitle: '', subtitleAt: 0, voice: ''
  };
}

/* ---------------- pdf.js — تُحمّل عند الحاجة فقط ---------------- */
let pdfjsPromise = null;
function loadPdfJs() {
  if (pdfjsPromise) return pdfjsPromise;
  const base = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
  pdfjsPromise = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = base + 'pdf.min.js';
    s.onload = () => {
      if (!window.pdfjsLib) { rej(new Error('pdfjsLib missing')); return; }
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';
      res(window.pdfjsLib);
    };
    s.onerror = () => rej(new Error('pdf.js load failed'));
    document.head.appendChild(s);
  });
  return pdfjsPromise;
}

function setDropHint(t) { const h = $('#dropHint'); if (h) h.textContent = t; }

async function importPdf(file) {
  const c = curChapter();
  if (!c) { openModal('تنبيه', '<p>اختر مشروعًا وفصلًا أولًا.</p>'); return; }
  setDropHint('جارٍ تحميل قارئ PDF…');
  let lib;
  try { lib = await loadPdfJs(); }
  catch (e) { setDropHint('تعذّر تحميل pdf.js — تأكد من الاتصال بالإنترنت ثم أعد المحاولة'); return; }
  const buf = await file.arrayBuffer();
  let pdf;
  try { pdf = await lib.getDocument({ data: buf }).promise; }
  catch (e) { setDropHint('الملف ليس PDF صالحًا'); return; }
  const total = pdf.numPages;
  for (let i = 1; i <= total; i++) {
    setDropHint('جارٍ تحويل الصفحات… ' + i + ' / ' + total);
    const page = await pdf.getPage(i);
    const v1 = page.getViewport({ scale: 1 });
    const scale = Math.min(2, 1400 / v1.width);
    const vp = page.getViewport({ scale });
    const cv = document.createElement('canvas');
    cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    const blob = await new Promise(r => cv.toBlob(b => r(b), 'image/jpeg', 0.86));
    const imageId = uid('img');
    await dbPut('images', { id: imageId, name: (file.name || 'pdf') + ' · ص' + i, type: 'image/jpeg', blob, at: Date.now() });
    c.panels.push(defaultPanel('صفحة ' + i, imageId));
  }
  await saveChapter();
  await autoApplyStyle(c);
  await saveChapter();
  await loadImageEls(c);
  renderAll();
  setDropHint('تم استيراد ' + total + ' صفحة من «' + file.name + '»');
  if (c.panels.length) selectPanel(c.panels[c.panels.length - 1].id);
}

async function addFiles(files) {
  const c = curChapter();
  if (!c) { openModal('تنبيه', '<p>اختر مشروعًا وفصلًا أولًا.</p>'); return; }
  const all = Array.from(files || []);
  const pdfs = all.filter(f => f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '')));
  if (pdfs.length) { for (const f of pdfs) await importPdf(f); }
  const list = all.filter(f => f && f.type && f.type.startsWith('image/'));
  if (!list.length) return;
  for (const f of list) {
    const imageId = uid('img');
    await dbPut('images', { id: imageId, name: f.name, type: f.type, blob: f, at: Date.now() });
    const p = defaultPanel(f.name.replace(/\.[^.]+$/, ''), imageId);
    c.panels.push(p);
    if (!S.panelId) S.panelId = p.id;
  }
  await autoApplyStyle(c);
  await saveChapter();
  await loadImageEls(c);
  renderAll();
  selectPanel(c.panels[c.panels.length - 1].id);
}

/* ---------------- صور تجريبية ---------------- */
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
  }
  S.panelId = c.panels[0].id;
  await saveChapter();
  await loadImageEls(c);
  renderAll();
  selectPanel(S.panelId);
}

/* ---------------- المعاينة ---------------- */
function setupCanvas() {
  const cv = $('#previewCanvas');
  if (!cv) return;
  const a = ASPECTS[aspectOf()] || ASPECTS['16:9'];
  if (cv.width !== a.w || cv.height !== a.h) { cv.width = a.w; cv.height = a.h; }
  const chip = $('#aspectChip');
  if (chip) chip.textContent = aspectOf();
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
  const base = p.mode === 'full'
    ? Math.min(R.w / img.width, R.h / img.height)
    : Math.max(R.w / img.width, R.h / img.height);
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
    ctx.fillRect(W / 2 - 2, 0, 4, H);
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
  const lh = fs * 1.5;
  const boxH = lines.length * lh + fs * 0.6;
  const y0 = H - boxH - H * 0.06;
  ctx.fillStyle = 'rgba(5,4,9,.72)';
  ctx.fillRect(W * 0.06, y0, W * 0.88, boxH);
  ctx.strokeStyle = 'rgba(139,92,246,.4)';
  ctx.lineWidth = 2;
  ctx.strokeRect(W * 0.06, y0, W * 0.88, boxH);
  ctx.fillStyle = '#f4f1fb';
  lines.forEach((ln, i) => ctx.fillText(ln, W / 2, y0 + fs * 0.9 + i * lh));
}

function drawScene(t) {
  const cv = $('#previewCanvas');
  if (!cv) return;
  const ctx = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  const ch = curChapter();
  ctx.fillStyle = '#050409'; ctx.fillRect(0, 0, W, H);
  if (!ch || !ch.panels.length) { drawPlaceholder(ctx, W, H); return; }
  const durs = ch.panels.map(p => Math.max(0.3, Number(p.duration) || 5));
  const total = durs.reduce((a, b) => a + b, 0);
  t = clamp(t, 0, total - 0.001);
  let idx = 0, acc = 0;
  for (let i = 0; i < durs.length; i++) { if (t < acc + durs[i]) { idx = i; break; } acc += durs[i]; idx = i; }
  let start = 0;
  for (let i = 0; i < idx; i++) start += durs[i];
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

function updateTimeUI() {
  const ch = curChapter();
  const total = chapterTotal(ch);
  const lbl = $('#timeLabel'), sc = $('#scrub');
  if (lbl) lbl.textContent = fmtTime(S.playT) + ' / ' + fmtTime(total);
  if (sc) {
    sc.max = String(Math.max(0.01, total));
    if (!S.playing) sc.value = String(clamp(S.playT, 0, total));
  }
}

function stopPlay() {
  S.playing = false;
  if (S.raf) cancelAnimationFrame(S.raf);
  S.raf = null;
  const b = $('#playBtn');
  if (b) b.textContent = '▶ تشغيل';
}

function play() {
  const ch = curChapter();
  if (!ch || !ch.panels.length) return;
  const total = chapterTotal(ch);
  if (S.playT >= total - 0.05) S.playT = 0;
  S.playing = true;
  $('#playBtn').textContent = '⏸ إيقاف';
  let last = performance.now();
  const step = now => {
    if (!S.playing) return;
    const dt = (now - last) / 1000;
    last = now;
    S.playT += dt;
    if (S.playT >= total) { S.playT = total; stopPlay(); drawScene(total - 0.001); updateTimeUI(); return; }
    drawScene(S.playT);
    updateTimeUI();
    S.raf = requestAnimationFrame(step);
  };
  S.raf = requestAnimationFrame(step);
}

function togglePlay() { if (S.playing) { stopPlay(); } else { play(); } }

function selectPanel(id) {
  S.panelId = id;
  const ch = curChapter();
  if (ch) {
    let acc = 0;
    for (const p of ch.panels) {
      if (p.id === id) { S.playT = acc + 0.001; break; }
      acc += Math.max(0.3, Number(p.duration) || 5);
    }
  }
  stopPlay();
  renderPanels();
  renderEditor();
  drawScene(S.playT);
  updateTimeUI();
}

/* ---------------- قواعد التعلم ---------------- */
function topOf(arr) {
  const m = new Map();
  arr.forEach(v => m.set(v, (m.get(v) || 0) + 1));
  let best = null, n = -1;
  m.forEach((c, k) => { if (c > n) { n = c; best = k; } });
  return { value: best, count: n, total: arr.length };
}

async function proposeRules() {
  const c = curChapter(), pr = curProject();
  if (!c || !c.panels.length || !pr) {
    openModal('قواعد التعلم', '<p>أضف لوحات للفصل أولًا حتى تقترح الأداة قواعد من تعديلاتك.</p>');
    return;
  }
  const d = topOf(c.panels.map(p => Number(p.duration) || 5));
  const t = topOf(c.panels.map(p => p.transition));
  const mo = topOf(c.panels.map(p => p.mode));
  const cands = [
    { text: 'مدة اللوحة الافتراضية في هذا العمل: ' + d.value + ' ثانية', kind: 'duration' },
    { text: 'الانتقال المفضل: ' + (TRANS[t.value] || t.value), kind: 'transition' },
    { text: 'طريقة العرض الغالبة: ' + (MODES[mo.value] || mo.value), kind: 'mode' }
  ];
  let added = 0;
  for (const cand of cands) {
    const exists = S.rules.find(r => r.projectId === pr.id && r.text === cand.text);
    if (exists) continue;
    const rule = {
      id: uid('rule'), projectId: pr.id, chapterId: c.id,
      text: cand.text, kind: cand.kind, status: 'pending',
      evidence: 'من ' + c.panels.length + ' لوحة في فصل ' + (c.number || '—'),
      createdAt: Date.now()
    };
    await saveRule(rule);
    S.rules.unshift(rule);
    added++;
  }
  renderRules();
  openModal('قواعد التعلم', added
    ? '<p>اقترحت الأداة ' + added + ' قاعدة من تعديلاتك. اعتمدها أو تجاهلها من قائمة «قواعد التعلم».</p>'
    : '<p>كل القواعد المقترحة موجودة بالفعل في القائمة.</p>');
}

function renderRules() {
  const ul = $('#ruleList'), cnt = $('#ruleCount');
  const pr = curProject();
  const list = pr ? S.rules.filter(r => r.projectId === pr.id) : [];
  if (cnt) cnt.textContent = String(list.length);
  if (!list.length) { ul.innerHTML = '<li class="empty">لا قواعد بعد</li>'; return; }
  ul.innerHTML = list.map(r => {
    const cls = r.status === 'approved' ? 'chip-ok' : (r.status === 'rejected' ? 'chip-soft' : 'chip-later');
    const label = r.status === 'approved' ? 'معتمدة' : (r.status === 'rejected' ? 'متجاهلة' : 'مقترحة');
    return `<li data-id="${r.id}">
      <span class="rule-text">${esc(r.text)}</span>
      <div class="rule-meta">
        <span class="chip ${cls}">${label}</span>
        <span class="li-sub">${esc(r.evidence || '')}</span>
      </div>
      ${r.status === 'pending' ? `<div class="rule-actions">
        <button class="btn btn-sm" data-rule-act="approve">اعتماد</button>
        <button class="btn btn-ghost btn-sm" data-rule-act="reject">تجاهل</button>
      </div>` : ''}
    </li>`;
  }).join('');
}

/* ---------------- وحدات النظام ---------------- */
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
  ul.innerHTML = MODULES.map(([en, ar, st]) => {
    const cls = st === 'تم' ? 'chip-ok' : (st === 'جزئيًا' ? 'chip-later' : 'chip-soft');
    return `<li><span><b>${en}</b> — ${ar}</span><span class="chip ${cls}">${st}</span></li>`;
  }).join('');
}

/* ---------------- التصدير ---------------- */
function chapterJSON() {
  const p = curProject(), c = curChapter();
  if (!p || !c) return null;
  let acc = 0;
  const panels = c.panels.map((x, i) => {
    const start = acc; acc += Math.max(0.3, Number(x.duration) || 5);
    return {
      order: i + 1, image: x.name, duration: Number(x.duration) || 5,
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
        order: i + 1, image: x.name, duration: Number(x.duration) || 5, mode: x.mode,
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
    `<p class="hint">هذا هو ملف الـTimeline الذي سيُستخدم لاحقًا في مرحلة الإنتاج.</p>
     <pre id="jsonOut">${esc(text)}</pre>`,
    `<button class="btn btn-primary btn-sm" id="dlJSON">تنزيل الملف</button>
     <button class="btn btn-ghost btn-sm" id="copyJSON">نسخ</button>`);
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

/* ---------------- النوافذ ---------------- */
function openModal(title, bodyHTML, footHTML) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = bodyHTML;
  $('#modalFoot').innerHTML = footHTML || '';
  $('#modal').hidden = false;
}
function closeModal() { $('#modal').hidden = true; }

function newProjectDialog() {
  openModal('مشروع جديد',
    `<div class="field"><label for="np-name">اسم العمل</label><input id="np-name" placeholder="مثال: العمل الجديد"></div>
     <div class="field"><label for="np-src">الموقع المصدر</label><input id="np-src" placeholder="موقع مرخّص أو ملف تملك حقه"></div>
     <div class="field"><label for="np-asp">مقاس الفيديو</label>
       <select id="np-asp"><option value="16:9">16:9 — يوتيوب</option><option value="9:16">9:16 — شورتس</option></select></div>`,
    `<button class="btn btn-primary btn-sm" id="np-ok">إنشاء</button>
     <button class="btn btn-ghost btn-sm" id="np-cancel">إلغاء</button>`);
  $('#np-cancel').onclick = closeModal;
  $('#np-ok').onclick = async () => {
    const name = $('#np-name').value.trim() || 'مشروع بدون اسم';
    const p = {
      id: uid('proj'), name, source: $('#np-src').value.trim(),
      aspect: $('#np-asp').value, createdAt: Date.now(), updatedAt: Date.now()
    };
    await dbPut('projects', p);
    S.projects.unshift(p);
    S.projectId = p.id; S.chapterId = null; S.panelId = null;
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
    `<div class="field"><label for="nc-num">رقم الفصل</label><input id="nc-num" value="${next}"></div>
     <div class="field"><label for="nc-title">عنوان الفصل</label><input id="nc-title" placeholder="اختياري"></div>
     <div class="field"><label for="nc-narr">طريقة السرد</label><input id="nc-narr" placeholder="راوي مانهوا — فصحى"></div>
     <div class="field"><label for="nc-mode">طريقة عرض الصور الافتراضية</label>
       <select id="nc-mode">${Object.keys(MODES).map(k => `<option value="${k}">${MODES[k]}</option>`).join('')}</select></div>`,
    `<button class="btn btn-primary btn-sm" id="nc-ok">إنشاء</button>
     <button class="btn btn-ghost btn-sm" id="nc-cancel">إلغاء</button>`);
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
    S.chapterId = c.id; S.panelId = null;
    closeModal();
    renderAll();
  };
}

function confirmDialog(title, text, onYes) {
  openModal(title, '<p>' + esc(text) + '</p>',
    `<button class="btn btn-danger btn-sm" id="cf-yes">حذف</button>
     <button class="btn btn-ghost btn-sm" id="cf-no">إلغاء</button>`);
  $('#cf-no').onclick = closeModal;
  $('#cf-yes').onclick = async () => { closeModal(); await onYes(); };
}

/* ---------------- الرسم الكامل ---------------- */
function renderAll() {
  setupCanvas();
  renderProjects();
  renderChapters();
  renderMeta();
  renderPanels();
  renderEditor();
  renderRules();
  renderLearn();
  renderModules();
  drawScene(S.playT);
  updateTimeUI();
}

async function selectProject(id) {
  S.projectId = id;
  const chs = S.chapters.filter(c => c.projectId === id)
    .sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0));
  S.chapterId = chs[0] ? chs[0].id : null;
  const ch = curChapter();
  S.panelId = ch && ch.panels[0] ? ch.panels[0].id : null;
  stopPlay(); S.playT = 0;
  await loadImageEls(ch);
  renderAll();
}

async function selectChapter(id) {
  S.chapterId = id;
  const ch = curChapter();
  S.panelId = ch && ch.panels[0] ? ch.panels[0].id : null;
  stopPlay(); S.playT = 0;
  await loadImageEls(ch);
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
  if (S.projectId === id) { S.projectId = S.projects[0] ? S.projects[0].id : null; S.chapterId = null; S.panelId = null; }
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
    const rest = S.chapters.filter(x => x.projectId === S.projectId)
      .sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0));
    S.chapterId = rest[0] ? rest[0].id : null;
    const ch = curChapter();
    S.panelId = ch && ch.panels[0] ? ch.panels[0].id : null;
  }
  await loadAll();
  await loadImageEls(curChapter());
  renderAll();
}

async function deletePanel(id) {
  const c = curChapter();
  if (!c) return;
  const i = c.panels.findIndex(p => p.id === id);
  if (i < 0) return;
  const [gone] = c.panels.splice(i, 1);
  if (gone.imageId) await dbDel('images', gone.imageId);
  S.imgEls.delete(gone.imageId);
  if (S.panelId === id) S.panelId = c.panels[Math.min(i, c.panels.length - 1)] ? c.panels[Math.min(i, c.panels.length - 1)].id : null;
  await saveChapter();
  renderPanels(); renderEditor(); drawScene(S.playT); updateTimeUI();
}

function movePanel(id, dir) {
  const c = curChapter();
  if (!c) return;
  const i = c.panels.findIndex(p => p.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= c.panels.length) return;
  const [m] = c.panels.splice(i, 1);
  c.panels.splice(j, 0, m);
  learn('order', 1);
  saveChapter();
  renderPanels();
  selectPanel(id);
}

/* ---------------- ربط الأحداث ---------------- */
function setOut(input) {
  const out = input.parentElement && input.parentElement.querySelector('output');
  if (!out) return;
  const v = Number(input.value);
  if (input.dataset.p === 'posX' || input.dataset.p === 'posY') out.textContent = v + '%';
  else if (input.dataset.p === 'speed') out.textContent = v.toFixed(1) + '×';
  else out.textContent = v.toFixed(2) + '×';
}

function wireEvents() {
  $('#newProjectBtn').onclick = newProjectDialog;
  $('#newChapterBtn').onclick = newChapterDialog;
  $('#modalClose').onclick = closeModal;
  $('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });

  $('#projectList').addEventListener('click', async e => {
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    const id = li.dataset.id;
    if (e.target.closest('[data-act="del-project"]')) {
      const p = S.projects.find(x => x.id === id);
      confirmDialog('حذف المشروع', 'سيُحذف «' + (p ? p.name : '') + '» وكل فصوله وصوره من هذا الجهاز.', () => deleteProject(id));
      return;
    }
    await selectProject(id);
  });

  $('#chapterList').addEventListener('click', async e => {
    const li = e.target.closest('li[data-id]');
    if (!li) return;
    const id = li.dataset.id;
    if (e.target.closest('[data-act="del-chapter"]')) {
      const c = S.chapters.find(x => x.id === id);
      confirmDialog('حذف الفصل', 'سيُحذف فصل ' + (c ? c.number : '') + ' وكل لوحاته.', () => deleteChapter(id));
      return;
    }
    await selectChapter(id);
  });

  $('#metaFields').addEventListener('change', async e => {
    const el = e.target.closest('[data-f]');
    if (!el) return;
    const f = el.dataset.f, v = el.value;
    const p = curProject(), c = curChapter();
    if (f === 'proj.name' && p) { p.name = v; await saveProject(); renderProjects(); }
    else if (f === 'proj.source' && p) { p.source = v; await saveProject(); renderProjects(); }
    else if (f === 'proj.aspect' && p) { p.aspect = v; await saveProject(); setupCanvas(); drawScene(S.playT); }
    else if (f === 'ch.number' && c) { c.number = v; await saveChapter(); renderChapters(); renderMeta(); }
    else if (f === 'ch.title' && c) { c.title = v; await saveChapter(); renderChapters(); }
    else if (f === 'ch.narration' && c) { c.narration = v; await saveChapter(); }
    else if (f === 'ch.defaultMode' && c) { c.defaultMode = v; await saveChapter(); }
  });

  const body = $('#panelBody');
  body.addEventListener('click', e => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    const id = tr.dataset.id;
    const act = e.target.closest('[data-act]');
    if (act) {
      const a = act.dataset.act;
      if (a === 'del') deletePanel(id);
      else if (a === 'up') movePanel(id, -1);
      else if (a === 'down') movePanel(id, 1);
      return;
    }
    if (e.target.closest('select,input,button')) return;
    selectPanel(id);
  });

  body.addEventListener('input', e => {
    const el = e.target.closest('[data-f]');
    if (!el) return;
    const tr = el.closest('tr[data-id]');
    const c = curChapter();
    if (!tr || !c) return;
    const p = c.panels.find(x => x.id === tr.dataset.id);
    if (!p) return;
    if (el.dataset.f === 'duration') { p.duration = clamp(Number(el.value) || 5, 0.3, 30); learn('duration', p.duration); }
    if (el.dataset.f === 'mode') { p.mode = el.value; learn('mode', p.mode); }
    saveChapter();
    const sum = $('#panelSummary');
    if (sum) sum.textContent = c.panels.length + ' لوحة · المدة الكلية ' + fmtTime(chapterTotal(c));
    if (p.id === S.panelId) renderEditor();
    drawScene(S.playT);
    updateTimeUI();
  });

  body.addEventListener('change', e => {
    const el = e.target.closest('[data-f="mode"]');
    if (el) { const ev = new Event('input', { bubbles: true }); el.dispatchEvent(ev); }
  });

  $('#panelFields').addEventListener('input', async e => {
    const el = e.target.closest('[data-p]');
    if (!el) return;
    const p = curPanel();
    if (!p) return;
    const k = el.dataset.p;
    if (el.type === 'range' || el.type === 'number') {
      p[k] = Number(el.value);
      setOut(el);
    } else p[k] = el.value;
    if (k === 'duration' || k === 'mode') { renderPanels(); }
    if (['duration', 'mode', 'transition', 'zoomStart', 'zoomEnd'].indexOf(k) > -1) learn(k, p[k]);
    await saveChapter();
    drawScene(S.playT);
    updateTimeUI();
  });

  $('#addImagesBtn').onclick = () => {
    if (!curChapter()) { openModal('تنبيه', '<p>أنشئ فصلًا أولًا ثم أضف الصور.</p>'); return; }
    $('#fileInput').click();
  };
  $('#fileInput').addEventListener('change', async e => {
    await addFiles(e.target.files);
    e.target.value = '';
  });
  $('#demoBtn').onclick = addDemoPanels;

  const dz = $('#panelCard');
  ['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => {
    e.preventDefault(); dz.classList.add('drag-over');
  }));
  ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => {
    e.preventDefault(); dz.classList.remove('drag-over');
  }));
  dz.addEventListener('drop', async e => {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) await addFiles(e.dataTransfer.files);
  });

  $('#playBtn').onclick = togglePlay;
  $('#restartBtn').onclick = () => { stopPlay(); S.playT = 0; drawScene(0); updateTimeUI(); };
  $('#scrub').addEventListener('input', e => {
    stopPlay();
    S.playT = Number(e.target.value);
    drawScene(S.playT);
    updateTimeUI();
  });

  $('#proposeRuleBtn').onclick = proposeRules;
  const lc = $('#learnChapterBtn');
  if (lc) lc.onclick = learnFromChapter;
  const sp = $('#splitBtn');
  if (sp) sp.onclick = openSplit;
  $('#ruleList').addEventListener('click', async e => {
    const btn = e.target.closest('[data-rule-act]');
    if (!btn) return;
    const li = btn.closest('li[data-id]');
    if (!li) return;
    const r = S.rules.find(x => x.id === li.dataset.id);
    if (!r) return;
    r.status = btn.dataset.ruleAct === 'approve' ? 'approved' : 'rejected';
    await saveRule(r);
    renderRules();
  });

  $('#exportChapterBtn').onclick = () => {
    const c = curChapter();
    showJSON('تصدير Timeline JSON', chapterJSON(), 'kira-timeline-' + ((c && c.number) || '1') + '.json');
  };
  $('#exportProjectBtn').onclick = () => showJSON('تصدير المشروع كامل', projectJSON(), 'kira-project.json');
  const kd = $('#exportKdenliveBtn');
  if (kd) kd.onclick = () => buildKdenlive().catch(e => openModal('تصدير Kdenlive', '<p>تعذّر التصدير: ' + esc(e.message) + '</p>'));

  // سحب لإعادة الترتيب
  body.addEventListener('pointerdown', e => {
    const h = e.target.closest('.handle');
    if (!h) return;
    const tr = h.closest('tr[data-id]');
    if (!tr) return;
    S.drag = { id: tr.dataset.id };
    tr.classList.add('dragging');
    e.preventDefault();
  });
  document.addEventListener('pointermove', e => {
    if (!S.drag) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const tr = el && el.closest ? el.closest('#panelBody tr[data-id]') : null;
    if (!tr) return;
    const c = curChapter();
    if (!c) return;
    const from = c.panels.findIndex(p => p.id === S.drag.id);
    const to = c.panels.findIndex(p => p.id === tr.dataset.id);
    if (from < 0 || to < 0 || from === to) return;
    const [m] = c.panels.splice(from, 1);
    c.panels.splice(to, 0, m);
    learn('order', 1);
    renderPanels();
    const nt = document.querySelector('#panelBody tr[data-id="' + S.drag.id + '"]');
    if (nt) nt.classList.add('dragging');
    saveChapter();
  });
  document.addEventListener('pointerup', () => {
    if (!S.drag) return;
    S.drag = null;
    renderPanels();
    saveChapter();
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('#modal').hidden) closeModal();
    if (e.code === 'Space' && e.target === document.body) { e.preventDefault(); togglePlay(); }
  });
}

/* ---------------- الإقلاع ---------------- */
async function init() {
  try { await openDB(); }
  catch (err) {
    const el = $('#saveState');
    if (el) { el.textContent = 'تعذّر فتح التخزين المحلي'; el.className = 'chip chip-later'; }
    return;
  }
  await loadAll();
  await loadImageEls(curChapter());
  renderAll();
  wireEvents();
  flashSaved('محفوظ تلقائيًا · IndexedDB');
}

init();

/* =========================================================
   تصدير مشروع Kdenlive (MLT XML + الصور) داخل ZIP
   ========================================================= */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function zipStore(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xFFFF;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;
  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const data = f.data;
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true);
    lh.setUint16(10, dosTime, true);
    lh.setUint16(12, dosDate, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, nameBytes.length, true);
    lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), nameBytes, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true);
    ch.setUint16(12, dosTime, true);
    ch.setUint16(14, dosDate, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, nameBytes.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  let cdSize = 0;
  for (const c of central) cdSize += c.length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

function xmlEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
}

async function buildKdenlive() {
  const pr = curProject(), ch = curChapter();
  if (!pr || !ch || !ch.panels.length) { openModal('تصدير Kdenlive', '<p>افتح فصلًا فيه لوحات الأول.</p>'); return; }
  const FPS = 25;
  const portrait = (pr.aspect === '9:16');
  const W = portrait ? 1080 : 1920, H = portrait ? 1920 : 1080;
  const files = [];
  const producers = [], entries = [];
  let frame = 0;
  for (let i = 0; i < ch.panels.length; i++) {
    const p = ch.panels[i];
    const rec = p.imageId ? await dbReq('images', 'readonly', st => st.get(p.imageId)) : null;
    const durFrames = Math.max(1, Math.round((Number(p.duration) || 5) * FPS));
    const out = durFrames - 1;
    const ext = (rec && rec.type && rec.type.indexOf('png') > -1) ? 'png' : 'jpg';
    const fname = 'images/panel-' + String(i + 1).padStart(3, '0') + '.' + ext;
    if (rec && rec.blob) files.push({ name: fname, data: new Uint8Array(await rec.blob.arrayBuffer()) });
    const imgW = (S.imgEls.get(p.imageId) || {}).width || W;
    const imgH = (S.imgEls.get(p.imageId) || {}).height || H;
    const rect = (prog) => {
      const zs = Number(p.zoomStart) || 1, ze = Number(p.zoomEnd) || 1;
      const z = zs + (ze - zs) * prog;
      const base = p.mode === 'full' ? Math.min(W / imgW, H / imgH) : Math.max(W / imgW, H / imgH);
      const w = Math.round(imgW * base * z), h = Math.round(imgH * base * z);
      const x = Math.round((W - w) / 2 + (Number(p.posX) || 0) / 100 * W);
      const y = Math.round((H - h) / 2 + (Number(p.posY) || 0) / 100 * H);
      return x + ' ' + y + ' ' + w + ' ' + h + ' 1';
    };
    const pid = 'producer' + i;
    const fid = 'filter' + i;
    producers.push(
      '  <producer id="' + pid + '" in="0" out="' + out + '">\n' +
      '    <property name="resource">' + xmlEsc(fname) + '</property>\n' +
      '    <property name="mlt_service">qimage</property>\n' +
      '    <property name="ttl">1</property>\n' +
      '    <property name="kdenlive:duration">' + durFrames + '</property>\n' +
      '    <property name="kdenlive:folderid">-1</property>\n' +
      '    <filter id="' + fid + '" in="0" out="' + out + '">\n' +
      '      <property name="mlt_service">affine</property>\n' +
      '      <property name="transition.rect">0=' + rect(0) + ';' + out + '=' + rect(1) + '</property>\n' +
      '      <property name="transition.distort">0</property>\n' +
      '      <property name="transition.fix_rotate_x">0</property>\n' +
      '      <property name="kdenlive:filter_name">Position and Zoom</property>\n' +
      '    </filter>\n' +
      '  </producer>'
    );
    entries.push('    <entry producer="' + pid + '" in="0" out="' + out + '"/>');
    frame += durFrames;
  }
  const xml =
    '<?xml version="1.0" standalone="no"?>\n' +
    '<mlt LC_NUMERIC="C" version="7.22.0" title="' + xmlEsc(pr.name + ' — ' + (ch.title || 'فصل ' + ch.number)) + '" producer="main_bin">\n' +
    '  <profile description="KIRA ' + W + 'x' + H + ' ' + FPS + ' fps" width="' + W + '" height="' + H + '" progressive="1" sample_aspect_num="1" sample_aspect_den="1" display_aspect_num="' + (portrait ? 9 : 16) + '" display_aspect_den="' + (portrait ? 16 : 9) + '" frame_rate_num="' + FPS + '" frame_rate_den="1" colorspace="709"/>\n' +
    producers.join('\n') + '\n' +
    '  <playlist id="main_bin">\n' +
    '    <property name="kdenlive:docproperties.decimalPoint">.</property>\n' +
    '    <property name="kdenlive:docproperties.version">1.1</property>\n' +
    '    <property name="xml_retain">1</property>\n' +
    '  </playlist>\n' +
    '  <playlist id="playlist0">\n' +
    entries.join('\n') + '\n' +
    '  </playlist>\n' +
    '  <tractor id="tractor0" in="0" out="' + (frame - 1) + '">\n' +
    '    <property name="kdenlive:projectTractor">1</property>\n' +
    '    <track producer="playlist0"/>\n' +
    '  </tractor>\n' +
    '</mlt>\n';
  files.push({ name: 'chapter-' + (ch.number || '1') + '.kdenlive', data: new TextEncoder().encode(xml) });
  const blob = zipStore(files);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'kira-kdenlive-ch' + (ch.number || '1') + '.zip';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 8000);
  window.__lastMlt = xml;
  openModal('تصدير Kdenlive',
    '<p>تم تجهيز ملف ZIP فيه مشروع Kdenlive + ' + (files.length - 1) + ' صورة، والمدة ' + (frame / FPS).toFixed(1) + ' ثانية على ' + FPS + ' إطار/ثانية.</p>' +
    '<p class="hint">فك الـZIP وافتح ملف <b>.kdenlive</b> — الصور مساراتها نسبية جوه نفس المجلد.</p>' +
    '<pre id="mltOut">' + esc(xml.slice(0, 1400)) + '…</pre>',
    '<button class="btn btn-primary btn-sm" id="dlMlt">تنزيل تاني</button>');
  const dl = $('#dlMlt');
  if (dl) dl.onclick = () => { a.click(); };
}

/* =========================================================
   محرّك التعلّم من عرض كيرا: يسجّل قراراته ويطبّقها تلقائيًا
   ========================================================= */
function prof(p) {
  if (!p.profile) p.profile = { edits: 0, durations: {}, modes: {}, transitions: {}, zoomEnds: [], zoomStarts: [], order: 0 };
  const pf = p.profile;
  if (!pf.durations) pf.durations = {};
  if (!pf.modes) pf.modes = {};
  if (!pf.transitions) pf.transitions = {};
  if (!pf.zoomEnds) pf.zoomEnds = [];
  if (!pf.zoomStarts) pf.zoomStarts = [];
  return pf;
}
function topKey(o) {
  let best = null, n = -1;
  Object.keys(o || {}).forEach(k => { if (o[k] > n) { n = o[k]; best = k; } });
  return best;
}
async function learn(field, value) {
  const p = curProject();
  if (!p) return;
  const pf = prof(p);
  if (field === 'duration') { const k = String(Math.round(Number(value) * 2) / 2); pf.durations[k] = (pf.durations[k] || 0) + 1; }
  else if (field === 'mode') pf.modes[value] = (pf.modes[value] || 0) + 1;
  else if (field === 'transition') pf.transitions[value] = (pf.transitions[value] || 0) + 1;
  else if (field === 'zoomEnd') { pf.zoomEnds.push(Number(value)); if (pf.zoomEnds.length > 60) pf.zoomEnds.shift(); }
  else if (field === 'zoomStart') { pf.zoomStarts.push(Number(value)); if (pf.zoomStarts.length > 60) pf.zoomStarts.shift(); }
  else if (field === 'order') pf.order = (pf.order || 0) + 1;
  pf.edits = (pf.edits || 0) + 1;
  await saveProject();
  renderLearn();
}
function styleOf(p) {
  const pf = (p && p.profile) || {};
  const avg = a => (a && a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const zs = avg(pf.zoomStarts), ze = avg(pf.zoomEnds);
  return {
    edits: pf.edits || 0,
    duration: topKey(pf.durations) != null ? Number(topKey(pf.durations)) : null,
    mode: topKey(pf.modes) || null,
    transition: topKey(pf.transitions) || null,
    zoomStart: zs != null ? Math.round(zs * 100) / 100 : 1,
    zoomEnd: ze != null ? Math.round(ze * 100) / 100 : 1.08,
    order: pf.order || 0
  };
}
function applyStyle(ch, st) {
  let n = 0;
  ch.panels.forEach(p => {
    if (st.duration) p.duration = st.duration;
    if (st.mode) p.mode = st.mode;
    if (st.transition) p.transition = st.transition;
    p.zoomStart = st.zoomStart || 1;
    p.zoomEnd = st.zoomEnd || 1.08;
    n++;
  });
  return n;
}
function showBanner(text, onUndo) {
  const b = $('#banner');
  if (!b) return;
  b.hidden = false;
  b.innerHTML = '<span class="banner-text">' + esc(text) + '</span>' +
    (onUndo ? '<button class="btn btn-sm" id="bannerUndo">تراجع</button>' : '') +
    '<button class="btn btn-ghost btn-sm" id="bannerClose">✕</button>';
  const c = $('#bannerClose'); if (c) c.onclick = () => { b.hidden = true; };
  const u = $('#bannerUndo'); if (u) u.onclick = async () => { await onUndo(); b.hidden = true; };
  clearTimeout(showBanner._t);
  showBanner._t = setTimeout(() => { b.hidden = true; }, 20000);
}
async function autoApplyStyle(ch) {
  const p = curProject();
  if (!p || !ch || !ch.panels.length) return false;
  const st = styleOf(p);
  if (st.edits < 5) return false;
  const snap = ch.panels.map(x => ({ id: x.id, duration: x.duration, mode: x.mode, transition: x.transition, zoomStart: x.zoomStart, zoomEnd: x.zoomEnd }));
  const n = applyStyle(ch, st);
  await saveChapter();
  showBanner('طبّقت طريقتك على ' + n + ' لوحة — مدة ' + (st.duration || '—') + 'ث · ' +
    (MODES[st.mode] || '—') + ' · انتقال ' + (TRANS[st.transition] || '—') + ' · تكبير حتى ' + st.zoomEnd + '×',
    async () => {
      snap.forEach(s => { const q = ch.panels.find(x => x.id === s.id); if (q) Object.assign(q, s); });
      await saveChapter(); renderAll();
    });
  return true;
}
async function learnFromChapter() {
  const ch = curChapter(), p = curProject();
  if (!ch || !p || !ch.panels.length) { openModal('تعلّم من عرضي', '<p>افتح فصلًا فيه لوحات الأول.</p>'); return; }
  const pf = prof(p);
  ch.panels.forEach(x => {
    const k = String(Math.round((Number(x.duration) || 5) * 2) / 2);
    pf.durations[k] = (pf.durations[k] || 0) + 1;
    pf.modes[x.mode] = (pf.modes[x.mode] || 0) + 1;
    pf.transitions[x.transition] = (pf.transitions[x.transition] || 0) + 1;
    pf.zoomEnds.push(Number(x.zoomEnd) || 1.08);
    pf.zoomStarts.push(Number(x.zoomStart) || 1);
    pf.edits = (pf.edits || 0) + 1;
  });
  await saveProject();
  renderLearn();
  const st = styleOf(p);
  showBanner('اتعلّمت من ' + ch.panels.length + ' لوحة في «' + (ch.title || 'فصل ' + ch.number) + '» — هطبّقها على الفصل الجاي');
  openModal('تعلّم من عرضي',
    '<p>سجّلت قراراتك في ' + ch.panels.length + ' لوحة وحوّلتها لقواعد:</p>' +
    '<ul style="margin:8px 18px;font-size:13px;line-height:2">' +
    '<li>مدة اللوحة: <b>' + (st.duration || '—') + ' ثانية</b></li>' +
    '<li>طريقة العرض: <b>' + (MODES[st.mode] || '—') + '</b></li>' +
    '<li>الانتقال: <b>' + (TRANS[st.transition] || '—') + '</b></li>' +
    '<li>التكبير: من <b>' + st.zoomStart + '×</b> إلى <b>' + st.zoomEnd + '×</b></li>' +
    '<li>عدد قراراتك المسجّلة: <b>' + st.edits + '</b></li></ul>' +
    '<p class="hint">أي فصل جديد تستورده هياخد القواعد دي تلقائيًا، وتقدر تعدّل بعدها.</p>');
}
function renderLearn() {
  const box = $('#learnStatus');
  if (!box) return;
  const p = curProject();
  if (!p) { box.innerHTML = '<span class="hint">اختر مشروعًا.</span>'; return; }
  const st = styleOf(p);
  if (st.edits < 5) {
    box.innerHTML = '<div class="hint">لسه بتعلّم — سجّلت <b>' + st.edits + '</b> قرار. عدّل مدة/طريقة عرض/انتقال في ٥ لوحات على الأقل، أو اضغط «تعلّم من هذا الفصل».</div>';
    return;
  }
  box.innerHTML =
    '<div class="learn-grid">' +
    '<div><small>مدة اللوحة</small><b>' + (st.duration || '—') + ' ث</b></div>' +
    '<div><small>طريقة العرض</small><b>' + (MODES[st.mode] || '—') + '</b></div>' +
    '<div><small>الانتقال</small><b>' + (TRANS[st.transition] || '—') + '</b></div>' +
    '<div><small>التكبير</small><b>' + st.zoomStart + '× → ' + st.zoomEnd + '×</b></div>' +
    '</div>' +
    '<div class="hint">اتعلّمت من <b>' + st.edits + '</b> قرار' + (st.order ? ' + ' + st.order + ' إعادة ترتيب' : '') + '.</div>';
}

/* =========================================================
   تقسيم يدوي للصورة الطويلة — كيرا هو اللي يحدد خطوط القطع
   ========================================================= */
let splitState = null;

function openSplit() {
  const p = curPanel();
  if (!p || !p.imageId) { openModal('تقسيم يدوي', '<p>اختر لوحة فيها صورة الأول.</p>'); return; }
  const img = S.imgEls.get(p.imageId);
  if (!img || !img.width) { openModal('تقسيم يدوي', '<p>الصورة لسه بتتحمّل — جرّب تاني بعد لحظة.</p>'); return; }
  splitState = { panelId: p.id, lines: [50] };
  renderSplitModal();
}

function renderSplitModal() {
  const p = curPanel();
  const url = imgUrl(p.imageId);
  openModal('تقسيم يدوي — ' + (p.name || 'لوحة'),
    '<div class="split-wrap" id="splitWrap">' +
    '<img class="split-img" id="splitImg" src="' + url + '" alt="">' +
    splitState.lines.map((v, i) => '<div class="split-line" data-i="' + i + '" style="top:' + v + '%"><span class="split-knob">≡</span></div>').join('') +
    '</div>' +
    '<div class="hint">اسحب الخطوط بإيدك (أو بالماوس) لتحديد مواضع القطع. كل خط = قطع واحد.</div>',
    '<button class="btn btn-sm" id="splitAdd">＋ خط قطع</button>' +
    '<button class="btn btn-primary btn-sm" id="splitApply">قسّم إلى ' + (splitState.lines.length + 1) + ' لوحة</button>' +
    '<button class="btn btn-ghost btn-sm" id="splitCancel">إلغاء</button>');
  wireSplit();
}

function wireSplit() {
  const wrap = $('#splitWrap');
  if (!wrap) return;
  let drag = null;
  wrap.addEventListener('pointerdown', e => {
    const line = e.target.closest('.split-line');
    if (!line) return;
    drag = { i: Number(line.dataset.i), line };
    line.setPointerCapture && line.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  wrap.addEventListener('pointermove', e => {
    if (!drag) return;
    const r = wrap.getBoundingClientRect();
    let pct = ((e.clientY - r.top) / r.height) * 100;
    pct = Math.max(1, Math.min(99, pct));
    splitState.lines[drag.i] = Math.round(pct * 10) / 10;
    drag.line.style.top = pct + '%';
  });
  const end = () => { if (drag) { drag = null; } };
  wrap.addEventListener('pointerup', end);
  wrap.addEventListener('pointercancel', end);
  const add = $('#splitAdd');
  if (add) add.onclick = () => {
    const last = splitState.lines.length ? Math.max.apply(null, splitState.lines) : 0;
    splitState.lines.push(Math.min(96, Math.round((last + 25) * 10) / 10));
    renderSplitModal();
  };
  const cancel = $('#splitCancel');
  if (cancel) cancel.onclick = () => { splitState = null; closeModal(); };
  const apply = $('#splitApply');
  if (apply) apply.onclick = () => applySplit();
}

async function applySplit() {
  const p = curPanel(), c = curChapter();
  if (!p || !c) return;
  const img = S.imgEls.get(p.imageId);
  if (!img) return;
  const cuts = [0].concat(splitState.lines.slice().sort((a, b) => a - b).map(v => Math.round(v / 100 * img.height)), [img.height]);
  const idx = c.panels.findIndex(x => x.id === p.id);
  const made = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const y0 = cuts[i], y1 = cuts[i + 1];
    const h = y1 - y0;
    if (h < 20) continue;
    const cv = document.createElement('canvas');
    cv.width = img.width; cv.height = h;
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, y0, img.width, h, 0, 0, img.width, h);
    const blob = await new Promise(r => cv.toBlob(b => r(b), 'image/jpeg', 0.9));
    const imageId = uid('img');
    await dbPut('images', { id: imageId, name: (p.name || 'لوحة') + ' · جزء ' + (i + 1), type: 'image/jpeg', blob, at: Date.now() });
    const np = Object.assign({}, p, { id: uid('panel'), imageId, name: (p.name || 'لوحة') + ' · ' + (i + 1) });
    made.push(np);
  }
  if (!made.length) { closeModal(); return; }
  c.panels.splice(idx, 1, ...made);
  S.panelId = made[0].id;
  splitState = null;
  closeModal();
  await saveChapter();
  await loadImageEls(c);
  renderAll();
  showBanner('قسّمت اللوحة يدويًا إلى ' + made.length + ' لوحة');
}

/* ---------------- إنتاج الفيديو (worker → GitHub Actions) ---------------- */
const RENDER_API = 'https://kira-render.smartalarm-kira.workers.dev';
let renderPollTimer = null;

function renderSet(status, pct) {
  const st = document.getElementById('renderStatus');
  const bar = document.querySelector('#renderBar > i');
  if (st) st.textContent = status;
  if (bar) bar.style.width = Math.max(0, Math.min(100, pct)) + '%';
}

async function buildRenderZip(variant, withAudio, onProgress) {
  const p = curProject(), c = curChapter();
  if (!p || !c || !c.panels.length) throw new Error('افتح فصلًا فيه لوحات الأول.');
  const voiceSel = document.getElementById('renderVoice');
  const voiceId = (voiceSel && voiceSel.value) || 'ar-EG-ShakirNeural';
  const files = [], panels = [];
  let i = 0;
  for (const x of c.panels) {
    i++;
    const rec = x.imageId ? await dbReq('images', 'readonly', st => st.get(x.imageId)) : null;
    if (!rec || !rec.blob) throw new Error('صورة اللوحة ' + i + ' مش موجودة على الجهاز.');
    const isPng = (rec.type || '').includes('png');
    const name = 'images/p' + String(i).padStart(3, '0') + (isPng ? '.png' : '.jpg');
    files.push({ name, data: new Uint8Array(await rec.blob.arrayBuffer()) });
    panels.push({
      order: i,
      file: name,
      voice: withAudio ? String(x.voice || '').trim() : '',
      voiceId: voiceId,
      duration: Number(x.duration) || 5,
      mode: x.mode || 'full',
      zoomStart: Number(x.zoomStart) || 1,
      zoomEnd: Number(x.zoomEnd) || 1,
      posX: Number(x.posX) || 0,
      posY: Number(x.posY) || 0,
      speed: Number(x.speed) || 1,
      transition: x.transition || 'fade'
    });
    if (onProgress) onProgress(i, c.panels.length);
  }
  const tl = {
    render: 1, variant,
    fps: 25, width: 1920, height: 1080,
    chapter: { number: Number(c.number) || 1, title: c.title || '' },
    panels
  };
  files.unshift({ name: 'timeline.json', data: new TextEncoder().encode(JSON.stringify(tl, null, 1)) });
  return zipStore(files);
}

async function videoExists(chapter, variant) {
  const name = 'ch' + chapter + (variant === 'v2' ? '-v2' : '');
  const url = 'https://kiraorganization.github.io/manhwa-studio/renders/' + name + '.mp4?t=' + Date.now();
  try {
    const r = await fetch(url, { method: 'HEAD', cache: 'no-store' });
    return r.ok ? url : null;
  } catch (e) { return null; }
}

async function pollRender(runId, chapter, variant) {
  let tries = 0;
  const tick = async () => {
    tries++;
    let j;
    try {
      const r = await fetch(RENDER_API + '/status?run=' + encodeURIComponent(runId) + '&chapter=' + chapter + '&variant=' + variant, { cache: 'no-store' });
      j = await r.json();
    } catch (e) {
      renderSet('بتابع الرندر… (' + tries + ')', 40 + Math.min(45, tries * 2));
      return;
    }
    if (j.status === 'completed') {
      if (j.conclusion === 'success' && j.videoUrl) {
        clearInterval(renderPollTimer); renderPollTimer = null;
        renderSet('خلص الفيديو ✅ (' + Math.round((j.size || 0) / 1048576) + ' ميجا)', 100);
        const v = document.getElementById('renderVideo');
        const d = document.getElementById('renderDownload');
        v.hidden = false; v.src = j.videoUrl; v.load();
        d.hidden = false; d.href = j.pagesUrl || j.videoUrl; d.target = '_blank'; d.rel = 'noopener';
        const btn = document.getElementById('renderBtn'); if (btn) btn.disabled = false;
      } else {
        clearInterval(renderPollTimer); renderPollTimer = null;
        const alt = await videoExists(chapter, variant);
        if (alt) {
          renderSet('خلص الفيديو ✅ (اتأكدت من الملف المنشور)', 100);
          const v = document.getElementById('renderVideo');
          const d = document.getElementById('renderDownload');
          v.hidden = false; v.src = alt; v.load();
          d.hidden = false; d.href = alt; d.target = '_blank'; d.rel = 'noopener';
        } else {
          renderSet('الرندر فشل (' + (j.conclusion || '?') + '). جرّب تاني أو قلّل اللوحات.', 100);
        }
        const btn = document.getElementById('renderBtn'); if (btn) btn.disabled = false;
      }
      return;
    }
    if (j.status === 'queued') renderSet('دور الرندر في الطابور… (' + tries + ')', 40 + Math.min(20, tries));
    else renderSet('بينفّذ الرندر… (' + tries + ')', 45 + Math.min(45, tries * 1.5));
  };
  await tick();
  if (!renderPollTimer && tries < 200) renderPollTimer = setInterval(tick, 5000);
}

async function startRender() {
  const btn = document.getElementById('renderBtn');
  const variant = (document.getElementById('renderVariant') || {}).value || 'v2';
  const audioBox = document.getElementById('renderAudio');
  const withAudio = audioBox ? !!audioBox.checked : true;
  try {
    if (btn) btn.disabled = true;
    const c = curChapter();
    const chapter = Number((c && c.number) || 1);
    renderSet(withAudio ? 'بجهّز اللوحات (الصوت بيتعمل على السيرفر)…' : 'بجهّز اللوحات…', 5);
    const blob = await buildRenderZip(variant, withAudio, (i, n) => {
      if (i % 5 === 0 || i === n) renderSet('بجهّز اللوحات… ' + i + '/' + n, 5 + Math.round((i / n) * 10));
    });
    renderSet('برفع الفصل (' + (blob.size / 1048576).toFixed(1) + ' ميجا)…', 20);
    const res = await fetch(RENDER_API + '/render', { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: blob });
    const j = await res.json().catch(() => ({}));
    if (!j.ok) throw new Error(j.error === 'upload_failed' ? 'الرفع اترفض من جيت هَب (' + (j.status || '') + ')' : (j.error || 'الرفع فشل'));
    if (!j.run) throw new Error('الرفع تم لكن مفيش رندر بدأ. جرّب تاني.');
    renderSet('بدأ الرندر (run #' + (j.run.number || j.run.id) + ')…', 35);
    await pollRender(j.run.id, chapter, variant);
  } catch (e) {
    renderSet('خطأ: ' + (e && e.message ? e.message : e), 0);
    if (btn) btn.disabled = false;
  }
}

(function wireRenderCard() {
  const btn = document.getElementById('renderBtn');
  if (!btn) return;
  btn.addEventListener('click', () => { startRender(); });
  const sel = document.getElementById('renderVoice');
  if (sel) {
    try {
      const saved = localStorage.getItem('kira_voice');
      if (saved) sel.value = saved;
    } catch (e) { /* ignore */ }
    sel.addEventListener('change', () => {
      try { localStorage.setItem('kira_voice', sel.value); } catch (e) { /* ignore */ }
    });
  }
})();
