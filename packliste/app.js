'use strict';
// Vorlage aus Sebastians Gepäcklisten (Sommer/Winter), nach Kategorien sortiert.
const VORLAGE = {
  sommer: {
    'Kleidung': ['6 Socken', '6 Unterhosen', '6 Unterhemden', '6 T-Shirts', '3 Pullover', '2 Jeans', '2 Hemden', '1 Schlafanzug', '1 Cap'],
    'Schuhe': ['Schuhe', 'Hausschuhe', 'Flip Flop'],
    'Strand & Sport': ['Badehose', 'Badeschuhe', 'Sonnenbrille', 'Sonnencreme', 'Flossen', 'Schnorchel', 'Volleyball'],
    'Bad & Gesundheit': ['Zahnbürste/creme', 'Duschgel', 'Shampoo', 'Deo', 'Gel', 'Rasierzeug', 'Kontaktlinsen', 'Brille', 'Medikamente', '1 Duschtuch', '1 Handtuch'],
    'Technik & Dokumente': ['Reisepass', 'iPhone', 'iPad', 'Laptop', 'Ladekabel'],
    'Sonstiges': ['Buch', 'Schmusel']
  },
  winter: {
    'Kleidung': ['6 Socken', '6 Unterhosen', '6 Unterhemden', '6 T-Shirts', '1 Troyer', '3 Pullover', '2 Rolli', '2 Jeans', '2 Hemden', '1 Schlafanzug', '1 Cap', 'Hausschuhe'],
    'Schnee & Kälte': ['1 Snowboardhose', '3 Skisocken', '2 Lange Unterhosen', '2 Mütze/Stirnband', '1 Handschuhe', '1 Schal', '1 Knie-/Handschoner', 'Sonnenbrille', 'Sonnencreme'],
    'Bad & Gesundheit': ['Zahnbürste/creme', 'Duschgel/Shampoo', 'Deo', 'Gel', 'Fön', 'Rasierzeug', 'Kontaktlinsen', 'Brille', 'Medikamente', 'Tempos', '1 Duschtuch', '1 Handtuch', '1 Badehose'],
    'Technik & Dokumente': ['Reisepass', 'iPhone', 'iPad', 'Laptop', 'Ladekabel'],
    'Sonstiges': ['Buch', 'Schmusel']
  }
};
const KEY = 'packliste_v1', NAMEN = { sommer: 'Sommer', winter: 'Winter' };
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const svg = (cls, d) => { const t = document.createElement('template'); t.innerHTML = `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`; return t.content.firstChild; };
const HAKEN = 'M5 12.5l4.5 4.5L19 7.5';

function neu() {
  let id = 1; const lists = {};
  for (const s in VORLAGE) lists[s] = { cats: Object.keys(VORLAGE[s]), items: Object.entries(VORLAGE[s]).flatMap(([c, ts]) => ts.map(t => ({ id: id++, t, c, x: false }))), zu: [], hide: false };
  const m = new Date().getMonth();
  return { next: id, s: m >= 3 && m <= 8 ? 'sommer' : 'winter', lists };
}
function laden() {
  try { const v = JSON.parse(localStorage.getItem(KEY)); if (v && v.lists && v.lists.sommer && v.lists.winter && NAMEN[v.s]) return v; } catch (e) {}
  return neu();
}
let st = laden(), offen = null, editId = null, editCat = null, toastT = 0;
const L = () => st.lists[st.s];
function speichern() { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { toast('Speichern nicht möglich'); } }

