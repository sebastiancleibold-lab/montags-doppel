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
// Piktogramm je Kategorie; eigene Kategorien bekommen das Etikett.
const BILD = {
  'Kleidung': 'M8 4L3 7.5 5 11l2-1v10h10V10l2 1 2-3.5L16 4a4 4 0 0 1-8 0z',
  'Schuhe': 'M3 7v9.500h18V15c0-2-2-2.700-4.500-3.500C14 10.700 12.500 9 11.500 7L9 8.500C7 9 5 8.500 3 7zM3 19.500h18M12.500 11l1.500-1.200M15 12.300l1.300-1.200',
  'Strand & Sport': 'M12 4a9 9 0 0 1 9 8.500H3A9 9 0 0 1 12 4zM12 2.500V4M12 12.500V19a2.500 2.500 0 0 1-5 0M8.500 12.500C8.500 8.500 10 5.500 12 4c2 1.500 3.500 4.500 3.500 8.500',
  'Schnee & Kälte': 'M12 2.5v19M3.8 7.2l16.4 9.6M20.2 7.2L3.8 16.8M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5',
  'Bad & Gesundheit': 'M12 3s6 6.500 6 11a6 6 0 0 1-12 0c0-4.500 6-11 6-11z',
  'Technik & Dokumente': 'M8 2.500h8A1.500 1.500 0 0 1 17.500 4v16a1.500 1.500 0 0 1-1.500 1.500H8A1.500 1.500 0 0 1 6.500 20V4A1.500 1.500 0 0 1 8 2.500zM11 18.500h2',
  'Sonstiges': 'M4 5.500c3-1 6-.5 8 1 2-1.500 5-2 8-1V19c-3-1-6-.5-8 1-2-1.500-5-2-8-1zM12 6.500V20'
};
const ETIKETT = 'M3.500 4.500v7l9 9 8-8-9-9h-7zM8 8.500h.01';
const HAKEN = 'M5 12.5l4.5 4.5L19 7.5';

function neu() {
  let id = 1; const lists = {};
  for (const s in VORLAGE) lists[s] = { cats: Object.keys(VORLAGE[s]), items: Object.entries(VORLAGE[s]).flatMap(([c, ts]) => ts.map(t => ({ id: id++, t, c, x: false }))), hide: false };
  const m = new Date().getMonth();
  return { next: id, s: m >= 3 && m <= 8 ? 'sommer' : 'winter', lists };
}
function laden() {
  try { const v = JSON.parse(localStorage.getItem(KEY)); if (v && v.lists && v.lists.sommer && v.lists.winter && NAMEN[v.s]) return v; } catch (e) {}
  return neu();
}
let kat = null, homeY = 0;
let st = laden(), offen = null, editId = null, editCat = null, toastT = 0;
const L = () => st.lists[st.s];
function speichern() { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { toast('Speichern nicht möglich'); } }

// Abgehaktes rutscht ans Ende der Kategorie. Erst kurz nach dem letzten Tippen, damit beim schnellen Abhaken nichts unter dem Finger wegspringt.
let folge = null, sortT = 0, druck = false;
function sortieren() {
  clearTimeout(sortT);
  sortT = setTimeout(() => {
    if (druck || offen) return sortieren();
    const alt = new Map([...document.querySelectorAll('.item')].map(e => [e.dataset.id, e.getBoundingClientRect().top]));
    render();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    document.querySelectorAll('.item').forEach(e => {
      const d = (alt.get(e.dataset.id) ?? e.getBoundingClientRect().top) - e.getBoundingClientRect().top;
      if (d) e.animate([{ transform: `translateY(${d}px)` }, { transform: 'none' }], { duration: 280, easing: 'ease-out' });
    });
  }, 600);
}
addEventListener('pointerdown', () => { druck = true; }, true);
for (const t of ['pointerup', 'pointercancel']) addEventListener(t, () => { druck = false; }, true);

