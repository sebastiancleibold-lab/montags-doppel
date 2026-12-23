import { MAX_SIDE, loadImage, detectQuad, warp, rotate, applyFilter, canvasToBlob, makeCanvas, extractSignature, alphaToSignature, FILTERS, orderQuad } from './imgproc.js';
import { aiFields, aiSupport, loadModel, isCached, isLoaded, deleteModels, niceError, MODELS } from './ai.js';
import { recognize, analyse, learnTitle, buildName, todayIso, findSignatureSpots, placeSignature, boxFor } from './ocr.js';
import { buildPdf } from './pdf.js';
import * as db from './db.js';
import { loadPdfPages, stampPdf } from './pdfin.js';
import * as drive from './drive.js';
import { getCats, setCats, resetCats, suggestCategory, learn } from './cats.js';

const $ = s => document.querySelector(s);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// ---------- Einstellungen ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem('sc_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('sc_' + k, JSON.stringify(v)); } catch { toast('Einstellung konnte nicht gespeichert werden'); } },
};
const cfg = {
  get sig() { return store.get('sig', null); },          // { url, aspect }
  get color() { return store.get('color', '#14286e'); },
  get city() { return store.get('city', ''); },
  get prefer() { return store.get('prefer', ''); },
  get autoDate() { return store.get('autoDate', true); },
  get filter() { return store.get('filter3', 'gray'); },
  get cam() { return store.get('cam', 'app'); },
  get ai() { return store.get('ai', false); },              // lokale KI-Benennung (Test)
  get aiModel() { return store.get('aiModel', 'standard'); },
};

// ---------- Serie: Rubrik für mehrere Scans fixieren ----------
// { cat, count, last } – endet von selbst nach 2 Stunden ohne Scan
const SERIE_MAX = 2 * 3600 * 1000;
function serie() {
  const s = store.get('serie', null);
  if (s && s.cat && Date.now() - s.last < SERIE_MAX) return s;
  if (s) localStorage.removeItem('sc_serie');
  return null;
}
function startSerie(cat) { const s = serie(); store.set('serie', { cat, count: s && s.cat === cat ? s.count : 0, last: Date.now() }); }
function endSerie() { localStorage.removeItem('sc_serie'); }
function renderSerie() {
  const s = serie();
  const bn = $('#serieBanner');
  bn.classList.toggle('hidden', !s);
  if (s) {
    bn.innerHTML = `<span>🔒</span><span>Serie: alles nach <b>${esc(s.cat)}</b><br><span class="sub">${s.count} ${s.count === 1 ? 'Scan' : 'Scans'} · Automatik pausiert · endet nach 2 Std. ohne Scan</span></span><button id="serieEnd">Beenden</button>`;
    $('#serieEnd').onclick = () => { endSerie(); renderSerie(); toast('Serie beendet – Rubrik wird wieder automatisch gewählt'); };
  }
  $('#camSerie').classList.toggle('hidden', !s);
  if (s) $('#camSerie').textContent = `🔒 Serie: ${s.cat}`;
}
function renderSerieRow() {
  const on = $('#fSerie').checked;
  $('#serieRow').classList.toggle('on', on);
  $('#serieTxt').innerHTML = on ? `Serie <b>${esc($('#fCat').value)}</b> aktiv – nächste Scans landen auch dort` : 'Rubrik für die nächsten Scans <b>beibehalten</b>';
}

// ---------- kleine UI-Helfer ----------
let toastT;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.add('hidden'), ms);
}
function busy(text, frac) {
  const b = $('#busy');
  if (text === false) return b.classList.add('hidden');
  b.classList.remove('hidden'); $('#busyText').textContent = text;
  $('#busyBar').classList.toggle('hidden', frac == null);
  if (frac != null) $('#busyBar i').style.width = Math.round(frac * 100) + '%';
}
const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
function menu(items) {
  return new Promise(res => {
    const box = $('#menuBox'); box.innerHTML = '';
    for (const it of items) {
      const b = document.createElement('button');
      b.innerHTML = (it.icon ? `<svg class="i"><use href="#${it.icon}"/></svg>` : '') + it.label;
      b.onclick = e => { e.stopPropagation(); close(it.run ? it.run() : it.value); }; // run: direkt im Tipp (für Dateiauswahl/Zwischenablage)
      box.appendChild(b);
    }
    const c = document.createElement('button'); c.className = 'cancel'; c.textContent = 'Abbrechen'; c.onclick = () => close(null); box.appendChild(c);
    const m = $('#menu'); m.classList.remove('hidden');
    m.onclick = e => { if (e.target === m) close(null); };
    function close(v) { m.classList.add('hidden'); res(v); }
  });
}
function show(id) {
  for (const v of document.querySelectorAll('.view')) v.classList.toggle('hidden', v.id !== id);
  current = id;
}
let current = 'home';
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Datei-Auswahl als Promise (Kamera / Fotos)
function pickFiles(input) {
  return new Promise(res => {
    input.value = '';
    input.onchange = () => res([...input.files]);
    input.click();
  });
}

// ---------- Dokument im Speicher ----------
let doc = null;   // { id, created, fields, pages: [...] , isNew }
let cur = 0;
let dirty = false;

function newDoc() {
  return { id: uid(), created: Date.now(), fields: null, pages: [], isNew: true };
}

// Bild-Caches (nur die zuletzt benutzte Seite, damit das Handy nicht volläuft)
const srcCache = { id: null, canvas: null };
const warpCache = { key: null, canvas: null };
async function srcCanvas(p) {
  if (srcCache.id === p.id) return srcCache.canvas;
  const c = await loadImage(p.src, 99999);
  srcCache.id = p.id; srcCache.canvas = c;
  return c;
}

async function renderPage(p) {
  const key = p.id + JSON.stringify(p.quad);
  let w = warpCache.key === key ? warpCache.canvas : null;
  if (!w) {
    const s = await srcCanvas(p);
    w = warp(s, p.quad);
    warpCache.key = key; warpCache.canvas = w;
  }
  const out = applyFilter(rotate(w, p.rot), p.filter);
  p.view = await canvasToBlob(out, 'image/jpeg', 0.94);
  p.vw = out.width; p.vh = out.height;
  setUrl(p);
  // Texterkennung gleich im Hintergrund starten; ein anderer Filter ändert die Lage des Texts nicht
  const geo = JSON.stringify([p.quad, p.rot]);
  if (p.ocrGeo !== geo) { p.ocr = null; p.ocrGeo = geo; }
  if (!p.ocr) prefetchOcr(p);
}

// ---------- Texterkennung im Hintergrund ----------
let ocrQueue = Promise.resolve();
function prefetchOcr(p) {
  const v = p.view;
  const job = ocrQueue.then(async () => {
    if (p.view !== v || p.ocr) return; // veraltet oder schon erledigt
    const o = await recognize(v).catch(() => null);
    if (o && p.view === v) p.ocr = o;
  });
  // nicht aufzählbar: ein Promise lässt sich nicht in der Datenbank speichern („object can not be cloned“)
  Object.defineProperty(p, 'ocrJob', { value: job, writable: true, configurable: true, enumerable: false }); ocrQueue = job;
}
function setUrl(p) {
  if (p.url) URL.revokeObjectURL(p.url);
  p.url = URL.createObjectURL(p.view);
}

// ---------- Startseite ----------
let docsCache = [];
async function refreshList() {
  try { docsCache = await db.allDocs(); } catch (e) { docsCache = []; toast('Speicher nicht verfügbar: ' + e.message); }
  docsCache.sort((a, b) => b.updated - a.updated);
  if (catFilter && !docsCache.some(d => d.category === catFilter)) catFilter = '';
  renderCatbar();
  renderList();
  renderSerie();
  const pend = drive.driveConfigured() ? docsCache.filter(d => d.drivePending).length : 0;
  const bn = $('#syncBanner');
  bn.classList.toggle('hidden', !pend);
  bn.textContent = `☁︎ ${pend} ${pend === 1 ? 'Dokument ist' : 'Dokumente sind'} sicher auf dem Gerät gespeichert und ${pend === 1 ? 'wartet' : 'warten'} auf Google Drive – ${drive.hasToken() ? 'jetzt hochladen' : 'tippen zum Anmelden und Hochladen'}`;
}
let catFilter = '';
function renderCatbar() {
  const bar = $('#catbar');
  const used = [...new Set(docsCache.map(d => d.category).filter(Boolean))];
  bar.classList.toggle('hidden', used.length < 2);
  bar.innerHTML = '';
  for (const c of ['', ...getCats().map(c => c.name).filter(n => used.includes(n))]) {
    const b = document.createElement('button');
    b.textContent = c || 'Alle'; b.className = c === catFilter ? 'on' : '';
    b.onclick = () => { catFilter = c; renderCatbar(); renderList(); };
    bar.appendChild(b);
  }
}
function renderList() {
  const q = $('#q').value.trim().toLowerCase();
  const list = $('#list');
  list.innerHTML = '';
  for (const u of list._urls || []) URL.revokeObjectURL(u);
  list._urls = [];
  const items = docsCache.filter(d => (!catFilter || d.category === catFilter)).filter(d => !q || d.name.toLowerCase().includes(q) || (d.text || '').toLowerCase().includes(q));
  // dezenter Zähler: passt sich an gewählte Rubrik und Suche an
  const cnt = $('#docCount');
  cnt.classList.toggle('hidden', !docsCache.length);
  cnt.textContent = `${items.length} ${items.length === 1 ? 'Dokument' : 'Dokumente'}${catFilter ? ` in ${catFilter}` : ''}${q ? ' gefunden' : ''}`;
  if (!docsCache.length) {
    list.innerHTML = `<div class="empty"><b>Noch keine Dokumente</b>Tippe auf „Scannen“, fotografiere ein Blatt und die App schneidet es automatisch zu.</div>`;
    return;
  }
  if (!items.length) { list.innerHTML = `<div class="empty">Nichts gefunden für „${esc(q)}“.</div>`; return; }
  for (const d of items) {
    const el = document.createElement('div');
    el.className = 'doc';
    const url = d.thumb ? URL.createObjectURL(d.thumb) : '';
    if (url) list._urls.push(url);
    let hit = '';
    if (q && !d.name.toLowerCase().includes(q) && d.text) {
      const i = d.text.toLowerCase().indexOf(q);
      const s = d.text.slice(Math.max(0, i - 25), i + q.length + 40).replace(/\s+/g, ' ');
      hit = `<div class="hit">…${esc(s).replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), m => `<mark>${m}</mark>`)}…</div>`;
    }
    const dt = new Date(d.updated).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const pg = d.remote ? 'nur in Drive' : `${d.pages.length} ${d.pages.length === 1 ? 'Seite' : 'Seiten'}`;
    const img = url ? `<img src="${url}" alt="">` : `<div class="noimg"><svg class="i"><use href="#i-pdf"/></svg></div>`;
    el.innerHTML = `${img}<div class="meta"><div class="name">${esc(d.name)}</div><div class="sub">${d.category ? `<span class="tag">${esc(d.category)}</span>` : ''}${pg} · ${dt}${d.drive && !d.remote ? ' · in Drive' : ''}</div>${hit}</div>
      <button class="icon-btn" aria-label="Teilen"><svg class="i"><use href="#i-share"/></svg></button>`;
    el.querySelector('button').onclick = async e => { e.stopPropagation(); const b = await pdfOf(d); if (b) sharePdf(b, d.name); };
    el.onclick = () => openDoc(d.id);
    let pressT;
    el.addEventListener('contextmenu', e => e.preventDefault());
    el.addEventListener('pointerdown', () => { if (!(swipeOpen && swipeOpen.id === d.id)) pressT = setTimeout(() => docMenu(d), 550); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel', 'pointermove']) el.addEventListener(ev, () => clearTimeout(pressT));
    list.appendChild(swipeRow(el, d));
  }
}

// ---------- Nach links wischen: roter Löschknopf (erst der Tipp darauf löscht) ----------
const SWIPE_W = 96;
let swipeOpen = null;     // { id, close } der gerade aufgezogenen Zeile
let swipeAte = false;     // Tipp gehört zur Wischgeste: nicht als Öffnen/Teilen werten
function swipeRow(el, d) {
  const row = document.createElement('div');
  row.className = 'swipe';
  const del = document.createElement('button');
  del.className = 'swipe-del'; del.tabIndex = -1;
  del.setAttribute('aria-label', `${d.name} löschen`);
  del.innerHTML = '<svg class="i"><use href="#i-trash"/></svg><span>Löschen</span>';
  row.append(del, el);
  let x = 0, start = null;
  const move = (nx, anim) => {
    if (!nx && (!anim || !x)) row.classList.remove('show');
    x = nx;
    el.style.transition = anim ? 'transform .2s ease-out' : 'none';
    el.style.transform = nx ? `translateX(${nx}px)` : '';
    if (nx) row.classList.add('show');
  };
  const close = () => { if (swipeOpen && swipeOpen.row === row) swipeOpen = null; del.tabIndex = -1; move(0, true); };
  const open = anim => { swipeOpen = { id: d.id, row, close }; del.tabIndex = 0; move(-SWIPE_W, anim); };
  // Rot erst wieder verstecken, wenn die Zeile ganz zu ist
  el.addEventListener('transitionend', () => { if (!x) row.classList.remove('show'); });
  el.addEventListener('dragstart', e => e.preventDefault());
  el.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button || deleted.has(d.id)) return;
    start = { x: e.clientX, y: e.clientY, x0: x, on: false };
  });
  el.addEventListener('pointermove', e => {
    if (!start || !e.isPrimary) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (!start.on) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dx) <= Math.abs(dy)) { start = null; return; } // senkrecht: Liste scrollt
      start.on = true; start.x += Math.sign(dx) * 10;
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
    }
    const nx = Math.min(0, start.x0 + e.clientX - start.x);
    move(nx < -SWIPE_W ? -SWIPE_W + (nx + SWIPE_W) / 4 : nx, false); // darüber hinaus nur federn
  });
  const end = e => {
    if (!start || !e.isPrimary) return;
    const s = start; start = null;
    if (!s.on) { if (s.x0 && e.type === 'pointerup') { swipeAte = true; close(); } return; } // Tipp auf offene Zeile schließt sie
    swipeAte = true;
    const wasOpen = s.x0 < 0;
    if (e.type === 'pointercancel' ? wasOpen : x < (wasOpen ? -SWIPE_W * 0.7 : -SWIPE_W * 0.4)) open(true); else close();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  del.onclick = async () => {
    if (deleted.has(d.id)) return;
    row.classList.add('busy');
    if (await deleteDoc(d, true)) return;
    row.classList.remove('busy'); close();
  };
  if (deleted.has(d.id)) row.classList.add('busy');
  if (swipeOpen && swipeOpen.id === d.id) open(false); // Liste wurde neu gezeichnet: Zeile bleibt offen
  return row;
}
document.addEventListener('pointerdown', e => {
  swipeAte = false;
  if (swipeOpen && !swipeOpen.row.contains(e.target)) { swipeOpen.close(); swipeAte = true; }
}, true);
$('#list').addEventListener('click', e => { if (swipeAte) { swipeAte = false; e.stopPropagation(); e.preventDefault(); } }, true);

