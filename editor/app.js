// Bildwerk – Prototyp eines PDF- und Bild-Editors mit Tabs, Ebenen, Deckkraft, Lineal, Raster und magnetischem Einrasten.
// Alle Maße intern in Millimetern. Speichern als PDF, PSD, JPEG, PNG; weitere Werkzeuge in tools.js.
'use strict';

const $ = s => document.querySelector(s);
const VENDOR = '../scanner/vendor/';
const MM_PT = 72 / 25.4;
const IMG_DPI = 300;              // Fotos/Bilder: 300 dpi -> mm
const PDF_RES = 200 / 25.4;       // PDF-Seiten: 200 dpi Anzeige/Ausschnitt
const SNAP_PX = 7;                // Fang-Radius in Bildschirm-Pixeln

const state = {
  docs: [], cur: -1, tool: 'move',
  rulers: true, grid: true, snap: true, gridMm: 10,
  clip: null,                     // interne Zwischenablage {img,w,h,name,opacity}
  fg: '#1a1a1a',                  // Vordergrundfarbe (Pipette, Text, Füllen)
  wandTol: 32, wandContig: true, feather: 0,
};
let uid = 1;
const EXT_TOOLS = {};            // weitere Werkzeuge aus tools.js (Pinsel, Radierer, Formen, Zuschneiden)
const overlayHooks = [];
const EXT_KEYS = {};         // zusätzliche Zeichnungen über der Seite (in mm)
const doc = () => state.docs[state.cur];
const page = () => { const d = doc(); return d && d.pages[d.pageIdx]; };
const activeLayer = () => { const p = page(); return p && p.layers.find(l => l.id === p.active); };

// ---------- Hilfen ----------
function makeCanvas(w, h) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('show'), 1800); }
function loadScript(src) { return new Promise((res, rej) => { if (document.querySelector(`script[src="${src}"]`)) return res(); const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); }); }
const fmt = v => (Math.round(v * 10) / 10).toLocaleString('de-DE');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function newLayer(o) {
  return Object.assign({ id: uid++, name: 'Ebene', type: 'image', img: null, x: 0, y: 0, w: 10, h: 10, rot: 0, opacity: 1, visible: true, locked: false }, o);
}
function newDoc(name, kind, pages) {
  const d = { id: uid++, name, kind, pages, pageIdx: 0, zoom: 1, panX: 0, panY: 0, guides: { v: [], h: [] }, hist: [], fut: [], fitted: false };
  for (const p of pages) if (!p.active) p.active = p.layers.length ? p.layers[p.layers.length - 1].id : null;
  return d;
}
function addDoc(d) { state.docs.push(d); state.cur = state.docs.length - 1; fitView(); renderAll(); }

// ---------- Verlauf ----------
function snap() { const p = page(); return { pageIdx: doc().pageIdx, layers: p.layers.map(l => ({ ...l })), active: p.active, w: p.w, h: p.h, textItems: p.textItems, guides: { v: [...doc().guides.v], h: [...doc().guides.h] } }; }
function commit() { const d = doc(); if (!d) return; d.hist.push(snap()); if (d.hist.length > 80) d.hist.shift(); d.fut = []; markDirty(); }
function markDirty() { const d = doc(); if (d) d.dirty = true; if (window.scheduleAutosave) scheduleAutosave(); }
function restore(s) { const d = doc(); d.pageIdx = s.pageIdx; const p = page(); p.layers = s.layers.map(l => ({ ...l })); p.active = s.active; if (s.w) { p.w = s.w; p.h = s.h; } if (s.textItems !== undefined) p.textItems = s.textItems; markDirty(); d.guides = { v: [...s.guides.v], h: [...s.guides.h] }; }
function undo() { const d = doc(); if (!d || !d.hist.length) return; d.fut.push(snap()); restore(d.hist.pop()); renderAll(); }
function redo() { const d = doc(); if (!d || !d.fut.length) return; d.hist.push(snap()); restore(d.fut.pop()); renderAll(); }

// ---------- Geometrie ----------
function corners(L) {
  const cx = L.x + L.w / 2, cy = L.y + L.h / 2, a = L.rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => { const x = sx * L.w / 2, y = sy * L.h / 2; return [cx + x * c - y * s, cy + x * s + y * c]; });
}
function aabb(L) { const cs = corners(L); const xs = cs.map(p => p[0]), ys = cs.map(p => p[1]); return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }; }
function toLocal(L, px, py) { const cx = L.x + L.w / 2, cy = L.y + L.h / 2, a = -L.rot * Math.PI / 180, dx = px - cx, dy = py - cy; return [dx * Math.cos(a) - dy * Math.sin(a), dx * Math.sin(a) + dy * Math.cos(a)]; }
function hitLayer(px, py) {
  const p = page(); for (let i = p.layers.length - 1; i >= 0; i--) { const L = p.layers[i]; if (!L.visible || L.locked) continue; const [lx, ly] = toLocal(L, px, py); if (Math.abs(lx) <= L.w / 2 && Math.abs(ly) <= L.h / 2) return L; }
  return null;
}

// ---------- Zeichnen ----------
const stage = $('#stage'), sctx = stage.getContext('2d');
const rTop = $('#rulerTop'), rLeft = $('#rulerLeft');
let dpr = 1, VW = 0, VH = 0;
let snapLines = [], marquee = null, hover = null, hoverText = null;

function textFont(L) { return `${L.italic ? 'italic ' : ''}${L.bold ? '700 ' : ''}${L.size}px ${L.font || 'Helvetica, Arial, sans-serif'}`; }
function measureText(L) { const c = measureText.c || (measureText.c = makeCanvas(1, 1).getContext('2d')); c.font = textFont({ ...L, size: 100 }); const w = c.measureText(L.text || ' ').width / 100 * L.size; L.w = Math.max(w, L.size * 0.4); L.h = L.size * 1.25; }

function drawLayer(ctx, L) {
  if (!L.visible) return;
  if (L.cover) { const c = L.cover; ctx.save(); ctx.fillStyle = c.color; ctx.fillRect(c.x, c.y, c.w, c.h); ctx.restore(); }
  if (L.editing) return; // wird gerade direkt auf der Seite bearbeitet (Eingabefeld zeigt den Text)
  ctx.save();
  ctx.globalAlpha = L.opacity;
  if (L.blend && L.blend !== 'normal') ctx.globalCompositeOperation = L.blend;
  if (L.shadow && L.shadow.on) { // Schlagschatten: Versatz/Weichheit in mm, unabhängig von der Drehung
    const t = ctx.getTransform(), sc = Math.hypot(t.a, t.b), S = L.shadow;
    const c = S.color.match(/\w\w/g).map(h => parseInt(h, 16));
    ctx.shadowColor = `rgba(${c[0]},${c[1]},${c[2]},${S.opacity})`; ctx.shadowBlur = S.blur * sc; ctx.shadowOffsetX = S.dx * sc; ctx.shadowOffsetY = S.dy * sc;
  }
  ctx.translate(L.x + L.w / 2, L.y + L.h / 2);
  ctx.rotate(L.rot * Math.PI / 180);
  if (L.type === 'text') {
    ctx.font = textFont(L); ctx.fillStyle = L.color; ctx.textBaseline = 'alphabetic';
    const sx = L.w / Math.max(0.01, L.tw || L.w);
    ctx.scale(sx, 1);
    ctx.fillText(L.text, -L.w / 2 / sx, -L.h / 2 + L.size * 0.95);
  } else if (L.type === 'shape') {
    drawShape(ctx, L);
  } else if (L.img) {
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(L.img, -L.w / 2, -L.h / 2, L.w, L.h);
  }
  ctx.restore();
}

function renderStage() {
  const d = doc(), p = page();
  sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  sctx.fillStyle = '#16181c'; sctx.fillRect(0, 0, VW, VH);
  if (!d) { sctx.fillStyle = '#9aa1ab'; sctx.font = '15px system-ui'; sctx.textAlign = 'center'; sctx.fillText('Kein Dokument offen – „Öffnen“ oder „Neu A4“', VW / 2, VH / 2); return; }
  if (p.pdfPage && !p.bgReady) ensurePdfBg(d, p);
  const z = d.zoom;
  // Seite mit Schatten
  sctx.save(); sctx.shadowColor = 'rgba(0,0,0,.5)'; sctx.shadowBlur = 16; sctx.fillStyle = '#fff';
  sctx.fillRect(d.panX, d.panY, p.w * z, p.h * z); sctx.restore();
  sctx.save();
  sctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * d.panX, dpr * d.panY);
  sctx.save(); sctx.beginPath(); sctx.rect(0, 0, p.w, p.h); sctx.clip();
  const pf = window.proofFilter && proofFilter(d); if (pf) sctx.filter = pf;
  for (const L of p.layers) drawLayer(sctx, L);
  sctx.filter = 'none';
  sctx.restore();
  const px = 1 / z;
  // Erkannte Textstellen (Werkzeug „Text ersetzen“)
  if (state.tool === 'replace' && p.textItems) {
    for (const t of p.textItems) {
      sctx.fillStyle = t === hoverText ? 'rgba(255,190,0,.35)' : 'rgba(255,200,0,.13)';
      sctx.fillRect(t.x, t.top, t.w, t.bottom - t.top);
      if (t === hoverText) { sctx.strokeStyle = '#e0a000'; sctx.lineWidth = 1.5 * px; sctx.strokeRect(t.x, t.top, t.w, t.bottom - t.top); }
    }
  }
  // Raster
  if (state.grid) {
    const g = state.gridMm; sctx.lineWidth = px; sctx.beginPath();
    for (let x = g; x < p.w; x += g) { sctx.moveTo(x, 0); sctx.lineTo(x, p.h); }
    for (let y = g; y < p.h; y += g) { sctx.moveTo(0, y); sctx.lineTo(p.w, y); }
    sctx.strokeStyle = 'rgba(59,139,255,.22)'; sctx.stroke();
  }
  // Hilfslinien
  sctx.lineWidth = px; sctx.strokeStyle = '#22c3e6'; sctx.beginPath();
  for (const x of d.guides.v) { sctx.moveTo(x, -5000); sctx.lineTo(x, 5000); }
  for (const y of d.guides.h) { sctx.moveTo(-5000, y); sctx.lineTo(5000, y); }
  sctx.stroke();
  // Fanglinien
  if (snapLines.length) {
    sctx.strokeStyle = '#ff3b6b'; sctx.lineWidth = 1.5 * px; sctx.setLineDash([4 * px, 3 * px]); sctx.beginPath();
    for (const s of snapLines) { if (s.v != null) { sctx.moveTo(s.v, -5000); sctx.lineTo(s.v, 5000); } else { sctx.moveTo(-5000, s.h); sctx.lineTo(5000, s.h); } }
    sctx.stroke(); sctx.setLineDash([]);
  }
  // Auswahlrahmen (Ameisen)
  if (p.sel && p.sel.overlay) { sctx.imageSmoothingEnabled = false; sctx.drawImage(p.sel.overlay, 0, 0, p.w, p.h); sctx.imageSmoothingEnabled = true; }
  const m = marquee;
  if (m && m.w && m.h) {
    const path = () => { sctx.beginPath(); if (m.shape === 'ellipse') sctx.ellipse(m.x + m.w / 2, m.y + m.h / 2, m.w / 2, m.h / 2, 0, 0, 7); else sctx.rect(m.x, m.y, m.w, m.h); };
    sctx.lineWidth = 1.5 * px; sctx.strokeStyle = '#000'; path(); sctx.stroke();
    sctx.setLineDash([5 * px, 4 * px]); sctx.strokeStyle = '#fff'; path(); sctx.stroke(); sctx.setLineDash([]);
  }
  for (const f of overlayHooks) f(sctx, px, p, d);
  sctx.restore();
  // Griffe der aktiven Ebene (in Bildschirm-Pixeln)
  const L = activeLayer();
  if (L && L.type !== 'bg' && state.tool === 'move' && L.visible) {
    const cs = corners(L).map(([x, y]) => [d.panX + x * z, d.panY + y * z]);
    sctx.strokeStyle = '#3b8bff'; sctx.lineWidth = 1.5; sctx.beginPath(); cs.forEach((c, i) => i ? sctx.lineTo(...c) : sctx.moveTo(...c)); sctx.closePath(); sctx.stroke();
    const rh = rotHandle(L);
    sctx.beginPath(); sctx.moveTo((cs[0][0] + cs[1][0]) / 2, (cs[0][1] + cs[1][1]) / 2); sctx.lineTo(rh[0], rh[1]); sctx.stroke();
    sctx.fillStyle = '#fff';
    for (const c of cs) { sctx.fillRect(c[0] - 5, c[1] - 5, 10, 10); sctx.strokeRect(c[0] - 5, c[1] - 5, 10, 10); }
    sctx.beginPath(); sctx.arc(rh[0], rh[1], 6, 0, 7); sctx.fill(); sctx.stroke();
  }
  // Maß-Anzeige beim Ziehen
  if (drag && (drag.kind === 'move' || drag.kind === 'scale') && L) {
    const b = aabb(L); const t = drag.kind === 'move' ? `X ${fmt(b.x0)}  Y ${fmt(b.y0)} mm` : `${fmt(L.w)} × ${fmt(L.h)} mm`;
    sctx.font = '12px system-ui'; const tw = sctx.measureText(t).width + 12;
    const x = d.panX + b.x1 * z + 10, y = d.panY + b.y1 * z + 10;
    sctx.fillStyle = 'rgba(0,0,0,.8)'; sctx.fillRect(x, y, tw, 20); sctx.fillStyle = '#fff'; sctx.fillText(t, x + 6, y + 14);
  }
}

