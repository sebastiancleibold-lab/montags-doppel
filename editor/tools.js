// Bildwerk – weitere Werkzeuge: Hinweise, Formen, Pinsel/Radierer, Zuschneiden, Korrekturen (Tonwert, Helligkeit/Kontrast, Schwarzweiß),
// Füllmethoden, Arbeitsstand (Projektdatei + automatisch im Browser) und Farbräume (Graustufen, CMYK nach FOGRA39).
'use strict';

const hexRgb = h => (h.match(/\w\w/g) || ['00', '00', '00']).map(x => parseInt(x, 16));
function isTyping(e) { const t = e.target; return !!(t && t.closest && (t.closest('select,textarea') || (t.closest('input') && !['checkbox', 'range', 'color', 'radio', 'button'].includes(t.type)))); }
function cloneCanvas(src) { const c = makeCanvas(src.width, src.height); c.getContext('2d').drawImage(src, 0, 0); return c; }

// ---------- Hinweise beim Darüberfahren ----------
(function tips() {
  const tip = $('#tip'); let timer = 0, cur = null;
  const prep = el => { if (el.hasAttribute('title')) { el.dataset.tip = el.getAttribute('title'); el.removeAttribute('title'); } };
  const hide = () => { clearTimeout(timer); tip.classList.remove('show'); cur = null; };
  function show(el) {
    const raw = el.dataset.tip; if (!raw) return;
    let name = raw, key = '', desc = '';
    const m = raw.match(/^(.*?)\s*\(([^)]{1,14})\)\s*(?:[–-]\s*(.*))?$/);
    if (m) { name = m[1]; key = m[2]; desc = m[3] || ''; }
    else { const i = raw.indexOf(' – '); if (i > 0) { name = raw.slice(0, i); desc = raw.slice(i + 3); } else { const j = raw.indexOf(' ('); if (j > 0 && raw.endsWith(')')) { name = raw.slice(0, j); desc = raw.slice(j + 2, -1); } } }
    tip.innerHTML = '<b></b>' + (key ? '<kbd></kbd>' : '') + (desc ? '<div class="d"></div>' : '');
    tip.querySelector('b').textContent = name; if (key) tip.querySelector('kbd').textContent = key; if (desc) tip.querySelector('.d').textContent = desc;
    const r = el.getBoundingClientRect(); tip.style.left = '0px'; tip.style.top = '0px'; tip.classList.add('show');
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let x, y;
    if (el.closest('#tools') && innerWidth > 820) { x = r.right + 8; y = r.top + r.height / 2 - th / 2; }
    else { x = r.left + r.width / 2 - tw / 2; y = r.bottom + 6; if (y + th > innerHeight - 4) y = r.top - th - 6; }
    tip.style.left = clamp(x, 4, innerWidth - tw - 4) + 'px'; tip.style.top = clamp(y, 4, innerHeight - th - 4) + 'px';
  }
  document.addEventListener('pointerover', e => {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    const el = e.target.closest && e.target.closest('[data-tip],[title]');
    if (el === cur) return; hide(); if (!el || el.id === 'stage') return;
    prep(el); cur = el; timer = setTimeout(() => show(el), 280);
  });
  document.addEventListener('pointerdown', hide, true);
  window.addEventListener('blur', hide);
})();

// ---------- Fang-Hilfe für Punkte ----------
function snapPt(e, x, y) {
  const d = doc(); snapLines = [];
  if (!snapEnabled(e)) return { x, y };
  const tg = snapTargets(null), tol = SNAP_PX / d.zoom;
  const bx = bestSnap([x], tg.vx, state.grid && state.gridMm, tol), by = bestSnap([y], tg.hy, state.grid && state.gridMm, tol);
  if (bx) { x += bx.d; snapLines.push({ v: bx.line }); } if (by) { y += by.d; snapLines.push({ h: by.line }); }
  return { x, y };
}

// ---------- Formen: Rechteck, Ellipse, Linie, Pfeil (Vektor, bleibt bearbeitbar) ----------
state.shape = 'rect'; state.strokeW = 0.5; state.shapeFill = false;
function drawShape(ctx, L) {
  const w = L.w, h = L.h, sw = L.sw || 0; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  if (L.shape === 'line' || L.shape === 'arrow') {
    const [a, b, c, e] = L.pts, x1 = -w / 2 + a * w, y1 = -h / 2 + b * h, x2 = -w / 2 + c * w, y2 = -h / 2 + e * h;
    ctx.strokeStyle = L.stroke; ctx.fillStyle = L.stroke; ctx.lineWidth = Math.max(sw, 0.05);
    let ex = x2, ey = y2;
    if (L.shape === 'arrow') {
      const ang = Math.atan2(y2 - y1, x2 - x1), hl = arrowHead(L), hw = hl * 0.5, len = Math.hypot(x2 - x1, y2 - y1);
      const k = Math.min(hl * 0.8, len); ex = x2 - Math.cos(ang) * k; ey = y2 - Math.sin(ang) * k;
      ctx.beginPath(); ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - Math.cos(ang) * hl + Math.sin(ang) * hw, y2 - Math.sin(ang) * hl - Math.cos(ang) * hw);
      ctx.lineTo(x2 - Math.cos(ang) * hl - Math.sin(ang) * hw, y2 - Math.sin(ang) * hl + Math.cos(ang) * hw);
      ctx.closePath(); ctx.fill();
    }
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(ex, ey); ctx.stroke();
    return;
  }
  const i = sw / 2, rw = Math.max(0.01, w - sw), rh = Math.max(0.01, h - sw);
  ctx.beginPath();
  if (L.shape === 'ellipse') ctx.ellipse(0, 0, rw / 2, rh / 2, 0, 0, Math.PI * 2); else ctx.rect(-w / 2 + i, -h / 2 + i, rw, rh);
  if (L.fill) { ctx.fillStyle = L.fill; ctx.fill(); }
  if (sw > 0) { ctx.strokeStyle = L.stroke; ctx.lineWidth = sw; ctx.stroke(); }
}
const arrowHead = L => Math.max((L.sw || 0.5) * 4.5, 2.2);
function setLinePts(L, x1, y1, x2, y2) { // Box um die Endpunkte, Endpunkte relativ
  const pad = Math.max(L.sw * 1.5, L.shape === 'arrow' ? arrowHead(L) * 0.6 : 0, 1);
  const x0 = Math.min(x1, x2) - pad, y0 = Math.min(y1, y2) - pad, w = Math.abs(x2 - x1) + pad * 2, h = Math.abs(y2 - y1) + pad * 2;
  Object.assign(L, { x: x0, y: y0, w, h, rot: 0, pts: [(x1 - x0) / w, (y1 - y0) / h, (x2 - x0) / w, (y2 - y0) / h] });
}
EXT_KEYS.u = 'shape';
EXT_TOOLS.shape = {
  down(e, m, p) {
    commit();
    const L = newLayer({ type: 'shape', shape: state.shape, name: { rect: 'Rechteck', ellipse: 'Ellipse', line: 'Linie', arrow: 'Pfeil' }[state.shape],
      stroke: state.fg, sw: state.strokeW, fill: state.shapeFill ? state.fg : null, x: m.x, y: m.y, w: 0.01, h: 0.01 });
    if (L.shape === 'line' || L.shape === 'arrow') { L.fill = null; if (!L.sw) L.sw = 0.5; }
    const o = snapPt(e, m.x, m.y);
    p.layers.push(L); p.active = L.id;
    return {
      move(ev, mm) {
        let q = snapPt(ev, mm.x, mm.y), dx = q.x - o.x, dy = q.y - o.y;
        if (L.shape === 'line' || L.shape === 'arrow') {
          if (ev.shiftKey) { const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * Math.PI / 4, r = Math.hypot(dx, dy); dx = Math.cos(a) * r; dy = Math.sin(a) * r; }
          setLinePts(L, o.x, o.y, o.x + dx, o.y + dy);
        } else {
          if (ev.shiftKey) { const s = Math.max(Math.abs(dx), Math.abs(dy)); dx = Math.sign(dx || 1) * s; dy = Math.sign(dy || 1) * s; }
          if (ev.altKey) Object.assign(L, { x: o.x - Math.abs(dx), y: o.y - Math.abs(dy), w: Math.abs(dx) * 2, h: Math.abs(dy) * 2 });
          else Object.assign(L, { x: Math.min(o.x, o.x + dx), y: Math.min(o.y, o.y + dy), w: Math.abs(dx), h: Math.abs(dy) });
        }
        L.moved = true; redraw(); renderProps();
      },
      up() {
        const big = (L.shape === 'line' || L.shape === 'arrow') ? L.pts && Math.hypot((L.pts[2] - L.pts[0]) * L.w, (L.pts[3] - L.pts[1]) * L.h) > 1 : L.w > 1 && L.h > 1;
        if (!big) { p.layers.splice(p.layers.indexOf(L), 1); p.active = p.layers.length ? p.layers[p.layers.length - 1].id : null; doc().hist.pop(); toast('Zum Zeichnen ziehen'); }
        delete L.moved; renderAll();
      },
    };
  },
};
document.querySelectorAll('#toolopts [data-shape]').forEach(b => b.onclick = () => {
  state.shape = b.dataset.shape; document.querySelectorAll('#toolopts [data-shape]').forEach(x => x.classList.toggle('on', x === b));
});
$('#optStroke').addEventListener('change', e => { const v = parseFloat(String(e.target.value).replace(',', '.')); if (v >= 0) state.strokeW = v; });
$('#optFill').addEventListener('change', e => { state.shapeFill = e.target.checked; });