async function docMenu(d) {
  const v = await menu([{ label: 'Öffnen', value: 'open', icon: 'i-crop' }, { label: 'Teilen', value: 'share', icon: 'i-share' }, { label: 'Löschen', value: 'del', icon: 'i-trash' }]);
  if (v === 'open') openDoc(d.id);
  if (v === 'share') { const b = await pdfOf(d); if (b) sharePdf(b, d.name); }
  if (v === 'del') deleteDoc(d);
}
$('#q').addEventListener('input', renderList);

// ---------- Abgleich mit Google Drive ----------
// PDF eines Eintrags; reine Drive-Einträge werden dafür geladen
async function pdfOf(d) {
  if (d.pdf) return d.pdf;
  if (!d.remote) return null;
  const full = await fetchRemote(d);
  return full && full.pdf;
}
// Drive-Datei laden und als normales (PDF-)Dokument lokal ablegen
async function fetchRemote(d) {
  if (!drive.hasToken()) {
    try { await drive.signIn(); } catch (e) { toast('Für Dokumente aus Drive bitte bei Google anmelden: ' + e.message, 4500); return null; }
  }
  busy('Wird aus Google Drive geladen…'); await nextFrame();
  try {
    const blob = await drive.download(d.drive.id);
    const f = new File([blob], d.name, { type: 'application/pdf' });
    const pages = await loadPdfPages(f, (i, n) => busy(`PDF wird geöffnet (Seite ${i}/${n})…`, i / n));
    const tc = await loadImage(pages[0].view, 240);
    const rec = { ...d, remote: false, kind: 'pdf', original: f, srcName: d.name, pdf: blob,
      pages: pages.map((p, i) => ({ ...p, id: uid(), idx: i, marks: [] })),
      text: pages.map(p => (p.ocr ? p.ocr.text : '')).join('\n'), thumb: await canvasToBlob(tc, 'image/jpeg', 0.8),
      fields: { date: (d.name.match(/^(\d{4})(\d{2})(\d{2})_/) || []).slice(1).join('-'), title: d.name.replace(/^\d{8}_|(_\d+_\d{2})?\.pdf$/gi, ''), amount: '' } };
    await db.putDoc(rec);
    busy(false);
    return rec;
  } catch (e) {
    busy(false); toast('Laden aus Drive fehlgeschlagen: ' + e.message, 5000); return null;
  }
}
// Gelöschte Einträge (Dokument- und Drive-ID -> Zeitpunkt), damit ein gleichzeitig laufender Upload oder Abgleich sie nicht zurückholt
const deleted = new Map();
// confirmed: schon bestätigt (Wischen + roter Knopf), sonst wird nachgefragt. Ergebnis: true = gelöscht
async function deleteDoc(d, confirmed = false) {
  if (!confirmed && !confirm(`„${d.name}“ löschen?${d.drive && d.drive.id ? ' Die Datei wird auch in Google Drive in den Papierkorb gelegt.' : ''}`)) return false;
  const signIn = d.drive && d.drive.id && !drive.hasToken() ? drive.signIn() : null; // Popup muss direkt im Tipp starten
  deleted.set(d.id, Date.now());
  let driveId = null, msg = 'Gelöscht';
  try {
    if (signIn) { try { await signIn; } catch (e) { toast('Nicht gelöscht: Bitte bei Google anmelden, damit die Datei auch in Drive gelöscht wird.', 4500); throw e; } }
    const now = await db.getDoc(d.id); // inzwischen im Hintergrund hochgeladen?
    driveId = ((now && now.drive) || d.drive || {}).id || null;
    if (driveId) {
      deleted.set(driveId, Date.now());
      try { await drive.trash(driveId); msg = 'Gelöscht, auch in Google Drive (dort 30 Tage im Papierkorb)'; }
      catch (e) {
        const code = (String(e.message).match(/^Google Drive: (\d+)/) || [])[1];
        if (code === '403') {
          // fremde Datei (nicht von der App hochgeladen): darf die App nicht löschen, wird nur ausgeblendet
          const h = store.get('hiddenDrive', []); h.push(driveId); store.set('hiddenDrive', h);
          msg = 'In Drive bleibt die Datei erhalten (nicht von der App angelegt), in der App ist sie ausgeblendet.';
        } else if (code !== '404') { // 404: in Drive schon weg
          toast(e.auth ? 'Nicht gelöscht: Google-Anmeldung nötig. Bitte nochmal löschen und anmelden.'
            : code ? 'Nicht gelöscht: ' + e.message : 'Nicht gelöscht: Google Drive ist gerade nicht erreichbar. Bitte später nochmal versuchen.', 5000);
          throw e;
        }
      }
    }
    try { await db.deleteDoc(d.id); } catch (e) { toast('Löschen auf dem Gerät fehlgeschlagen: ' + e.message, 5000); throw e; }
  } catch (e) {
    deleted.delete(d.id); if (driveId) deleted.delete(driveId);
    return false;
  }
  if (swipeOpen && swipeOpen.id === d.id) swipeOpen = null;
  toast(msg, msg.length > 20 ? 4000 : 2600);
  await refreshList();
  return true;
}
let syncing = null;
// Liste an Drive angleichen: verschobene/gelöschte Dateien raus, neue rein, Kategorie = Ordner
async function syncDrive({ quiet = true } = {}) {
  if (syncing || !drive.driveConfigured() || !drive.hasToken()) return;
  syncing = (async () => {
    let remote;
    const since = Date.now() - 60000; // Drive-Listen hinken kurz nach
    const gone = id => deleted.get(id) > since;
    try { remote = await drive.listAll(); } catch (e) { if (!quiet) toast('Abgleich fehlgeschlagen: ' + e.message, 4500); return; }
    const byId = new Map(remote.files.map(f => [f.id, f]));
    const hidden = new Set(store.get('hiddenDrive', []));
    const local = await db.allDocs();
    const known = new Set();
    let added = 0, removed = 0, moved = 0;
    for (const d of local) {
      const id = d.drive && d.drive.id;
      if (!id || d.drivePending) continue; // noch nicht hochgeladen: nicht anfassen
      known.add(id);
      if (gone(d.id)) continue;
      const f = byId.get(id);
      if (!f || hidden.has(id)) { await db.deleteDoc(d.id); removed++; continue; }
      const ch = {};
      if (f.category !== (d.category || '')) { ch.category = f.category; moved++; }
      if (f.name !== d.name) ch.name = f.name;
      if (f.folder !== d.drive.folder) ch.drive = { ...d.drive, folder: f.folder };
      if (Object.keys(ch).length) await db.putDoc({ ...d, ...ch });
    }
    for (const f of remote.files) {
      if (known.has(f.id) || hidden.has(f.id) || gone(f.id)) continue;
      await db.putDoc({ id: 'drv_' + f.id, remote: true, kind: 'pdf', name: f.name, category: f.category, created: f.modified, updated: f.modified,
        drive: { id: f.id, folder: f.folder }, drivePending: false, pages: [], text: '' });
      added++;
    }
    // Kategorien = genau die Unterordner von Scanner/ in Drive (Stichwörter gleichnamiger Kategorien bleiben erhalten).
    // Nur Kategorien noch nicht hochgeladener Scans bleiben zusätzlich stehen, bis ihr Ordner beim Upload angelegt ist.
    const old = getCats();
    const keep = new Set((await db.allDocs()).filter(d => d.drivePending && d.category).map(d => d.category));
    const names = [...new Set([...Object.keys(remote.folders), ...keep])].sort((a, b) => a.localeCompare(b, 'de'));
    const next = names.map(n => old.find(c => c.name === n) || { name: n, kw: '' });
    const newCat = JSON.stringify(next) !== JSON.stringify(old);
    if (newCat) { setCats(next); if (!$('#settings').classList.contains('hidden')) renderCatList(); }
    if (added || removed || moved || newCat) await refreshList();
    if (!quiet) toast(added || removed || moved ? `Mit Drive abgeglichen: ${added} neu, ${removed} entfernt, ${moved} verschoben` : 'Alles auf dem Stand von Google Drive');
  })();
  try { await syncing; } finally { syncing = null; }
}