function renderRulers() {
  const d = doc(); if (!state.rulers || !d) return;
  const z = d.zoom;
  const steps = [1, 2, 5, 10, 20, 50, 100, 200];
  const minor = steps.find(s => s * z >= 6) || 200;
  const major = steps.find(s => s * z >= 60 && s % minor === 0 && s >= minor * 5) || steps.find(s => s * z >= 60) || 200;
  for (const [cv, horiz] of [[rTop, true], [rLeft, false]]) {
    const w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) continue;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#2a2d33'; g.fillRect(0, 0, w, h);
    const len = horiz ? w : h, off = horiz ? d.panX : d.panY, th = horiz ? h : w;
    const p = page(); const pl = horiz ? p.w : p.h;
    g.fillStyle = 'rgba(59,139,255,.18)'; horiz ? g.fillRect(off, 0, pl * z, h) : g.fillRect(0, off, w, pl * z);
    g.strokeStyle = '#7d848e'; g.fillStyle = '#b8bec6'; g.lineWidth = 1; g.font = '9.5px system-ui'; g.beginPath();
    const start = Math.floor(-off / z / minor) * minor, end = (len - off) / z;
    for (let mm = start; mm <= end; mm += minor) {
      const pos = Math.round(off + mm * z) + .5; const isMaj = mm % major === 0; const tl = isMaj ? th : (mm % (minor * 5) === 0 ? th * .5 : th * .28);
      if (horiz) { g.moveTo(pos, th); g.lineTo(pos, th - tl); } else { g.moveTo(th, pos); g.lineTo(th - tl, pos); }
      if (isMaj) {
        if (horiz) g.fillText(String(mm), pos + 3, 10);
        else { g.save(); g.translate(10, pos + 3); g.rotate(-Math.PI / 2); g.textAlign = 'right'; g.fillText(String(mm), 0, 0); g.restore(); }
      }
    }
    g.stroke();
    if (hover) { g.strokeStyle = '#ff3b6b'; g.beginPath(); const pos = Math.round(off + (horiz ? hover.x : hover.y) * z) + .5; if (horiz) { g.moveTo(pos, 0); g.lineTo(pos, h); } else { g.moveTo(0, pos); g.lineTo(w, pos); } g.stroke(); }
  }
}

let raf = 0;
function redraw() { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; renderStage(); renderRulers(); }); }

function resize() {
  dpr = window.devicePixelRatio || 1;
  VW = stage.clientWidth; VH = stage.clientHeight;
  stage.width = Math.round(VW * dpr); stage.height = Math.round(VH * dpr);
  const d = doc(); if (d && !d.fitted) fitView();
  redraw();
}

function fitView() {
  const d = doc(); if (!d || !VW) return; const p = page();
  const pad = VW < 500 ? 16 : 40;
  d.zoom = Math.min((VW - pad * 2) / p.w, (VH - pad * 2) / p.h);
  d.panX = (VW - p.w * d.zoom) / 2; d.panY = (VH - p.h * d.zoom) / 2; d.fitted = true;
  updateStatus(); redraw();
}
function zoomAt(f, sx, sy) {
  const d = doc(); if (!d) return; const nz = clamp(d.zoom * f, 0.2, 60);
  d.panX = sx - (sx - d.panX) * nz / d.zoom; d.panY = sy - (sy - d.panY) * nz / d.zoom; d.zoom = nz; updateStatus(); redraw();
}
function screenToMm(sx, sy) { const d = doc(); return { x: (sx - d.panX) / d.zoom, y: (sy - d.panY) / d.zoom }; }
function stagePt(e) { const r = stage.getBoundingClientRect(); return { sx: e.clientX - r.left, sy: e.clientY - r.top }; }
function rotHandle(L) { const d = doc(), z = d.zoom; const cs = corners(L); const mx = (cs[0][0] + cs[1][0]) / 2, my = (cs[0][1] + cs[1][1]) / 2; const a = L.rot * Math.PI / 180; return [d.panX + mx * z + Math.sin(a) * 26, d.panY + my * z - Math.cos(a) * 26]; }

// ---------- Einrasten ----------
function snapTargets(exclude) {
  const p = page(), d = doc(); const vx = [0, p.w / 2, p.w, ...d.guides.v], hy = [0, p.h / 2, p.h, ...d.guides.h];
  for (const L of p.layers) { if (L === exclude || L.type === 'bg' || !L.visible) continue; const b = aabb(L); vx.push(b.x0, (b.x0 + b.x1) / 2, b.x1); hy.push(b.y0, (b.y0 + b.y1) / 2, b.y1); }
  return { vx, hy };
}
function bestSnap(vals, targets, grid, tol) {
  let best = null;
  for (const v of vals) {
    for (const t of targets) { const dd = t - v; if (Math.abs(dd) <= tol && (!best || Math.abs(dd) < Math.abs(best.d))) best = { d: dd, line: t }; }
    if (grid) { const t = Math.round(v / grid) * grid; const dd = t - v; if (Math.abs(dd) <= tol && (!best || Math.abs(dd) < Math.abs(best.d) - 1e-6)) best = { d: dd, line: t }; }
  }
  return best;
}
function snapEnabled(e) { return state.snap && !(e && e.altKey); }

// ---------- Interaktion Arbeitsfläche ----------
let drag = null; const pointers = new Map(); let pinch = null; let spaceDown = false;

stage.addEventListener('pointerdown', e => {
  const d = doc(); if (!d) return;
  stage.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, stagePt(e));
  if (pointers.size === 2) { // Zwei Finger: zoomen/verschieben
    if (drag && drag.undoOnCancel) { restore(d.hist.pop()); }
    drag = null; marquee = null; snapLines = [];
    const [a, b] = [...pointers.values()];
    pinch = { dist: Math.hypot(a.sx - b.sx, a.sy - b.sy), cx: (a.sx + b.sx) / 2, cy: (a.sy + b.sy) / 2 };
    redraw(); return;
  }
  if (pointers.size > 2) return;
  $('#hint').style.display = 'none';
  const { sx, sy } = stagePt(e); const m = screenToMm(sx, sy); const p = page();
  const tool = (spaceDown || e.button === 1) ? 'hand' : state.tool;
  if (tool === 'hand') { drag = { kind: 'pan', sx, sy, px: d.panX, py: d.panY }; return; }
  if (EXT_TOOLS[tool]) { const r = EXT_TOOLS[tool].down(e, m, p, { sx, sy }); drag = r ? { kind: 'ext', ...r } : null; return; }
  if (tool === 'replace') {
    const t = textAt(m.x, m.y);
    if (!t) { const hitT = hitLayer(m.x, m.y); if (hitT && hitT.type === 'text') { p.active = hitT.id; renderAll(); editTextField(); return; }
      toast(p.textItems ? 'Hier ist kein Text – gelb markierte Stellen anklicken' : (p.pdfPage ? 'Text wird noch gelesen …' : 'Text ersetzen geht bei digitalen PDFs')); return; }
    replaceText(p, t); return;
  }
  if (tool === 'text') {
    commit(); const L = newLayer({ type: 'text', name: 'Text', text: 'Text', size: 6, color: state.fg, font: "'BW Arimo'", x: m.x, y: m.y - 4 });
    measureText(L); L.tw = L.w; p.layers.push(L); p.active = L.id; setTool('move'); renderAll();
    startInlineEdit(L, { noCommit: true }); return;
  }
  if (tool === 'pick') { pickColor(m, e.altKey); return; }
  const op = e.shiftKey ? 'add' : e.altKey ? 'sub' : 'new';
  if (tool === 'wand') { wandSelect(p, m, op); return; }
  if (tool === 'select' || tool === 'ellipse') {
    if (op === 'new' && inSelection(p, m)) { startGhostFromSelection(e); return; }
    if (op === 'new') { p.sel = null; updateSelbar(); }
    marquee = { x: m.x, y: m.y, w: 0, h: 0, ox: m.x, oy: m.y, shape: tool === 'ellipse' ? 'ellipse' : 'rect', op }; drag = { kind: 'marquee' }; redraw(); return;
  }
  // Verschieben-Werkzeug
  const L = activeLayer(); const tol = e.pointerType === 'touch' ? 16 : 9;
  if (L && L.type !== 'bg' && L.visible) {
    const rh = rotHandle(L);
    if (Math.hypot(sx - rh[0], sy - rh[1]) <= tol + 2) { commit(); drag = { kind: 'rot', L, undoOnCancel: true }; return; }
    const cs = corners(L);
    for (let i = 0; i < 4; i++) {
      const cx = d.panX + cs[i][0] * d.zoom, cy = d.panY + cs[i][1] * d.zoom;
      if (Math.hypot(sx - cx, sy - cy) <= tol) {
        commit(); const sgn = [[-1, -1], [1, -1], [1, 1], [-1, 1]][i];
        drag = { kind: 'scale', L, anchor: cs[(i + 2) % 4], sgn, w0: L.w, h0: L.h, tw0: L.tw, size0: L.size, undoOnCancel: true }; return;
      }
    }
  }
  // Hilfslinie greifen
  const gt = 5 / d.zoom;
  const gv = d.guides.v.findIndex(x => Math.abs(x - m.x) < gt), gh = d.guides.h.findIndex(y => Math.abs(y - m.y) < gt);
  const hit = hitLayer(m.x, m.y);
  if ((gv >= 0 || gh >= 0) && (!hit || hit.id !== p.active)) { commit(); drag = gv >= 0 ? { kind: 'guide', axis: 'v', i: gv } : { kind: 'guide', axis: 'h', i: gh }; return; }
  if (hit) {
    p.active = hit.id; commit();
    drag = { kind: 'move', L: hit, ox: m.x - hit.x, oy: m.y - hit.y, x0: hit.x, y0: hit.y, undoOnCancel: true, moved: false };
    renderPanel(); redraw(); return;
  }
  p.active = p.layers[0] && p.layers[0].type === 'bg' ? p.layers[0].id : null; renderPanel(); redraw();
});

stage.addEventListener('pointermove', e => {
  const d = doc(); if (!d) return;
  const pt = stagePt(e);
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, pt);
  if (pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()]; const dist = Math.hypot(a.sx - b.sx, a.sy - b.sy), cx = (a.sx + b.sx) / 2, cy = (a.sy + b.sy) / 2;
    d.panX += cx - pinch.cx; d.panY += cy - pinch.cy; zoomAt(dist / pinch.dist, cx, cy); pinch = { dist, cx, cy }; return;
  }
  const m = screenToMm(pt.sx, pt.sy); hover = m; updatePos(m);
  if (!drag) { if (state.tool === 'replace') { const t = textAt(m.x, m.y); if (t !== hoverText) { hoverText = t; redraw(); } } updateCursor(pt, m); renderRulers(); return; }
  const p = page();
  if (drag.kind === 'pan') { d.panX = drag.px + pt.sx - drag.sx; d.panY = drag.py + pt.sy - drag.sy; redraw(); return; }
  if (drag.kind === 'ext') { if (drag.move) drag.move(e, m, pt); return; }
  if (drag.kind === 'marquee') {
    let x1 = m.x, y1 = m.y;
    if (snapEnabled(e)) { const tg = snapTargets(null), tol = SNAP_PX / d.zoom; const bx = bestSnap([x1], tg.vx, state.grid && state.gridMm, tol), by = bestSnap([y1], tg.hy, state.grid && state.gridMm, tol); if (bx) x1 += bx.d; if (by) y1 += by.d; }
    marquee.x = Math.min(marquee.ox, x1); marquee.y = Math.min(marquee.oy, y1); marquee.w = Math.abs(x1 - marquee.ox); marquee.h = Math.abs(y1 - marquee.oy); redraw(); return;
  }
  if (drag.kind === 'guide') { if (drag.axis === 'v') d.guides.v[drag.i] = m.x; else d.guides.h[drag.i] = m.y; drag.out = drag.axis === 'v' ? pt.sx < 0 : pt.sy < 0; redraw(); return; }
  const L = drag.L;
  if (drag.kind === 'move') {
    // Über die Tab-Leiste gezogen? -> Ebene in anderes Dokument ziehen
    if (e.clientY < $('#tabs').getBoundingClientRect().bottom) {
      restore(d.hist.pop()); drag = null; snapLines = [];
      const src = activeLayer(); startGhost(e, layerBitmap(src), src.w, src.h, src.name, src.opacity, { x: src.x, y: src.y, rot: src.rot }); return;
    }
    let nx = m.x - drag.ox, ny = m.y - drag.oy; snapLines = [];
    if (snapEnabled(e)) {
      L.x = nx; L.y = ny; const b = aabb(L), tg = snapTargets(L), tol = SNAP_PX / d.zoom;
      const sx = bestSnap([b.x0, (b.x0 + b.x1) / 2, b.x1], tg.vx, state.grid && state.gridMm, tol);
      const sy = bestSnap([b.y0, (b.y0 + b.y1) / 2, b.y1], tg.hy, state.grid && state.gridMm, tol);
      if (sx) { nx += sx.d; snapLines.push({ v: sx.line }); } if (sy) { ny += sy.d; snapLines.push({ h: sy.line }); }
    }
    if (e.shiftKey) { if (Math.abs(nx - drag.x0) > Math.abs(ny - drag.y0)) ny = drag.y0; else nx = drag.x0; }
    L.x = nx; L.y = ny; drag.moved = true; redraw(); renderProps(); return;
  }
  if (drag.kind === 'scale') {
    const [ax, ay] = drag.anchor; let px = m.x, py = m.y; snapLines = [];
    if (snapEnabled(e) && L.rot === 0) {
      const tg = snapTargets(L), tol = SNAP_PX / d.zoom;
      const sx = bestSnap([px], tg.vx, state.grid && state.gridMm, tol), sy = bestSnap([py], tg.hy, state.grid && state.gridMm, tol);
      if (sx && (!sy || Math.abs(sx.d) <= Math.abs(sy.d))) { px += sx.d; snapLines.push({ v: sx.line }); py = null; }
      else if (sy) { py += sy.d; snapLines.push({ h: sy.line }); px = null; }
    }
    const a = L.rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    let k;
    if (px === null) k = Math.abs(py - ay) / drag.h0;
    else if (py === null) k = Math.abs(px - ax) / drag.w0;
    else { const dx = px - ax, dy = py - ay; const lx = dx * c + dy * s, ly = -dx * s + dy * c; k = Math.max(0.02, (lx * drag.sgn[0] * drag.w0 + ly * drag.sgn[1] * drag.h0) / (drag.w0 ** 2 + drag.h0 ** 2)); }
    k = Math.max(0.02, k);
    const w = drag.w0 * k, h = drag.h0 * k;
    const hx = drag.sgn[0] * w / 2, hy = drag.sgn[1] * h / 2; // Mitte = Anker + R*(halbe Diagonale)
    const cx = ax + hx * c - hy * s, cy = ay + hx * s + hy * c;
    L.w = w; L.h = h; L.x = cx - w / 2; L.y = cy - h / 2;
    if (L.type === 'text') { L.size = drag.size0 * k; L.tw = drag.tw0 * k; }
    redraw(); renderProps(); return;
  }
  if (drag.kind === 'rot') {
    const cx = L.x + L.w / 2, cy = L.y + L.h / 2; let ang = Math.atan2(m.x - cx, -(m.y - cy)) * 180 / Math.PI;
    if (e.shiftKey || snapEnabled(e)) { const r = Math.round(ang / 15) * 15; if (e.shiftKey || Math.abs(r - ang) < 3) ang = r; }
    L.rot = Math.round(((ang % 360) + 360) % 360 * 10) / 10; if (L.rot > 180) L.rot -= 360; redraw(); renderProps(); return;
  }
});