// ---------- Pinsel und Radierer ----------
state.brush = { size: 3, hard: 0.8, flow: 1 };
EXT_KEYS.b = 'brush'; EXT_KEYS.e = 'eraser';
function dabAt(g, x, y, r, hard, rgb) {
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2);
  if (hard >= 0.99) g.fillStyle = `rgb(${rgb})`;
  else { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, `rgba(${rgb},1)`); gr.addColorStop(Math.max(0, Math.min(0.98, hard)), `rgba(${rgb},1)`); gr.addColorStop(1, `rgba(${rgb},0)`); g.fillStyle = gr; }
  g.fill();
}
function paintRes(p) { return Math.min(pageRes(p), 4200 / Math.max(p.w, p.h)); }
function strokeTool(erase) {
  return {
    cursor: () => 'crosshair',
    down(e, m, p) {
      const d = doc(); let L = activeLayer();
      if (erase) {
        if (!L || !L.visible) { toast('Erst eine sichtbare Ebene wählen'); return null; }
        if (L.locked && L.type !== 'bg') { toast('Ebene ist gesperrt'); return null; }
        commit();
        if (L.type === 'text' || L.type === 'shape') { const bmp = layerBitmap(L); const nl = { ...L, type: 'image', img: bmp }; delete nl.text; p.layers[p.layers.indexOf(L)] = nl; L = nl; toast('Ebene wurde dafür in Pixel umgewandelt'); }
      } else {
        commit();
        if (!L || L.type !== 'image' || !L.visible || L.locked) {
          const r = paintRes(p), img = makeCanvas(p.w * r, p.h * r);
          const nl = newLayer({ name: 'Pinsel', img, x: 0, y: 0, w: p.w, h: p.h });
          const i = L ? p.layers.indexOf(L) + 1 : p.layers.length; p.layers.splice(i, 0, nl); p.active = nl.id; L = nl;
        }
      }
      // Ebene bekommt eine eigene Kopie (Verlauf behält das Original)
      const idx = p.layers.indexOf(L); const live = { ...L, img: cloneCanvas(L.img) }; p.layers[idx] = live; L = live;
      const base = cloneCanvas(L.img), stroke = makeCanvas(L.img.width, L.img.height), sg = stroke.getContext('2d');
      const inv = layerPixelMatrix(L).inverse(); sg.setTransform(inv);
      const B = state.brush, r = B.size / 2, rgb = erase ? '255,255,255' : hexRgb(state.fg).join(','), toBg = erase && L.type === 'bg' && !L.emptyBg;
      let last = null, pend = false;
      const segment = (a, b2) => {
        const dist = Math.hypot(b2.x - a.x, b2.y - a.y), step = Math.max(r * 0.22, 0.03), n = Math.max(1, Math.ceil(dist / step));
        for (let i = 1; i <= n; i++) dabAt(sg, a.x + (b2.x - a.x) * i / n, a.y + (b2.y - a.y) * i / n, r, B.hard, rgb);
      };
      const compose = () => { pend = false;
        const g = L.img.getContext('2d'); g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'copy'; g.drawImage(base, 0, 0);
        g.globalCompositeOperation = erase && !toBg ? 'destination-out' : 'source-over'; g.globalAlpha = B.flow; g.drawImage(stroke, 0, 0); g.restore(); redraw(); };
      const kick = () => { if (!pend) { pend = true; requestAnimationFrame(compose); } };
      const start = (e.shiftKey && strokeTool.last && strokeTool.last.L === L.id) ? strokeTool.last.pt : null;
      if (start) segment(start, m); else dabAt(sg, m.x, m.y, r, B.hard, rgb);
      last = m; kick();
      return {
        move(ev, mm) { segment(last, mm); last = mm; kick(); },
        up() {
          compose(); strokeTool.last = { L: L.id, pt: last };
          if (toBg && d.pdf && p.pdfPage) { // für den Export: Radierspuren auf der neu gerechneten PDF-Seite wiederholen
            const k = L.img.width / L.w, soft = makeCanvas(stroke.width, stroke.height), g = soft.getContext('2d'); g.globalAlpha = B.flow; g.drawImage(stroke, 0, 0);
            L.cuts = [...(L.cuts || []), { mres: k, soft, ox: L.x, oy: L.y }];
          }
          renderAll();
        },
      };
    },
  };
}
EXT_TOOLS.brush = strokeTool(false);
EXT_TOOLS.eraser = strokeTool(true);
overlayHooks.push((g, px) => {
  if ((state.tool === 'brush' || state.tool === 'eraser') && hover) {
    const r = Math.max(state.brush.size / 2, px * 2);
    g.lineWidth = px; g.strokeStyle = 'rgba(0,0,0,.7)'; g.beginPath(); g.arc(hover.x, hover.y, r, 0, 7); g.stroke();
    g.strokeStyle = 'rgba(255,255,255,.9)'; g.beginPath(); g.arc(hover.x, hover.y, r + px, 0, 7); g.stroke();
  }
});
const bindRange = (id, out, fn) => $(id).addEventListener('input', e => { $(out).textContent = e.target.value.replace('.', ','); fn(+e.target.value); redraw(); });
bindRange('#optBrush', '#optBrushVal', v => state.brush.size = v);
bindRange('#optHard', '#optHardVal', v => state.brush.hard = v / 100);
bindRange('#optFlow', '#optFlowVal', v => state.brush.flow = v / 100);
stage.addEventListener('pointermove', () => { if (state.tool === 'brush' || state.tool === 'eraser') redraw(); });
// [ und ] ändern die Pinselgröße wie in Photoshop
window.addEventListener('keydown', e => {
  if (isTyping(e)) return;
  if ((e.key === '[' || e.key === ']') && (state.tool === 'brush' || state.tool === 'eraser')) {
    const s = clamp(state.brush.size * (e.key === ']' ? 1.25 : 0.8), 0.3, 40); state.brush.size = Math.round(s * 10) / 10;
    $('#optBrush').value = state.brush.size; $('#optBrushVal').textContent = fmt(state.brush.size); redraw();
  }
  if (state.tool === 'crop' && e.key === 'Enter') { e.preventDefault(); applyCrop(); }
  if (state.tool === 'crop' && e.key === 'Escape') { cropRect = null; setTool('move'); }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'l') { e.preventDefault(); openAdjust('levels'); }
  if ((e.metaKey || e.ctrlKey) && e.altKey && e.code === 'KeyS') { e.preventDefault(); saveProject(); }
});

// ---------- Seite zuschneiden ----------
let cropRect = null;
EXT_KEYS.c = 'crop';
function cropHandles(r) { return [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h], [r.x + r.w / 2, r.y], [r.x + r.w, r.y + r.h / 2], [r.x + r.w / 2, r.y + r.h], [r.x, r.y + r.h / 2]]; }
function cropHit(sx, sy) {
  const d = doc(); if (!cropRect) return -1;
  const hs = cropHandles(cropRect); for (let i = 0; i < hs.length; i++) if (Math.hypot(sx - (d.panX + hs[i][0] * d.zoom), sy - (d.panY + hs[i][1] * d.zoom)) < 10) return i;
  return -1;
}
EXT_TOOLS.crop = {
  cursor(pt, m) { const i = cropHit(pt.sx, pt.sy); if (i >= 0) return ['nwse-resize', 'nesw-resize', 'nwse-resize', 'nesw-resize', 'ns-resize', 'ew-resize', 'ns-resize', 'ew-resize'][i];
    const r = cropRect; return r && m.x > r.x && m.x < r.x + r.w && m.y > r.y && m.y < r.y + r.h ? 'move' : 'crosshair'; },
  down(e, m, p, s) {
    const i = cropHit(s.sx, s.sy), r0 = cropRect && { ...cropRect }, lim = v => ({ x: clamp(v.x, 0, p.w), y: clamp(v.y, 0, p.h) });
    if (i >= 0) {
      return { move(ev, mm) { const q = lim(snapPt(ev, mm.x, mm.y)); let { x, y, w, h } = r0; let x1 = x + w, y1 = y + h;
        if ([0, 3, 7].includes(i)) x = Math.min(q.x, x1 - 1); if ([1, 2, 5].includes(i)) x1 = Math.max(q.x, x + 1);
        if ([0, 1, 4].includes(i)) y = Math.min(q.y, y1 - 1); if ([2, 3, 6].includes(i)) y1 = Math.max(q.y, y + 1);
        cropRect = { x, y, w: x1 - x, h: y1 - y }; redraw(); cropInfo(); } };
    }
    if (r0 && m.x > r0.x && m.x < r0.x + r0.w && m.y > r0.y && m.y < r0.y + r0.h) {
      return { move(ev, mm) { cropRect = { ...r0, x: clamp(r0.x + mm.x - m.x, 0, p.w - r0.w), y: clamp(r0.y + mm.y - m.y, 0, p.h - r0.h) }; redraw(); cropInfo(); } };
    }
    const o = lim(snapPt(e, m.x, m.y));
    return { move(ev, mm) { const q = lim(snapPt(ev, mm.x, mm.y)); cropRect = { x: Math.min(o.x, q.x), y: Math.min(o.y, q.y), w: Math.abs(q.x - o.x), h: Math.abs(q.y - o.y) }; redraw(); cropInfo(); },
      up() { if (!cropRect || cropRect.w < 1 || cropRect.h < 1) cropRect = r0; redraw(); cropInfo(); } };
  },
};
function cropInfo() { $('#cropInfo').textContent = cropRect ? `${fmt(cropRect.w)} × ${fmt(cropRect.h)} mm – Enter = zuschneiden` : 'Rahmen aufziehen'; }
overlayHooks.push((g, px, p) => {
  if (state.tool !== 'crop' || !cropRect) return; const r = cropRect;
  g.save(); g.fillStyle = 'rgba(0,0,0,.55)'; g.beginPath(); g.rect(-2000, -2000, p.w + 4000, p.h + 4000); g.rect(r.x, r.y, r.w, r.h); g.fill('evenodd');
  g.lineWidth = 1.5 * px; g.strokeStyle = '#fff'; g.strokeRect(r.x, r.y, r.w, r.h);
  g.lineWidth = px; g.strokeStyle = 'rgba(255,255,255,.45)'; g.beginPath();
  for (const f of [1 / 3, 2 / 3]) { g.moveTo(r.x + r.w * f, r.y); g.lineTo(r.x + r.w * f, r.y + r.h); g.moveTo(r.x, r.y + r.h * f); g.lineTo(r.x + r.w, r.y + r.h * f); }
  g.stroke(); g.fillStyle = '#fff'; for (const [x, y] of cropHandles(r)) g.fillRect(x - 4 * px, y - 4 * px, 8 * px, 8 * px); g.restore();
});
function applyCrop() {
  const d = doc(), p = page(); if (!cropRect) return;
  const r = { x: Math.round(cropRect.x * 10) / 10, y: Math.round(cropRect.y * 10) / 10, w: Math.round(cropRect.w * 10) / 10, h: Math.round(cropRect.h * 10) / 10 };
  if (r.w < 1 || r.h < 1) return;
  if (r.x < 0.05 && r.y < 0.05 && Math.abs(r.w - p.w) < 0.1 && Math.abs(r.h - p.h) < 0.1) { toast('Rahmen kleiner ziehen'); return; }
  commit();
  p.layers = p.layers.map(L => {
    if (L.type !== 'bg') return { ...L, x: L.x - r.x, y: L.y - r.y, cover: L.cover ? { ...L.cover, x: L.cover.x - r.x, y: L.cover.y - r.y } : L.cover };
    if ((d.pdf && p.pdfPage) || L.emptyBg) return { ...L, x: L.x - r.x, y: L.y - r.y, cuts: (L.cuts || []).map(c => ({ ...c, ox: (c.ox || 0) - r.x, oy: (c.oy || 0) - r.y })) };
    const k = L.img.width / L.w, c = makeCanvas(r.w * k, r.h * k); c.getContext('2d').drawImage(L.img, -(r.x - L.x) * k, -(r.y - L.y) * k);
    return { ...L, img: c, x: 0, y: 0, w: r.w, h: r.h, orig: null };
  });
  p.w = r.w; p.h = r.h; p.sel = null;
  d.guides = { v: d.guides.v.map(x => x - r.x), h: d.guides.h.map(y => y - r.y) };
  if (p.textItems) p.textItems = p.textItems.map(t => ({ ...t, x: t.x - r.x, top: t.top - r.y, bottom: t.bottom - r.y, base: t.base != null ? t.base - r.y : t.base }));
  cropRect = null; state.tool = 'move'; fitView(); renderAll();
  toast(`Seite zugeschnitten auf ${fmt(r.w)} × ${fmt(r.h)} mm` + (d.pages.length > 1 ? ` (nur Seite ${d.pageIdx + 1})` : ''));
}
$('#cropOk').onclick = () => applyCrop();
$('#cropCancel').onclick = () => { cropRect = null; setTool('move'); };
$('#cropSel').onclick = () => { const p = page(); if (!p.sel) return toast('Erst mit Rechteck/Zauberstab eine Auswahl machen'); cropRect = { x: p.sel.x, y: p.sel.y, w: p.sel.w, h: p.sel.h }; state.tool = 'crop'; renderAll(); cropInfo(); };
{ const orig = setTool; setTool = function (t) { if (t === 'crop') { const p = page(); if (p) cropRect = p.sel ? { x: p.sel.x, y: p.sel.y, w: p.sel.w, h: p.sel.h } : { x: 0, y: 0, w: p.w, h: p.h }; cropInfo(); } else cropRect = null; orig(t); }; }