async function openDoc(id) {
  let d = await db.getDoc(id);
  if (!d) return;
  if (d.remote) d = await fetchRemote(d);
  if (!d) return;
  doc = { ...d, isNew: false };
  doc.pages = d.pages.map(p => ({ ...p }));
  doc.pages.forEach(setUrl);
  cur = 0; dirty = false;
  openEdit();
}

// ---------- Aufnehmen / Importieren ----------
async function addFromCamera() {
  // eigene Kamera in der App: kein „Foto benutzen“-Schritt von iOS
  if (cfg.cam === 'app' && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    const r = await cameraUI();
    if (r && r.canvas) return addFiles([r.canvas], false);
    if (r && r.files) { if (r.files.length) await addFiles(r.files, false); else back(); return; }
    return back();
  }
  const files = await pickFiles($('#inCam'));
  if (files.length) await addFiles(files, false);
  function back() { if (doc && doc.pages.length) openEdit(); else { doc = null; show('home'); } }
}

// Kamera-Stream eine Weile offen halten: iOS fragt sonst bei jedem neuen Zugriff erneut nach der Erlaubnis
let camStream = null, camIdle = null;
function camLive() { return camStream && camStream.getVideoTracks().some(t => t.readyState === 'live'); }
function stopCam() { clearTimeout(camIdle); camIdle = null; if (camStream) camStream.getTracks().forEach(t => t.stop()); camStream = null; }
function parkCam() { clearTimeout(camIdle); camIdle = setTimeout(stopCam, 3 * 60 * 1000); }
document.addEventListener('visibilitychange', () => { if (document.hidden) stopCam(); });
function getCam() {
  clearTimeout(camIdle);
  if (camLive()) return Promise.resolve(camStream);
  return navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 4096 }, height: { ideal: 3072 } } })
    .then(s => (camStream = s));
}