function endPointer(e) {
  pointers.delete(e.pointerId);
  if (pinch) { if (pointers.size < 2) pinch = null; return; }
  const d = doc(); if (!d || !drag) return;
  const p = page();
  if (drag.kind === 'marquee') {
    if (marquee.w > 1 && marquee.h > 1) shapeSelect(p, marquee);
    marquee = null; updateSelbar();
  }
  if (drag.kind === 'guide' && drag.out) { if (drag.axis === 'v') d.guides.v.splice(drag.i, 1); else d.guides.h.splice(drag.i, 1); }
  if (drag.kind === 'move' && !drag.moved) d.hist.pop();
  if (drag.kind === 'ext' && drag.up) drag.up(e);
  drag = null; snapLines = []; renderAll();
}
stage.addEventListener('pointerup', endPointer);
stage.addEventListener('pointercancel', endPointer);
stage.addEventListener('pointerleave', () => { if (!drag) { hover = null; renderRulers(); } });
stage.addEventListener('wheel', e => {
  e.preventDefault(); const d = doc(); if (!d) return; const { sx, sy } = stagePt(e);
  if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.01), sx, sy);
  else { d.panX -= e.deltaX; d.panY -= e.deltaY; redraw(); }
}, { passive: false });
// Safari-Gesten (Trackpad) abfangen
['gesturestart', 'gesturechange'].forEach(t => document.addEventListener(t, e => e.preventDefault()));

function updateCursor(pt, m) {
  const d = doc(); let c = 'default';
  if (state.tool === 'hand' || spaceDown) c = 'grab';
  else if (EXT_TOOLS[state.tool]) c = (EXT_TOOLS[state.tool].cursor && EXT_TOOLS[state.tool].cursor(pt, m)) || 'crosshair';
  else if (state.tool === 'text') c = 'text';
  else if (state.tool === 'replace') c = hoverText ? 'pointer' : 'default';
  else if (state.tool === 'select' || state.tool === 'ellipse') c = inSelection(page(), m) ? 'grab' : 'crosshair';
  else if (state.tool === 'pick') c = window.PIPETTE_CURSOR || 'crosshair';
  else if (state.tool === 'wand') c = 'crosshair';
  else {
    const L = activeLayer();
    if (L && L.type !== 'bg') {
      const rh = rotHandle(L); if (Math.hypot(pt.sx - rh[0], pt.sy - rh[1]) < 9) c = 'alias';
      else if (corners(L).some(([x, y]) => Math.hypot(pt.sx - d.panX - x * d.zoom, pt.sy - d.panY - y * d.zoom) < 9)) c = 'nwse-resize';
    }
    if (c === 'default') { const gt = 5 / d.zoom; if (d.guides.v.some(x => Math.abs(x - m.x) < gt)) c = 'ew-resize'; else if (d.guides.h.some(y => Math.abs(y - m.y) < gt)) c = 'ns-resize'; else if (hitLayer(m.x, m.y)) c = 'move'; }
  }
  stage.style.cursor = c;
}

// ---------- Hilfslinien aus dem Lineal ziehen ----------
for (const [cv, axis] of [[rTop, 'h'], [rLeft, 'v']]) {
  cv.addEventListener('pointerdown', e => {
    const d = doc(); if (!d) return; cv.setPointerCapture(e.pointerId); commit();
    const arr = d.guides[axis]; arr.push(-9999); const i = arr.length - 1;
    const mv = ev => { const pt = stagePt(ev); const m = screenToMm(pt.sx, pt.sy); let v = axis === 'v' ? m.x : m.y;
      if (snapEnabled(ev) && state.grid) { const g = state.gridMm, r = Math.round(v / g) * g; if (Math.abs(r - v) < SNAP_PX / d.zoom) v = r; }
      arr[i] = v; hover = m; updatePos(m); redraw(); };
    const up = ev => { cv.removeEventListener('pointermove', mv); cv.removeEventListener('pointerup', up); const pt = stagePt(ev);
      if ((axis === 'v' ? pt.sx : pt.sy) < 0) { arr.splice(i, 1); d.hist.pop(); } else toast(`Hilfslinie bei ${fmt(arr[i])} mm`); redraw(); };
    cv.addEventListener('pointermove', mv); cv.addEventListener('pointerup', up);
  });
}

// ---------- Auswahl -> Ebene / Kopieren ----------
function renderRegion(p, r, res) {
  const c = makeCanvas(r.w * res, r.h * res), g = c.getContext('2d');
  g.setTransform(res, 0, 0, res, -r.x * res, -r.y * res);
  for (const L of p.layers) drawLayer(g, L);
  return c;
}
function pageRes(p) { return p.res || 8; }
function selectionBitmap() { const p = page(), s = p.sel, res = pageRes(p); const c = renderRegion(p, s, res); applyMaskTo(c, s, s, res); return c; }
function layerBitmap(L) {
  if (L.type === 'image' || L.type === 'bg') return L.img;
  const res = 12, c = makeCanvas(L.w * res, L.h * res), g = c.getContext('2d'); g.scale(res, res);
  drawLayer(g, { ...L, x: 0, y: 0, rot: 0, opacity: 1, cover: null, editing: false }); return c;
}
function addImageLayer(img, w, h, name, x, y, opacity = 1) {
  const p = page(); commit();
  const L = newLayer({ name, img, w, h, x: x ?? (p.w - w) / 2, y: y ?? (p.h - h) / 2, opacity });
  p.layers.push(L); p.active = L.id; setTool('move'); renderAll(); return L;
}
$('#selLayer').onclick = () => { const p = page(); if (!p.sel) return; const s = p.sel; addImageLayer(selectionBitmap(), s.w, s.h, 'Ausschnitt', s.x, s.y); p.sel = null; updateSelbar(); toast('Auswahl als neue Ebene (kopiert)'); };
$('#selCut').onclick = () => cutSelection(true);
$('#selErase').onclick = () => cutSelection(false);
$('#selFill').onclick = () => fillSelection();
$('#selInvert').onclick = () => { const p = page(); if (p.sel) { invertSelection(p); redraw(); } };
$('#selCopy').onclick = () => { copy(); };
$('#selCancel').onclick = () => { page().sel = null; updateSelbar(); redraw(); };
function updateSelbar() {
  const p = page(), selTool = ['select', 'ellipse', 'wand', 'pick', 'bucket'].includes(state.tool);
  $('#selbar').classList.toggle('show', !!(p && p.sel && selTool));
  let any = false;
  document.querySelectorAll('#toolopts [data-for]').forEach(el => { const on = el.dataset.for.split(' ').includes(state.tool); el.style.display = on ? '' : 'none'; any = any || on; });
  $('#toolopts').classList.toggle('show', any);
}

function copy() {
  const p = page(); if (!p) return;
  if (p.sel) { state.clip = { img: selectionBitmap(), w: p.sel.w, h: p.sel.h, name: 'Ausschnitt', opacity: 1 }; toast('Auswahl kopiert – in einem anderen Tab „Einfügen“'); return; }
  const L = activeLayer(); if (!L) return;
  state.clip = { img: layerBitmap(L), w: L.w, h: L.h, name: L.name, opacity: L.type === 'bg' ? 1 : L.opacity }; toast('Ebene kopiert');
}
function paste() { const c = state.clip; if (!c || !doc()) return toast('Zwischenablage leer'); addImageLayer(c.img, c.w, c.h, c.name + ' (Kopie)', undefined, undefined, c.opacity); toast('Eingefügt'); }

// ---------- Ziehen zwischen Dokumenten (Geist) ----------
const ghost = $('#ghost'); let gDrag = null;
function startGhostFromSelection(e) { const p = page(); startGhost(e, selectionBitmap(), p.sel.w, p.sel.h, 'Ausschnitt', 1, { x: p.sel.x, y: p.sel.y, rot: 0 }); }
function startGhost(e, img, w, h, name, opacity, pos) {
  gDrag = { img, w, h, name, opacity, pos, srcDoc: doc().id, hotTab: null, timer: 0, moved: false };
  const z = doc().zoom, maxSide = 180; let gw = w * z, gh = h * z; const f = Math.min(1, maxSide / Math.max(gw, gh)); gw *= f; gh *= f; gDrag.f = f;
  ghost.width = Math.round(gw * dpr); ghost.height = Math.round(gh * dpr); ghost.style.width = gw + 'px'; ghost.style.height = gh + 'px';
  const g = ghost.getContext('2d'); g.clearRect(0, 0, ghost.width, ghost.height); g.globalAlpha = opacity; g.drawImage(img, 0, 0, ghost.width, ghost.height);
  moveGhost(e); ghost.style.display = 'block';
  window.addEventListener('pointermove', moveGhost); window.addEventListener('pointerup', dropGhost, { once: true });
}
function moveGhost(e) {
  if (!gDrag) return; ghost.style.left = e.clientX + 'px'; ghost.style.top = e.clientY + 'px'; gDrag.moved = true;
  const el = document.elementFromPoint(e.clientX, e.clientY); const tab = el && el.closest('.tab');
  const id = tab ? +tab.dataset.id : null;
  if (id !== gDrag.hotTab) {
    clearTimeout(gDrag.timer); document.querySelectorAll('.tab.hot').forEach(t => t.classList.remove('hot'));
    gDrag.hotTab = id;
    if (id && id !== doc().id) { tab.classList.add('hot'); gDrag.timer = setTimeout(() => { const i = state.docs.findIndex(d => d.id === id); if (i >= 0) { switchDoc(i); toast('Jetzt auf der Seite loslassen'); } }, 450); }
  }
}
function dropGhost(e) {
  window.removeEventListener('pointermove', moveGhost); clearTimeout(gDrag.timer); ghost.style.display = 'none';
  document.querySelectorAll('.tab.hot').forEach(t => t.classList.remove('hot'));
  const g = gDrag; gDrag = null;
  const r = stage.getBoundingClientRect();
  // Direkt auf einem Tab losgelassen: dorthin wechseln und an gleicher Stelle wie im Quelldokument einsetzen
  const el = document.elementFromPoint(e.clientX, e.clientY), tab = el && el.closest('.tab');
  let x, y;
  if (tab) {
    const i = state.docs.findIndex(d => d.id === +tab.dataset.id); if (i < 0) return;
    if (i !== state.cur) switchDoc(i);
    const p = page(); x = g.pos ? clamp(g.pos.x, -g.w / 2, p.w - g.w / 2) : (p.w - g.w) / 2; y = g.pos ? clamp(g.pos.y, -g.h / 2, p.h - g.h / 2) : (p.h - g.h) / 2;
  } else {
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) { toast('Abgebrochen'); return; }
    const m = screenToMm(e.clientX - r.left, e.clientY - r.top);
    const off = 14 / doc().zoom; x = m.x + off; y = m.y + off;
  }
  const p = page(); p.sel = null; updateSelbar();
  const L = addImageLayer(g.img, g.w, g.h, g.name, x, y, g.opacity);
  if (g.pos && g.pos.rot) L.rot = g.pos.rot;
  if (!tab && snapEnabled(e)) { const b = aabb(L), tg = snapTargets(L), tol = SNAP_PX * 1.5 / doc().zoom; const sx = bestSnap([b.x0, b.x1], tg.vx, state.grid && state.gridMm, tol), sy = bestSnap([b.y0, b.y1], tg.hy, state.grid && state.gridMm, tol); if (sx) L.x += sx.d; if (sy) L.y += sy.d; }
  toast(g.srcDoc === doc().id ? 'Als neue Ebene abgelegt' : `In „${doc().name}“ abgelegt – in Originalgröße`); renderAll();
}