// ---------- Korrekturen: Tonwert (Histogramm), Helligkeit/Kontrast, Schwarzweiß ----------
const LV0 = () => ({ b: 0, g: 1, w: 255, ob: 0, ow: 255 });
let adj = null;
function levelsVal(v, L) { let x = clamp((v - L.b) / Math.max(1, L.w - L.b), 0, 1); if (L.g !== 1) x = Math.pow(x, 1 / L.g); return L.ob + x * (L.ow - L.ob); }
function buildLuts(a) {
  const luts = [new Uint8ClampedArray(256), new Uint8ClampedArray(256), new Uint8ClampedArray(256)];
  const bb = a.bc.b, k = a.bc.c >= 0 ? 1 + a.bc.c / 50 : 1 + a.bc.c / 100;
  for (let c = 0; c < 3; c++) for (let v = 0; v < 256; v++) {
    let x = v;
    if (a.mode === 'levels') x = levelsVal(levelsVal(x, a.lv['rgb'[c]]), a.lv.rgb);
    if (a.mode === 'bc') { x = x + bb * 0.6; x = (x - 127.5) * k + 127.5; }
    luts[c][v] = Math.round(x);
  }
  return luts;
}
function applyLuts(src, item) {
  const c = makeCanvas(src.width, src.height), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0);
  const id = g.getImageData(0, 0, c.width, c.height), d = id.data, [R, G, B] = item.luts, bw = item.bw;
  for (let i = 0; i < d.length; i += 4) {
    let r = R[d[i]], gg = G[d[i + 1]], b = B[d[i + 2]];
    if (bw) { r = gg = b = Math.round(0.299 * r + 0.587 * gg + 0.114 * b); }
    d[i] = r; d[i + 1] = gg; d[i + 2] = b;
  }
  g.putImageData(id, 0, 0); return c;
}
function applyAdjList(img, list) { let c = img; for (const it of list || []) c = applyLuts(c, { luts: it.luts.map(a => Uint8ClampedArray.from(a)), bw: it.bw }); return c; }
function computeHisto(src) {
  const max = 700, k = Math.min(1, max / Math.max(src.width, src.height)), c = makeCanvas(src.width * k, src.height * k), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(src, 0, 0, c.width, c.height); const d = g.getImageData(0, 0, c.width, c.height).data;
  const h = { rgb: new Float64Array(256), r: new Float64Array(256), g: new Float64Array(256), b: new Float64Array(256) };
  for (let i = 0; i < d.length; i += 4) { if (d[i + 3] < 8) continue; h.r[d[i]]++; h.g[d[i + 1]]++; h.b[d[i + 2]]++; h.rgb[Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2])]++; }
  return h;
}
function openAdjust(mode) {
  const d = doc(), p = page(); if (!d) return; const L = activeLayer();
  if (!L || !(L.type === 'image' || L.type === 'bg') || !L.img) return toast('Für Korrekturen eine Bild- oder Hintergrundebene wählen');
  if (p.pdfPage && L.type === 'bg' && !p.bgReady) return toast('Seite wird noch geladen …');
  if (adj) closeAdjust(false);
  commit();
  const idx = p.layers.indexOf(L), live = { ...L }; p.layers[idx] = live;
  adj = { d, p, L: live, orig: L.img, mode, lv: { rgb: LV0(), r: LV0(), g: LV0(), b: LV0() }, ch: 'rgb', bc: { b: 0, c: 0 }, bw: true, histo: computeHisto(L.img), pend: false };
  $('#adjTarget').textContent = L.type === 'bg' ? 'Hintergrund' : L.name;
  $('#lvCh').value = 'rgb'; $('#bcB').value = 0; $('#bcC').value = 0; $('#bcBv').textContent = '0'; $('#bcCv').textContent = '0'; $('#bwOn').checked = true; $('#adjPrev').checked = true;
  $('#adjust').classList.add('show'); setAdjMode(mode);
}
function setAdjMode(mode) {
  adj.mode = mode; document.querySelectorAll('#adjust [data-adj]').forEach(b => b.classList.toggle('on', b.dataset.adj === mode));
  document.querySelectorAll('#adjust [data-adjp]').forEach(el => el.hidden = el.dataset.adjp !== mode);
  $('#adjTitle').textContent = { levels: 'Tonwertkorrektur', bc: 'Helligkeit/Kontrast', bw: 'Schwarzweiß' }[mode];
  drawLevels(); previewAdj();
}
function currentItem(a = adj) { return { luts: buildLuts(a), bw: a.mode === 'bw' && a.bw }; }
function previewAdj() {
  if (!adj || adj.pend) return; adj.pend = true;
  requestAnimationFrame(() => { if (!adj) return; adj.pend = false; adj.L.img = $('#adjPrev').checked ? applyLuts(adj.orig, currentItem()) : adj.orig; redraw(); });
}
function closeAdjust(ok) {
  const a = adj; if (!a) return; adj = null; $('#adjust').classList.remove('show');
  const d = a.d, p = a.p;
  if (!ok) { a.L.img = a.orig; d.hist.pop(); renderAll(); return; }
  const it = currentItem(a); a.L.img = applyLuts(a.orig, it);
  if (a.L.type === 'bg' && d.pdf && p.pdfPage) a.L.adj = [...(a.L.adj || []), { luts: it.luts.map(x => Array.from(x)), bw: it.bw }];
  a.L.orig = null; a.L.white = false;
  renderAll(); toast({ levels: 'Tonwertkorrektur angewendet', bc: 'Helligkeit/Kontrast angewendet', bw: 'In Schwarzweiß umgewandelt' }[a.mode]);
}
function drawLevels() {
  if (!adj) return; const L = adj.lv[adj.ch], h = adj.histo[adj.ch];
  const hc = $('#histo'), g = hc.getContext('2d'); g.clearRect(0, 0, hc.width, hc.height);
  let mx = 0; const sorted = Array.from(h).sort((a, b) => b - a); mx = sorted[2] || sorted[0] || 1; // Spitzen kappen
  g.fillStyle = { rgb: '#c9ced6', r: '#ff6b6b', g: '#5ad17a', b: '#5aa0ff' }[adj.ch];
  for (let i = 0; i < 256; i++) { const v = Math.min(1, h[i] / mx) * hc.height; g.fillRect(i * 2, hc.height - v, 2, v); }
  const tri = (cv, xs, cols) => { const t = cv.getContext('2d'), W = cv.width, H = cv.height; t.clearRect(0, 0, W, H);
    const gr = t.createLinearGradient(0, 0, W, 0); gr.addColorStop(0, '#000'); gr.addColorStop(1, '#fff'); t.fillStyle = gr; t.fillRect(0, 0, W, 8);
    xs.forEach((x, i) => { const px = x / 255 * (W - 1); t.beginPath(); t.moveTo(px, 8); t.lineTo(px - 9, H - 1); t.lineTo(px + 9, H - 1); t.closePath(); t.fillStyle = cols[i]; t.fill(); t.strokeStyle = '#888'; t.lineWidth = 2; t.stroke(); }); };
  const mid = L.b + (L.w - L.b) * Math.pow(0.5, L.g);
  tri($('#lvIn'), [L.b, mid, L.w], ['#000', '#888', '#fff']); tri($('#lvOut'), [L.ob, L.ow], ['#000', '#fff']);
  $('#lvB').value = Math.round(L.b); $('#lvG').value = L.g.toFixed(2).replace('.', ','); $('#lvW').value = Math.round(L.w); $('#lvOB').value = Math.round(L.ob); $('#lvOW').value = Math.round(L.ow);
}
function levelsDrag(cv, isIn) {
  cv.addEventListener('pointerdown', e => {
    if (!adj) return; cv.setPointerCapture(e.pointerId); const L = adj.lv[adj.ch], r = cv.getBoundingClientRect();
    const val = ev => clamp((ev.clientX - r.left) / r.width * 255, 0, 255);
    const v0 = val(e), mid = L.b + (L.w - L.b) * Math.pow(0.5, L.g);
    const cand = isIn ? [['b', L.b], ['m', mid], ['w', L.w]] : [['ob', L.ob], ['ow', L.ow]];
    const which = cand.reduce((a, c) => Math.abs(c[1] - v0) < Math.abs(a[1] - v0) ? c : a)[0];
    const mv = ev => { const v = val(ev);
      if (which === 'b') L.b = Math.min(v, L.w - 2); else if (which === 'w') L.w = Math.max(v, L.b + 2);
      else if (which === 'm') { const t = clamp((v - L.b) / (L.w - L.b), 0.01, 0.99); L.g = clamp(Math.log(t) / Math.log(0.5), 0.1, 9.99); }
      else L[which] = v;
      drawLevels(); previewAdj(); };
    mv(e); cv.onpointermove = mv; cv.onpointerup = () => { cv.onpointermove = null; };
  });
}
levelsDrag($('#lvIn'), true); levelsDrag($('#lvOut'), false);
for (const [id, k, f] of [['#lvB', 'b', v => clamp(v, 0, 253)], ['#lvW', 'w', v => clamp(v, 2, 255)], ['#lvG', 'g', v => clamp(v, 0.1, 9.99)], ['#lvOB', 'ob', v => clamp(v, 0, 255)], ['#lvOW', 'ow', v => clamp(v, 0, 255)]])
  $(id).addEventListener('change', e => { if (!adj) return; const v = parseFloat(String(e.target.value).replace(',', '.')); if (!isNaN(v)) { adj.lv[adj.ch][k] = f(v); } drawLevels(); previewAdj(); });