// Live-Kamera mit Blatterkennung; liefert { canvas } oder { files } (Fotos/Systemkamera) oder null
function cameraUI() {
  return new Promise(resolve => {
    show('camera');
    renderSerie();
    const video = $('#camVideo'), svg = $('#camSvg'), stage = $('#camStage');
    let stream = null, timer = null, done = false;
    $('#camHint').textContent = 'Kamera wird gestartet…';
    $('#camShutter').disabled = true;
    const finish = v => {
      if (done) return; done = true;
      clearInterval(timer);
      video.pause(); video.srcObject = null; svg.innerHTML = '';
      if (stream) parkCam();
      resolve(v);
    };
    getCam()
      .then(async s => {
        if (done) { parkCam(); return; }
        stream = s; video.srcObject = s;
        await video.play().catch(() => {});
        $('#camShutter').disabled = false;
        $('#camHint').textContent = 'Blatt ins Bild halten und auslösen.';
        const small = makeCanvas(1, 1);
        timer = setInterval(() => {
          if (!video.videoWidth) return;
          const k = 480 / Math.max(video.videoWidth, video.videoHeight);
          small.width = Math.round(video.videoWidth * k); small.height = Math.round(video.videoHeight * k);
          small.getContext('2d').drawImage(video, 0, 0, small.width, small.height);
          const q = detectQuad(small);
          const W = stage.clientWidth, H = stage.clientHeight;
          const sc = Math.min(W / small.width, H / small.height), ox = (W - small.width * sc) / 2, oy = (H - small.height * sc) / 2;
          svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
          svg.innerHTML = q ? `<polygon points="${q.map(p => (ox + p.x * sc) + ',' + (oy + p.y * sc)).join(' ')}"/>` : '';
        }, 450);
      })
      .catch(() => {
        $('#camHint').textContent = 'Kein Zugriff auf die Kamera. Bitte „Systemkamera“ oder „Fotos“ nutzen, oder den Kamerazugriff in den Einstellungen erlauben.';
        $('#camSys').classList.remove('hidden');
      });
    $('#camShutter').onclick = () => {
      if (!video.videoWidth) return;
      const k = Math.min(1, MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
      const c = makeCanvas(video.videoWidth * k, video.videoHeight * k);
      const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
      g.drawImage(video, 0, 0, c.width, c.height);
      finish({ canvas: c });
    };
    $('#camCancel').onclick = () => finish(null);
    $('#camPhotos').onclick = () => { const p = pickFiles($('#inImp')); finish({ filesP: p }); };
    $('#camSys').onclick = () => { const p = pickFiles($('#inCam')); finish({ filesP: p }); };
  }).then(async v => {
    if (!(v && v.filesP)) return v;
    if (doc && doc.pages.length) openEdit(); else show('home'); // während der Dateiauswahl nicht im Kamerabild hängen bleiben
    return { files: await v.filesP };
  });
}
async function addFromImport() {
  const files = await pickFiles($('#inImp'));
  if (files.length) await addFiles(files, false);
}
async function addFiles(files, askCrop) {
  if (!doc) { doc = newDoc(); cur = 0; dirty = false; }
  for (let i = 0; i < files.length; i++) {
    busy(files.length > 1 ? `Seite ${i + 1} von ${files.length} wird erkannt…` : 'Blatt wird erkannt…');
    await nextFrame();
    let c;
    try { c = files[i] instanceof HTMLCanvasElement ? files[i] : await loadImage(files[i]); } catch { busy(false); toast('Bild konnte nicht geöffnet werden'); continue; }
    const detected = detectQuad(c);
    const quad = detected || fullQuad(c);
    busy(false);
    let finalQuad = quad, rot = 0;
    if (!detected && !askCrop) setTimeout(() => toast('Kein Blatt erkannt, ganzes Foto genommen. Über „Zuschneiden“ anpassen.', 4000), 300);
    if (askCrop) {
      const r = await cropUI(c, quad, { detected: !!detected });
      if (!r) { if (!doc.pages.length) { doc = null; show('home'); } else openEdit(); return; }
      finalQuad = r.quad; rot = r.rot;
    }
    busy('Seite wird aufbereitet…'); await nextFrame();
    const p = { id: uid(), src: await canvasToBlob(c, 'image/jpeg', 0.95), sw: c.width, sh: c.height, quad: finalQuad, rot, filter: cfg.filter, marks: [] };
    srcCache.id = p.id; srcCache.canvas = c;
    await renderPage(p);
    doc.pages.push(p);
    cur = doc.pages.length - 1;
    dirty = true;
  }
  busy(false);
  openEdit();
}
async function addFromPdf(filesPromise) {
  const files = await (filesPromise || pickFiles($('#inPdf')));
  if (!files || !files.length) return;
  const f = files[0];
  busy('PDF wird geöffnet…'); await nextFrame();
  try {
    const pages = await loadPdfPages(f, (i, n) => busy(`PDF wird geöffnet (Seite ${i}/${n})…`, i / n));
    doc = { id: uid(), created: Date.now(), fields: null, kind: 'pdf', original: f, srcName: f.name, isNew: true,
      pages: pages.map((p, i) => ({ ...p, id: uid(), idx: i, marks: [] })) };
    doc.pages.forEach(setUrl);
    cur = 0; dirty = true;
    busy(false);
    openEdit();
  } catch (e) {
    busy(false); doc = null;
    toast('PDF konnte nicht geöffnet werden: ' + e.message, 5000);
  }
}
// PDF aus der Zwischenablage (vom iOS-Kurzbefehl als Base64-Text kopiert)
async function pdfFromClipboard(textPromise) {
  let text;
  try { text = await textPromise; } catch { toast('Kein Zugriff auf die Zwischenablage. Bitte bei „Einfügen“ tippen.', 4000); return null; }
  text = (text || '').trim();
  let name = 'Dokument.pdf';
  const m = text.match(/^SCANPDF\|([^|]*)\|/);
  if (m) { name = m[1] || name; text = text.slice(m[0].length); }
  text = text.replace(/\s+/g, '').replace(/^data:application\/pdf;base64,/, '');
  if (!/^JVBER/.test(text)) { toast('In der Zwischenablage ist kein PDF. Erst den Kurzbefehl „In Scanner“ im Teilen-Menü ausführen.', 5000); return null; }
  try {
    const bin = atob(text), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if (!/\.pdf$/i.test(name)) name += '.pdf';
    return [new File([bytes], name, { type: 'application/pdf' })];
  } catch { toast('PDF in der Zwischenablage ist beschädigt'); return null; }
}
async function pdfMenu() {
  const v = await menu([
    { label: 'Aus Zwischenablage (Kurzbefehl)', icon: 'i-pdf', run: () => ({ clip: navigator.clipboard && navigator.clipboard.readText ? navigator.clipboard.readText() : Promise.reject() }) },
    { label: 'Aus Dateien wählen', icon: 'i-img', run: () => ({ files: pickFiles($('#inPdf')) }) },
  ]);
  if (!v) return;
  doc = null;
  if (v.clip) addFromPdf(pdfFromClipboard(v.clip));
  else addFromPdf(v.files);
}
const fullQuad = c => [{ x: 0, y: 0 }, { x: c.width, y: 0 }, { x: c.width, y: c.height }, { x: 0, y: c.height }];

// ---------- Zuschneiden ----------
function cropUI(canvas, quad, { detected = true, title = 'Ecken anpassen', hint } = {}) {
  return new Promise(resolve => {
    show('crop');
    $('#cropTitle').textContent = title;
    $('#cropHint').textContent = hint || (detected ? 'Blatt erkannt. Ecken bei Bedarf verschieben.' : 'Kein Blatt erkannt. Ecken bitte auf die Blattecken ziehen.');
    const stage = $('#cropStage'), cv = $('#cropCanvas'), svg = $('#cropSvg'), loupe = $('#loupe');
    let q = quad.map(p => ({ ...p })), rot = 0, auto = q;
    let scale = 1, ox = 0, oy = 0;
    const isFull = () => q.every((p, i) => { const f = fullQuad(canvas)[i]; return Math.abs(p.x - f.x) < 2 && Math.abs(p.y - f.y) < 2; });
    function layout() {
      const W = stage.clientWidth - 40, H = stage.clientHeight - 40;
      scale = Math.min(W / canvas.width, H / canvas.height);
      const dw = Math.round(canvas.width * scale), dh = Math.round(canvas.height * scale);
      ox = Math.round((stage.clientWidth - dw) / 2); oy = Math.round((stage.clientHeight - dh) / 2);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.width = dw * dpr; cv.height = dh * dpr;
      Object.assign(cv.style, { left: ox + 'px', top: oy + 'px', width: dw + 'px', height: dh + 'px' });
      const g = cv.getContext('2d'); g.imageSmoothingQuality = 'high';
      g.drawImage(canvas, 0, 0, cv.width, cv.height);
      Object.assign(svg.style, { left: 0, top: 0, width: stage.clientWidth + 'px', height: stage.clientHeight + 'px' });
      svg.setAttribute('viewBox', `0 0 ${stage.clientWidth} ${stage.clientHeight}`);
      draw();
    }
    const toScreen = p => ({ x: ox + p.x * scale, y: oy + p.y * scale });
    function draw() {
      const s = q.map(toScreen);
      svg.innerHTML = `<polygon class="poly" points="${s.map(p => p.x + ',' + p.y).join(' ')}"/>` +
        s.map((p, i) => `<circle class="h" cx="${p.x}" cy="${p.y}" r="11"/><circle class="hit" data-i="${i}" cx="${p.x}" cy="${p.y}" r="30"/>`).join('');
      $('#cropFull').textContent = isFull() ? 'Automatisch' : 'Ganzes Bild';
    }
    let drag = -1, start = null;
    svg.onpointerdown = e => {
      const i = e.target.dataset && e.target.dataset.i;
      if (i == null) return;
      drag = +i; svg.setPointerCapture(e.pointerId);
      start = { x: e.clientX, y: e.clientY, p: { ...q[drag] } };
      loupe.classList.remove('hidden');
      updLoupe();
    };
    svg.onpointermove = e => {
      if (drag < 0) return;
      q[drag] = {
        x: Math.min(canvas.width, Math.max(0, start.p.x + (e.clientX - start.x) / scale)),
        y: Math.min(canvas.height, Math.max(0, start.p.y + (e.clientY - start.y) / scale)),
      };
      draw(); updLoupe();
    };
    svg.onpointerup = svg.onpointercancel = () => { drag = -1; loupe.classList.add('hidden'); };
    function updLoupe() {
      const p = q[drag], g = loupe.getContext('2d'), Z = 3.2 / scale * (240 / 120) / 2;
      const sp = toScreen(p);
      loupe.style.left = sp.x < stage.clientWidth / 2 ? (stage.clientWidth - 132) + 'px' : '12px';
      const r = 120 / (scale * 3.2) * 2;
      g.fillStyle = '#000'; g.fillRect(0, 0, 240, 240);
      g.drawImage(canvas, p.x - r / 2, p.y - r / 2, r, r, 0, 0, 240, 240);
      g.strokeStyle = '#6d93ff'; g.lineWidth = 3;
      g.beginPath(); g.moveTo(120, 95); g.lineTo(120, 145); g.moveTo(95, 120); g.lineTo(145, 120); g.stroke();
      void Z;
    }
    const ro = new ResizeObserver(layout); ro.observe(stage);
    function done(v) {
      ro.disconnect(); svg.onpointerdown = svg.onpointermove = svg.onpointerup = null;
      $('#cropOk').onclick = $('#cropCancel').onclick = $('#cropFull').onclick = $('#cropRotate').onclick = null;
      resolve(v);
    }
    $('#cropOk').onclick = () => done({ quad: orderQuad(q), rot });
    $('#cropCancel').onclick = () => done(null);
    $('#cropFull').onclick = () => {
      if (isFull()) { const d = detectQuad(canvas); q = (d || auto).map(p => ({ ...p })); if (!d) toast('Kein Blatt erkannt'); }
      else q = fullQuad(canvas);
      draw();
    };
    $('#cropRotate').onclick = () => { rot = (rot + 1) % 4; toast(rot ? `Wird nach dem Zuschneiden um ${rot * 90}° gedreht` : 'Keine Drehung', 1600); };
    layout();
  });
}

// ---------- Bearbeiten ----------
function openEdit() {
  show('edit');
  const isPdf = doc.kind === 'pdf';
  $('#editTitle').textContent = doc.isNew ? (isPdf ? doc.srcName : 'Neuer Scan') : (doc.name || 'Dokument');
  for (const id of ['#filters', '#tCrop', '#tRot', '#tDel']) $(id).classList.toggle('hidden', isPdf);
  renderFilters();
  renderEditPage();
  renderThumbs();
}
function renderFilters() {
  const box = $('#filters'); box.innerHTML = '';
  const p = doc.pages[cur];
  for (const f of FILTERS) {
    const b = document.createElement('button');
    b.className = 'chip' + (p && p.filter === f.id ? ' on' : '');
    b.textContent = f.name;
    b.onclick = async () => {
      if (!p || p.filter === f.id) return;
      busy('Filter wird angewendet…'); await nextFrame();
      p.filter = f.id; await renderPage(p); busy(false); dirty = true;
      renderFilters(); renderEditPage(); renderThumbs();
    };
    box.appendChild(b);
  }
}
function pageBox(p, wrap) {
  const W = wrap.clientWidth, H = wrap.clientHeight;
  const s = Math.min(W / p.vw, H / p.vh);
  const box = document.createElement('div');
  box.className = 'pagebox';
  box.style.width = Math.floor(p.vw * s) + 'px';
  box.style.height = Math.floor(p.vh * s) + 'px';
  box.innerHTML = `<img src="${p.url}" alt="" draggable="false">`;
  wrap.innerHTML = ''; wrap.appendChild(box);
  return { box, dispH: Math.floor(p.vh * s) };
}
function renderEditPage() {
  const wrap = $('#pageWrap');
  const p = doc.pages[cur];
  if (!p) { wrap.innerHTML = ''; return; }
  const { box, dispH } = pageBox(p, wrap);
  for (const m of p.marks) box.appendChild(markEl(m, dispH, color()));
  if (zoom.id !== p.id) zoom = { id: p.id, s: 1, tx: 0, ty: 0 };
  zoom.box = box; zoom.bw = box.offsetWidth; zoom.bh = box.offsetHeight;
  applyZoom();
}

// ---------- Zoom in der Seitenansicht (zwei Finger aufziehen, Doppeltippen) ----------
// Die Seite wird wirklich größer gezeichnet (Breite/Höhe statt CSS-Skalierung), damit sie auf dem iPhone scharf bleibt.
let zoom = { id: null, s: 1, tx: 0, ty: 0 };
const ZMAX = 8;
function applyZoom() {
  const z = zoom, box = z.box, wrap = $('#pageWrap');
  if (!box || !box.isConnected) return;
  const W = wrap.clientWidth, H = wrap.clientHeight;
  if (z.s <= 1.001) {
    z.s = 1; z.tx = 0; z.ty = 0;
    box.style.position = ''; box.style.left = ''; box.style.top = '';
    box.style.width = z.bw + 'px'; box.style.height = z.bh + 'px';
  } else {
    const w = z.bw * z.s, h = z.bh * z.s;
    // verschieben nur so weit, dass kein unnötiger Rand entsteht
    z.tx = w > W ? Math.min(0, Math.max(W - w, z.tx)) : (W - w) / 2;
    z.ty = h > H ? Math.min(0, Math.max(H - h, z.ty)) : (H - h) / 2;
    box.style.position = 'absolute'; box.style.left = z.tx + 'px'; box.style.top = z.ty + 'px';
    box.style.width = w + 'px'; box.style.height = h + 'px';
  }
  const p = doc && doc.pages[cur];
  if (p) box.querySelectorAll('.mark.txt').forEach((el, i) => {
    const m = p.marks.filter(m => m.type !== 'sig')[i]; if (m) el.style.fontSize = m.size * box.offsetHeight + 'px';
  });
  const pill = $('#zoomPill');
  pill.classList.toggle('hidden', z.s === 1);
  pill.textContent = Math.round(z.s * 100) + ' %  ✕';
}
// aktuelle Lage der Seite (linke obere Ecke) im Seitenbereich
function zoomOrigin() {
  const z = zoom, wrap = $('#pageWrap');
  if (z.s > 1) return { x: z.tx, y: z.ty };
  return { x: (wrap.clientWidth - z.bw) / 2, y: (wrap.clientHeight - z.bh) / 2 };
}
// auf Faktor s zoomen, wobei der Punkt (mx,my) im Seitenbereich an Ort und Stelle bleibt
function zoomAt(s, mx, my, from) {
  const z = zoom, o = from || { ...zoomOrigin(), s: z.s };
  const lx = (mx - o.x) / o.s, ly = (my - o.y) / o.s;
  z.s = Math.min(ZMAX, Math.max(1, s));
  z.tx = mx - lx * z.s; z.ty = my - ly * z.s;
  applyZoom();
}
(() => {
  const stage = $('#pageWrap').parentElement, wrap = $('#pageWrap');
  const pts = new Map();
  let pinch = null, pan = null, lastTap = 0;
  const loc = e => { const r = wrap.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const startPinch = () => {
    const [a, b] = [...pts.values()];
    const o = zoomOrigin();
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, from: { x: o.x, y: o.y, s: zoom.s } };
    pan = null;
  };
  stage.addEventListener('pointerdown', e => {
    if (!zoom.box || e.target.id === 'zoomPill') return;
    pts.set(e.pointerId, loc(e));
    try { stage.setPointerCapture(e.pointerId); } catch (_) {}
    if (pts.size === 2) startPinch();
    else if (pts.size === 1) {
      const p = loc(e), now = Date.now();
      if (now - lastTap < 300) { // Doppeltippen: hinein- bzw. zurückzoomen
        lastTap = 0;
        if (zoom.s > 1) { zoom.s = 1; applyZoom(); } else zoomAt(2.5, p.x, p.y);
        return;
      }
      lastTap = now;
      pan = { x: p.x, y: p.y, tx: zoom.tx, ty: zoom.ty };
    }
  });
  stage.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, loc(e));
    if (pinch && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      // Zoomfaktor aus Fingerabstand, Verschieben aus der Bewegung der Fingermitte
      const s = Math.min(ZMAX, Math.max(1, pinch.from.s * d / pinch.d));
      const lx = (pinch.mx - pinch.from.x) / pinch.from.s, ly = (pinch.my - pinch.from.y) / pinch.from.s;
      zoom.s = s; zoom.tx = mx - lx * s; zoom.ty = my - ly * s;
      applyZoom();
    } else if (pan && zoom.s > 1) {
      const p = pts.get(e.pointerId);
      if (Math.abs(p.x - pan.x) + Math.abs(p.y - pan.y) > 6) lastTap = 0;
      zoom.tx = pan.tx + p.x - pan.x; zoom.ty = pan.ty + p.y - pan.y;
      applyZoom();
    } else if (pan && zoom.s === 1 && pts.size === 1) { // Wischen: Seite folgt dem Finger
      const p = pts.get(e.pointerId), dx = p.x - pan.x;
      if (Math.abs(dx) + Math.abs(p.y - pan.y) > 6) lastTap = 0;
      if (!pan.swipe && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(p.y - pan.y)) pan.swipe = true;
      if (pan.swipe) {
        const edge = (dx > 0 && cur === 0) || (dx < 0 && cur === doc.pages.length - 1);
        pan.dx = dx;
        zoom.box.style.transition = 'none';
        zoom.box.style.transform = `translateX(${edge ? dx / 3 : dx}px)`; // am Rand nur federn
      }
    }
  });
  const end = e => {
    if (!pts.delete(e.pointerId)) return;
    if (pts.size === 2) startPinch();
    else if (pts.size === 1) { // ein Finger bleibt: weiter verschieben
      pinch = null; lastTap = 0;
      const p = [...pts.values()][0];
      pan = { x: p.x, y: p.y, tx: zoom.tx, ty: zoom.ty };
    } else {
      if (pan && pan.swipe) finishSwipe(pan.dx || 0);
      pinch = null; pan = null;
    }
  };
  function finishSwipe(dx) {
    const box = zoom.box, W = wrap.clientWidth;
    const dir = dx < -50 ? 1 : dx > 50 ? -1 : 0, next = cur + dir;
    if (!dir || next < 0 || next >= doc.pages.length) { // zurückschnappen
      box.style.transition = 'transform .2s ease-out'; box.style.transform = '';
      return;
    }
    box.style.transition = 'transform .15s ease-in';
    box.style.transform = `translateX(${-dir * W}px)`;
    setTimeout(() => {
      cur = next; renderFilters(); renderEditPage(); renderThumbs();
      const nb = zoom.box; // neue Seite von der anderen Seite hereinschieben
      nb.style.transition = 'none'; nb.style.transform = `translateX(${dir * W * 0.6}px)`;
      requestAnimationFrame(() => requestAnimationFrame(() => { nb.style.transition = 'transform .18s ease-out'; nb.style.transform = ''; }));
    }, 150);
  }
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  // Safari: eigene Seitenzoom-Geste unterdrücken
  for (const ev of ['gesturestart', 'gesturechange']) stage.addEventListener(ev, e => e.preventDefault());
  $('#zoomPill').onclick = () => { zoom.s = 1; applyZoom(); };
})();
function color() { return cfg.color; }
function markEl(m, dispH, col) {
  const el = document.createElement('div');
  el.className = 'mark' + (m.type === 'text' ? ' txt' : '');
  el.style.left = m.x * 100 + '%'; el.style.top = m.y * 100 + '%';
  if (m.type === 'sig') { el.style.width = m.w * 100 + '%'; el.style.height = m.h * 100 + '%'; el.innerHTML = `<img src="${m.img}" alt="">`; }
  else { el.textContent = m.text; el.style.fontSize = m.size * dispH + 'px'; el.style.color = m.color || col; }
  return el;
}
function renderThumbs() {
  const box = $('#thumbs'); box.innerHTML = '';
  doc.pages.forEach((p, i) => {
    const t = document.createElement('button');
    t.className = 'thumb' + (i === cur ? ' on' : '');
    t.innerHTML = `<img src="${p.url}" alt=""><span>${i + 1}</span>`;
    t.onclick = () => { cur = i; renderFilters(); renderEditPage(); renderThumbs(); };
    box.appendChild(t);
  });
  const add = document.createElement('button');
  add.className = 'thumb add'; add.setAttribute('aria-label', 'Seite hinzufügen');
  add.innerHTML = '<svg class="i"><use href="#i-plus"/></svg>';
  add.onclick = () => addFromCamera(); // Plus = direkt weitere Seite scannen
  if (doc.kind !== 'pdf') box.appendChild(add);
  // Seltener gebraucht: Seite aus Fotos hinzufügen (kleiner Knopf ganz rechts, außerhalb der Seitenleiste)
  $('#tImp').classList.toggle('hidden', doc.kind === 'pdf');
  // bei der letzten Seite das Plus mit ins Bild holen
  const on = cur === doc.pages.length - 1 && doc.kind !== 'pdf' ? add : box.querySelector('.on');
  if (on) on.scrollIntoView({ inline: 'nearest', block: 'nearest' });
}
$('#tImp').onclick = () => addFromImport();
new ResizeObserver(() => { if (current === 'edit' && doc) renderEditPage(); }).observe($('#pageWrap'));