// ---------- Panel ----------
function renderPanel() {
  const p = page(), list = $('#layers'); list.innerHTML = '';
  if (!p) { $('#props').innerHTML = ''; return; }
  for (let i = p.layers.length - 1; i >= 0; i--) {
    const L = p.layers[i], row = document.createElement('div'); row.className = 'ly' + (L.id === p.active ? ' act' : '');
    const th = makeCanvas(80, 60); th.className = 'th'; const g = th.getContext('2d');
    const src = L.type === 'text' || L.type === 'shape' ? null : L.img;
    if (src) { const f = Math.min(80 / src.width, 60 / src.height); g.drawImage(src, (80 - src.width * f) / 2, (60 - src.height * f) / 2, src.width * f, src.height * f); }
    else if (L.type === 'text') { g.fillStyle = '#fff'; g.font = 'bold 34px Helvetica'; g.textAlign = 'center'; g.fillText('T', 40, 44); }
    else if (L.type === 'shape') { const f = Math.min(70 / L.w, 50 / L.h); g.translate(40, 30); g.scale(f, f); drawShape(g, { ...L, sw: Math.max(L.sw, 1.5 / f) }); }
    row.innerHTML = `<button class="eye ${L.visible ? '' : 'off'}" title="Ein-/Ausblenden">👁</button>`;
    row.appendChild(th);
    row.insertAdjacentHTML('beforeend', `<span class="ln"></span><span class="op">${L.type === 'bg' ? '' : Math.round(L.opacity * 100) + ' %'}</span><button class="lock" title="Sperren">${L.locked ? '🔒' : '🔓'}</button>`);
    row.querySelector('.ln').textContent = L.name;
    row.querySelector('.eye').onclick = ev => { ev.stopPropagation(); commit(); L.visible = !L.visible; renderAll(); };
    row.querySelector('.lock').onclick = ev => { ev.stopPropagation(); commit(); L.locked = !L.locked; renderAll(); };
    // Antippen = auswählen, Ziehen = in anderes Dokument ziehen
    row.addEventListener('pointerdown', ev => {
      if (ev.target.closest('button')) return;
      p.active = L.id; renderAll();
      // Ziehen innerhalb der Liste = Reihenfolge ändern, aus dem Panel heraus = in ein anderes Dokument ziehen
      const x0 = ev.clientX, y0 = ev.clientY; let dragging = false, gap = -1, line = null;
      const rowEl = list.querySelectorAll('.ly')[p.layers.length - 1 - p.layers.indexOf(L)];
      const toGhost = e2 => { cleanup(); startGhost(e2, layerBitmap(L), L.w, L.h, L.name, L.type === 'bg' ? 1 : L.opacity, L.type === 'bg' ? null : { x: L.x, y: L.y, rot: L.rot }); };
      const mv = e2 => {
        if (!dragging && Math.hypot(e2.clientX - x0, e2.clientY - y0) <= 6) return;
        dragging = true; const lr = list.getBoundingClientRect();
        if (L.type === 'bg' || e2.clientX < lr.left - 12 || e2.clientY < lr.top - 40) return toGhost(e2);
        const rows = [...list.querySelectorAll('.ly')], nBg = p.layers[0] && p.layers[0].type === 'bg' ? 1 : 0;
        gap = rows.length - nBg; for (let i = 0; i < rows.length - nBg; i++) { const r = rows[i].getBoundingClientRect(); if (e2.clientY < r.top + r.height / 2) { gap = i; break; } }
        if (!line) { line = document.createElement('div'); line.className = 'dropline'; list.appendChild(line); if (rowEl) rowEl.classList.add('dragging'); }
        const ref = rows[Math.min(gap, rows.length - 1)].getBoundingClientRect();
        line.style.top = ((gap < rows.length ? ref.top : ref.bottom) - lr.top + list.scrollTop - 1) + 'px';
      };
      const cleanup = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); if (line) line.remove(); if (rowEl) rowEl.classList.remove('dragging'); };
      const up = () => { cleanup(); if (!dragging || gap < 0) return;
        const disp = p.layers.slice().reverse(), from = disp.indexOf(L); let to = gap > from ? gap - 1 : gap; if (to === from) return;
        commit(); disp.splice(from, 1); disp.splice(to, 0, L); p.layers = disp.reverse(); renderAll(); toast('Reihenfolge geändert'); };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
    });
    list.appendChild(row);
  }
  const L = activeLayer();
  const op = $('#opacity'); op.disabled = !L || L.type === 'bg'; op.value = L ? Math.round(L.opacity * 100) : 100; $('#opVal').textContent = op.value + ' %';
  $('#lyDel').disabled = $('#lyUp').disabled = $('#lyDown').disabled = !L || L.type === 'bg';
  renderProps(true);
}
let propsFor = null;
function renderProps(force) {
  const L = activeLayer(), el = $('#props');
  const fa = document.activeElement, keep = force && fa && el.contains(fa) && fa.id && propsFor === (L && L.id) ? { id: fa.id, s: fa.selectionStart, e: fa.selectionEnd } : null;
  if (keep) { renderPropsInner(force, L, el); const n = document.getElementById(keep.id); if (n) { n.focus(); try { if (keep.s != null) n.setSelectionRange(keep.s, keep.e); } catch (e) { } } return; }
  renderPropsInner(force, L, el);
}
function renderPropsInner(force, L, el) {
  if (!force && propsFor === (L && L.id) && document.activeElement && el.contains(document.activeElement)) return;
  if (!force && propsFor === (L && L.id)) { // nur Werte aktualisieren
    for (const [k, v] of [['pX', L.x], ['pY', L.y], ['pW', L.w], ['pH', L.h], ['pR', L.rot]]) { const i = $('#' + k); if (i) i.value = fmt(v); }
    return;
  }
  propsFor = L && L.id;
  if (!L) { el.innerHTML = '<div class="empty">Keine Ebene gewählt</div>'; return; }
  if (L.type === 'bg') { el.innerHTML = `<div class="empty">Hintergrund (gesperrt): ${fmt(page().w)} × ${fmt(page().h)} mm. Mit „Auswahl“ einen Ausschnitt nehmen.</div>`; return; }
  el.innerHTML = `
    <label>Name</label><input class="wide" id="pName">
    <label>X</label><input id="pX" inputmode="decimal"><label>Y</label><input id="pY" inputmode="decimal">
    <label>B</label><input id="pW" inputmode="decimal"><label>H</label><input id="pH" inputmode="decimal">
    <label>Dreh.</label><input id="pR" inputmode="decimal"><label>°</label><span></span>
    ${L.type === 'text' ? `<label>Text</label><input class="wide" id="pText">
      <label>Schrift</label><select class="wide" id="pFont">${fontOptions(L)}</select>
      <label>Größe</label><input id="pSize" inputmode="decimal"><label>Farbe</label><input id="pCol" type="color" style="padding:0;height:28px">
      <div class="full"><button id="pBold" class="${L.bold ? 'on' : ''}"><b>F</b></button><button id="pItal" class="${L.italic ? 'on' : ''}"><i>K</i></button>${L.fontInfo ? `<span class="fi">${L.fontInfo}</span>` : ''}</div>` : ''}
    <div class="full"><label><input type="checkbox" id="pSh" ${L.shadow && L.shadow.on ? 'checked' : ''}> Schlagschatten</label></div>
    ${L.shadow && L.shadow.on ? `<label>Vers. X</label><input id="pShX" inputmode="decimal"><label>Y</label><input id="pShY" inputmode="decimal">
      <label>Weich</label><input id="pShB" inputmode="decimal"><label>Deckk.</label><input id="pShO" inputmode="decimal">
      <label>Farbe</label><input id="pShC" type="color" style="padding:0;height:28px"><span class="fi" style="grid-column:3/-1">mm bzw. %</span>` : ''}
    ${window.extraPropsHtml ? extraPropsHtml(L) : ''}
    <div class="full">
      ${L.type === 'image' ? `<button id="pWhite" class="${L.white ? 'on' : ''}">Weiß entfernen</button>` : ''}
      <button id="pFlip">Spiegeln</button><button id="pR0">Drehung 0°</button>
    </div>`;
  $('#pName').value = L.name;
  for (const [k, v] of [['pX', L.x], ['pY', L.y], ['pW', L.w], ['pH', L.h], ['pR', L.rot]]) $('#' + k).value = fmt(v);
  const num = s => parseFloat(String(s).replace(',', '.'));
  const bind = (id, fn) => { const i = $('#' + id); i.addEventListener('focus', () => commit()); i.addEventListener('change', () => { const v = num(i.value); if (!isNaN(v)) { fn(v); redraw(); renderProps(); renderPanelLight(); } }); };
  bind('pX', v => L.x = v); bind('pY', v => L.y = v); bind('pR', v => L.rot = v);
  bind('pW', v => { const k = v / L.w; L.h *= k; L.w = v; if (L.type === 'text') { L.size *= k; L.tw *= k; } });
  bind('pH', v => { const k = v / L.h; L.w *= k; L.h = v; if (L.type === 'text') { L.size *= k; L.tw *= k; } });
  $('#pName').addEventListener('focus', () => commit()); $('#pName').addEventListener('input', e => { L.name = e.target.value; renderPanelLight(); });
  if (L.type === 'text') {
    $('#pText').value = L.text; $('#pCol').value = L.color;
    $('#pText').addEventListener('focus', () => commit());
    $('#pText').addEventListener('input', e => { setLayerText(L, e.target.value); redraw(); renderPanelLight(); });
    $('#pCol').addEventListener('input', e => { L.color = e.target.value; redraw(); });
    $('#pSize').value = fmt(L.size * MM_PT);
    const refit = () => { const k = L.w / (L.tw || L.w); measureText(L); L.tw = L.w; L.w *= k; redraw(); };
    $('#pSize').addEventListener('focus', () => commit());
    $('#pSize').addEventListener('change', e => { const v = num(e.target.value); if (v > 0) { const base = L.y + L.size * 0.95; L.size = v / MM_PT; L.y = base - L.size * 0.95; refit(); renderProps(); } });
    $('#pFont').addEventListener('change', e => { commit(); L.font = e.target.value; if (L.origFont) { const o = L.font === L.origFont; L.bold = o ? false : L.subBold; L.italic = o ? false : L.subItalic; } L.fontLabel = e.target.selectedOptions[0].textContent; refit(); });
    if (L.origFont) $('#pFont').addEventListener('change', () => renderProps(true));
    $('#pBold').onclick = () => { commit(); L.bold = !L.bold; refit(); renderProps(true); };
    $('#pItal').onclick = () => { commit(); L.italic = !L.italic; refit(); renderProps(true); };
  }
  $('#pSh').onchange = e => { commit(); L.shadow = { ...(L.shadow || { dx: 1.5, dy: 1.5, blur: 2, opacity: 0.45, color: '#000000' }), on: e.target.checked }; renderProps(true); redraw(); };
  if (L.shadow && L.shadow.on) {
    const S = L.shadow; $('#pShX').value = fmt(S.dx); $('#pShY').value = fmt(S.dy); $('#pShB').value = fmt(S.blur); $('#pShO').value = Math.round(S.opacity * 100); $('#pShC').value = S.color;
    const setS = (k, f) => { const i = $('#' + k); i.addEventListener('focus', () => commit()); i.addEventListener('input', () => { const v = f(i.value); if (v !== null) { L.shadow = { ...L.shadow, ...v }; redraw(); } }); };
    setS('pShX', v => isNaN(num(v)) ? null : { dx: num(v) }); setS('pShY', v => isNaN(num(v)) ? null : { dy: num(v) });
    setS('pShB', v => isNaN(num(v)) ? null : { blur: Math.max(0, num(v)) }); setS('pShO', v => isNaN(num(v)) ? null : { opacity: clamp(num(v) / 100, 0, 1) });
    setS('pShC', v => ({ color: v }));
  }
  if ($('#pWhite')) $('#pWhite').onclick = () => { commit(); toggleWhite(L); renderAll(); };
  $('#pFlip').onclick = () => { commit(); const src = L.type === 'text' || L.type === 'shape' ? layerBitmap(L) : L.img; const c = makeCanvas(src.width, src.height), g = c.getContext('2d'); g.translate(c.width, 0); g.scale(-1, 1); g.drawImage(src, 0, 0); if (L.type === 'text' || L.type === 'shape') { L.type = 'image'; } L.img = c; L.orig = null; L.white = false; renderAll(); };
  $('#pR0').onclick = () => { commit(); L.rot = 0; renderAll(); };
  if (window.bindExtraProps) bindExtraProps(L);
}
function renderPanelLight() { const p = page(); const rows = document.querySelectorAll('#layers .ly'); p.layers.slice().reverse().forEach((L, i) => { const r = rows[i]; if (!r) return; r.querySelector('.ln').textContent = L.name; r.querySelector('.op').textContent = L.type === 'bg' ? '' : Math.round(L.opacity * 100) + ' %'; }); }

function toggleWhite(L) {
  if (L.white) { L.img = L.orig || L.img; L.white = false; return; }
  const src = L.img, c = makeCanvas(src.width, src.height), g = c.getContext('2d'); g.drawImage(src, 0, 0);
  const id = g.getImageData(0, 0, c.width, c.height), a = id.data;
  for (let i = 0; i < a.length; i += 4) {
    const lum = (0.3 * a[i] + 0.59 * a[i + 1] + 0.11 * a[i + 2]) / 255;
    const t = clamp((0.88 - lum) / 0.38, 0, 1); // hell -> durchsichtig, Tinte bleibt
    a[i + 3] = Math.round(a[i + 3] * t);
    if (t > 0) { const k = 1 / Math.max(t, .35); for (let j = 0; j < 3; j++) a[i + j] = clamp(255 - (255 - a[i + j]) * k, 0, 255); }
  }
  g.putImageData(id, 0, 0); L.orig = src; L.img = c; L.white = true;
}

$('#opacity').addEventListener('pointerdown', () => commit());
$('#opacity').addEventListener('keydown', () => commit());
$('#opacity').addEventListener('input', e => { const L = activeLayer(); if (!L || L.type === 'bg') return; L.opacity = e.target.value / 100; $('#opVal').textContent = e.target.value + ' %'; renderPanelLight(); redraw(); });
function moveLayer(dir) { const p = page(), L = activeLayer(); if (!L || L.type === 'bg') return; const i = p.layers.indexOf(L), j = i + dir; if (j < 0 || j >= p.layers.length || p.layers[j].type === 'bg') return; commit(); p.layers.splice(i, 1); p.layers.splice(j, 0, L); renderAll(); }
$('#lyUp').onclick = () => moveLayer(1); $('#lyDown').onclick = () => moveLayer(-1);
function dupLayer() { const p = page(); if (p.sel) return $('#selLayer').onclick(); const L = activeLayer(); if (!L) return; commit(); const c = { ...L, id: uid++, name: L.name + ' Kopie', type: L.type === 'bg' ? 'image' : L.type, locked: false, x: L.x + 5, y: L.y + 5 }; p.layers.push(c); p.active = c.id; renderAll(); }
$('#lyDup').onclick = dupLayer;
function delLayer() { const p = page(), L = activeLayer(); if (!L || L.type === 'bg') return; commit(); p.layers.splice(p.layers.indexOf(L), 1); p.active = p.layers.length ? p.layers[p.layers.length - 1].id : null; renderAll(); }
$('#lyDel').onclick = delLayer;
$('#btnPaste').onclick = paste;

// ---------- Tabs ----------
function renderTabs() {
  const el = $('#tabs'); el.innerHTML = '';
  state.docs.forEach((d, i) => {
    const t = document.createElement('div'); t.className = 'tab' + (i === state.cur ? ' act' : ''); t.dataset.id = d.id;
    t.innerHTML = `<span class="kind">${d.kind}</span><span class="nm"></span><button class="x" title="Schließen">✕</button>`;
    t.querySelector('.nm').textContent = d.name; t.title = d.name;
    t.onclick = ev => { if (ev.target.closest('.x')) return; switchDoc(i); };
    t.querySelector('.x').onclick = () => { state.docs.splice(i, 1); state.cur = Math.min(state.cur, state.docs.length - 1); if (i < state.cur) state.cur--; renderAll(); };
    el.appendChild(t);
  });
  const add = document.createElement('button'); add.id = 'addTab'; add.textContent = '+'; add.title = 'Öffnen'; add.onclick = () => openDialog(); el.appendChild(add);
}
function switchDoc(i) { state.cur = i; const d = doc(); if (!d.fitted) fitView(); renderAll(); }

// ---------- Status ----------
function updatePos(m) { $('#stPos').textContent = `x ${fmt(m.x)} · y ${fmt(m.y)} mm`; }
function updateStatus() {
  const d = doc(); $('#stZoom').textContent = d ? Math.round(d.zoom / (96 / 25.4) * 100) + ' %' : '–';
  const p = page(); $('#stSize').textContent = p ? `${fmt(p.w)} × ${fmt(p.h)} mm` : '';
  $('#pageNav').style.display = d && d.pages.length > 1 ? 'flex' : 'none';
  if (d) $('#pgLbl').textContent = `Seite ${d.pageIdx + 1}/${d.pages.length}`;
  $('#btnUndo').disabled = !d || !d.hist.length; $('#btnRedo').disabled = !d || !d.fut.length;
}
$('#pgPrev').onclick = () => { const d = doc(); if (d.pageIdx > 0) { d.pageIdx--; d.hist = []; d.fut = []; fitView(); renderAll(); } };
$('#pgNext').onclick = () => { const d = doc(); if (d.pageIdx < d.pages.length - 1) { d.pageIdx++; d.hist = []; d.fut = []; fitView(); renderAll(); } };