$('#lvCh').onchange = e => { adj.ch = e.target.value; drawLevels(); };
$('#lvAuto').onclick = () => { // Kontrast je Kanal automatisch (0,1 % beschneiden)
  if (!adj) return;
  for (const ch of ['r', 'g', 'b']) { const h = adj.histo[ch], tot = h.reduce((a, b) => a + b, 0), cut = tot * 0.001; let s = 0, lo = 0, hi = 255;
    for (let i = 0; i < 256; i++) { s += h[i]; if (s > cut) { lo = i; break; } } s = 0; for (let i = 255; i >= 0; i--) { s += h[i]; if (s > cut) { hi = i; break; } }
    Object.assign(adj.lv[ch], { b: lo, w: Math.max(hi, lo + 2), g: 1 }); }
  adj.lv.rgb = LV0(); drawLevels(); previewAdj(); toast('Auto: Kontrast je Kanal gespreizt');
};
bindRange('#bcB', '#bcBv', v => { if (adj) { adj.bc.b = v; previewAdj(); } });
bindRange('#bcC', '#bcCv', v => { if (adj) { adj.bc.c = v; previewAdj(); } });
$('#bwOn').onchange = e => { adj.bw = e.target.checked; previewAdj(); };
$('#adjPrev').onchange = () => previewAdj();
document.querySelectorAll('#adjust [data-adj]').forEach(b => b.onclick = () => setAdjMode(b.dataset.adj));
$('#adjOk').onclick = () => closeAdjust(true);
$('#adjCancel').onclick = () => closeAdjust(false);
$('#btnAdjust').onclick = () => openAdjust('levels');
// Beim Export: Korrekturen und Radierspuren auf die neu gerechnete PDF-Seite anwenden
{ const orig = pageBackground; pageBackground = async function (d, p, res) { const bg = await orig(d, p, res); if (bg.adj && bg.adj.length && d.pdf && p.pdfPage) return { ...bg, img: applyAdjList(bg.img, bg.adj) }; return bg; }; }

// ---------- Füllmethoden und Form-Eigenschaften im Panel ----------
const BLEND_DE = [['normal', 'Normal'], ['multiply', 'Multiplizieren'], ['screen', 'Negativ multiplizieren'], ['overlay', 'Ineinanderkopieren'], ['soft-light', 'Weiches Licht'], ['hard-light', 'Hartes Licht'],
  ['darken', 'Abdunkeln'], ['lighten', 'Aufhellen'], ['color-burn', 'Farbig nachbelichten'], ['color-dodge', 'Farbig abwedeln'], ['difference', 'Differenz'], ['exclusion', 'Ausschluss'],
  ['hue', 'Farbton'], ['saturation', 'Sättigung'], ['color', 'Farbe'], ['luminosity', 'Luminanz']];
function extraPropsHtml(L) {
  let h = `<label>Füllm.</label><select class="wide" id="pBlend">${BLEND_DE.map(([v, n]) => `<option value="${v}" ${(L.blend || 'normal') === v ? 'selected' : ''}>${n}</option>`).join('')}</select>`;
  if (L.type === 'shape') {
    h += `<label>Kontur</label><input id="pStroke" type="color" style="padding:0;height:28px"><label>Stärke</label><input id="pSw" inputmode="decimal">`;
    if (L.shape === 'rect' || L.shape === 'ellipse') h += `<div class="full"><label><input type="checkbox" id="pFillOn" ${L.fill ? 'checked' : ''}> Füllen</label><input id="pFill" type="color" style="padding:0;height:24px;width:44px"></div>`;
  }
  return h;
}
function bindExtraProps(L) {
  $('#pBlend').onchange = e => { commit(); L.blend = e.target.value === 'normal' ? undefined : e.target.value; redraw(); };
  if (L.type !== 'shape') return;
  $('#pStroke').value = L.stroke; $('#pSw').value = fmt(L.sw);
  $('#pStroke').addEventListener('focus', () => commit()); $('#pStroke').addEventListener('input', e => { L.stroke = e.target.value; redraw(); renderPanelLight(); });
  $('#pSw').addEventListener('focus', () => commit()); $('#pSw').addEventListener('change', e => { const v = parseFloat(String(e.target.value).replace(',', '.')); if (v >= 0) { L.sw = v; redraw(); } });
  if ($('#pFill')) { $('#pFill').value = L.fill || state.fg;
    $('#pFillOn').onchange = e => { commit(); L.fill = e.target.checked ? $('#pFill').value : null; redraw(); };
    $('#pFill').addEventListener('input', e => { if (!L.fill) { commit(); } L.fill = e.target.value; $('#pFillOn').checked = true; redraw(); }); }
}

// ---------- Farbräume ----------
// Bearbeitet wird immer in RGB (der Browser kann nur RGB). Beim Speichern wird umgerechnet: Graustufen exakt,
// CMYK über eine Tabelle aus dem ICC-Profil FOGRA39 (ISO Coated v2, gestrichenes Papier).
let CMYK_LUT = null, PROOF_LUT = null;
async function loadCmyk() {
  if (CMYK_LUT) return;
  const [a, b] = await Promise.all(['vendor/color/srgb-to-fogra39.bin', 'vendor/color/fogra39-proof.bin'].map(u => fetch(u).then(r => r.arrayBuffer())));
  CMYK_LUT = new Uint8Array(a); PROOF_LUT = new Uint8Array(b);
  globalThis.__bwRgbToCmyk = (r, g, bb, out) => { const q = [0, 0, 0, 0]; lut3(CMYK_LUT, 4, r * 255, g * 255, bb * 255, q); for (let i = 0; i < 4; i++) out[i] = q[i] / 255; };
}
function lut3(T, n, r, g, b, out) { // trilineare Interpolation in der 33er-Tabelle
  const N = 33, s = 32 / 255, fr = r * s, fg = g * s, fb = b * s;
  const r0 = Math.min(31, fr | 0), g0 = Math.min(31, fg | 0), b0 = Math.min(31, fb | 0), dr = fr - r0, dg = fg - g0, db = fb - b0;
  for (let k = 0; k < n; k++) out[k] = 0;
  for (let i = 0; i < 8; i++) { const ir = i >> 2, ig = (i >> 1) & 1, ib = i & 1, w = (ir ? dr : 1 - dr) * (ig ? dg : 1 - dg) * (ib ? db : 1 - db); if (!w) continue;
    const o = (((r0 + ir) * N + g0 + ig) * N + b0 + ib) * n; for (let k = 0; k < n; k++) out[k] += w * T[o + k]; }
}
function targetSpace(d) {
  const cs = d.colorSpace || 'original';
  if (cs !== 'original') return cs;
  if (d.kind === 'PSD') return d.psdMode === 1 ? 'gray' : d.psdMode === 4 ? 'cmyk' : 'rgb';
  return 'rgb';
}
function canvasToGray(c) { const g = c.getContext('2d', { willReadFrequently: true }), id = g.getImageData(0, 0, c.width, c.height), d = id.data, out = new Uint8Array(c.width * c.height);
  for (let i = 0, j = 0; i < d.length; i += 4, j++) out[j] = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]); return out; }
