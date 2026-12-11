// Lokale KI-Benennung (Test): ein kleines Sprachmodell läuft per WebGPU direkt im Browser
// und liest aus dem OCR-Text Datum, Aussteller, Inhalt, Sitz und Bruttobetrag –
// nach den Regeln des Skills „rechnungen-umbenennen“. Nichts verlässt das Gerät
// (außer dem einmaligen Modell-Download und ggf. einem EZB-Wechselkurs bei Fremdwährung).
import { findDates, amountsIn, camel, learnedFor } from './ocr.js';

export const MODELS = {
  klein: { name: 'Klein (ca. 0,3 GB, schnell)', id: 'Qwen2.5-0.5B-Instruct' },
  standard: { name: 'Standard (ca. 0,9 GB)', id: 'Qwen2.5-1.5B-Instruct' },
  gross: { name: 'Groß (ca. 1,7 GB, nur Pro-iPhones)', id: 'Qwen2.5-3B-Instruct' },
};

let f16 = null;
export async function aiSupport() {
  if (globalThis.__aiMock) return { ok: true };
  if (!('gpu' in navigator)) return { ok: false, reason: 'Dieser Browser kann kein WebGPU (auf dem iPhone ab iOS 26).' };
  try {
    const ad = await navigator.gpu.requestAdapter();
    if (!ad) return { ok: false, reason: 'Keine Grafikeinheit für WebGPU verfügbar.' };
    f16 = ad.features.has('shader-f16');
    return { ok: true };
  } catch (e) { return { ok: false, reason: 'WebGPU-Fehler: ' + e.message }; }
}
export async function modelId(size) {
  if (f16 == null) await aiSupport();
  return `${(MODELS[size] || MODELS.standard).id}-${f16 === false ? 'q4f32_1' : 'q4f16_1'}-MLC`;
}

// ---------- Worker ----------
let worker = null, seq = 0;
const pending = new Map();
function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./ai-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    const p = pending.get(data.id); if (!p) return;
    if ('progress' in data) { p.onProgress && p.onProgress(data.progress, data.text); return; }
    pending.delete(data.id);
    data.ok ? p.resolve(data) : p.reject(new Error(data.error));
  };
  worker.onerror = e => { // z. B. Speicher voll: Worker neu starten lassen
    for (const p of pending.values()) p.reject(new Error(e.message || 'KI-Thread abgestürzt'));
    pending.clear(); worker = null; loadedId = '';
  };
  return worker;
}
function call(msg, onProgress) {
  const w = getWorker(); const id = ++seq;
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject, onProgress }); w.postMessage({ ...msg, id }); });
}

let loadedId = '', loading = null;
export async function loadModel(size, onProgress) {
  if (globalThis.__aiMock) { onProgress && onProgress(1, 'Test'); return; }
  const id = await modelId(size);
  if (loadedId === id) return;
  if (loading && loading.id === id) return loading.p;
  const p = call({ type: 'load', model: id }, onProgress).then(() => { loadedId = id; loading = null; }, e => { loading = null; throw e; });
  loading = { id, p };
  return p;
}
export const isLoaded = async size => !!globalThis.__aiMock || loadedId === await modelId(size);
export async function isCached(size) {
  if (globalThis.__aiMock) return true;
  try { return (await call({ type: 'cached', model: await modelId(size) })).value; } catch { return false; }
}
export async function deleteModels() {
  const ids = [];
  for (const m of Object.values(MODELS)) ids.push(`${m.id}-q4f16_1-MLC`, `${m.id}-q4f32_1-MLC`);
  await call({ type: 'delete', models: ids });
  loadedId = '';
}

// ---------- Anfrage ----------
const SCHEMA = {
  type: 'object',
  properties: {
    datum: { type: 'string' },
    aussteller: { type: 'string' },
    inhalt: { type: 'string' },
    sitz_stadt: { type: 'string' },
    betrag: { type: 'string' },
    waehrung: { type: 'string' },
  },
  required: ['datum', 'aussteller', 'inhalt', 'sitz_stadt', 'betrag', 'waehrung'],
};