function renderAll() { renderTabs(); renderPanel(); updateStatus(); updateSelbar(); document.querySelectorAll('#tools [data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === state.tool)); redraw(); }
function setTool(t) { state.tool = t; if (['move', 'text', 'replace'].includes(t)) { const p = page(); if (p) p.sel = null; } renderAll(); }
document.querySelectorAll('#tools [data-tool]').forEach(b => b.onclick = () => setTool(b.dataset.tool));

// ---------- Kopfzeile ----------
$('#btnOpen').onclick = () => openDialog();
$('#file').onchange = async e => { for (const f of e.target.files) await openFile(f); e.target.value = ''; };
$('#btnNew').onclick = () => { const p = { w: 210, h: 297, res: 8, layers: [] }; const bg = makeCanvas(210 * 2, 297 * 2); const g = bg.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, bg.width, bg.height); p.layers.push(newLayer({ type: 'bg', name: 'Hintergrund', img: bg, w: 210, h: 297, locked: true })); addDoc(newDoc(`Unbenannt ${state.docs.length + 1}`, 'A4', [p])); };
$('#btnUndo').onclick = undo; $('#btnRedo').onclick = redo;
$('#btnRulers').onclick = () => { state.rulers = !state.rulers; $('#btnRulers').classList.toggle('on', state.rulers); $('#work').classList.toggle('norulers', !state.rulers); setTimeout(resize, 0); };
$('#btnGrid').onclick = () => { state.grid = !state.grid; $('#btnGrid').classList.toggle('on', state.grid); redraw(); };
$('#gridSize').onchange = e => { state.gridMm = +e.target.value; state.grid = true; $('#btnGrid').classList.add('on'); redraw(); };
$('#btnSnap').onclick = () => { state.snap = !state.snap; $('#btnSnap').classList.toggle('on', state.snap); toast(state.snap ? 'Magnet an' : 'Magnet aus'); };
$('#btnFit').onclick = fitView;
$('#zoomIn').onclick = () => zoomAt(1.25, VW / 2, VH / 2); $('#zoomOut').onclick = () => zoomAt(0.8, VW / 2, VH / 2);
$('#hintOk').onclick = () => { $('#hint').style.display = 'none'; };
$('#panelToggle').onclick = () => $('#panel').classList.toggle('open');
$('#panelClose').onclick = () => $('#panel').classList.remove('open');

// ---------- Öffnen ----------
async function openFile(f, handle) {
  const n0 = state.docs.length;
  await openFileInner(f);
  if (handle && state.docs.length > n0) doc().handle = handle;
}
async function openFileInner(f) {
  if (/\.psd$/i.test(f.name) || f.type === 'image/vnd.adobe.photoshop') return openPsd(f);
  if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) return openPdf(f);
  if (!f.type.startsWith('image/')) return toast('Nur PDF, PSD oder Bilder');
  const img = await createImageBitmap(f).catch(() => null); if (!img) return toast('Bild konnte nicht gelesen werden');
  let c = makeCanvas(img.width, img.height); c.getContext('2d').drawImage(img, 0, 0);
  const maxPx = 4096; if (Math.max(c.width, c.height) > maxPx) { const k = maxPx / Math.max(c.width, c.height), c2 = makeCanvas(c.width * k, c.height * k); c2.getContext('2d').drawImage(c, 0, 0, c2.width, c2.height); c = c2; }
  const mm = 25.4 / IMG_DPI * Math.max(img.width, img.height) / Math.max(c.width, c.height);
  const p = { w: c.width * mm, h: c.height * mm, res: 1 / mm, layers: [newLayer({ type: 'bg', name: 'Hintergrund', img: c, w: c.width * mm, h: c.height * mm, locked: true })] };
  addDoc(newDoc(f.name.replace(/\.[^.]+$/, ''), (f.type.split('/')[1] || 'Bild').toUpperCase().replace('JPEG', 'JPG'), [p]));
}
async function pdfLib() { await loadScript(VENDOR + 'pdfjs/pdf.min.js'); const l = window.pdfjsLib; l.GlobalWorkerOptions.workerSrc = VENDOR + 'pdfjs/pdf.worker.min.js'; return l; }
async function openPdf(f) { toast('PDF wird geladen …'); return openPdfBytes(new Uint8Array(await f.arrayBuffer()), f.name); }
async function openPdfBytes(bytes, fname, at) {
  const l = await pdfLib(); const pdf = await l.getDocument({ data: bytes.slice(), isEvalSupported: false, fontExtraProperties: true }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const pg = await pdf.getPage(i); const v = pg.getViewport({ scale: 1 });
    const w = v.width / MM_PT, h = v.height / MM_PT;
    pages.push({ w, h, res: PDF_RES, pdfPage: i, bgReady: false, layers: [newLayer({ type: 'bg', name: `PDF-Seite ${i}`, img: makeCanvas(2, 2), w, h, locked: true })] });
  }
  const d = newDoc(fname.replace(/\.pdf$/i, ''), 'PDF', pages); d.pdf = pdf; d.pdfBytes = bytes;
  if (at != null) { state.docs.splice(at, 0, d); state.cur = at; fitView(); renderAll(); } else addDoc(d);
}
async function ensurePdfBg(d, p) {
  if (p.loading) return; p.loading = true;
  const pg = await d.pdf.getPage(p.pdfPage); const v1 = pg.getViewport({ scale: 1 });
  const vp = pg.getViewport({ scale: p.res * p.w / v1.width });
  const c = makeCanvas(vp.width, vp.height), g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  await pg.render({ canvasContext: g, viewport: vp }).promise;
  p.layers[0].img = c; p.bgReady = true;
  try { p.textItems = await readText(pg, p); } catch (err) { console.warn('Text lesen', err); p.textItems = []; }
  renderAll();
}
// Dateien auf das Fenster ziehen
window.addEventListener('dragover', e => { e.preventDefault(); });
window.addEventListener('drop', async e => { e.preventDefault(); for (const f of e.dataTransfer.files) await openFile(f); });
// Bild aus der System-Zwischenablage
window.addEventListener('paste', async e => {
  if (e.target.closest && e.target.closest('input')) return;
  const it = [...(e.clipboardData && e.clipboardData.items || [])].find(i => i.type.startsWith('image/'));
  if (!it) return paste();
  e.preventDefault(); const img = await createImageBitmap(it.getAsFile()); const c = makeCanvas(img.width, img.height); c.getContext('2d').drawImage(img, 0, 0);
  if (!doc()) return openFile(new File([it.getAsFile()], 'Eingefügt.png', { type: it.type }));
  const mm = 25.4 / 150; addImageLayer(c, c.width * mm, c.height * mm, 'Eingefügt'); toast('Bild eingefügt');
});