function canvasToCmyk(c) { // Adobe-Konvention: 255 = keine Farbe
  const g = c.getContext('2d', { willReadFrequently: true }), d = g.getImageData(0, 0, c.width, c.height).data, out = new Uint8Array(c.width * c.height * 4), q = [0, 0, 0, 0];
  const cache = new Map();
  for (let i = 0; i < d.length; i += 4) { const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2]; let v = cache.get(key);
    if (v === undefined) { lut3(CMYK_LUT, 4, d[i], d[i + 1], d[i + 2], q); v = ((255 - Math.round(q[0])) << 24 | (255 - Math.round(q[1])) << 16 | (255 - Math.round(q[2])) << 8 | (255 - Math.round(q[3]))) >>> 0; if (cache.size < 200000) cache.set(key, v); }
    out[i] = v >>> 24; out[i + 1] = (v >>> 16) & 255; out[i + 2] = (v >>> 8) & 255; out[i + 3] = v & 255; }
  return out;
}
// Grundlegender JPEG-Kodierer (Baseline, 4:4:4) für 1 Kanal (Graustufen) und 4 Kanäle (CMYK, Adobe)
const ZZ = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const QL = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const DC_BITS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], DC_VAL = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_BITS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_VAL = [0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa];
function huffTable(bits, vals) { const codes = {}; let code = 0, k = 0; for (let l = 1; l <= 16; l++) { for (let i = 0; i < bits[l - 1]; i++) { codes[vals[k++]] = [code, l]; code++; } code <<= 1; } return codes; }
function encodeJpeg(data, w, h, nc, quality = 90, icc = null) {
  const q = quality < 50 ? 5000 / quality : 200 - quality * 2, Q = QL.map(v => clamp(Math.floor((v * q + 50) / 100), 1, 255));
  const DC = huffTable(DC_BITS, DC_VAL), AC = huffTable(AC_BITS, AC_VAL);
  const out = []; let buf = 0, bl = 0;
  const b8 = v => out.push(v & 255), b16 = v => { b8(v >> 8); b8(v); };
  const bits = (code, len) => { buf = (buf << len) | code; bl += len; while (bl >= 8) { const v = (buf >> (bl - 8)) & 255; out.push(v); if (v === 255) out.push(0); bl -= 8; } buf &= (1 << bl) - 1; };
  b16(0xFFD8);
  if (nc === 1) { b16(0xFFE0); b16(16); [0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0].forEach(b8); }
  if (nc === 4) { b16(0xFFEE); b16(14); [0x41, 0x64, 0x6F, 0x62, 0x65].forEach(b8); b16(100); b16(0); b16(0); b8(0); } // Adobe, ohne Farbtransformation
  if (icc) { const max = 65519, n = Math.ceil(icc.length / max); for (let i = 0; i < n; i++) { const part = icc.subarray(i * max, (i + 1) * max); b16(0xFFE2); b16(part.length + 16); 'ICC_PROFILE'.split('').forEach(c => b8(c.charCodeAt(0))); b8(0); b8(i + 1); b8(n); for (const v of part) b8(v); } }
  b16(0xFFDB); b16(67); b8(0); for (let i = 0; i < 64; i++) b8(Q[ZZ[i]]);
  b16(0xFFC0); b16(8 + nc * 3); b8(8); b16(h); b16(w); b8(nc); for (let c = 0; c < nc; c++) { b8(c + 1); b8(0x11); b8(0); }
  b16(0xFFC4); b16(2 + 1 + 16 + 12 + 1 + 16 + 162); b8(0x00); DC_BITS.forEach(b8); DC_VAL.forEach(b8); b8(0x10); AC_BITS.forEach(b8); AC_VAL.forEach(b8);
  b16(0xFFDA); b16(6 + nc * 2); b8(nc); for (let c = 0; c < nc; c++) { b8(c + 1); b8(0x00); } b8(0); b8(63); b8(0);
  // DCT
  const C = new Float64Array(64); for (let u = 0; u < 8; u++) for (let x = 0; x < 8; x++) C[u * 8 + x] = (u === 0 ? Math.SQRT1_2 : 1) * Math.cos((2 * x + 1) * u * Math.PI / 16) / 2;
  const blk = new Float64Array(64), tmp = new Float64Array(64), co = new Int32Array(64), pred = new Int32Array(nc);
  const cat = v => { v = Math.abs(v); let n = 0; while (v) { n++; v >>= 1; } return n; };
  const valBits = (v, n) => v < 0 ? v + (1 << n) - 1 : v;
  const enc = c => {
    for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) { let s = 0; for (let x = 0; x < 8; x++) s += C[u * 8 + x] * blk[y * 8 + x]; tmp[y * 8 + u] = s; }
    for (let u = 0; u < 8; u++) for (let v = 0; v < 8; v++) { let s = 0; for (let y = 0; y < 8; y++) s += C[v * 8 + y] * tmp[y * 8 + u]; co[v * 8 + u] = Math.round(s / Q[v * 8 + u]); }
    const dc = co[0] - pred[c]; pred[c] = co[0]; const dn = cat(dc); bits(...DC[dn]); if (dn) bits(valBits(dc, dn), dn);
    let run = 0; for (let i = 1; i < 64; i++) { const v = co[ZZ[i]]; if (!v) { run++; continue; } while (run > 15) { bits(...AC[0xF0]); run -= 16; } const n = cat(v); bits(...AC[(run << 4) | n]); bits(valBits(v, n), n); run = 0; }
    if (run) bits(...AC[0x00]);
  };
  for (let by = 0; by < h; by += 8) for (let bx = 0; bx < w; bx += 8) for (let c = 0; c < nc; c++) {
    for (let y = 0; y < 8; y++) { const yy = Math.min(h - 1, by + y); for (let x = 0; x < 8; x++) blk[y * 8 + x] = data[(yy * w + Math.min(w - 1, bx + x)) * nc + c] - 128; }
    enc(c);
  }
  if (bl) bits((1 << (8 - bl)) - 1, 8 - bl);
  b16(0xFFD9);
  return new Uint8Array(out);
}
let ICC_FOGRA = null;
async function fograIcc() { if (!ICC_FOGRA) ICC_FOGRA = new Uint8Array(await (await fetch('vendor/color/FOGRA39L_coated.icc')).arrayBuffer()); return ICC_FOGRA; }
async function jpegFor(c, space, withIcc = true) {
  if (space === 'gray') return encodeJpeg(canvasToGray(c), c.width, c.height, 1, 90);
  if (space === 'cmyk') { await loadCmyk(); return encodeJpeg(canvasToCmyk(c), c.width, c.height, 4, 90, withIcc ? await fograIcc() : null); }
  return new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9))).arrayBuffer());
}
// Export-Funktionen mit Farbraum
buildPdf = async function (d) {
  await loadScript(VENDOR + 'pdf-lib.min.js'); const { PDFDocument } = window.PDFLib; const space = targetSpace(d);
  const out = await PDFDocument.create(); out.setTitle(d.name); out.setProducer('Bildwerk'); out.setCreator('Bildwerk');
  for (const p of d.pages) {
    const c = await flattenPage(d, p, exportRes(d, p));
    const img = await out.embedJpg(await jpegFor(c, space, false));
    const pg = out.addPage([p.w * MM_PT, p.h * MM_PT]); pg.drawImage(img, { x: 0, y: 0, width: p.w * MM_PT, height: p.h * MM_PT });
  }
  return new Blob([await out.save()], { type: 'application/pdf' });
};
buildImage = async function (d, p, type) {
  const c = await flattenPage(d, p, exportRes(d, p)), space = targetSpace(d);
  if (type === 'image/jpeg') return new Blob([await jpegFor(c, space)], { type });
  if (space === 'gray') { const g = canvasToGray(c), cx = c.getContext('2d'), id = cx.getImageData(0, 0, c.width, c.height); for (let i = 0; i < g.length; i++) id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = g[i]; cx.putImageData(id, 0, 0); }
  if (space === 'cmyk') toast('PNG kennt kein CMYK – als RGB gespeichert');
  return new Promise(r => c.toBlob(r, type, 0.92));
};
const psdModeFor = space => space === 'gray' ? 1 : space === 'cmyk' ? 4 : 3;
async function preparePsdColor(d, psd) { const space = targetSpace(d); psd.colorMode = psdModeFor(space); if (space === 'cmyk') await loadCmyk(); return psd; }
// Vorschau: Graustufen bzw. CMYK-Simulation auf dem Bildschirm
function proofFilter(d) { const s = d && targetSpace(d); return s === 'gray' ? 'grayscale(1)' : null; }
$('#colorSpace').onchange = async e => {
  const d = doc(); if (!d) return; d.colorSpace = e.target.value; markDirty();
  const s = targetSpace(d);
  if (s === 'cmyk') { await loadCmyk(); toast('CMYK (FOGRA39 / ISO Coated v2): Bearbeiten in RGB, Umrechnung beim Speichern'); }
  else toast({ gray: 'Graustufen: Vorschau grau, Dateien werden in Graustufen gespeichert', rgb: 'RGB' }[s] || 'Farbraum wie Originaldatei');
  redraw();
};
function syncColorSpace() { const d = doc(); const sel = $('#colorSpace'); sel.disabled = !d; if (d) sel.value = d.colorSpace || 'original';
  const o = sel.querySelector('option[value=original]'); o.textContent = d && d.kind === 'PSD' ? `Farbraum: Original (${MODE_NAMES[d.psdMode] || 'RGB'})` : 'Farbraum: Original (RGB)'; }
{ const orig = renderAll; renderAll = function () { orig(); syncColorSpace(); }; }