function render() {
  const l = L(), ges = l.items.length, x = l.items.filter(i => i.x).length;
  offen = null;
  document.body.dataset.s = st.s;
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(document.body).getPropertyValue('--bg1').trim();
  document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.s === st.s));
  $('ptxt').textContent = `${x} von ${ges} gepackt`;
  $('pbar').style.transform = `scaleX(${ges ? x / ges : 0})`;
  $('reset').disabled = !x;
  $('done').hidden = !ges || x < ges;
  $('hide').hidden = !x;
  $('hide').textContent = l.hide ? `${x} gepackte anzeigen` : `${x} gepackte ausblenden`;
  const box = document.createDocumentFragment();
  for (const c of l.cats) {
    const its = l.items.filter(i => i.c === c), cx = its.filter(i => i.x).length;
    if (!its.length) continue;
    const sec = el('section', 'cat'), h2 = el('h2'), head = el('button', 'head'), auf = !l.zu.includes(c);
    head.dataset.k = 'c' + c;
    head.setAttribute('aria-expanded', auf);
    const cnt = el('span', 'cnt', `${cx}/${its.length}`);
    if (cx === its.length) { cnt.classList.add('ok'); cnt.prepend(svg('', HAKEN)); }
    head.append(svg('chev', 'M9 5l7 7-7 7'), el('span', '', c), cnt);
    head.onclick = () => { l.zu = auf ? [...l.zu, c] : l.zu.filter(z => z !== c); speichern(); render(); };
    h2.append(head); sec.append(h2);
    if (auf) for (const i of its) if (!(l.hide && i.x)) sec.append(zeile(i));
    box.append(sec);
  }
  const k = document.activeElement && document.activeElement.dataset.k;
  $('list').replaceChildren(box);
  if (k) { const f = [...document.querySelectorAll('[data-k]')].find(e => e.dataset.k === k); if (f) f.focus({ preventScroll: true }); }
}

function zeile(i) {
  const it = el('div', 'item'), acts = el('div', 'acts'), row = el('div', 'row'), tick = el('button', 'tick'), b = el('span', 'box'), pen = el('button', 'pen');
  const e = el('button', 'e', 'Ändern'), d = el('button', 'd', 'Löschen');
  e.onclick = () => bearbeiten(i); d.onclick = () => loeschen(i);
  acts.append(e, d);
  tick.dataset.k = 'i' + i.id;
  tick.setAttribute('role', 'checkbox'); tick.setAttribute('aria-checked', i.x);
  b.append(svg('', HAKEN)); tick.append(b, el('span', 'txt', i.t));
  pen.setAttribute('aria-label', `${i.t} ändern`); pen.append(svg('', 'M4 20l1-4.5L16.5 4a2 2 0 0 1 3 0l.5.5a2 2 0 0 1 0 3L8.5 19z'));
  pen.onclick = () => bearbeiten(i);
  row.append(tick, pen); it.append(acts, row);
  wischen(it, row);
  tick.onclick = () => {
    if (row.wisch) { row.wisch = false; return; }
    if (offen) { zuklappen(); return; }
    i.x = !i.x; speichern(); render();
  };
  return it;
}

// Nach links wischen zeigt „Ändern“ und „Löschen“.
function zuklappen() { if (!offen) return; const o = offen; offen = null; o.row.style.transform = ''; setTimeout(() => { if (!offen || offen.it !== o.it) o.it.classList.remove('sw'); }, 200); }
function wischen(it, row) {
  let x0 = 0, y0 = 0, base = 0, akt = false, id = null;
  row.addEventListener('pointerdown', ev => { if (ev.button) return; row.wisch = false; id = ev.pointerId; x0 = ev.clientX; y0 = ev.clientY; akt = false; base = offen && offen.it === it ? -176 : 0; if (offen && offen.it !== it) { zuklappen(); row.wisch = true; } });
  row.addEventListener('pointermove', ev => {
    if (ev.pointerId !== id) return;
    const dx = ev.clientX - x0, dy = ev.clientY - y0;
    if (!akt) { if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy)) return; akt = true; row.wisch = true; row.classList.add('drag'); it.classList.add('sw'); try { row.setPointerCapture(id); } catch (e) {} }
    row.style.transform = `translateX(${Math.max(-176, Math.min(0, base + dx))}px)`;
  });
  const ende = ev => {
    if (ev.pointerId !== id) return; id = null;
    if (!akt) return; akt = false; row.classList.remove('drag');
    const auf = ev.type === 'pointerup' && base + ev.clientX - x0 < (base ? -140 : -60);
    offen = { it, row };
    if (auf) row.style.transform = 'translateX(-176px)'; else zuklappen();
    setTimeout(() => { row.wisch = false; }, 0);
  };
  row.addEventListener('pointerup', ende); row.addEventListener('pointercancel', ende);
}