// ---------- Export ----------
function download(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] }) && /iPhone|iPad|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document) { navigator.share({ files: [file] }).catch(() => {}); return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
// PDF-Export: jede Seite wird fest zu EINEM Bild zusammengefügt (keine Ebenen, keine abtrennbaren Objekte, nicht umkehrbar).
const EXPORT_RES = 300 / 25.4;
function exportRes(d, p) { return d.pdf || d.kind === 'A4' ? EXPORT_RES : pageRes(p); }
async function pageBackground(d, p, res) { // Hintergrund in Export-Auflösung (PDF-Seite neu gerendert)
  if (!(d.pdf && p.pdfPage)) return p.layers[0];
  const pg = await d.pdf.getPage(p.pdfPage), v1 = pg.getViewport({ scale: 1 });
  const vp = pg.getViewport({ scale: p.w * res / v1.width });
  const bg = makeCanvas(vp.width, vp.height), bgc = bg.getContext('2d'); bgc.fillStyle = '#fff'; bgc.fillRect(0, 0, bg.width, bg.height);
  await pg.render({ canvasContext: bgc, viewport: vp }).promise;
  for (const cut of p.layers[0].cuts || []) eraseWithMask(bg, cut, p.layers[0], true);
  return { ...p.layers[0], img: bg };
}
async function flattenPage(d, p, res = EXPORT_RES) {
  const c = makeCanvas(p.w * res, p.h * res), g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  const layers = [await pageBackground(d, p, res), ...p.layers.slice(1)];
  g.setTransform(res, 0, 0, res, 0, 0);
  for (const L of layers) drawLayer(g, L);
  return c;
}
async function buildPdf(d) {
  await loadScript(VENDOR + 'pdf-lib.min.js'); const { PDFDocument } = window.PDFLib;
  const out = await PDFDocument.create();
  out.setTitle(d.name); out.setProducer('Bildwerk'); out.setCreator('Bildwerk');
  for (const p of d.pages) {
    const c = await flattenPage(d, p, exportRes(d, p));
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
    const img = await out.embedJpg(new Uint8Array(await blob.arrayBuffer()));
    const pdfPage = out.addPage([p.w * MM_PT, p.h * MM_PT]);
    pdfPage.drawImage(img, { x: 0, y: 0, width: p.w * MM_PT, height: p.h * MM_PT });
  }
  return new Blob([await out.save()], { type: 'application/pdf' });
}
async function buildImage(d, p, type) { const c = await flattenPage(d, p, exportRes(d, p)); return new Promise(r => c.toBlob(r, type, 0.92)); }
// PSD mit Ebenen (aktuelle Seite). Jede Ebene wird in Dokument-Pixel gerechnet (Drehung, Schatten eingerechnet), Deckkraft/Sichtbarkeit bleiben einstellbar.
async function buildPsd(d) {
  await loadScript('vendor/ag-psd.min.js');
  const p = page(), res = exportRes(d, p), W = Math.round(p.w * res), H = Math.round(p.h * res);
  const children = [];
  const bgL = await pageBackground(d, p, res);
  const layers = [bgL, ...p.layers.slice(1)];
  for (const L of layers) {
    if (L.type === 'bg' && L.emptyBg) continue;
    const c = makeCanvas(W, H), g = c.getContext('2d'); g.setTransform(res, 0, 0, res, 0, 0);
    drawLayer(g, { ...L, visible: true, opacity: 1, blend: undefined });
    const crop = cropAlpha(c); if (!crop) continue;
    children.push({ name: L.type === 'text' ? (L.text || L.name) : L.name, canvas: crop.c, left: crop.x, top: crop.y, opacity: L.type === 'bg' ? 1 : L.opacity, hidden: !L.visible, blendMode: L.blend ? L.blend.replace('-', ' ') : (L.psdBlend || 'normal') });
  }
  const comp = await flattenPage(d, p, res);
  const dpi = Math.round(res * 25.4);
  const psd = { width: W, height: H, canvas: comp, children,
    imageResources: { resolutionInfo: { horizontalResolution: dpi, horizontalResolutionUnit: 'PPI', widthUnit: 'Inches', verticalResolution: dpi, verticalResolutionUnit: 'PPI', heightUnit: 'Inches' } } };
  if (window.preparePsdColor) await preparePsdColor(d, psd);
  const buf = window.agPsd.writePsd(psd, { generateThumbnail: true });
  return new Blob([buf], { type: 'image/vnd.adobe.photoshop' });
}
const MODE_NAMES = { 0: 'Bitmap', 1: 'Graustufen', 2: 'Indizierte Farben', 3: 'RGB', 4: 'CMYK' };
function applyPsdMask(cv, left, top, m) {
  const w = cv.width, h = cv.height, a = makeCanvas(w, h), g = a.getContext('2d');
  const def = m.defaultColor || 0; g.fillStyle = `rgb(${def},${def},${def})`; g.fillRect(0, 0, w, h);
  g.clearRect((m.left || 0) - left, (m.top || 0) - top, m.canvas.width, m.canvas.height);
  g.drawImage(m.canvas, (m.left || 0) - left, (m.top || 0) - top);
  const id = g.getImageData(0, 0, w, h), d = id.data; for (let i = 0; i < d.length; i += 4) { d[i + 3] = d[i]; }
  g.putImageData(id, 0, 0);
  const o = makeCanvas(w, h), og = o.getContext('2d'); og.drawImage(cv, 0, 0); og.globalCompositeOperation = 'destination-in'; og.drawImage(a, 0, 0); return o;
}
function clipTo(cv, left, top, base) {
  const o = makeCanvas(cv.width, cv.height), g = o.getContext('2d'); g.drawImage(cv, 0, 0);
  g.globalCompositeOperation = 'destination-in'; g.drawImage(base.cv, base.left - left, base.top - top); return o;
}
function cropAlpha(c) {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, w = c.width, h = c.height;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) { const row = y * w * 4; for (let x = 0; x < w; x++) if (d[row + x * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y; } }
  if (x1 < 0) return null;
  const o = makeCanvas(x1 - x0 + 1, y1 - y0 + 1); o.getContext('2d').drawImage(c, -x0, -y0); return { c: o, x: x0, y: y0 };
}
async function openPsd(f) {
  toast('PSD wird geladen …');
  await loadScript('vendor/ag-psd.min.js');
  let psd; try { psd = window.agPsd.readPsd(await f.arrayBuffer(), { skipThumbnail: true }); } catch (e) { console.warn(e); return toast('PSD konnte nicht gelesen werden'); }
  const ri = psd.imageResources && psd.imageResources.resolutionInfo;
  const dpi = ri && ri.horizontalResolution ? ri.horizontalResolution * (ri.horizontalResolutionUnit === 'PPCM' ? 2.54 : 1) : 72;
  const mm = 25.4 / dpi, W = psd.width * mm, H = psd.height * mm;
  const flat = []; let skipped = 0, effectsLost = 0; let base = null;
  const gAngle = (psd.imageResources && psd.imageResources.globalAngle) ?? 120;
  const BLENDS = ['multiply', 'screen', 'overlay', 'darken', 'lighten', 'color dodge', 'color burn', 'hard light', 'soft light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'];
  const walk = (list, op, hidden) => { for (const ch of list || []) {
    const o = op * (ch.opacity ?? 1), hd = hidden || !!ch.hidden;
    if (ch.children) { walk(ch.children, ch.blendMode === 'pass through' || !ch.blendMode ? o : o, hd); continue; }
    if (!ch.canvas || !ch.canvas.width) { skipped++; continue; }
    let cv = ch.canvas;
    // Ebenenmaske anwenden
    if (ch.mask && ch.mask.canvas && !ch.mask.disabled) cv = applyPsdMask(cv, ch.left || 0, ch.top || 0, ch.mask);
    // Schnittmaske: auf die darunterliegende Grundebene begrenzen
    if (ch.clipping && base) cv = clipTo(cv, ch.left || 0, ch.top || 0, base);
    const L = newLayer({ name: ch.name || 'Ebene', img: cv, x: (ch.left || 0) * mm, y: (ch.top || 0) * mm, w: cv.width * mm, h: cv.height * mm, opacity: o * (ch.fillOpacity ?? 1), visible: !hd });
    const bm = (ch.blendMode || 'normal'); if (BLENDS.includes(bm)) L.blend = bm.replace(' ', '-'); else if (bm !== 'normal') L.psdBlend = bm;
    const ds = ch.effects && ch.effects.dropShadow && ch.effects.dropShadow.find(x => x.enabled !== false);
    if (ds && !ch.effects.disabled) {
      const a = ((ds.useGlobalLight ? gAngle : ds.angle) ?? 120) * Math.PI / 180, dist = (ds.distance && ds.distance.value || 0) * mm, size = (ds.size && ds.size.value || 0) * mm;
      const c = ds.color || { r: 0, g: 0, b: 0 }, hx = v => Math.round(v || 0).toString(16).padStart(2, '0');
      L.shadow = { on: true, dx: -Math.cos(a) * dist, dy: Math.sin(a) * dist, blur: size, opacity: ds.opacity ?? 0.75, color: '#' + hx(c.r) + hx(c.g) + hx(c.b) };
    }
    if (ch.effects && Object.keys(ch.effects).some(k => !['dropShadow', 'scale', 'disabled'].includes(k))) effectsLost++;
    if (!ch.clipping) base = { cv, left: ch.left || 0, top: ch.top || 0 };
    flat.push(L);
  } };
  walk(psd.children, 1, false);
  let bg;
  const first = flat[0];
  if (first && /^(hintergrund|background)$/i.test(first.name) && Math.abs(first.w - W) < mm && Math.abs(first.h - H) < mm) { flat.shift(); bg = { ...first, type: 'bg', locked: true, x: 0, y: 0 }; }
  else if (!flat.length && psd.canvas) bg = newLayer({ type: 'bg', name: 'Hintergrund', img: psd.canvas, w: W, h: H, locked: true });
  else bg = newLayer({ type: 'bg', name: 'Hintergrund (leer)', img: makeCanvas(2, 2), w: W, h: H, locked: true, emptyBg: true, visible: true });
  if (bg.emptyBg) { const t = makeCanvas(2, 2); bg.img = t; }
  const p = { w: W, h: H, res: 1 / mm, layers: [bg, ...flat] };
  addDoc(newDoc(f.name.replace(/\.psd$/i, ''), 'PSD', [p]));
  const d = doc(); d.psdMode = psd.colorMode ?? 3; d.psdBits = psd.bitsPerChannel || 8; d.colorSpace = 'original';
  const notes = []; if (skipped) notes.push(`${skipped} Einstellungsebenen ausgelassen`); if (effectsLost) notes.push(`Effekte außer Schlagschatten bei ${effectsLost} Ebenen nicht übernommen`);
  if (d.psdMode !== 3) notes.push(`${MODE_NAMES[d.psdMode] || 'Sonderfarbraum'} wird beim Bearbeiten als RGB angezeigt`);
  toast(`PSD geöffnet: ${flat.length + (bg.emptyBg ? 0 : 1)} Ebenen` + (notes.length ? ' – ' + notes.join(', ') : ''));
  renderAll();
}

// ---------- Öffnen und Speichern (direkt in die Datei, wo der Browser es erlaubt) ----------
const canPick = 'showOpenFilePicker' in window && 'showSaveFilePicker' in window;
const TYPES = {
  pdf: { description: 'PDF', accept: { 'application/pdf': ['.pdf'] } },
  psd: { description: 'Photoshop (PSD)', accept: { 'image/vnd.adobe.photoshop': ['.psd'] } },
  jpg: { description: 'JPEG', accept: { 'image/jpeg': ['.jpg', '.jpeg'] } },
  png: { description: 'PNG', accept: { 'image/png': ['.png'] } },
};
async function openDialog() {
  if (!canPick) return $('#file').click();
  let hs; try { hs = await window.showOpenFilePicker({ multiple: true, types: [{ description: 'PDF, PSD, Bilder, Arbeitsstand', accept: { 'application/pdf': ['.pdf'], 'image/vnd.adobe.photoshop': ['.psd'], 'image/*': ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.gif'], 'application/x-bildwerk': ['.bildwerk'] } }] }); } catch (e) { return; }
  for (const h of hs) await openFile(await h.getFile(), h);
}
async function writeHandle(h, blob) {
  if (h.queryPermission && (await h.queryPermission({ mode: 'readwrite' })) !== 'granted' && (await h.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('keine Schreibrechte');
  const w = await h.createWritable(); await w.write(blob); await w.close();
}
async function saveAs(blob, name, fmt) {
  if (canPick) {
    let h; try { h = await window.showSaveFilePicker({ suggestedName: name, types: [TYPES[fmt]] }); } catch (e) { return null; }
    await writeHandle(h, blob); toast(`Gespeichert: ${h.name}`); return h;
  }
  const n = await askName(name, fmt); if (!n) return null;
  download(blob, n); return { name: n, dl: true };
}
// Safari kann keinen Speichern-Dialog öffnen: Dateiname vorher abfragen, dann landet die Datei unter diesem Namen in „Downloads“
function askName(name, fmt) {
  return new Promise(res => {
    const el = $('#nameDlg'), inp = el.querySelector('input'), ext = '.' + fmt;
    el.querySelector('.ext').textContent = ext; inp.value = name.replace(/\.[a-z]+$/i, '');
    const done = v => { el.classList.remove('show'); inp.onkeydown = null; res(v); };
    el.querySelector('.ok').onclick = () => { const v = inp.value.trim().replace(/[\/:*?"<>|]/g, '-'); done(v ? v + ext : null); };
    el.querySelector('.no').onclick = () => done(null);
    inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') el.querySelector('.ok').click(); if (e.key === 'Escape') done(null); };
    el.classList.add('show'); setTimeout(() => { inp.focus(); inp.select(); }, 0);
  });
}
async function saveAsDoc() {
  const d = doc(); if (!d) return; const fmt = fmtOf(d);
  if (fmt === 'psd' && d.pages.length > 1) toast(`PSD enthält Seite ${d.pageIdx + 1} (PSD kennt nur eine Seite)`);
  const h = await saveAs(await buildFor(d, fmt), `${d.saveName || d.name}.${fmt}`, fmt); if (!h) return;
  d.saveName = h.name.replace(/\.[a-z]+$/i, ''); d.name = d.saveName; d.saved = true;
  if (h.dl) toast(`„${h.name}“ liegt in „Downloads“`); else { d.handle = h; d.pdfOverwriteOk = true; }
  renderAll();
}
function fmtOf(d) { return { PSD: 'psd', PDF: 'pdf', JPG: 'jpg', PNG: 'png' }[d.kind] || (d.kind === 'A4' ? 'pdf' : 'png'); }
async function buildFor(d, fmt) {
  if (fmt === 'pdf') return buildPdf(d);
  if (fmt === 'psd') return buildPsd(d);
  return buildImage(d, page(), fmt === 'jpg' ? 'image/jpeg' : 'image/png');
}
async function exportAs(fmt) {
  const d = doc(); if (!d) return;
  toast({ pdf: 'PDF wird erstellt – Ebenen werden zusammengefügt …', psd: 'PSD wird erstellt – Ebenen bleiben erhalten …', jpg: 'JPEG wird erstellt …', png: 'PNG wird erstellt …' }[fmt]);
  if ((fmt === 'jpg' || fmt === 'png') && d.pages.length > 1) { // jede Seite als eigene Datei
    for (let i = 0; i < d.pages.length; i++) download(await buildImage(d, d.pages[i], fmt === 'jpg' ? 'image/jpeg' : 'image/png'), `${d.name} Seite ${i + 1}.${fmt}`);
    return toast(`${d.pages.length} Seiten als ${fmt.toUpperCase()} gespeichert`);
  }
  if (fmt === 'psd' && d.pages.length > 1) toast(`PSD enthält Seite ${d.pageIdx + 1} (PSD kennt nur eine Seite)`);
  const blob = await buildFor(d, fmt);
  const name = `${d.name}${fmt === 'pdf' && d.kind === 'PDF' ? ' (bearbeitet)' : ''}.${fmt}`;
  await saveAs(blob, name, fmt);
}
async function save() {
  const d = doc(); if (!d) return;
  const fmt = fmtOf(d);
  if (d.handle && canPick) {
    if (fmt === 'pdf' && !d.pdfOverwriteOk) return askConfirm('Original-PDF überschreiben? Alle Ebenen werden fest eingerechnet, das lässt sich in der Datei nicht rückgängig machen.', 'Überschreiben', async () => { d.pdfOverwriteOk = true; await save(); }, 'Als Kopie', () => exportAs('pdf'));
    toast('Speichere …');
    try { await writeHandle(d.handle, await buildFor(d, fmt)); toast(`Gespeichert in „${d.handle.name}“`); d.saved = true; }
    catch (e) { console.warn(e); toast('Speichern nicht erlaubt – bitte „Speichern unter“'); }
    return;
  }
  const h = await (async () => { const blob = await buildFor(d, fmt); return saveAs(blob, `${d.saveName || (d.name + (fmt === 'pdf' && d.kind === 'PDF' ? ' (bearbeitet)' : ''))}.${fmt}`, fmt); })();
  if (h && !h.dl) d.handle = h;
  if (h && h.dl) { d.saveName = h.name.replace(/\.[a-z]+$/i, ''); toast(`„${h.name}“ liegt in „Downloads“`); }
}
function askConfirm(text, okLabel, ok, altLabel, alt) {
  const el = $('#confirm'); el.querySelector('.t').textContent = text;
  const [b1, b2, b3] = el.querySelectorAll('button'); b1.textContent = okLabel; b2.textContent = altLabel;
  const close = () => el.classList.remove('show');
  b1.onclick = () => { close(); ok(); }; b2.onclick = () => { close(); alt(); }; b3.onclick = close;
  el.classList.add('show');
}
$('#btnSave').onclick = () => save();
$('#btnSaveAs').onclick = () => saveAsDoc();
$('#btnPdf').onclick = () => exportAs('pdf');
$('#btnPsd').onclick = () => exportAs('psd');
$('#btnJpg').onclick = () => exportAs('jpg');
$('#btnPng').onclick = () => exportAs('png');

// ---------- Tastatur ----------
window.addEventListener('keydown', e => {
  if (isTyping(e)) return;
  if (document.activeElement && document.activeElement.matches && document.activeElement.matches('input[type=checkbox],input[type=range],input[type=color]') && !e.metaKey && !e.ctrlKey) document.activeElement.blur();
  const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); redo(); return; }
  if (mod && k === 's') { e.preventDefault(); e.shiftKey ? saveAsDoc() : save(); return; }
  if (mod && k === 'o') { e.preventDefault(); openDialog(); return; }
  if (mod && (k === 'backspace' || k === 'delete') && window.fillArea) { e.preventDefault(); fillArea(state.bgc); return; }
  if (mod && e.altKey && e.code === 'KeyN' && window.newEmptyLayer) { e.preventDefault(); newEmptyLayer(); return; }
  if (mod && k === 'c') { e.preventDefault(); copy(); return; }
  if (mod && k === 'x') { e.preventDefault(); cutToClipboard(); return; }
  if (mod && k === 'a') { e.preventDefault(); selectAll(); return; }
  if (mod && k === 'd') { e.preventDefault(); const p = page(); if (p) { p.sel = null; updateSelbar(); redraw(); } return; }
  if (mod && e.shiftKey && k === 'i') { e.preventDefault(); const p = page(); if (p && p.sel) { invertSelection(p); redraw(); } return; }
  if (mod && k === 'j') { e.preventDefault(); if (e.shiftKey) cutSelection(true); else dupLayer(); return; }
  if (mod && k === 'r') { e.preventDefault(); $('#btnRulers').onclick(); return; }
  if (mod && k === '0') { e.preventDefault(); fitView(); return; }
  if (mod && (k === '+' || k === '=')) { e.preventDefault(); zoomAt(1.25, VW / 2, VH / 2); return; }
  if (mod && k === '-') { e.preventDefault(); zoomAt(0.8, VW / 2, VH / 2); return; }
  if (mod) return;
  if (k === ' ') { if (!spaceDown) { spaceDown = true; stage.style.cursor = 'grab'; } e.preventDefault(); return; }
  if (k === 'v') setTool('move'); else if (k === 'm') setTool(e.shiftKey ? 'ellipse' : 'select'); else if (k === 'w') setTool('wand'); else if (k === 'i') setTool('pick'); else if (k === 't') setTool('text'); else if (k === 'r') setTool('replace'); else if (k === 'h') setTool('hand');
  else if (EXT_KEYS[k]) setTool(EXT_KEYS[k]);
  else if (k === 'escape') { const p = page(); if (p) { p.sel = null; updateSelbar(); redraw(); } }
  else if ((k === 'delete' || k === 'backspace') && e.altKey && window.fillArea) { e.preventDefault(); fillArea(state.fg); }
  else if (k === 'delete' || k === 'backspace') { e.preventDefault(); if (page() && page().sel) cutSelection(false); else delLayer(); }
  else if (k.startsWith('arrow')) {
    const L = activeLayer(); if (!L || L.type === 'bg') return; e.preventDefault(); commit(); const st = e.shiftKey ? 10 : 1;
    if (k === 'arrowleft') L.x -= st; if (k === 'arrowright') L.x += st; if (k === 'arrowup') L.y -= st; if (k === 'arrowdown') L.y += st; redraw(); renderProps();
  }
});
window.addEventListener('keyup', e => { if (e.key === ' ') { spaceDown = false; stage.style.cursor = ''; } });

// ---------- Demo-Dokumente ----------
async function demoContractPdf() {
  await loadScript(VENDOR + 'pdf-lib.min.js'); const { PDFDocument, StandardFonts, rgb } = window.PDFLib;
  const doc = await PDFDocument.create(), pg = doc.addPage([595.28, 841.89]);
  const R = await doc.embedFont(StandardFonts.Helvetica), B = await doc.embedFont(StandardFonts.HelveticaBold);
  const H = 841.89, mm = v => v * MM_PT, T = (t, x, y, size, f = R, c = rgb(.13, .13, .13)) => pg.drawText(t, { x: mm(x), y: H - mm(y), size, font: f, color: c });
  pg.drawRectangle({ x: mm(20), y: H - mm(24), width: mm(6), height: mm(6), color: rgb(.11, .23, .36) });
  T('Mietvertrag über Wohnraum', 30, 23.5, 20, B);
  T('zwischen Vermieter und Mieter · Musterstraße 12, 80331 München', 30, 29, 9.5, R, rgb(.33, .33, .33));
  const lines = ['§ 1 Mietsache', 'Vermietet wird die Wohnung im 2. OG links, bestehend aus 3 Zimmern, Küche, Bad und Balkon.', 'Die Wohnfläche beträgt ca. 78 m². Mitvermietet ist ein Kellerabteil Nr. 7.', '', '§ 2 Mietzeit', 'Das Mietverhältnis beginnt am 01.02.2027 und läuft auf unbestimmte Zeit.', '', '§ 3 Miete', 'Die monatliche Grundmiete beträgt 1.240,00 €, zuzüglich Vorauszahlung auf die', 'Betriebskosten von 260,00 €. Die Miete ist bis zum dritten Werktag eines Monats fällig.', '', '§ 4 Kaution', 'Der Mieter leistet eine Mietsicherheit in Höhe von drei Nettokaltmieten.', '', '§ 5 Schönheitsreparaturen', 'Es gelten die gesetzlichen Bestimmungen. Haustiere nach Absprache.'];
  let y = 46; for (const t of lines) { if (t) T(t, 20, y, 10.2, t.startsWith('§') ? B : R); y += t ? 6 : 4; }
  pg.drawLine({ start: { x: mm(20), y: H - mm(235) }, end: { x: mm(90), y: H - mm(235) }, thickness: .85, color: rgb(.2, .2, .2) });
  pg.drawLine({ start: { x: mm(120), y: H - mm(235) }, end: { x: mm(190), y: H - mm(235) }, thickness: .85, color: rgb(.2, .2, .2) });
  T('Ort, Datum', 20, 240, 8.5, R, rgb(.33, .33, .33)); T('Unterschrift Mieter', 120, 240, 8.5, R, rgb(.33, .33, .33));
  T('Seite 1 von 1', 95, 285, 8.5, R, rgb(.6, .6, .6));
  return doc.save();
}
function demoSignature() {
  const res = 10, W = 120, H = 80, c = makeCanvas(W * res, H * res), g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, c.width, c.height); grd.addColorStop(0, '#f1efe8'); grd.addColorStop(1, '#dcd8cd'); g.fillStyle = grd; g.fillRect(0, 0, c.width, c.height);
  // Papierstruktur
  for (let i = 0; i < 9000; i++) { g.fillStyle = `rgba(0,0,0,${Math.random() * .04})`; g.fillRect(Math.random() * c.width, Math.random() * c.height, 2, 2); }
  g.strokeStyle = 'rgba(80,110,160,.16)'; g.lineWidth = 3; for (let y = 120; y < c.height; y += 90) { g.beginPath(); g.moveTo(0, y); g.lineTo(c.width, y + 6); g.stroke(); }
  g.scale(res, res); g.strokeStyle = '#1f3a8a'; g.lineCap = 'round'; g.lineJoin = 'round'; g.lineWidth = .75;
  g.beginPath(); g.moveTo(30, 44); g.bezierCurveTo(22, 34, 38, 28, 40, 35); g.bezierCurveTo(42, 42, 24, 48, 28, 54); g.bezierCurveTo(31, 58, 40, 52, 42, 46);
  g.bezierCurveTo(44, 40, 46, 46, 48, 44); g.bezierCurveTo(50, 40, 52, 47, 55, 43); g.bezierCurveTo(57, 39, 58, 48, 61, 44); g.bezierCurveTo(63, 41, 63, 30, 66, 32);
  g.bezierCurveTo(68, 34, 64, 48, 67, 47); g.bezierCurveTo(70, 46, 71, 41, 74, 43); g.bezierCurveTo(77, 45, 78, 40, 81, 42); g.bezierCurveTo(84, 44, 86, 40, 92, 38); g.stroke();
  g.lineWidth = .6; g.beginPath(); g.moveTo(26, 57); g.bezierCurveTo(45, 54, 70, 55, 95, 50); g.stroke();
  const p = { w: W, h: H, res, layers: [newLayer({ type: 'bg', name: 'Hintergrund', img: c, w: W, h: H, locked: true })] };
  return newDoc('Unterschrift-Foto', 'JPG', [p]);
}

new ResizeObserver(resize).observe($('#stageWrap'));
{ const sig = demoSignature(); sig.demo = true; state.docs.push(sig); state.cur = 0; }
demoContractPdf().then(async b => { await openPdfBytes(b, 'Mietvertrag.pdf', 0); state.docs[0].demo = true; }).catch(e => console.warn('Demo', e));
document.fonts && document.fonts.ready.then(redraw);
resize(); renderAll();
window.__bw = { state, doc, page, activeLayer }; // für Tests


// ---------- Text ersetzen (digitale PDFs) ----------
const SUBS = [
  { re: /calibri|carlito/i, fam: "'BW Carlito'", label: 'Carlito (wie Calibri)' },
  { re: /cambria|caladea/i, fam: "'BW Caladea'", label: 'Caladea (wie Cambria)' },
  { re: /courier|cousine|mono|consol|menlo/i, fam: "'BW Cousine'", label: 'Cousine (wie Courier)' },
  { re: /times|serif|georgia|garamond|minion|book|roman|palat/i, fam: "'BW Tinos'", label: 'Tinos (wie Times)' },
  { re: /./, fam: "'BW Arimo'", label: 'Arimo (wie Arial/Helvetica)' },
];
const FREE_FONTS = [["'BW Arimo'", 'Arimo (wie Arial/Helvetica)'], ["'BW Tinos'", 'Tinos (wie Times)'], ["'BW Carlito'", 'Carlito (wie Calibri)'], ["'BW Caladea'", 'Caladea (wie Cambria)'], ["'BW Cousine'", 'Cousine (wie Courier)']];
function fontOptions(L) {
  const opts = [];
  if (L.origFont) opts.push([L.origFont, `Original: ${L.origName}`]);
  for (const f of FREE_FONTS) opts.push(f);
  if (!opts.some(o => o[0] === L.font)) opts.push([L.font || 'Helvetica, Arial, sans-serif', 'Helvetica']);
  return opts.map(([v, t]) => `<option value="${v.replace(/"/g, '&quot;')}"${v === L.font ? ' selected' : ''}>${t.replace(/</g, '&lt;')}</option>`).join('');
}
// Hat die Schrift für alle Zeichen eigene Glyphen? Vergleich mit zwei verschiedenen Ersatzschriften.
function covers(family, text, st) {
  if (!family) return false;
  const g = covers.c || (covers.c = makeCanvas(1, 1).getContext('2d'));
  const pre = `${st && st.italic ? 'italic ' : ''}${st && st.bold ? '700 ' : ''}80px `;
  for (const ch of new Set([...text.replace(/\s/g, '')])) {
    g.font = pre + `"${family}", monospace`; const a = g.measureText(ch).width;
    g.font = pre + `"${family}", 'BW Tinos', serif`; const b = g.measureText(ch).width;
    if (Math.abs(a - b) > 0.01) return false;
  }
  return true;
}
async function readText(pg, p) {
  const l = window.pdfjsLib, v1 = pg.getViewport({ scale: 1 });
  const tc = await pg.getTextContent();
  const runs = [];
  for (const it of tc.items) {
    if (!it.str) continue;
    const tx = l.Util.transform(v1.transform, it.transform);
    if (Math.abs(tx[1]) > 1e-3 || Math.abs(tx[2]) > 1e-3) continue; // gedrehten Text auslassen
    const size = Math.hypot(tx[2], tx[3]) / MM_PT; if (size < 0.5) continue;
    const st = tc.styles[it.fontName] || {};
    let font = null; try { font = pg.commonObjs.get(it.fontName); } catch (e) { }
    const asc = st.ascent || 0.8, desc = Math.abs(st.descent || -0.2);
    const x = tx[4] / MM_PT, base = tx[5] / MM_PT, w = it.width / MM_PT;
    runs.push({ str: it.str, x, w, base, size, top: base - asc * size, bottom: base + desc * size, fontName: it.fontName, fkey: (font && font.name) || it.fontName, font, st });
  }
  // Läufe derselben Zeile und Schrift zusammenfassen
  runs.sort((a, b) => a.base - b.base || a.x - b.x);
  const out = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if (last && last.fkey === r.fkey && Math.abs(last.size - r.size) < 0.05 * r.size && Math.abs(last.base - r.base) < 0.15 * r.size && r.x - (last.x + last.w) < 0.6 * r.size && r.x >= last.x + last.w - 0.3 * r.size) {
      const gap = r.x - (last.x + last.w); last.str += (gap > 0.18 * r.size && !last.str.endsWith(' ') && !r.str.startsWith(' ') ? ' ' : '') + r.str;
      last.w = r.x + r.w - last.x; last.top = Math.min(last.top, r.top); last.bottom = Math.max(last.bottom, r.bottom);
    } else out.push({ ...r });
  }
  return out.filter(t => t.str.trim());
}
function textAt(x, y) { const p = page(); if (!p || !p.textItems) return null; return p.textItems.find(t => x >= t.x - 0.5 && x <= t.x + t.w + 0.5 && y >= t.top && y <= t.bottom) || null; }

function describeFont(t) {
  const f = t.font || {}; const raw = (f.name || t.st.fontFamily || 'unbekannt').replace(/^[A-Z]{6}\+/, '');
  const bold = !!(f.bold || f.black || /bold|black|heavy|semibold|demi/i.test(raw)), italic = !!(f.italic || /italic|oblique/i.test(raw));
  let fam = SUBS.find(s => s.re.test(raw));
  if (fam === SUBS[SUBS.length - 1] && f.isSerifFont) fam = SUBS[3];
  if (f.isMonospace) fam = SUBS[2];
  return { raw, bold, italic, sub: fam, loaded: f.loadedName || null };
}
function sampleColors(p, t) {
  const bg = p.layers[0].img, res = bg.width / p.w, g = bg.getContext('2d');
  const px = (x, y, w, h) => { const X = Math.max(0, Math.round(x * res)), Y = Math.max(0, Math.round(y * res)); const W = Math.max(1, Math.min(bg.width - X, Math.round(w * res))), H = Math.max(1, Math.min(bg.height - Y, Math.round(h * res))); return g.getImageData(X, Y, W, H).data; };
  // Hintergrund: Rand um das Wort, Median je Kanal
  const pad = Math.max(0.6, (t.bottom - t.top) * 0.25), ring = [];
  for (const d of [px(t.x - pad, t.top - pad, t.w + 2 * pad, pad * 0.6), px(t.x - pad, t.bottom + pad * 0.4, t.w + 2 * pad, pad * 0.6), px(t.x - pad, t.top, pad * 0.6, t.bottom - t.top), px(t.x + t.w + pad * 0.4, t.top, pad * 0.6, t.bottom - t.top)])
    for (let i = 0; i < d.length; i += 4) ring.push([d[i], d[i + 1], d[i + 2]]);
  const med = k => { const a = ring.map(c => c[k]).sort((a, b) => a - b); return a.length ? a[a.length >> 1] : 255; };
  const bgc = [med(0), med(1), med(2)], bl = (bgc[0] + bgc[1] + bgc[2]) / 3;
  // Schriftfarbe: Pixel, die sich am stärksten vom Hintergrund abheben
  const d = px(t.x, t.top, t.w, t.bottom - t.top), cand = [];
  for (let i = 0; i < d.length; i += 4) { const diff = Math.abs((d[i] + d[i + 1] + d[i + 2]) / 3 - bl); if (diff > 60) cand.push([diff, d[i], d[i + 1], d[i + 2]]); }
  cand.sort((a, b) => b[0] - a[0]); const top = cand.slice(0, Math.max(1, cand.length >> 2));
  const col = cand.length ? [1, 2, 3].map(k => Math.round(top.reduce((s, c) => s + c[k], 0) / top.length)) : [0, 0, 0];
  const hex = c => '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
  return { bg: hex(bgc), fg: hex(col) };
}
function replaceText(p, t) {
  commit();
  const info = describeFont(t), col = sampleColors(p, t);
  const origFamily = info.loaded && covers(info.loaded, t.str, info) ? info.loaded : null; // pdf.js-Schrift nutzbar?
  // 1) Abdeckung über dem alten Text
  const padX = t.size * 0.08, padY = t.size * 0.06;
  const cover = { x: t.x - padX, y: t.top - padY, w: t.w + 2 * padX, h: t.bottom - t.top + 2 * padY, color: col.bg }; // bleibt an der alten Stelle, auch wenn der Text verschoben wird
  // 2) neue Textebene mit gleicher Schrift, Größe, Farbe und Grundlinie
  const L = newLayer({ type: 'text', name: t.str.slice(0, 24), text: t.str, size: t.size, color: col.fg, bold: info.bold, italic: info.italic,
    font: origFamily ? `"${origFamily}", ${info.sub.fam}` : info.sub.fam, origFont: origFamily ? `"${origFamily}", ${info.sub.fam}` : null, origFamily, origName: info.raw,
    subFont: info.sub.fam, subLabel: info.sub.label, subBold: info.bold, subItalic: info.italic, x: t.x, y: t.base - t.size * 0.95, cover });
  L.fontInfo = `Erkannt: ${info.raw}${origFamily ? ' (Originalschrift)' : ` → ${info.sub.label}`}`;
  // Fett/Kursiv steckt bei Originalschriften schon in der Datei
  if (origFamily) { L.bold = false; L.italic = false; }
  measureText(L); L.tw = L.w;
  p.layers.push(L); p.active = L.id;
  p.textItems = p.textItems.filter(x => x !== t); hoverText = null;
  document.fonts.load(textFont(L)).then(() => { measureText(L); L.tw = L.w; redraw(); });
  renderAll();
  startInlineEdit(L, { noCommit: true });
  toast(origFamily ? `Schrift ${info.raw} übernommen – direkt lostippen, Enter übernimmt` : `${info.raw} → ${info.sub.label} – direkt lostippen, Enter übernimmt`);
}


function editTextField() { const L = activeLayer(); if (L && L.type === 'text') startInlineEdit(L); }
// Doppelklick auf eine Textebene: Text direkt bearbeiten
stage.addEventListener('dblclick', e => { const d = doc(); if (!d) return; const { sx, sy } = stagePt(e), m = screenToMm(sx, sy), L = hitLayer(m.x, m.y);
  if (L && L.type === 'text') { page().active = L.id; if (!['move', 'replace', 'text'].includes(state.tool)) state.tool = 'move'; renderAll(); editTextField(); } });

// ---------- Auswahl als Pixelmaske (Rechteck, Ellipse, Zauberstab) ----------
// p.sel = { x,y,w,h (Begrenzung, mm), mask: Canvas über die ganze Seite, mres px/mm, feather mm, overlay }
function maskRes(p) { return Math.min(pageRes(p), 2400 / Math.max(p.w, p.h)); }
function newMask(p) { const r = maskRes(p); return { mres: r, mask: makeCanvas(p.w * r, p.h * r) }; }
function combine(p, draw, op) {
  const prev = p.sel && op !== 'new' ? p.sel : null;
  const { mres, mask } = prev ? { mres: prev.mres, mask: prev.mask } : newMask(p);
  const c = makeCanvas(mask.width, mask.height), g = c.getContext('2d');
  if (prev) g.drawImage(mask, 0, 0);
  g.globalCompositeOperation = op === 'sub' ? 'destination-out' : 'source-over';
  g.setTransform(mres, 0, 0, mres, 0, 0); g.fillStyle = '#000'; draw(g);
  setSel(p, c, mres);
}
function setSel(p, mask, mres) {
  // Begrenzung aus der Maske ermitteln
  const g = mask.getContext('2d', { willReadFrequently: true }), d = g.getImageData(0, 0, mask.width, mask.height).data;
  let x0 = mask.width, y0 = mask.height, x1 = -1, y1 = -1;
  for (let y = 0; y < mask.height; y++) for (let x = 0; x < mask.width; x++) if (d[(y * mask.width + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) { p.sel = null; updateSelbar(); redraw(); return; }
  const f = state.feather, pad = f * 1.5;
  const bx = clamp(x0 / mres - pad, 0, p.w), by = clamp(y0 / mres - pad, 0, p.h);
  p.sel = { x: bx, y: by, w: clamp((x1 + 1) / mres + pad, 0, p.w) - bx, h: clamp((y1 + 1) / mres + pad, 0, p.h) - by, mask, mres, feather: f };
  buildOverlay(p); updateSelbar(); redraw();
}
function shapeSelect(p, m) {
  combine(p, g => { g.beginPath(); if (m.shape === 'ellipse') g.ellipse(m.x + m.w / 2, m.y + m.h / 2, m.w / 2, m.h / 2, 0, 0, 7); else g.rect(m.x, m.y, m.w, m.h); g.fill(); }, m.op);
}
function selectAll() { const p = page(); if (!p) return; if (!['select', 'ellipse', 'wand'].includes(state.tool)) state.tool = 'select'; combine(p, g => g.fillRect(0, 0, p.w, p.h), 'new'); renderAll(); }
function invertSelection(p) {
  const s = p.sel, c = makeCanvas(s.mask.width, s.mask.height), g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height); g.globalCompositeOperation = 'destination-out'; g.drawImage(s.mask, 0, 0);
  setSel(p, c, s.mres);
}
function inSelection(p, m) {
  const s = p && p.sel; if (!s || m.x < s.x || m.y < s.y || m.x > s.x + s.w || m.y > s.y + s.h) return false;
  const a = s.mask.getContext('2d', { willReadFrequently: true }).getImageData(clamp(Math.floor(m.x * s.mres), 0, s.mask.width - 1), clamp(Math.floor(m.y * s.mres), 0, s.mask.height - 1), 1, 1).data[3];
  return a > 60;
}
// Weiche Kante: Maske weichzeichnen (Canvas-Filter, sonst Verkleinern/Vergrößern als Ersatz)
function softMask(s) {
  if (!s.feather) return s.mask;
  if (s.soft && s.soft.f === s.feather) return s.soft.c;
  const r = s.feather * s.mres, c = makeCanvas(s.mask.width, s.mask.height), g = c.getContext('2d');
  if ('filter' in g) { g.filter = `blur(${r / 2}px)`; g.drawImage(s.mask, 0, 0); g.filter = 'none'; }
  if (!('filter' in g) || !hasAlphaSpread(c)) {
    g.clearRect(0, 0, c.width, c.height); const k = Math.max(1, r / 2), sm = makeCanvas(c.width / k, c.height / k), sg = sm.getContext('2d');
    sg.imageSmoothingQuality = 'high'; sg.drawImage(s.mask, 0, 0, sm.width, sm.height); g.imageSmoothingQuality = 'high'; g.drawImage(sm, 0, 0, c.width, c.height);
  }
  s.soft = { f: s.feather, c }; return c;
}
function hasAlphaSpread(c) { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4 * 97) if (d[i] > 0 && d[i] < 250) return true; return false; }
// Maske auf ein Bild anwenden, das den Bereich r (mm) mit res px/mm zeigt
function applyMaskTo(c, s, r, res) {
  const g = c.getContext('2d'); g.save(); g.globalCompositeOperation = 'destination-in';
  g.setTransform(res / s.mres, 0, 0, res / s.mres, -r.x * res, -r.y * res); g.drawImage(softMask(s), 0, 0); g.restore();
}
function buildOverlay(p) {
  const s = p.sel, w = s.mask.width, h = s.mask.height;
  const d = s.mask.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const o = makeCanvas(w, h), og = o.getContext('2d'), od = og.createImageData(w, h), q = od.data;
  const on = i => d[i * 4 + 3] > 127;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (!on(i)) continue;
    const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1 || !on(i - 1) || !on(i + 1) || !on(i - w) || !on(i + w);
    const j = i * 4;
    if (edge) { const dark = ((x + y) >> 2) & 1; q[j] = q[j + 1] = q[j + 2] = dark ? 0 : 255; q[j + 3] = 255; }
    else { q[j] = 59; q[j + 1] = 139; q[j + 2] = 255; q[j + 3] = 30; }
  }
  og.putImageData(od, 0, 0); s.overlay = o;
}
// Zauberstab: ähnliche Farben (Toleranz) ab dem angeklickten Punkt, auf allen sichtbaren Ebenen
function wandSelect(p, m, op) {
  if (m.x < 0 || m.y < 0 || m.x > p.w || m.y > p.h) return;
  const r = maskRes(p), img = renderRegion(p, { x: 0, y: 0, w: p.w, h: p.h }, r), w = img.width, h = img.height;
  const d = img.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const sx = clamp(Math.floor(m.x * r), 0, w - 1), sy = clamp(Math.floor(m.y * r), 0, h - 1), si = (sy * w + sx) * 4;
  const R = d[si], G = d[si + 1], B = d[si + 2], A = d[si + 3], tol = state.wandTol;
  const ok = i => Math.max(Math.abs(d[i] - R), Math.abs(d[i + 1] - G), Math.abs(d[i + 2] - B), Math.abs(d[i + 3] - A)) <= tol;
  const sel = new Uint8Array(w * h);
  if (state.wandContig) {
    const st = new Int32Array(w * h); let n = 0; st[n++] = sy * w + sx; sel[sy * w + sx] = 1;
    while (n) { const i = st[--n], x = i % w, y = (i - x) / w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) if (j >= 0 && !sel[j] && ok(j * 4)) { sel[j] = 1; st[n++] = j; } }
  } else for (let i = 0; i < w * h; i++) if (ok(i * 4)) sel[i] = 1;
  const c = makeCanvas(w, h), g = c.getContext('2d'), id = g.createImageData(w, h);
  for (let i = 0; i < w * h; i++) if (sel[i]) id.data[i * 4 + 3] = 255;
  g.putImageData(id, 0, 0);
  combine(p, gg => { gg.setTransform(1, 0, 0, 1, 0, 0); gg.drawImage(c, 0, 0); }, op);
}
// Ausschneiden: Pixel der aktiven Ebene (Bild oder Hintergrund) unter der Auswahl herauslösen
function layerPixelMatrix(L) { // Ebenen-Pixel -> Seite (mm)
  return new DOMMatrix().translate(L.x + L.w / 2, L.y + L.h / 2).rotate(L.rot).translate(-L.w / 2, -L.h / 2).scale(L.w / L.img.width, L.h / L.img.height);
}
function maskForLayer(L, s) { // Auswahlmaske in Pixel-Raum der Ebene
  const c = makeCanvas(L.img.width, L.img.height), g = c.getContext('2d');
  const inv = layerPixelMatrix(L).inverse(); g.setTransform(inv.multiply(new DOMMatrix().scale(1 / s.mres))); g.drawImage(softMask(s), 0, 0); return c;
}
function eraseWithMask(img, cut, L, white) { // für PDF-Export: gespeicherte Schnitte im Hintergrund wiederholen (cut in Seiten-mm, ggf. mit Versatz nach Zuschneiden)
  const g = img.getContext('2d'), k = img.width / L.w; g.save();
  const m = makeCanvas(img.width, img.height), mg = m.getContext('2d'); mg.setTransform(k / cut.mres, 0, 0, k / cut.mres, ((cut.ox || 0) - L.x) * k, ((cut.oy || 0) - L.y) * k); mg.drawImage(cut.soft, 0, 0);
  if (white) { const wc = makeCanvas(img.width, img.height), wg = wc.getContext('2d'); wg.fillStyle = '#fff'; wg.fillRect(0, 0, wc.width, wc.height); wg.globalCompositeOperation = 'destination-in'; wg.drawImage(m, 0, 0); g.drawImage(wc, 0, 0); }
  else { g.globalCompositeOperation = 'destination-out'; g.drawImage(m, 0, 0); }
  g.restore();
}
function cutSelection(keep, toClip) {
  const p = page(), s = p && p.sel; if (!s) return;
  let L = activeLayer();
  if (!L || L.type === 'text') { toast('Ausschneiden geht bei Bild- und Hintergrundebenen – Ebene rechts wählen'); return; }
  if (!L.visible) { toast('Die gewählte Ebene ist ausgeblendet'); return; }
  commit();
  const mk = maskForLayer(L, s), W = L.img.width, H = L.img.height;
  // herausgelöster Teil
  const part = makeCanvas(W, H), pg = part.getContext('2d'); pg.drawImage(L.img, 0, 0); pg.globalCompositeOperation = 'destination-in'; pg.drawImage(mk, 0, 0);
  // Rest
  const rest = makeCanvas(W, H), rg = rest.getContext('2d'); rg.drawImage(L.img, 0, 0);
  if (L.type === 'bg') { const wc = makeCanvas(W, H), wg = wc.getContext('2d'); wg.fillStyle = '#fff'; wg.fillRect(0, 0, W, H); wg.globalCompositeOperation = 'destination-in'; wg.drawImage(mk, 0, 0); rg.drawImage(wc, 0, 0); }
  else { rg.globalCompositeOperation = 'destination-out'; rg.drawImage(mk, 0, 0); }
  const idx = p.layers.indexOf(L), nl = { ...L, img: rest };
  if (L.type === 'bg') nl.cuts = [...(L.cuts || []), { mres: s.mres, soft: softMask(s) }];
  p.layers[idx] = nl;
  // Teil auf seine Begrenzung zuschneiden
  const crop = cropToSel(part, L, s);
  if (toClip) { state.clip = { img: crop.img, w: crop.w, h: crop.h, name: 'Ausschnitt', opacity: L.type === 'bg' ? 1 : L.opacity }; p.active = nl.id; p.sel = null; renderAll(); toast('Ausgeschnitten – mit „Einfügen“ (Cmd+V) einsetzen'); return; }
  if (keep) {
    const C = newLayer({ name: 'Ausgeschnitten', img: crop.img, x: crop.x, y: crop.y, w: crop.w, h: crop.h, rot: crop.rot, opacity: L.type === 'bg' ? 1 : L.opacity });
    p.layers.splice(idx + 1, 0, C); p.active = C.id; p.sel = null; setTool('move'); toast('Ausgeschnitten – als eigene Ebene, jetzt verschiebbar');
  } else { p.active = nl.id; renderAll(); toast('Auswahl entfernt'); }
}
function cutToClipboard() { const p = page(); if (p && p.sel) cutSelection(false, true); }
function cropToSel(img, L, s) {
  if (L.rot) return { img, x: L.x, y: L.y, w: L.w, h: L.h, rot: L.rot };
  const kx = img.width / L.w, ky = img.height / L.h;
  const x0 = clamp(Math.floor((s.x - L.x) * kx), 0, img.width), y0 = clamp(Math.floor((s.y - L.y) * ky), 0, img.height);
  const x1 = clamp(Math.ceil((s.x + s.w - L.x) * kx), 0, img.width), y1 = clamp(Math.ceil((s.y + s.h - L.y) * ky), 0, img.height);
  const c = makeCanvas(Math.max(1, x1 - x0), Math.max(1, y1 - y0)); c.getContext('2d').drawImage(img, -x0, -y0);
  return { img: c, x: L.x + x0 / kx, y: L.y + y0 / ky, w: c.width / kx, h: c.height / ky, rot: 0 };
}
function fillSelection() {
  const p = page(), s = p && p.sel; if (!s) return;
  const res = pageRes(p), c = makeCanvas(s.w * res, s.h * res), g = c.getContext('2d'); g.fillStyle = state.fg; g.fillRect(0, 0, c.width, c.height);
  applyMaskTo(c, s, s, res); addImageLayer(c, s.w, s.h, 'Füllung', s.x, s.y); toast('Auswahl mit Vordergrundfarbe gefüllt (eigene Ebene)');
}
// ---------- Pipette ----------
function pickColor(m, toBg) {
  const p = page(); if (m.x < 0 || m.y < 0 || m.x > p.w || m.y > p.h) return;
  const c = renderRegion(p, { x: m.x - 0.25, y: m.y - 0.25, w: 0.5, h: 0.5 }, 8), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let r = 0, g = 0, b = 0, n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3]) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
  if (!n) { r = g = b = 255; n = 1; }
  const hex = '#' + [r, g, b].map(v => Math.round(v / n).toString(16).padStart(2, '0')).join('');
  if (toBg && window.setBgColor) { setBgColor(hex); toast(`Hintergrundfarbe ${hex} aufgenommen`); return; }
  setFg(hex);
  const L = activeLayer();
  if (L && L.type === 'text') { commit(); L.color = state.fg; renderProps(true); redraw(); toast(`Farbe ${state.fg} – auf Text übertragen`); }
  else toast(`Farbe ${state.fg} aufgenommen`);
}
function setFg(c) { state.fg = c; $('#fgColor').value = c; if (window.syncColors) syncColors(); }
$('#fgColor').addEventListener('input', e => { state.fg = e.target.value; });
$('#optTol').addEventListener('input', e => { state.wandTol = +e.target.value; $('#optTolVal').textContent = e.target.value; });
$('#optContig').addEventListener('change', e => { state.wandContig = e.target.checked; });
$('#optFeather').addEventListener('change', e => { state.feather = Math.max(0, parseFloat(String(e.target.value).replace(',', '.')) || 0); const p = page(); if (p && p.sel) { p.sel.feather = state.feather; redraw(); } });