// ---------- Arbeitsstand: Projektdatei (.bildwerk) und automatische Sicherung im Browser ----------
const pngCache = new WeakMap();
function canvasBlob(c) { if (!pngCache.has(c)) pngCache.set(c, new Promise(r => c.toBlob(r, 'image/png'))); return pngCache.get(c); }
async function serializeProject() {
  const blobs = [], add = async b => { blobs.push(b); return blobs.length - 1; };
  const docs = [];
  for (const d of state.docs) {
    const D = { name: d.name, kind: d.kind, pageIdx: d.pageIdx, guides: d.guides, colorSpace: d.colorSpace, psdMode: d.psdMode, pdf: null, pages: [] };
    if (d.pdfBytes) D.pdf = await add(new Blob([d.pdfBytes]));
    for (const p of d.pages) {
      const P = { w: p.w, h: p.h, res: p.res, pdfPage: p.pdfPage, active: p.active, layers: [] };
      for (const L of p.layers) {
        const o = {}; for (const [k, v] of Object.entries(L)) if (!['img', 'orig', 'cuts', 'adj', 'moved', 'restored'].includes(k)) o[k] = v;
        const pdfBg = L.type === 'bg' && d.pdfBytes && p.pdfPage;
        if (L.img && !pdfBg) o.img = await add(await canvasBlob(L.img));
        if (L.orig) o.orig = await add(await canvasBlob(L.orig));
        if (L.cuts) { o.cuts = []; for (const c of L.cuts) o.cuts.push({ mres: c.mres, ox: c.ox || 0, oy: c.oy || 0, soft: await add(await canvasBlob(c.soft)) }); }
        if (L.adj) o.adj = L.adj.map(a => ({ luts: a.luts.map(x => Array.from(x)), bw: a.bw }));
        P.layers.push(o);
      }
      D.pages.push(P);
    }
    docs.push(D);
  }
  const index = [], parts = []; let off = 0;
  for (const b of blobs) { index.push([off, b.size]); parts.push(b); off += b.size; }
  const json = new TextEncoder().encode(JSON.stringify({ app: 'Bildwerk', v: 1, saved: new Date().toISOString(), cur: state.cur, docs, blobs: index }));
  const head = new Uint8Array(14); head.set(new TextEncoder().encode('BILDWERK1\n')); new DataView(head.buffer).setUint32(10, json.length);
  return new Blob([head, json, ...parts], { type: 'application/x-bildwerk' });
}
async function blobCanvas(b) { const img = await createImageBitmap(b); const c = makeCanvas(img.width, img.height); c.getContext('2d').drawImage(img, 0, 0); return c; }
async function loadProject(blob, replace) {
  const head = new Uint8Array(await blob.slice(0, 14).arrayBuffer());
  if (new TextDecoder().decode(head.slice(0, 9)) !== 'BILDWERK1') { toast('Keine Bildwerk-Datei'); return false; }
  const n = new DataView(head.buffer).getUint32(10), meta = JSON.parse(new TextDecoder().decode(await blob.slice(14, 14 + n).arrayBuffer())), base = 14 + n;
  const part = i => { const [o, s] = meta.blobs[i]; return blob.slice(base + o, base + o + s); };
  const docs = [];
  for (const D of meta.docs) {
    const pages = [];
    for (const P of D.pages) {
      const layers = [];
      for (const o of P.layers) {
        const L = { ...o, id: uid++ };
        if (o.id === P.active) P.newActive = L.id;
        L.img = o.img != null ? await blobCanvas(part(o.img)) : makeCanvas(2, 2);
        if (o.orig != null) L.orig = await blobCanvas(part(o.orig));
        if (o.cuts) { L.cuts = []; for (const c of o.cuts) L.cuts.push({ mres: c.mres, ox: c.ox, oy: c.oy, soft: await blobCanvas(part(c.soft)) }); }
        if (o.type === 'text') measureTextKeep(L);
        layers.push(L);
      }
      pages.push({ w: P.w, h: P.h, res: P.res, pdfPage: P.pdfPage, bgReady: !P.pdfPage, layers, active: P.newActive ?? null });
    }
    const d = newDoc(D.name, D.kind, pages); Object.assign(d, { pageIdx: D.pageIdx || 0, guides: D.guides || { v: [], h: [] }, colorSpace: D.colorSpace, psdMode: D.psdMode });
    if (D.pdf != null) { const bytes = new Uint8Array(await part(D.pdf).arrayBuffer()); const l = await pdfLib(); d.pdf = await l.getDocument({ data: bytes.slice(), isEvalSupported: false, fontExtraProperties: true }).promise; d.pdfBytes = bytes; }
    docs.push(d);
  }
  if (replace) state.docs = [];
  const start = state.docs.length; state.docs.push(...docs); state.cur = clamp(replace ? (meta.cur || 0) : start, 0, state.docs.length - 1);
  for (const d of docs) d.fitted = false;
  fitView(); renderAll(); return true;
}
function measureTextKeep(L) { const w = L.w, h = L.h; measureText(L); L.w = w; L.h = h; }
// PDF-Hintergrund nach dem Laden eines Arbeitsstands: Radierspuren und Korrekturen wieder anwenden
{ const orig = ensurePdfBg; ensurePdfBg = async function (d, p) { await orig(d, p); const bg = p.layers[0];
  if (bg && (bg.cuts && bg.cuts.length || bg.adj && bg.adj.length) && !bg.restored) { let img = bg.img; for (const c of bg.cuts || []) eraseWithMask(img, c, bg, true); img = applyAdjList(img, bg.adj); bg.img = img; bg.restored = true; redraw(); } }; }