const SYSTEM = `Du liest den per Texterkennung erfassten Text einer Rechnung, eines Kassenbons oder Belegs (kann Lesefehler enthalten) und gibst nur JSON zurück.
Felder:
- datum: Rechnungs- bzw. Kaufdatum als TT.MM.JJJJ. Nicht Liefer-, Fälligkeits-, Leistungs- oder Druckdatum. Beim Kassenbon das Kaufdatum.
- aussteller: kurzer Name des Händlers bzw. Rechnungsstellers (wer die Rechnung stellt, nicht der Kunde), ohne Rechtsform wie GmbH, AG, KG, & Co. Beispiele: "Bauhaus", "Telekom", "Adobe", "Rewe".
- inhalt: 1 bis 2 Wörter, worum es geht, z. B. "Anschluss Set", "Mobilfunk", "Creative Cloud", "Bewirtung", "Lebensmittel", "Strom". Ist nichts Spezifisches erkennbar, die Dokumentart, z. B. "Rechnung". Nicht den Aussteller wiederholen.
- sitz_stadt: Stadt des Firmensitzes des Ausstellers laut Briefkopf, Fußzeile oder Handelsregister. Nicht die Adresse des Kunden oder die Lieferadresse. Leer, wenn unklar.
- betrag: Bruttobetrag bzw. Gesamtbetrag inkl. MwSt, den der Kunde zahlt, im Format 1234,56. Nie Netto, MwSt, Zwischensumme, Gegeben oder Rückgeld. Bei Kassenbons meist "Summe", "Gesamt", "BRUTTO" oder der Kartenbetrag.
- waehrung: ISO-Code wie EUR, USD, CHF, GBP. Steht neben einer Fremdwährung auch ein umgerechneter Euro-Betrag auf dem Beleg, nimm diesen Euro-Betrag und EUR.`;

function prepText(ocrPages) {
  const pages = ocrPages.filter(p => p && p.text);
  let txt = (pages[0] ? pages[0].text : '').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
  if (txt.length > 2800) txt = txt.slice(0, 2000) + '\n…\n' + txt.slice(-800);
  if (pages.length > 1) { // von weiteren Seiten nur Zeilen mit Beträgen/Summen
    const more = pages.slice(1).flatMap(p => p.lines.map(l => l.text)).filter(t => /summe|gesamt|betrag|brutto|total|€|eur/i.test(t)).slice(-12);
    if (more.length) txt += '\n[weitere Seiten]\n' + more.join('\n');
  }
  return txt;
}

export function buildRequest(ocrPages) {
  const text = prepText(ocrPages);
  const all = ocrPages.map(p => p.text).join('\n');
  const dates = [...new Set(findDates(all).map(d => d.iso.split('-').reverse().join('.')))].slice(0, 8);
  const amounts = [...new Set(amountsIn(all))].sort((a, b) => b - a).slice(0, 10).map(v => v.toFixed(2).replace('.', ','));
  const user = `Text des Belegs:\n"""\n${text}\n"""\nIm Text gefundene Daten: ${dates.join(', ') || '–'}\nIm Text gefundene Beträge: ${amounts.join(', ') || '–'}\nGib das JSON zurück.`;
  return {
    messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }],
    temperature: 0, max_tokens: 160,
    response_format: { type: 'json_object', schema: JSON.stringify(SCHEMA) },
  };
}

async function chat(req, timeoutMs) {
  if (globalThis.__aiMock) return globalThis.__aiMock(req);
  let t;
  const timeout = new Promise((_, rej) => { t = setTimeout(() => { call({ type: 'stop' }).catch(() => {}); rej(new Error('KI hat zu lange gebraucht')); }, timeoutMs); });
  try { return (await Promise.race([call({ type: 'chat', req }), timeout])).content; } finally { clearTimeout(t); }
}

// ---------- Ergebnis prüfen und mit der Regel-Erkennung zusammenführen ----------
const LEGAL = /\b(gmbh|ag|kg|ohg|ug|se|gbr|mbh|e\.?\s?v\.?|e\.?\s?k\.?|ltd|inc|kgaa|co|haftungsbeschr(ä|ae)nkt)\b\.?|&|\+/gi;
const FLUFF = /\b(in|f(ü|ue)r)\s+[A-ZÄÖÜ][\wäöüß-]*|\b(deutschland|germany|europe|emea|international|holding|vertriebs?|handels|pbc|llc|limited|s\.?a\.?|b\.?v\.?|sarl|s\.?r\.?l\.?|plc|corp(oration)?)\b\.?/gi;
function cleanCompany(s) {
  const w = (s || '').replace(/\(.*?\)/g, ' ').replace(LEGAL, ' ').replace(FLUFF, ' ').replace(/[,.]/g, ' ').replace(/\s+/g, ' ').trim().split(' ');
  return w.slice(0, 3).join(' ');
}