function render(halten) {
  const l = L(), ges = l.items.length, x = l.items.filter(i => i.x).length;
  offen = null;
  if (halten !== true) { folge = null; clearTimeout(sortT); }
  document.body.dataset.s = st.s;
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(document.body).getPropertyValue('--bg1').trim();
  document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-pressed', b.dataset.s === st.s));
  $('ptxt').textContent = `${x} von ${ges} gepackt`;
  $('pbar').style.transform = `scaleX(${ges ? x / ges : 0})`;
  $('reset').disabled = !x;
  $('done').hidden = !ges || x < ges;
  $('home').hidden = kat !== null; $('cat').hidden = kat === null;
  const box = document.createDocumentFragment();
  const teil = c => { const its = l.items.filter(i => i.c === c); return [its, its.filter(i => i.x).length]; };
  if (kat === null) for (const c of l.cats) {
    const [its, cx] = teil(c); if (!its.length) continue;
    const voll = cx === its.length, t = el('button', 'tile' + (voll ? ' ok' : '')), bar = el('span', 'bar'), f = el('i');
    t.dataset.k = 'c' + c; f.style.transform = `scaleX(${cx / its.length})`; bar.append(f);
    t.append(svg('', BILD[c] || ETIKETT), el('b', '', c), el('span', 'cnt', voll ? 'Alles gepackt' : `${cx} von ${its.length}`), bar);
    t.onclick = () => oeffnen(c);
    box.append(t);
  } else {
    const [its, cx] = teil(kat), sicht = folge ? folge.map(id => its.find(i => i.id === id)).filter(Boolean)
      : [...its.filter(i => !i.x), ...(l.hide ? [] : its.filter(i => i.x))];
    $('ch').textContent = kat;
    $('cp').textContent = its.length && cx === its.length ? `Alles gepackt (${cx})` : `${cx} von ${its.length} gepackt`;
    $('hide').hidden = !cx;
    $('hide').textContent = l.hide ? `${cx} gepackte anzeigen` : `${cx} gepackte ausblenden`;
    box.append(...sicht.map(zeile));
    if (!sicht.length) box.append(el('p', 'leer', its.length ? 'Hier ist alles gepackt.' : 'Noch keine Einträge.'));
  }
  const k = document.activeElement && document.activeElement.dataset.k;
  $(kat === null ? 'tiles' : 'list').replaceChildren(box);
  if (k) { const f = [...document.querySelectorAll('[data-k]')].find(e => e.dataset.k === k); if (f) f.focus({ preventScroll: true }); }
}

// Kategorie als eigener Schritt im Verlauf, damit auch die Zurück-Geste des iPhones funktioniert.
function oeffnen(c) { homeY = scrollY; kat = c; history.pushState({ kat: c }, ''); render(); scrollTo(0, 0); }
addEventListener('popstate', ev => {
  const c = ev.state && ev.state.kat; kat = c && L().cats.includes(c) ? c : null;
  document.querySelectorAll('dialog[open]').forEach(d => d.close());
  render(); scrollTo(0, kat === null && $('done').hidden ? homeY : 0);
});
$('back').onclick = () => history.back();

function zeile(i) {
  const it = el('div', 'item'), acts = el('div', 'acts'), row = el('div', 'row'), tick = el('button', 'tick'), b = el('span', 'box'), pen = el('button', 'pen');
  const e = el('button', 'e', 'Ändern'), d = el('button', 'd', 'Löschen');
  e.onclick = () => bearbeiten(i); d.onclick = () => loeschen(i);
  it.dataset.id = i.id;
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
    folge = folge || [...document.querySelectorAll('.item')].map(e => +e.dataset.id);
    i.x = !i.x; speichern(); render(true); sortieren();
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
  editCat = i ? i.c : (kat !== null ? kat : L().cats.includes(editCat) ? editCat : L().cats[0]);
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
  editCat = c;
  speichern(); $('ed').close(); render();
};
$('eddel').onclick = () => { const i = L().items.find(k => k.id === editId); $('ed').close(); if (i) loeschen(i); };
$('add').onclick = () => bearbeiten(null);

function fragen() { $('askp').textContent = `Alle Haken der ${NAMEN[st.s]}liste werden entfernt. Deine Einträge bleiben erhalten.`; $('ask').showModal(); }
$('reset').onclick = $('reset2').onclick = fragen;
$('askok').onclick = () => { const l = L(); l.items.forEach(i => { i.x = false; }); l.hide = false; speichern(); $('ask').close(); render(); scrollTo(0, 0); };
$('hide').onclick = () => { L().hide = !L().hide; speichern(); render(); };
document.querySelectorAll('.seg button').forEach(b => { b.onclick = () => { st.s = b.dataset.s; speichern(); render(); scrollTo(0, 0); }; });
document.querySelectorAll('dialog').forEach(d => { d.addEventListener('click', ev => { if (ev.target === d || ev.target.hasAttribute('data-close')) d.close(); }); });
// iPhone: Eingabefenster über der Tastatur halten.
if (window.visualViewport) { const vv = visualViewport, f = () => { $('ed').style.bottom = innerWidth < 700 ? Math.max(0, innerHeight - vv.height - vv.offsetTop) + 'px' : ''; }; vv.addEventListener('resize', f); vv.addEventListener('scroll', f); }
// Zweiter Tab oder Fenster: Stand übernehmen.
addEventListener('storage', ev => { if (ev.key === KEY) { st = laden(); render(); } });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', render);
history.scrollRestoration = 'manual';
history.replaceState(null, '');
render();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