TYPES.bw = { description: 'Bildwerk-Arbeitsstand', accept: { 'application/x-bildwerk': ['.bildwerk'] } };
async function saveProject() {
  if (!state.docs.length) return toast('Nichts zu sichern');
  toast('Arbeitsstand wird gespeichert …');
  const blob = await serializeProject();
  const name = (state.docs.length === 1 ? state.docs[0].name : 'Arbeitsstand ' + new Date().toLocaleDateString('de-DE')) + '.bildwerk';
  if (canPick) { const h = await saveAs(blob, name, 'bw'); if (h) state.projectHandle = h; } else { download(blob, name); toast('Arbeitsstand in „Downloads“ gespeichert'); }
}
$('#btnProject').onclick = () => saveProject();
{ const orig = openFileInner; openFileInner = async function (f) { if (/\.bildwerk$/i.test(f.name)) { toast('Arbeitsstand wird geladen …'); if (await loadProject(f, false)) toast(`Arbeitsstand geladen: ${f.name}`); return; } return orig(f); }; }
// Automatische Sicherung (IndexedDB): einige Sekunden nach jeder Änderung und beim Verlassen
const IDB = { open() { return new Promise((res, rej) => { const r = indexedDB.open('bildwerk', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  async get(k) { const db = await this.open(); return new Promise(res => { const t = db.transaction('kv').objectStore('kv').get(k); t.onsuccess = () => res(t.result); t.onerror = () => res(null); }); },
  async set(k, v) { const db = await this.open(); return new Promise(res => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(true); t.onerror = () => res(false); }); } };
let autoT = 0, autoBusy = false, autoReady = false;
function scheduleAutosave() { if (!autoReady) return; clearTimeout(autoT); autoT = setTimeout(autosave, 4000); }
async function autosave() {
  if (autoBusy || !autoReady) return; autoBusy = true;
  try { if (!state.docs.some(d => !d.demo || d.dirty)) { autoBusy = false; return; } const blob = await serializeProject(); await IDB.set('last', { blob, time: Date.now(), names: state.docs.map(d => d.name) }); }
  catch (e) { console.warn('Autosave', e); }
  autoBusy = false;
}
document.addEventListener('visibilitychange', () => { if (document.hidden) autosave(); });
async function offerRestore() {
  let rec = null; try { rec = await IDB.get('last'); } catch (e) { }
  autoReady = true;
  if (!rec || !rec.blob) return;
  const t = new Date(rec.time), when = t.toLocaleDateString('de-DE') + ', ' + t.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  askConfirm(`Letzten Arbeitsstand vom ${when} wiederherstellen? (${rec.names.join(', ')})`, 'Wiederherstellen', async () => { toast('Wird wiederhergestellt …'); await loadProject(rec.blob, true); toast('Arbeitsstand wiederhergestellt'); }, 'Neu beginnen', () => {});
}
setTimeout(offerRestore, 600);

// ---------- Vorder- und Hintergrundfarbe ----------
state.bgc = '#ffffff';
function syncColors() { $('#fgColor').value = state.fg; $('#bgColor').value = state.bgc; }
function setBgColor(c) { state.bgc = c; syncColors(); }
$('#bgColor').addEventListener('input', e => { state.bgc = e.target.value; });
$('#swapColors').onclick = () => { [state.fg, state.bgc] = [state.bgc, state.fg]; syncColors(); };
$('#resetColors').onclick = () => { state.fg = '#000000'; state.bgc = '#ffffff'; syncColors(); };
window.addEventListener('keydown', e => {
  if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'x' || e.key === 'X') $('#swapColors').onclick();
  if (e.key === 'd' || e.key === 'D') { $('#resetColors').onclick(); toast('Farben: Schwarz/Weiß'); }
});

// ---------- Neue leere Ebene ----------
function newEmptyLayer() {
  const p = page(); if (!p) return; commit();
  const r = paintRes(p), n = p.layers.filter(l => /^Ebene \d+$/.test(l.name)).length + 1;
  const L = newLayer({ name: `Ebene ${n}`, img: makeCanvas(p.w * r, p.h * r), x: 0, y: 0, w: p.w, h: p.h });
  const a = activeLayer(), i = a ? p.layers.indexOf(a) + 1 : p.layers.length; p.layers.splice(i, 0, L); p.active = L.id;
  renderAll(); toast('Leere Ebene eingefügt – jetzt malen, füllen oder Formen zeichnen');
}
$('#lyNew').onclick = () => newEmptyLayer();

// ---------- Füllen ----------
// Logik wie in Photoshop: gefüllt wird die aktive Ebene, mit Auswahl nur innerhalb der Auswahl, ohne Auswahl die ganze Ebene.
// Ist die aktive Ebene Hintergrund, Text oder Form, entsteht die Füllung als eigene Ebene direkt darüber (Hintergrund und Text bleiben unberührt).
function fillArea(color, quiet) {
  const p = page(); if (!p) return; const s = p.sel; let L = activeLayer();
  commit();
  if (L && L.type === 'image' && L.visible && !L.locked) {
    const idx = p.layers.indexOf(L), live = { ...L, img: cloneCanvas(L.img), orig: null, white: false }; p.layers[idx] = live;
    const g = live.img.getContext('2d');
    if (s) { const mk = maskForLayer(live, s), c = makeCanvas(mk.width, mk.height), cg = c.getContext('2d'); cg.fillStyle = color; cg.fillRect(0, 0, c.width, c.height); cg.globalCompositeOperation = 'destination-in'; cg.drawImage(mk, 0, 0); g.drawImage(c, 0, 0); }
    else { g.fillStyle = color; g.fillRect(0, 0, live.img.width, live.img.height); }
    if (!quiet) toast(s ? `Auswahl in „${L.name}“ gefüllt` : `Ebene „${L.name}“ ganz gefüllt`);
  } else {
    const r = s || { x: 0, y: 0, w: p.w, h: p.h }, res = paintRes(p), c = makeCanvas(r.w * res, r.h * res), g = c.getContext('2d');
    g.fillStyle = color; g.fillRect(0, 0, c.width, c.height); if (s) applyMaskTo(c, s, s, res);
    const nl = newLayer({ name: 'Füllung', img: c, x: r.x, y: r.y, w: r.w, h: r.h });
    const i = L ? p.layers.indexOf(L) + 1 : p.layers.length; p.layers.splice(i, 0, nl); p.active = nl.id;
    if (!quiet) toast(s ? 'Auswahl gefüllt (als eigene Ebene „Füllung“)' : 'Ganze Seite gefüllt (als eigene Ebene „Füllung“)');
  }
  renderAll();
}
fillSelection = () => fillArea(state.fg);
$('#selFill').onclick = () => fillArea(state.fg);
EXT_KEYS.g = 'bucket';
EXT_TOOLS.bucket = {
  cursor: () => 'crosshair',
  down(e, m, p) {
    if (m.x < 0 || m.y < 0 || m.x > p.w || m.y > p.h) return null;
    const color = e.altKey ? state.bgc : state.fg;
    if (p.sel && inSelection(p, m)) { fillArea(color); return null; }
    if (p.sel) { toast('Klick liegt außerhalb der Auswahl – Esc hebt die Auswahl auf'); return null; }
    const f = state.feather; state.feather = 0;
    wandSelect(p, m, 'new'); state.feather = f;
    if (p.sel) { fillArea(color, true); p.sel = null; updateSelbar(); redraw(); toast('Fläche gefüllt'); }
    return null;
  },
};

// ---------- Pipette als Mauszeiger (Spitze unten links = Messpunkt) ----------
{ const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><g fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M14.5 5.5l4 4M2.5 21.5l1.2-4.2 9.3-9.3 3 3-9.3 9.3z" stroke="#fff" stroke-width="3.6"/><path d="M15.5 4.5l2-2 4 4-2 2z" stroke="#fff" stroke-width="3.6"/>
<path d="M14.5 5.5l4 4M2.5 21.5l1.2-4.2 9.3-9.3 3 3-9.3 9.3z" stroke="#111" stroke-width="1.6"/><path d="M15.5 4.5l2-2 4 4-2 2z" fill="#111" stroke="#111" stroke-width="1.6"/></g></svg>`;
  window.PIPETTE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(svg)}") 2 22, crosshair`; }

// ---------- Navigator ----------
const navCv = $('#navCv'); let navThumb = null, navKey = '', navT = 0, navGeo = null;
const ZMIN = 0.2, ZMAX = 60, PX_MM = 96 / 25.4;
function navLayout() {
  const p = page(), W = navCv.clientWidth, H = navCv.clientHeight; if (!p || !W) return null;
  const k = Math.min((W - 12) / p.w, (H - 12) / p.h); return { W, H, k, ox: (W - p.w * k) / 2, oy: (H - p.h * k) / 2 };
}
function navRenderThumb(g) {
  const p = page(), dprN = devicePixelRatio || 1, c = makeCanvas(g.W * dprN, g.H * dprN), x = c.getContext('2d');
  x.setTransform(g.k * dprN, 0, 0, g.k * dprN, g.ox * dprN, g.oy * dprN);
  x.fillStyle = '#fff'; x.fillRect(0, 0, p.w, p.h); x.save(); x.beginPath(); x.rect(0, 0, p.w, p.h); x.clip();
  for (const L of p.layers) drawLayer(x, L); x.restore(); return c;
}
function drawNav() {
  const d = doc(), p = page(), dprN = devicePixelRatio || 1;
  if (!navCv.clientWidth) return;
  if (navCv.width !== Math.round(navCv.clientWidth * dprN) || navCv.height !== Math.round(navCv.clientHeight * dprN)) { navCv.width = Math.round(navCv.clientWidth * dprN); navCv.height = Math.round(navCv.clientHeight * dprN); navKey = ''; }
  const g = navCv.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, navCv.width, navCv.height);
  if (!d || !p) return;
  const geo = navGeo = navLayout(); if (!geo) return;
  const key = d.id + ':' + d.pageIdx + ':' + p.w + 'x' + p.h + ':' + navCv.width;
  const now = performance.now();
  if (!navThumb || key !== navKey || (now - navT > 250)) { navThumb = navRenderThumb(geo); navKey = key; navT = now; }
  else { clearTimeout(drawNav.t); drawNav.t = setTimeout(() => { navT = 0; drawNav(); }, 260); }
  g.drawImage(navThumb, 0, 0);
  // sichtbarer Bereich (rot)
  const x0 = -d.panX / d.zoom, y0 = -d.panY / d.zoom, w = VW / d.zoom, h = VH / d.zoom;
  g.setTransform(dprN, 0, 0, dprN, 0, 0);
  const rx = geo.ox + x0 * geo.k, ry = geo.oy + y0 * geo.k, rw = w * geo.k, rh = h * geo.k;
  g.save(); g.beginPath(); g.rect(0, 0, geo.W, geo.H); g.clip();
  g.fillStyle = 'rgba(0,0,0,.28)'; g.beginPath(); g.rect(0, 0, geo.W, geo.H); g.rect(rx, ry, rw, rh); g.fill('evenodd');
  g.strokeStyle = '#ff2a2a'; g.lineWidth = 2; g.strokeRect(rx, ry, rw, rh); g.restore();
  // Zoom-Anzeige
  const pct = d.zoom / PX_MM * 100;
  if (document.activeElement !== $('#navPct')) $('#navPct').value = pct < 10 ? pct.toFixed(1).replace('.', ',') : Math.round(pct);
  $('#navRange').value = Math.round(Math.log(d.zoom / ZMIN) / Math.log(ZMAX / ZMIN) * 1000);
}
{ const orig = renderStage; renderStage = function () { orig(); drawNav(); }; }
function setZoomAbs(z) { const d = doc(); if (!d) return; zoomAt(clamp(z, ZMIN, ZMAX) / d.zoom, VW / 2, VH / 2); }
$('#navRange').addEventListener('input', e => setZoomAbs(ZMIN * Math.pow(ZMAX / ZMIN, e.target.value / 1000)));
$('#navIn').onclick = () => zoomAt(1.25, VW / 2, VH / 2);
$('#navOut').onclick = () => zoomAt(0.8, VW / 2, VH / 2);
$('#navPct').addEventListener('change', e => { const v = parseFloat(String(e.target.value).replace(',', '.')); if (v > 0) setZoomAbs(v / 100 * PX_MM); e.target.blur(); });
$('#navPct').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
navCv.addEventListener('pointerdown', e => {
  const d = doc(); if (!d || !navGeo) return; navCv.setPointerCapture(e.pointerId);
  const r = navCv.getBoundingClientRect(), x0 = -d.panX / d.zoom, y0 = -d.panY / d.zoom, w = VW / d.zoom, h = VH / d.zoom;
  const toMm = ev => ({ x: (ev.clientX - r.left - navGeo.ox) / navGeo.k, y: (ev.clientY - r.top - navGeo.oy) / navGeo.k });
  const m0 = toMm(e), inside = m0.x >= x0 && m0.x <= x0 + w && m0.y >= y0 && m0.y <= y0 + h;
  const off = inside ? { x: m0.x - (x0 + w / 2), y: m0.y - (y0 + h / 2) } : { x: 0, y: 0 };
  const go = ev => { const m = toMm(ev); d.panX = VW / 2 - (m.x - off.x) * d.zoom; d.panY = VH / 2 - (m.y - off.y) * d.zoom; redraw(); };
  go(e); navCv.onpointermove = go; navCv.onpointerup = () => { navCv.onpointermove = null; };
});
navCv.addEventListener('wheel', e => { e.preventDefault(); zoomAt(Math.exp(-e.deltaY * 0.01), VW / 2, VH / 2); }, { passive: false });
new ResizeObserver(() => { navKey = ''; redraw(); }).observe(navCv);

$('#lyPlus').onclick = () => newEmptyLayer();

// ---------- Neue Version erkennen ----------
// GitHub Pages hält Dateien bis zu 10 Minuten im Browser-Cache. Bildwerk fragt die aktuelle Fassung ohne Cache ab und lädt bei Bedarf neu.
const BW_VERSION = (document.querySelector('meta[name=bw-version]') || {}).content || '';
async function checkUpdate(atStart) {
  if (!BW_VERSION || location.protocol === 'file:') return;
  let txt; try { txt = await (await fetch(location.pathname, { cache: 'reload' })).text(); } catch (e) { return; }
  const m = txt.match(/name="bw-version" content="([^"]+)"/); if (!m || m[1] === BW_VERSION) return;
  const once = 'bw-reload-' + m[1];
  if (atStart && !state.docs.some(d => !d.demo || d.dirty)) { if (sessionStorage.getItem(once)) return; sessionStorage.setItem(once, '1'); location.reload(); return; }
  askConfirm('Eine neue Version von Bildwerk ist da. Jetzt laden? Dein Arbeitsstand wird vorher gesichert.', 'Neu laden', async () => { await autosave(); location.reload(); }, 'Später', () => {});
}
setTimeout(() => checkUpdate(true), 300);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdate(false); });