function parseDate(s) {
  const m = (s || '').match(/(\d{1,2})\s?[.\/-]\s?(\d{1,2})\s?[.\/-]\s?(\d{2,4})/) || null;
  if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const n = (s || '').match(/(\d{4})-(\d{2})-(\d{2})/);
  return n ? n[0] : '';
}
export function parseAmount(s) {
  let t = String(s || '').replace(/[^\d.,-]/g, '');
  if (!t) return null;
  if (/,\d{1,2}$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');
  else if (/\.\d{1,2}$/.test(t)) t = t.replace(/,/g, '');
  else t = t.replace(/[.,]/g, '');
  const v = parseFloat(t);
  return isFinite(v) && v > 0 ? v : null;
}
const fmt = v => v.toFixed(2).replace('.', ',');

// ai: Rohantwort (Objekt), heur: { date, title, amount, meta } aus der Regel-Erkennung
export function merge(ai, heur, ocrPages) {
  const text = ocrPages.map(p => p.text).join('\n');
  const out = { date: heur.date, title: heur.title, amount: heur.amount, used: [], fx: null };
  // Datum: nur übernehmen, wenn es wirklich im Text vorkommt
  const d = parseDate(ai.datum);
  if (d && findDates(text).some(x => x.iso === d)) { if (d !== heur.date) out.used.push('Datum'); out.date = d; }
  // Betrag
  const cur = (ai.waehrung || 'EUR').toUpperCase().replace(/[^A-Z]/g, '') || 'EUR';
  const v = parseAmount(ai.betrag);
  if (v != null && amountsIn(text).some(x => Math.abs(x - v) < 0.005)) {
    if (cur === 'EUR' || cur === 'EURO') { if (fmt(v) !== heur.amount) out.used.push('Betrag'); out.amount = fmt(v); }
    else out.fx = { value: v, cur, date: out.date };
  }
  // Titel: Aussteller + Inhalt (+ MUC/LPZ). Hat Sebastian für diesen Absender schon einen Titel korrigiert, gilt der.
  const learned = learnedFor(heur.meta);
  const sitz = ai.sitz_stadt || '';
  const suffix = /m(ü|ue|u)nchen|munich/i.test(sitz) && /m(ü|ue|u)nchen|munich/i.test(text) ? 'MUC'
    : /leipzig/i.test(sitz) && /leipzig/i.test(text) ? 'LPZ' : '';
  let title;
  if (learned) title = '';
  else {
    const who = camel(cleanCompany(ai.aussteller)).replace(/(Muenchen|Leipzig)$/, '').slice(0, 30);
    let what = camel((ai.inhalt || '').split(/\s+/).slice(0, 3).join(' ')).slice(0, 24);
    if (who && what && who.toLowerCase().includes(what.toLowerCase())) what = '';
    if (who && what && what.toLowerCase().includes(who.toLowerCase())) what = what.replace(new RegExp(who, 'i'), '');
    title = who ? who + what : '';
  }
  if (title) {
    const t = title + suffix;
    if (t !== camel(heur.title || '')) out.used.push('Titel');
    out.title = t;
  }
  return out;
}

// EZB-Referenzkurs zum Belegdatum (frankfurter.app, kostenlos, ohne Schlüssel)
export async function toEuro({ value, cur, date }) {
  const day = date || 'latest';
  const r = await fetch(`https://api.frankfurter.app/${day}?from=${encodeURIComponent(cur)}&to=EUR`);
  if (!r.ok) throw new Error('Kurs nicht verfügbar');
  const j = await r.json();
  const rate = j.rates && j.rates.EUR;
  if (!rate) throw new Error('Kurs nicht verfügbar');
  return { amount: fmt(Math.round(value * rate * 100) / 100), rate, rateDate: j.date };
}

export function niceError(e) {
  const m = String((e && e.message) || e);
  if (/failed to fetch|network|load failed/i.test(m)) return new Error('Modell-Download nicht möglich, Internetverbindung prüfen');
  if (/out of memory|device lost|allocation|quota/i.test(m)) return new Error('zu wenig Speicher auf dem Gerät, kleineres Modell wählen');
  if (/shader-f16/i.test(m)) return new Error('Grafikeinheit unterstützt das Modell nicht');
  return e instanceof Error ? e : new Error(m);
}

// Hauptfunktion: liefert verbesserte Felder oder wirft einen Fehler (dann bleibt die Regel-Erkennung)
export async function aiFields(ocrPages, heur, size, onProgress, onReading) {
  const sup = await aiSupport();
  if (!sup.ok) throw new Error(sup.reason);
  try { await loadModel(size, onProgress); } catch (e) { throw niceError(e); }
  onReading && onReading();
  const raw = await chat(buildRequest(ocrPages), 120000);
  let ai;
  try { ai = JSON.parse(raw); } catch { const m = raw.match(/\{[\s\S]*\}/); ai = m ? JSON.parse(m[0]) : null; }
  if (!ai) throw new Error('KI-Antwort unlesbar');
  const out = merge(ai, heur, ocrPages);
  if (out.fx) {
    try {
      const e = await toEuro(out.fx);
      out.amount = e.amount; out.used.push('Betrag');
      out.fxNote = `${fmt(out.fx.value)} ${out.fx.cur} zum EZB-Kurs vom ${e.rateDate.split('-').reverse().join('.')} (${e.rate}) umgerechnet`;
    } catch { out.fxNote = `Betrag in ${out.fx.cur} – Kurs gerade nicht abrufbar, bitte selbst umrechnen`; }
  }
  out.raw = ai;
  return out;
}