$('#tRot').onclick = async () => {
  const p = doc.pages[cur]; if (!p) return;
  busy('Drehen…'); await nextFrame();
  p.rot = (p.rot + 1) % 4; p.marks = []; await renderPage(p); busy(false); dirty = true;
  renderEditPage(); renderThumbs();
};
$('#tCrop').onclick = async () => {
  const p = doc.pages[cur]; if (!p) return;
  busy('Lade Originalfoto…'); await nextFrame();
  const c = await srcCanvas(p); busy(false);
  const r = await cropUI(c, p.quad, { detected: true, hint: 'Ecken verschieben. „Ganzes Bild“ nimmt das komplette Foto.' });
  if (r) {
    busy('Seite wird aufbereitet…'); await nextFrame();
    p.quad = r.quad; p.rot = (p.rot + r.rot) % 4; p.marks = [];
    await renderPage(p); busy(false); dirty = true;
  }
  openEdit();
};
$('#tDel').onclick = () => {
  if (!doc.pages.length) return;
  if (!confirm(`Seite ${cur + 1} löschen?`)) return;
  doc.pages.splice(cur, 1); dirty = true;
  if (!doc.pages.length) { doc = null; show('home'); return; }
  cur = Math.min(cur, doc.pages.length - 1);
  openEdit();
};
$('#editBack').onclick = () => {
  if (dirty && !confirm(doc.isNew ? 'Scan verwerfen?' : 'Änderungen verwerfen?')) return;
  doc = null; show('home'); refreshList();
};
$('#editDone').onclick = () => openSave();
$('#tSign').onclick = () => openSign();

// ---------- Texterkennung ----------
async function ensureOcr(pages, label) {
  // laufende Hintergrund-Erkennung abwarten
  const running = pages.filter(p => !p.ocr && p.ocrJob);
  if (running.length) { busy(label + '…', null); await Promise.all(running.map(p => p.ocrJob)); busy(false); }
  const todo = pages.filter(p => !p.ocr);
  for (let i = 0; i < todo.length; i++) {
    const p = todo[i];
    const base = `${label}${todo.length > 1 ? ` (Seite ${doc.pages.indexOf(p) + 1})` : ''}…`;
    busy(base, 0);
    try {
      p.ocr = await recognize(p.view, m => {
        if (m.status === 'recognizing text') busy(base, (i + m.progress) / todo.length);
        else if (/load|initializ/.test(m.status)) busy('Texterkennung wird geladen…', null);
      });
    } catch (e) {
      busy(false);
      toast('Texterkennung fehlgeschlagen: ' + e.message, 4000);
      p.ocr = { text: '', lines: [] };
    }
  }
  busy(false);
}

// ---------- Unterschrift platzieren ----------
let signState = null;
async function openSign() {
  if (!cfg.sig) {
    const v = await menu([{ label: 'Unterschrift zeichnen', value: 'draw', icon: 'i-pen' }, { label: 'Unterschrift von Papier fotografieren', icon: 'i-cam', run: () => ({ photo: pickFiles($('#inSig')) }) }]);
    if (!v) return;
    const ok = v === 'draw' ? await drawSignature() : await photoSignature(v.photo);
    if (!ok) { openEdit(); return; }
  }
  await ensureOcr(doc.pages, 'Suche Unterschriftsfeld');
  // Seite mit Unterschriftsfeld suchen: aktuelle Seite zuerst, sonst die letzte mit Feld
  const spotsOf = p => findSignatureSpots(p.ocr);
  let page = cur;
  if (!spotsOf(doc.pages[cur]).some(s => s.kind === 'sig')) {
    for (let i = doc.pages.length - 1; i >= 0; i--) if (spotsOf(doc.pages[i]).some(s => s.kind === 'sig')) { page = i; break; }
  }
  signState = { page, backup: doc.pages.map(p => p.marks.map(m => ({ ...m }))) };
  show('sign');
  setupSignPage(true);
}
function setupSignPage(auto) {
  const p = doc.pages[signState.page];
  const sig = cfg.sig;
  const spots = findSignatureSpots(p.ocr || { lines: [] });
  signState.spots = spots;
  const hasSig = p.marks.some(m => m.type === 'sig');
  if (auto && !hasSig) {
    const aspect = sig.aspect * (p.vh / p.vw); // Verhältnis in relativen Koordinaten umrechnen
    const pl = placeSignature(spots, cfg.prefer, p.vw, p.vh, sig.aspect);
    if (pl) {
      p.marks.push({ type: 'sig', x: pl.x, y: pl.y, w: pl.w, h: pl.h, img: sig.url });
      if (pl.date && cfg.autoDate) p.marks.push(dateMark(pl.date));
      $('#signHint').textContent = `Erkannt: „${pl.spot.label}“${spots.filter(s => s.kind === 'sig').length > 1 ? ' – andere Felder sind orange markiert, antippen zum Wechseln' : ''}. Zum Verschieben ziehen, Ecke zum Vergrößern.`;
    } else {
      const w = 0.32, h = w / aspect;
      p.marks.push({ type: 'sig', x: 0.6, y: Math.min(0.85, 0.82 - h), w, h, img: sig.url });
      $('#signHint').textContent = 'Kein Unterschriftsfeld erkannt. Unterschrift an die richtige Stelle ziehen.';
    }
    dirty = true;
  } else {
    $('#signHint').textContent = 'Zum Verschieben ziehen, blaue Ecke zum Vergrößern.';
  }
  renderSign();
}
function dateMark(d) {
  const city = cfg.city;
  const dt = new Date().toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
  return { type: 'text', text: city ? `${city}, ${dt}` : dt, x: d.x, y: d.y, size: d.size, color: cfg.color };
}
function renderSign() {
  const p = doc.pages[signState.page];
  const wrap = $('#signWrap');
  const { box, dispH } = pageBox(p, wrap);
  box.classList.add('interactive');
  const bw = parseFloat(box.style.width), bh = parseFloat(box.style.height);
  // andere erkannte Felder als Vorschlag anzeigen
  for (const s of signState.spots.filter(s => s.kind === 'sig')) {
    const b = boxFor(s, p.vw, p.vh, cfg.sig.aspect);
    const cur = p.marks.find(m => m.type === 'sig');
    if (cur && Math.abs(cur.x - b.x) < 0.02 && Math.abs(cur.y - b.y) < 0.02) continue;
    const el = document.createElement('div');
    el.className = 'spot';
    Object.assign(el.style, { left: b.x * 100 + '%', top: b.y * 100 + '%', width: b.w * 100 + '%', height: b.h * 100 + '%' });
    el.onclick = () => {
      const m = p.marks.find(m => m.type === 'sig');
      if (m) Object.assign(m, b); else p.marks.push({ type: 'sig', ...b, img: cfg.sig.url });
      // passendes "Ort, Datum" mitnehmen
      const pl = placeSignature([s, ...signState.spots.filter(x => x.kind === 'date')], '', p.vw, p.vh, cfg.sig.aspect);
      const t = p.marks.find(m => m.type === 'text');
      if (pl && pl.date) { if (t) Object.assign(t, { x: pl.date.x, y: pl.date.y, size: pl.date.size }); else if (cfg.autoDate) p.marks.push(dateMark(pl.date)); }
      $('#signHint').textContent = `„${s.label}“ gewählt.`;
      dirty = true; renderSign();
    };
    box.appendChild(el);
  }
  for (const m of p.marks) {
    const el = markEl(m, dispH, cfg.color);
    const rs = document.createElement('div'); rs.className = 'rs'; el.appendChild(rs);
    box.appendChild(el);
    let st = null;
    el.onpointerdown = e => {
      e.preventDefault(); el.setPointerCapture(e.pointerId);
      st = { x: e.clientX, y: e.clientY, m: { ...m }, resize: e.target === rs };
    };
    el.onpointermove = e => {
      if (!st) return;
      const dx = (e.clientX - st.x) / bw, dy = (e.clientY - st.y) / bh;
      if (st.resize) {
        if (m.type === 'sig') {
          const nw = Math.max(0.05, st.m.w + dx);
          m.w = nw; m.h = st.m.h * nw / st.m.w;
          el.style.width = m.w * 100 + '%'; el.style.height = m.h * 100 + '%';
        } else {
          const startW = el.offsetWidth / bw || 0.2;
          m.size = Math.max(0.006, st.m.size * (1 + dx / startW));
          el.style.fontSize = m.size * dispH + 'px';
        }
      } else {
        m.x = st.m.x + dx; m.y = st.m.y + dy;
        el.style.left = m.x * 100 + '%'; el.style.top = m.y * 100 + '%';
      }
      dirty = true;
    };
    el.onpointerup = el.onpointercancel = () => { st = null; };
  }
  $('#sPageLbl').textContent = `Seite ${signState.page + 1}/${doc.pages.length}`;
  $('#sPrev').style.visibility = signState.page > 0 ? '' : 'hidden';
  $('#sNext').style.visibility = signState.page < doc.pages.length - 1 ? '' : 'hidden';
  $('#sDateLbl').textContent = p.marks.some(m => m.type === 'text') ? 'Ohne Datum' : 'Ort, Datum';
}
new ResizeObserver(() => { if (current === 'sign' && signState) renderSign(); }).observe($('#signWrap'));
$('#sPrev').onclick = () => { if (signState.page > 0) { signState.page--; setupSignPage(false); } };
$('#sNext').onclick = () => { if (signState.page < doc.pages.length - 1) { signState.page++; setupSignPage(false); } };
$('#sRemove').onclick = () => { doc.pages[signState.page].marks = []; dirty = true; $('#signHint').textContent = 'Entfernt. Tippe ein orange markiertes Feld an oder „Fertig“.'; renderSign(); if (!signState.spots.some(s => s.kind === 'sig')) setupSignPage(true); };
$('#sDate').onclick = () => {
  const p = doc.pages[signState.page];
  const i = p.marks.findIndex(m => m.type === 'text');
  if (i >= 0) p.marks.splice(i, 1);
  else {
    const s = p.marks.find(m => m.type === 'sig');
    const spot = signState.spots.find(s => s.kind === 'date');
    if (spot) {
      const lh = spot.bbox.y1 - spot.bbox.y0, size = lh * 1.25;
      p.marks.push(dateMark({ x: spot.bbox.x0 / p.vw, y: (spot.bbox.y0 - lh * 0.95 - size) / p.vh, size: size / p.vh }));
    } else {
      const size = s ? s.h * 0.32 : 0.018;
      p.marks.push(dateMark({ x: s ? Math.max(0.03, s.x - 0.36) : 0.08, y: s ? s.y + s.h - size * 1.3 : 0.8, size }));
    }
    if (!cfg.city) toast('Tipp: In den Einstellungen deinen Ort hinterlegen.');
  }
  dirty = true; renderSign();
};
$('#signOk').onclick = () => { signState = null; openEdit(); };
$('#signCancel').onclick = () => { doc.pages.forEach((p, i) => { p.marks = signState.backup[i]; }); signState = null; openEdit(); };