function loeschen(i) {
  const l = L(), p = l.items.indexOf(i);
  l.items.splice(p, 1); speichern(); render();
  toast(`„${i.t}“ gelöscht`, () => { l.items.splice(p, 0, i); speichern(); render(); });
}
function toast(text, undo) {
  const t = $('toast'); clearTimeout(toastT);
  t.firstElementChild.textContent = text; t.lastElementChild.hidden = !undo;
  t.lastElementChild.onclick = () => { t.hidden = true; undo(); };
  t.hidden = false; toastT = setTimeout(() => { t.hidden = true; }, 6000);
}

function bearbeiten(i) {
  editId = i ? i.id : null;
  $('edh').textContent = i ? 'Eintrag ändern' : `Neuer Eintrag (${NAMEN[st.s]})`;
  $('edt').value = i ? i.t : ''; $('eddel').hidden = !i;
  editCat = i ? i.c : (L().cats.includes(editCat) ? editCat : L().cats[0]);
  $('newcat').value = ''; chips(); $('ed').showModal(); if (!i) $('edt').focus();
}
function chips() {
  $('chips').replaceChildren(...[...L().cats, null].map(c => {
    const b = el('button', '', c === null ? '+ Neue' : c); b.type = 'button'; b.setAttribute('aria-pressed', c === editCat);
    b.onclick = () => { editCat = c; chips(); if (c === null) $('newcat').focus(); }; return b;
  }));
  $('newcat').hidden = editCat !== null;
}
$('edf').onsubmit = ev => {
  ev.preventDefault();
  const l = L(), t = $('edt').value.trim(); let c = editCat;
  if (!t) return $('edt').focus();
  if (c === null) { c = $('newcat').value.trim(); if (!c) return $('newcat').focus(); c = l.cats.find(k => k.toLowerCase() === c.toLowerCase()) || c; if (!l.cats.includes(c)) l.cats.push(c); }
  const i = l.items.find(k => k.id === editId);
  if (i) { i.t = t; i.c = c; } else l.items.push({ id: st.next++, t, c, x: false });
  l.zu = l.zu.filter(z => z !== c); editCat = c;
  speichern(); $('ed').close(); render();
};
$('eddel').onclick = () => { const i = L().items.find(k => k.id === editId); $('ed').close(); if (i) loeschen(i); };
$('add').onclick = () => bearbeiten(null);

function fragen() { $('askp').textContent = `Alle Haken der ${NAMEN[st.s]}liste werden entfernt. Deine Einträge bleiben erhalten.`; $('ask').showModal(); }
$('reset').onclick = $('reset2').onclick = fragen;
$('askok').onclick = () => { const l = L(); l.items.forEach(i => { i.x = false; }); l.zu = []; l.hide = false; speichern(); $('ask').close(); render(); scrollTo(0, 0); };
$('hide').onclick = () => { L().hide = !L().hide; speichern(); render(); };
document.querySelectorAll('.seg button').forEach(b => { b.onclick = () => { st.s = b.dataset.s; speichern(); render(); scrollTo(0, 0); }; });
document.querySelectorAll('dialog').forEach(d => { d.addEventListener('click', ev => { if (ev.target === d || ev.target.hasAttribute('data-close')) d.close(); }); });
// iPhone: Eingabefenster über der Tastatur halten.
if (window.visualViewport) { const vv = visualViewport, f = () => { $('ed').style.bottom = innerWidth < 700 ? Math.max(0, innerHeight - vv.height - vv.offsetTop) + 'px' : ''; }; vv.addEventListener('resize', f); vv.addEventListener('scroll', f); }
// Zweiter Tab oder Fenster: Stand übernehmen.
addEventListener('storage', ev => { if (ev.key === KEY) { st = laden(); render(); } });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', render);
render();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