// ---------- Lupe an der Pipette: zeigt die Pixel rund um die Spitze, der Messpixel ist markiert ----------
const LOUPE_N = 13, LOUPE_Z = 12;
function samplePixels(p, m) {
  const res = pageRes(p), cx = Math.floor(m.x * res), cy = Math.floor(m.y * res), h = (LOUPE_N - 1) / 2;
  const c = renderRegion(p, { x: (cx - h) / res, y: (cy - h) / res, w: LOUPE_N / res, h: LOUPE_N / res }, res);
  const g = c.getContext('2d', { willReadFrequently: true }), d = g.getImageData(0, 0, LOUPE_N, LOUPE_N).data;
  // weiß unter transparente Stellen legen (wie auf der Seite)
  for (let i = 0; i < d.length; i += 4) { const a = d[i + 3] / 255; for (let k = 0; k < 3; k++) d[i + k] = Math.round(d[i + k] * a + 255 * (1 - a)); d[i + 3] = 255; }
  return d;
}
const toHex = (r, g, b) => '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
{ const orig = renderStage; renderStage = function () { orig(); drawLoupe(); }; }
function drawLoupe() {
  const p = page(), d = doc(); if (!p || state.tool !== 'pick' || !hover || hover.x < 0 || hover.y < 0 || hover.x > p.w || hover.y > p.h) return;
  const px = samplePixels(p, hover), S = LOUPE_N * LOUPE_Z, sx = d.panX + hover.x * d.zoom, sy = d.panY + hover.y * d.zoom;
  let x = sx + 22, y = sy - S - 46; if (x + S + 4 > VW) x = sx - S - 22; if (y < 4) y = sy + 22;
  const g = sctx; g.save(); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.shadowColor = 'rgba(0,0,0,.5)'; g.shadowBlur = 12; g.fillStyle = '#2a2d33'; g.beginPath(); g.roundRect(x - 4, y - 4, S + 8, S + 34, 8); g.fill(); g.shadowBlur = 0;
  for (let j = 0; j < LOUPE_N; j++) for (let i = 0; i < LOUPE_N; i++) { const o = (j * LOUPE_N + i) * 4; g.fillStyle = `rgb(${px[o]},${px[o + 1]},${px[o + 2]})`; g.fillRect(x + i * LOUPE_Z, y + j * LOUPE_Z, LOUPE_Z, LOUPE_Z); }
  g.strokeStyle = 'rgba(128,128,128,.25)'; g.lineWidth = 1; g.beginPath();
  for (let i = 1; i < LOUPE_N; i++) { g.moveTo(x + i * LOUPE_Z + .5, y); g.lineTo(x + i * LOUPE_Z + .5, y + S); g.moveTo(x, y + i * LOUPE_Z + .5); g.lineTo(x + S, y + i * LOUPE_Z + .5); }
  g.stroke();
  const c0 = (LOUPE_N - 1) / 2, o = (c0 * LOUPE_N + c0) * 4, hex = toHex(px[o], px[o + 1], px[o + 2]);
  g.lineWidth = 2; g.strokeStyle = '#000'; g.strokeRect(x + c0 * LOUPE_Z - 1, y + c0 * LOUPE_Z - 1, LOUPE_Z + 2, LOUPE_Z + 2);
  g.strokeStyle = '#fff'; g.lineWidth = 1; g.strokeRect(x + c0 * LOUPE_Z + .5, y + c0 * LOUPE_Z + .5, LOUPE_Z - 1, LOUPE_Z - 1);
  g.fillStyle = hex; g.fillRect(x, y + S + 6, 20, 20); g.strokeStyle = '#777'; g.strokeRect(x + .5, y + S + 6.5, 19, 19);
  g.fillStyle = '#e6e8eb'; g.font = '11px ui-monospace,Menlo,monospace'; g.textBaseline = 'middle';
  g.fillText(`${hex.toUpperCase()}  ${px[o]},${px[o + 1]},${px[o + 2]}`, x + 26, y + S + 16);
  g.restore();
}
stage.addEventListener('pointermove', () => { if (state.tool === 'pick') redraw(); });
// Pipette nimmt genau den markierten Pixel
pickColor = function (m, toBg) {
  const p = page(); if (!p || m.x < 0 || m.y < 0 || m.x > p.w || m.y > p.h) return;
  const px = samplePixels(p, m), c0 = (LOUPE_N - 1) / 2, o = (c0 * LOUPE_N + c0) * 4, hex = toHex(px[o], px[o + 1], px[o + 2]);
  if (toBg) { setBgColor(hex); toast(`Hintergrundfarbe ${hex} aufgenommen`); return; }
  setFg(hex); const L = activeLayer();
  if (L && L.type === 'text') { commit(); L.color = hex; renderProps(true); redraw(); toast(`Farbe ${hex} – auf Text übertragen`); }
  else toast(`Farbe ${hex} aufgenommen`);
};

// ---------- Text direkt auf der Seite bearbeiten ----------
// Ein Eingabefeld liegt genau über der Textebene (gleiche Schrift, Größe, Farbe, Drehung). Enter oder Klick daneben übernimmt, Esc bricht ab.
function setLayerText(L, text) {
  const cx = L.x; L.text = text;
  if (L.origFont && L.font === L.origFont && !covers(L.origFamily, L.text, L)) {
    L.font = L.subFont; L.fontLabel = L.subLabel; L.bold = L.subBold; L.italic = L.subItalic;
    toast(`Zeichen fehlt in der Originalschrift – ${L.subLabel} übernimmt`); const fs = $('#pFont'); if (fs) fs.value = L.font;
  }
  const k = L.w / (L.tw || L.w); measureText(L); L.tw = L.w; L.w *= k; L.x = cx; L.name = L.text.slice(0, 24) || 'Text';
}
const inEl = document.createElement('input'); inEl.className = 'inlineEdit'; inEl.spellcheck = false; inEl.autocomplete = 'off'; $('#stageWrap').appendChild(inEl);
let inl = null;
function startInlineEdit(L, o = {}) {
  finishInline(true); const d = doc(); if (!d || !L) return;
  if (!o.noCommit) commit();
  inl = { L, d, p: page(), orig: L.text, committed: !o.noCommit };
  L.editing = true; inEl.value = L.text; inEl.style.display = 'block'; positionInline();
  redraw();
  // erst nach dem Mausklick fokussieren, sonst nimmt der Browser den Fokus gleich wieder weg
  const f = () => { if (inl && inl.L === L && document.activeElement !== inEl) { inEl.focus(); inEl.select(); } };
  setTimeout(f, 0); setTimeout(f, 60); window.addEventListener('pointerup', () => setTimeout(f, 0), { once: true });
}
function positionInline() {
  if (!inl) return; const { L, d } = inl; if (doc() !== d || page() !== inl.p) return finishInline(true);
  const z = d.zoom, sx = L.w / Math.max(0.01, L.tw || L.w), W0 = (L.tw || L.w) * z, H = L.h * z;
  const cx = d.panX + (L.x + L.w / 2) * z, cy = d.panY + (L.y + L.h / 2) * z;
  Object.assign(inEl.style, { left: (cx - W0 / 2 - 2) + 'px', top: (cy - H / 2) + 'px', width: (W0 + 4 + L.size * z * 0.6) + 'px', height: H + 'px', lineHeight: H + 'px',
    font: `${L.italic ? 'italic ' : ''}${L.bold ? '700 ' : ''}${L.size * z}px ${L.font || 'Helvetica, Arial, sans-serif'}`, color: L.color,
    transform: `rotate(${L.rot}deg) scaleX(${sx})`, transformOrigin: `${W0 / 2 + 2}px 50%`, opacity: L.opacity });
}
function finishInline(ok) {
  if (!inl) return; const { L, d, orig, committed } = inl; inl = null; L.editing = false; inEl.style.display = 'none';
  if (!ok) setLayerText(L, orig);
  if (committed && L.text === orig && d.hist.length) d.hist.pop();
  if (document.activeElement === inEl) inEl.blur();
  renderAll();
}
inEl.addEventListener('input', () => { if (!inl) return; setLayerText(inl.L, inEl.value); positionInline(); renderPanelLight(); const pt = $('#pText'); if (pt) pt.value = inEl.value; redraw(); });
inEl.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); finishInline(true); } else if (e.key === 'Escape') { e.preventDefault(); finishInline(false); } });
inEl.addEventListener('blur', () => setTimeout(() => { if (inl && document.activeElement !== inEl) finishInline(true); }, 0));
inEl.addEventListener('pointerdown', e => e.stopPropagation());
{ const orig = renderStage; renderStage = function () { orig(); positionInline(); }; }

window.__bw2 = { serializeProject, loadProject, applyCrop, openAdjust, closeAdjust, encodeJpeg, targetSpace, get cropRect() { return cropRect; }, set cropRect(v) { cropRect = v; } };