// ---------- Unterschrift hinterlegen ----------
function saveSig(canvas) {
  const url = canvas.toDataURL('image/png');
  store.set('sig', { url, aspect: canvas.width / canvas.height });
}
function drawSignature() {
  return new Promise(resolve => {
    show('draw');
    const wrap = $('#padWrap'), pad = $('#pad');
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    let strokes = [], curS = null;
    function size() { pad.width = wrap.clientWidth * dpr; pad.height = wrap.clientHeight * dpr; redraw(); }
    function redraw() {
      const g = pad.getContext('2d');
      g.clearRect(0, 0, pad.width, pad.height);
      g.strokeStyle = cfg.color; g.lineCap = 'round'; g.lineJoin = 'round';
      for (const s of strokes) drawStroke(g, s);
    }
    function drawStroke(g, s) {
      const W = pad.width, H = pad.height;
      for (let i = 1; i < s.length; i++) {
        const a = s[i - 1], b = s[i];
        g.lineWidth = b.w * dpr;
        g.beginPath();
        if (i >= 2) { const z = s[i - 2]; g.moveTo((z.x + a.x) / 2 * W, (z.y + a.y) / 2 * H); g.quadraticCurveTo(a.x * W, a.y * H, (a.x + b.x) / 2 * W, (a.y + b.y) / 2 * H); }
        else { g.moveTo(a.x * W, a.y * H); g.lineTo(b.x * W, b.y * H); }
        g.stroke();
      }
    }
    const pt = e => { const r = pad.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, t: e.timeStamp }; };
    pad.onpointerdown = e => { pad.setPointerCapture(e.pointerId); const p = pt(e); p.w = 3.2; curS = [p, { ...p }]; strokes.push(curS); redraw(); };
    pad.onpointermove = e => {
      if (!curS) return;
      for (const ev of (e.getCoalescedEvents ? e.getCoalescedEvents() : [e])) {
        const p = pt(ev), last = curS[curS.length - 1];
        const dist = Math.hypot((p.x - last.x) * pad.clientWidth, (p.y - last.y) * pad.clientHeight);
        if (dist < 1.5) continue;
        const v = dist / Math.max(1, p.t - last.t);
        p.w = Math.max(1.6, Math.min(4.2, last.w * 0.7 + (4.4 - v * 1.4) * 0.3));
        curS.push(p);
      }
      redraw();
    };
    pad.onpointerup = pad.onpointercancel = () => { curS = null; };
    const ro = new ResizeObserver(size); ro.observe(wrap);
    $('#drawClear').onclick = () => { strokes = []; redraw(); };
    const finish = v => { ro.disconnect(); resolve(v); };
    $('#drawCancel').onclick = () => { finish(false); };
    $('#drawOk').onclick = () => {
      if (!strokes.length) { toast('Bitte zuerst unterschreiben'); return; }
      redraw();
      const g = pad.getContext('2d'), d = g.getImageData(0, 0, pad.width, pad.height).data;
      const A = new Uint8ClampedArray(pad.width * pad.height);
      for (let i = 0; i < A.length; i++) A[i] = d[i * 4 + 3];
      const out = alphaToSignature(A, pad.width, pad.height, cfg.color);
      if (!out) { toast('Bitte zuerst unterschreiben'); return; }
      saveSig(out);
      toast('Unterschrift gespeichert');
      finish(true);
    };
  });
}
async function photoSignature(filesPromise) {
  const files = await (filesPromise || pickFiles($('#inSig')));
  if (!files.length) return false;
  busy('Foto wird geladen…'); await nextFrame();
  const c = await loadImage(files[0], 2000);
  busy(false);
  const inset = { x: c.width * 0.1, y: c.height * 0.25 };
  const q0 = [{ x: inset.x, y: inset.y }, { x: c.width - inset.x, y: inset.y }, { x: c.width - inset.x, y: c.height - inset.y }, { x: inset.x, y: c.height - inset.y }];
  const r = await cropUI(c, q0, { title: 'Unterschrift einrahmen', hint: 'Rahmen eng um die Unterschrift ziehen.' });
  if (!r) return false;
  busy('Hintergrund wird entfernt…'); await nextFrame();
  const w = rotate(warp(c, r.quad, 1600), r.rot);
  const sig = extractSignature(w, cfg.color);
  busy(false);
  if (!sig) { toast('Keine Unterschrift gefunden. Bitte dunkler Stift auf hellem Papier.'); return false; }
  saveSig(sig);
  toast('Unterschrift gespeichert');
  return true;
}

// ---------- Speichern und Teilen ----------
let lastPdf = null;
async function openSave() {
  if (!doc.pages.length) return;
  await ensureOcr(doc.pages, 'Text wird erkannt');
  if (!doc.fields) {
    const a = analyse(doc.pages.map(p => p.ocr));
    doc.meta = a.meta;
    doc.fields = { date: a.date, title: a.title, amount: a.amount };
    if (doc.kind === 'pdf' && !doc.fields.title) doc.fields.title = doc.srcName.replace(/\.pdf$/i, '');
  }
  const allText = doc.pages.map(p => p.ocr ? p.ocr.text : '').join('\n');
  doc.suggestedCat = suggestCategory(allText, doc.fields.title);
  const cats = getCats().map(c => c.name);
  const sr = serie();
  const cat = doc.category || (sr ? sr.cat : doc.suggestedCat);
  $('#fCat').innerHTML = [...new Set([...cats, cat].filter(Boolean))].map(c => `<option>${esc(c)}</option>`).join('');
  $('#fCat').value = cat;
  $('#shareLbl').textContent = doc.kind === 'pdf' ? 'Teilen (z. B. per Mail zurück)' : 'Teilen / In Dateien sichern';
  // bei unterschriebenen PDFs ist Zurückschicken der nächste Schritt, sonst der nächste Scan
  $('#btnShare').classList.toggle('primary', doc.kind === 'pdf'); $('#btnNext').classList.toggle('primary', doc.kind !== 'pdf');
  show('save');
  $('#fDate').value = doc.fields.date || todayIso();
  $('#fTitle').value = doc.fields.title || '';
  $('#fAmount').value = doc.fields.amount || '';
  const found = [doc.fields.date && 'Datum', doc.fields.title && 'Titel', doc.fields.amount && 'Betrag'].filter(Boolean);
  if (found.length || doc.suggestedCat) found.push('Kategorie');
  $('#fInfo').textContent = found.length ? `Aus dem Dokument gelesen: ${found.join(', ')}. Bitte kurz prüfen.` : 'Nichts Eindeutiges erkannt, bitte ausfüllen.';
  updName();
  $('#saveActions').classList.remove('hidden');
  $('#shareActions').classList.add('hidden');
  lastPdf = null;
  if (doc.aiInfo) $('#fInfo').textContent = doc.aiInfo;
  $('#fSerie').checked = !!sr && sr.cat === cat;
  renderSerieRow();
  if (sr && !doc.category) $('#fInfo').textContent += ` Kategorie aus der Serie übernommen${doc.suggestedCat && doc.suggestedCat !== sr.cat ? ` (Automatik hätte „${doc.suggestedCat}“ gewählt)` : ''}.`;
  $('#btnAi').classList.toggle('hidden', !cfg.ai);
  $('#btnAi').disabled = doc.aiState === 'run';
}
$('#btnAi').onclick = () => { if (doc && doc.aiState !== 'run') { $('#btnAi').disabled = true; runAi(doc).finally(() => { $('#btnAi').disabled = false; }); } };

// ---------- Lokale KI (Test) ----------
async function runAi(d) {
  d.aiState = 'run'; d.touched = {}; // ausdrücklich angefordert: KI darf alle Felder setzen
  const info = t => { d.aiInfo = t; if (doc === d && !$('#save').classList.contains('hidden')) $('#fInfo').textContent = t; };
  info('Lokale KI liest den Beleg …');
  const t0 = Date.now();
  try {
    const heur = { ...d.fields, meta: d.meta };
    const r = await aiFields(d.pages.map(p => p.ocr || { text: '', lines: [] }), heur, cfg.aiModel,
      p => info(`KI-Modell wird geladen … ${Math.round((p || 0) * 100)} %`), () => info('Lokale KI liest den Beleg …'));
    if (d.aiState !== 'run') return;
    d.aiState = 'done';
    for (const k of ['date', 'title', 'amount']) if (!d.touched[k] && r[k]) d.fields[k] = r[k];
    if (d.meta && !d.touched.title) d.meta = { ...d.meta, title: d.fields.title };
    const secs = Math.round((Date.now() - t0) / 1000);
    const msg = (r.used.length ? `Lokale KI hat ${r.used.join(', ')} angepasst` : 'Lokale KI bestätigt die Erkennung') + ` (${secs} s). Bitte kurz prüfen.` + (r.fxNote ? ' ' + r.fxNote + '.' : '');
    if (doc === d && !$('#save').classList.contains('hidden')) {
      if (!d.touched.date && d.fields.date) $('#fDate').value = d.fields.date;
      if (!d.touched.title) $('#fTitle').value = d.fields.title || '';
      if (!d.touched.amount) $('#fAmount').value = d.fields.amount || '';
      if (!d.touched.cat && !d.category && !$('#fSerie').checked) {
        const allText = d.pages.map(p => p.ocr ? p.ocr.text : '').join('\n');
        d.suggestedCat = suggestCategory(allText, d.fields.title);
        if ([...$('#fCat').options].every(o => o.value !== d.suggestedCat)) $('#fCat').insertAdjacentHTML('beforeend', `<option>${esc(d.suggestedCat)}</option>`);
        $('#fCat').value = d.suggestedCat;
      }
      updName();
    }
    info(msg);
  } catch (e) {
    if (d.aiState !== 'run') return;
    d.aiState = 'fail';
    info(`Lokale KI nicht verfügbar (${String(e.message).replace(/\.$/, '')}). Vorschlag aus der normalen Erkennung, bitte kurz prüfen.`);
  }
}
function readFields() { return { date: $('#fDate').value, title: $('#fTitle').value, amount: $('#fAmount').value }; }
function updName() { $('#fName').textContent = buildName(readFields()); }
const TOUCH = { '#fDate': 'date', '#fTitle': 'title', '#fAmount': 'amount', '#fCat': 'cat' };
for (const id of ['#fDate', '#fTitle', '#fAmount', '#fCat']) $(id).addEventListener('input', () => {
  if (doc) (doc.touched = doc.touched || {})[TOUCH[id]] = true; updName(); $('#saveActions').classList.remove('hidden'); $('#shareActions').classList.add('hidden'); });
$('#fSerie').addEventListener('change', () => {
  if ($('#fSerie').checked) { startSerie($('#fCat').value); toast(`Serie gestartet: alle nächsten Scans nach „${$('#fCat').value}“`, 3500); }
  else { endSerie(); toast('Serie beendet – Rubrik wird wieder automatisch gewählt'); }
  renderSerieRow();
});
$('#fCat').addEventListener('change', () => { if ($('#fSerie').checked) startSerie($('#fCat').value); renderSerieRow(); });
$('#saveBack').onclick = () => { doc.fields = readFields(); openEdit(); };

async function finalJpeg(p) {
  const c = await loadImage(p.view, 99999);
  const g = c.getContext('2d');
  for (const m of p.marks) {
    if (m.type === 'sig') {
      const img = new Image(); img.src = m.img; await img.decode();
      g.drawImage(img, m.x * c.width, m.y * c.height, m.w * c.width, m.h * c.height);
    } else {
      g.fillStyle = m.color || cfg.color; g.textBaseline = 'top';
      g.font = `${m.size * c.height}px Helvetica, Arial, sans-serif`;
      g.fillText(m.text, m.x * c.width, m.y * c.height);
    }
  }
  return canvasToBlob(c, 'image/jpeg', 0.92);
}

const wantDrive = () => drive.driveConfigured() && drive.driveCfg.auto;
// Google-Anmeldung muss direkt im Tipp starten (Popup), deshalb vor allem anderen
function startSignInIfNeeded() {
  if (!drive.driveConfigured() || drive.hasToken()) return null;
  const p = drive.signIn();
  p.catch(() => {});
  return p;
}
$('#btnSave').onclick = async () => {
  const signInP = wantDrive() ? startSignInIfNeeded() : null;
  if (doc.aiState === 'run') doc.aiState = 'cancel'; // spätes KI-Ergebnis nicht mehr übernehmen
  const fields = readFields();
  let name = buildName(fields);
  // doppelte Namen vermeiden
  const others = (await db.allDocs()).filter(d => d.id !== doc.id).map(d => d.name);
  if (others.includes(name)) { let k = 2; while (others.includes(name.replace(/\.pdf$/, `-${k}.pdf`))) k++; name = name.replace(/\.pdf$/, `-${k}.pdf`); }
  const category = $('#fCat').value;
  try {
    let pdf;
    if (doc.kind === 'pdf') {
      busy('Unterschrift wird ins PDF gesetzt…'); await nextFrame();
      pdf = await stampPdf(doc.original, doc.pages, cfg.color);
    } else {
    const pages = [];
    for (let i = 0; i < doc.pages.length; i++) {
      busy(`PDF wird erstellt (Seite ${i + 1}/${doc.pages.length})…`, i / doc.pages.length); await nextFrame();
      const p = doc.pages[i];
      pages.push({ jpeg: await finalJpeg(p), w: p.vw, h: p.vh, ocr: p.ocr });
    }
    busy('PDF wird erstellt…', 1); await nextFrame();
    pdf = await buildPdf(pages, name.replace(/\.pdf$/, ''));
    }
    const tc = await loadImage(doc.kind === 'pdf' ? await finalJpeg(doc.pages[0]) : doc.pages[0].view, 240);
    const sr = serie();
    if (sr && sr.cat === category) store.set('serie', { ...sr, count: sr.count + (doc.isNew ? 1 : 0), last: Date.now() }); // Serie: nichts lernen
    else if (category && category !== doc.suggestedCat) learn(fields.title, category);
    learnTitle(doc.meta, fields.title);
    const record = {
      id: doc.id, created: doc.created, updated: Date.now(), name, fields, category, kind: doc.kind || 'scan',
      original: doc.original, srcName: doc.srcName, drive: doc.drive || null, drivePending: wantDrive(),
      text: doc.pages.map(p => p.ocr ? p.ocr.text : '').join('\n'),
      thumb: await canvasToBlob(tc, 'image/jpeg', 0.8), pdf,
      pages: doc.pages.map(({ url, ocrJob, ...rest }) => rest),
    };
    await db.putDoc(record);
    db.persist();
    doc.isNew = false; doc.name = name; doc.fields = fields; doc.category = category; dirty = false;
    lastPdf = { blob: pdf, name, record };
    busy(false);
    $('#saveActions').classList.add('hidden');
    $('#shareActions').classList.remove('hidden');
    $('#fName').textContent = name;
    $('#btnDrive').classList.toggle('hidden', !drive.driveConfigured());
    $('#btnDrive').disabled = false;
    if (wantDrive()) {
      if (signInP) { busy('Google-Anmeldung…'); try { await signInP; } catch (e) { busy(false); toast('Auf dem Gerät gespeichert. Für Drive bitte „In Google Drive hochladen“ tippen – oder später über den Hinweis auf der Startseite.', 6000); return; } }
      await toDrive();
    } else toast('Gespeichert');
  } catch (e) {
    busy(false);
    toast('Speichern fehlgeschlagen: ' + e.message, 5000);
  }
};
async function toDrive() {
  if (!lastPdf) return;
  const { blob, name, record } = lastPdf;
  busy('Wird in Google Drive hochgeladen…'); await nextFrame();
  try {
    const res = await drive.upload(blob, name, record.category, record.drive);
    record.drive = res; record.drivePending = false; doc && (doc.drive = res);
    await db.putDoc(record);
    busy(false);
    $('#btnDrive').disabled = true;
    toast(`In Google Drive: ${drive.driveCfg.root}/${record.category || ''}`);
  } catch (e) {
    busy(false);
    toast(e.auth ? 'Auf dem Gerät gespeichert. Google-Anmeldung nötig – das Dokument wird danach automatisch hochgeladen.' : 'Auf dem Gerät gespeichert, Upload klappte nicht (' + e.message + '). Wird später automatisch nachgeholt.', 6000);
  }
}
$('#btnDrive').onclick = async () => {
  const p = startSignInIfNeeded();
  if (p) { try { await p; } catch (e) { toast(e.message, 4000); return; } }
  toDrive();
};
// Alle noch nicht hochgeladenen Dokumente nachholen
let pendingRun = false;
async function syncPending({ quiet = false } = {}) {
  if (pendingRun) return;
  if (quiet) { if (!drive.driveConfigured() || !drive.hasToken()) return; }
  else { const p = startSignInIfNeeded(); if (p) { try { await p; } catch (e) { toast(e.message, 5000); refreshList(); return; } } }
  pendingRun = true;
  try {
    const pend = (await db.allDocs()).filter(d => d.drivePending && d.pdf);
    let ok = 0;
    for (let i = 0; i < pend.length; i++) {
      const d = pend[i];
      if (deleted.has(d.id)) continue;
      if (!quiet) { busy(`Google Drive: ${i + 1} von ${pend.length}…`, i / pend.length); await nextFrame(); }
      try {
        d.drive = await drive.upload(d.pdf, d.name, d.category, d.drive); d.drivePending = false;
        if (deleted.has(d.id)) { deleted.set(d.drive.id, Date.now()); await drive.trash(d.drive.id); continue; } // währenddessen gelöscht
        await db.putDoc(d); ok++;
      }
      catch (e) { busy(false); if (!quiet || e.auth) toast(e.auth ? 'Google-Anmeldung nötig – deine Dokumente bleiben auf dem Gerät und werden danach hochgeladen.' : 'Upload fehlgeschlagen: ' + e.message, 5000); break; }
    }
    busy(false);
    if (ok) toast(`${ok} ${ok === 1 ? 'Dokument' : 'Dokumente'} in Google Drive abgelegt`);
  } finally { pendingRun = false; refreshList(); }
}
async function sharePdf(blob, name) {
  if (!blob) return toast('Kein PDF vorhanden');
  const file = new File([blob], name, { type: 'application/pdf' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); } catch (e) { if (e.name !== 'AbortError') downloadPdf(blob, name); }
  } else downloadPdf(blob, name);
}
function downloadPdf(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
$('#btnShare').onclick = () => lastPdf && sharePdf(lastPdf.blob, lastPdf.name);
$('#btnDownload').onclick = () => lastPdf && downloadPdf(lastPdf.blob, lastPdf.name);
$('#btnHome').onclick = () => { doc = null; show('home'); refreshList(); };
$('#btnNext').onclick = () => { doc = null; refreshList(); addFromCamera(); };

// ---------- Einstellungen ----------
function openSettings() {
  show('settings');
  const s = cfg.sig;
  $('#sigPrev').innerHTML = s ? `<img src="${s.url}" alt="Unterschrift">` : '<span class="small">Noch keine Unterschrift hinterlegt</span>';
  $('#sigDelete').classList.toggle('hidden', !s);
  for (const b of $('#sigColor').children) b.classList.toggle('on', b.dataset.c === cfg.color);
  $('#setCity').value = cfg.city; $('#setPrefer').value = cfg.prefer; $('#setAutoDate').checked = cfg.autoDate;
  renderCatList();
  $('#setClientId').value = drive.driveCfg.clientId; $('#setRoot').value = drive.driveCfg.root; $('#setAuto').checked = drive.driveCfg.auto;
  updDrive();
  const sel = $('#setFilter'); sel.innerHTML = FILTERS.map(f => `<option value="${f.id}">${f.name}</option>`).join(''); sel.value = cfg.filter;
  $('#setCam').value = cfg.cam;
  $('#setAi').checked = cfg.ai;
  $('#setAiModel').innerHTML = Object.entries(MODELS).map(([k, m]) => `<option value="${k}">${m.name}</option>`).join('');
  $('#setAiModel').value = cfg.aiModel;
  updAi();
  if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(e => {
    $('#storageInfo').textContent = `Alle Dokumente bleiben auf diesem Gerät (${(e.usage / 1048576).toFixed(1)} MB belegt).`;
  }).catch(() => {});
}
$('#btnSettings').onclick = openSettings;
$('#setBack').onclick = () => { show('home'); refreshList(); };
$('#setCity').oninput = e => store.set('city', e.target.value.trim());
$('#setPrefer').oninput = e => store.set('prefer', e.target.value.trim());
$('#setAutoDate').onchange = e => store.set('autoDate', e.target.checked);
$('#setFilter').onchange = e => store.set('filter3', e.target.value);
$('#setCam').onchange = e => { store.set('cam', e.target.value); if (e.target.value !== 'app') stopCam(); };
async function updAi() {
  $('#aiBox').classList.toggle('hidden', !cfg.ai);
  if (!cfg.ai) return;
  const sup = await aiSupport();
  if (!sup.ok) { $('#aiState').textContent = sup.reason + ' Es bleibt bei der normalen Erkennung.'; return; }
  const loaded = await isLoaded(cfg.aiModel), cached = loaded || await isCached(cfg.aiModel);
  $('#aiState').textContent = loaded ? 'Modell ist geladen und bereit.' : cached ? 'Modell ist auf dem Gerät gespeichert und startet beim nächsten Beleg (einige Sekunden).' : 'Modell noch nicht heruntergeladen. Tippe auf „Modell laden“ (am besten im WLAN).';
}
$('#setAi').onchange = async e => {
  store.set('ai', e.target.checked);
  if (e.target.checked) {
    const sup = await aiSupport();
    if (!sup.ok) toast(sup.reason, 4000);
  }
  updAi();
};
$('#setAiModel').onchange = e => { store.set('aiModel', e.target.value); updAi(); };
$('#aiLoad').onclick = async () => {
  const sup = await aiSupport();
  if (!sup.ok) return toast(sup.reason, 4000);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  busy('KI-Modell wird geladen …', 0);
  try {
    await loadModel(cfg.aiModel, (p, t) => busy('KI-Modell wird geladen …', p || 0));
    busy(false); toast('KI-Modell ist bereit');
  } catch (e) { busy(false); toast('Laden fehlgeschlagen: ' + niceError(e).message, 5000); }
  updAi();
};
$('#aiDelete').onclick = async () => {
  if (!confirm('Heruntergeladene KI-Modelle vom Gerät löschen?')) return;
  try { await deleteModels(); toast('KI-Modelle gelöscht'); } catch (e) { toast('Löschen fehlgeschlagen: ' + e.message); }
  updAi();
};
$('#sigDraw').onclick = async () => { await drawSignature(); openSettings(); };
$('#sigPhoto').onclick = async () => { await photoSignature(); openSettings(); };
$('#sigImage').onclick = async () => {
  const files = await pickFiles($('#inSigImg'));
  if (!files.length) return;
  busy('Bild wird verarbeitet…'); await nextFrame();
  try {
    const c = await loadImage(files[0], 1600);
    const g = c.getContext('2d', { willReadFrequently: true });
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let transparent = 0;
    for (let i = 3; i < d.length; i += 16) if (d[i] < 200) transparent++;
    let sig;
    if (transparent > d.length / 16 * 0.2) { // freigestelltes PNG: Transparenz direkt nutzen
      const A = new Uint8ClampedArray(c.width * c.height);
      for (let i = 0; i < A.length; i++) { const j = i * 4, dark = 255 - (d[j] + d[j + 1] + d[j + 2]) / 3; A[i] = d[j + 3] * Math.min(1, dark / 60 + 0.2); }
      sig = alphaToSignature(A, c.width, c.height, cfg.color);
    } else sig = extractSignature(c, cfg.color);
    busy(false);
    if (!sig) return toast('Keine Unterschrift im Bild gefunden');
    saveSig(sig); toast('Unterschrift gespeichert');
  } catch (e) { busy(false); toast('Bild konnte nicht gelesen werden'); }
  openSettings();
};
function renderCatList() {
  const box = $('#catList'); box.innerHTML = '';
  const cats = getCats();
  const synced = drive.driveConfigured();
  // mit Drive: Namen kommen aus den Ordnern, nur Stichwörter sind hier änderbar
  $('#catReset').classList.toggle('hidden', synced);
  $('#catHint').textContent = synced ? `Die Kategorien sind die Ordner in Google Drive unter „${drive.driveCfg.root}“. Umbenennen oder löschen bitte dort, die App übernimmt es beim nächsten Abgleich.` : '';
  cats.forEach((c, i) => {
    const row = document.createElement('div'); row.className = 'catrow';
    row.innerHTML = `<input class="n" value="${esc(c.name)}" placeholder="Name"${synced ? ' readonly' : ''}><input class="k" value="${esc(c.kw)}" placeholder="Stichwörter, mit Komma"><button class="icon-btn${synced ? ' hidden' : ''}" aria-label="Entfernen"><svg class="i"><use href="#i-trash"/></svg></button>`;
    const [n, k] = row.querySelectorAll('input');
    n.onchange = () => { const cs = getCats(); cs[i].name = n.value.trim() || cs[i].name; setCats(cs); };
    k.onchange = () => { const cs = getCats(); cs[i].kw = k.value; setCats(cs); };
    row.querySelector('button').onclick = () => { const cs = getCats(); cs.splice(i, 1); setCats(cs); renderCatList(); };
    box.appendChild(row);
  });
}
$('#catAdd').onclick = async () => {
  if (!drive.driveConfigured()) { const cs = getCats(); cs.push({ name: 'Neue Kategorie', kw: '' }); setCats(cs); renderCatList(); return; }
  const name = (prompt('Name der neuen Kategorie (wird als Ordner in Google Drive angelegt):') || '').trim();
  if (!name) return;
  if (!drive.hasToken()) { try { await drive.signIn(); } catch (e) { return toast(e.message, 4500); } }
  try { await drive.ensureFolder(name); } catch (e) { return toast('Ordner konnte nicht angelegt werden: ' + e.message, 5000); }
  const cs = getCats(); if (!cs.some(c => c.name === name)) { cs.push({ name, kw: '' }); cs.sort((a, b) => a.name.localeCompare(b.name, 'de')); setCats(cs); }
  renderCatList(); toast(`Ordner „${name}“ in Google Drive angelegt`);
};
$('#catReset').onclick = () => { if (confirm('Kategorien auf Standard zurücksetzen?')) { resetCats(); renderCatList(); } };
function updDrive() {
  const conf = drive.driveConfigured(), tok = drive.hasToken();
  $('#driveState').textContent = !conf ? 'Nicht eingerichtet: Client-ID eintragen (Anleitung bekommst du von mir).'
    : drive.isPermanent() ? `Dauerhaft verbunden. Ablage: ${drive.driveCfg.root}/<Kategorie>`
    : tok ? `Verbunden (für ca. 1 Stunde${drive.permanentAvailable() ? ' – für dauerhaft bitte ab- und neu anmelden' : ''}). Ablage: ${drive.driveCfg.root}/<Kategorie>`
    : drive.permanentAvailable() ? 'Nicht verbunden. Einmal anmelden, danach bleibt die Verbindung dauerhaft.'
    : 'Eingerichtet. Beim Speichern meldet sich die App bei Bedarf kurz bei Google an (gilt jeweils ca. 1 Stunde).';
  const upgrade = tok && !drive.isPermanent() && drive.permanentAvailable();
  $('#driveIn').classList.toggle('hidden', !conf || (tok && !upgrade));
  $('#driveIn').textContent = upgrade ? 'Dauerhaft verbinden' : 'Bei Google anmelden';
  $('#driveOut').classList.toggle('hidden', !tok);
}
$('#setClientId').onchange = e => { drive.driveCfg.clientId = e.target.value.trim(); drive.preload(); updDrive(); };
$('#setRoot').onchange = e => { drive.driveCfg.root = e.target.value.trim() || 'Scanner'; };
$('#setAuto').onchange = e => { drive.driveCfg.auto = e.target.checked; };
$('#driveIn').onclick = async () => { try { await drive.signIn(); toast(drive.isPermanent() ? 'Mit Google Drive dauerhaft verbunden' : 'Mit Google Drive verbunden'); } catch (e) { toast(e.message, 6000); } updDrive(); if (drive.hasToken() && (await db.allDocs()).some(d => d.drivePending)) syncPending(); };
$('#driveOut').onclick = () => { drive.signOut(); updDrive(); };
$('#sigDelete').onclick = () => { if (confirm('Unterschrift löschen?')) { localStorage.removeItem('sc_sig'); openSettings(); } };
$('#sigColor').onclick = async e => {
  const c = e.target.dataset && e.target.dataset.c; if (!c) return;
  store.set('color', c);
  const s = cfg.sig;
  if (s) { // vorhandene Unterschrift umfärben
    const img = new Image(); img.src = s.url; await img.decode();
    const cv = makeCanvas(img.naturalWidth, img.naturalHeight), g = cv.getContext('2d');
    g.drawImage(img, 0, 0); g.globalCompositeOperation = 'source-in'; g.fillStyle = c; g.fillRect(0, 0, cv.width, cv.height);
    saveSig(cv);
  }
  openSettings();
};

// ---------- Start ----------
$('#btnScan').onclick = () => { doc = null; addFromCamera(); };
$('#btnImport').onclick = () => { doc = null; addFromImport(); };
$('#btnPdf').onclick = pdfMenu;
$('#syncBanner').onclick = () => syncPending();
// Beim Start und beim Zurückkehren: Wartendes still hochladen (nur wenn ohne Tipp möglich), dann mit Drive abgleichen
const background = () => syncPending({ quiet: true }).then(() => syncDrive());
const ready = drive.preload();
refreshList().then(() => ready).then(() => { updDrive(); refreshList(); background(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && $('#home').offsetParent !== null) background(); });
window.addEventListener('online', () => background());
$('#btnSync').onclick = async () => {
  if (!drive.driveConfigured()) return toast('Google Drive ist in den Einstellungen nicht eingerichtet');
  if (!drive.hasToken()) { try { await drive.signIn(); } catch (e) { return toast(e.message, 4500); } }
  busy('Abgleich mit Google Drive…'); try { await syncDrive({ quiet: false }); } finally { busy(false); }
};
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
// für Tests
window.__scanner = { get doc() { return doc; }, addFiles, openSign, openSave };
