// Texterkennung (Tesseract, läuft lokal) und Auswertung: Datum, Titel, Betrag, Unterschriftsfelder.

const VENDOR = new URL('./vendor/', import.meta.url).href;
let workerPromise = null;
let progressCb = null;

export function loadScript(src) {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`)) return res();
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('Konnte ' + src + ' nicht laden'));
    document.head.appendChild(s);
  });
}

async function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      await loadScript(VENDOR + 'tesseract.min.js');
      return window.Tesseract.createWorker('deu', 1, {
        workerPath: VENDOR + 'worker.min.js',
        corePath: VENDOR + 'tesseract-core',
        langPath: VENDOR + 'lang',
        logger: m => progressCb && progressCb(m),
      });
    })();
    workerPromise.catch(() => { workerPromise = null; });
  }
  return workerPromise;
}

// Ergebnis: { text, lines: [{ text, bbox, words: [{ text, bbox }] }] } mit Pixelkoordinaten des Bildes
// maxSide: Bild für die Erkennung verkleinern (deutlich schneller), Koordinaten werden zurückgerechnet
export async function recognize(blob, onProgress, maxSide = 2000) {
  const worker = await getWorker();
  let input = blob, k = 1;
  if (maxSide) {
    const bmp = await createImageBitmap(blob);
    const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    if (s < 1) {
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      input = c; k = bmp.width / c.width;
    }
    bmp.close && bmp.close();
  }
  const sb = b => (k === 1 || !b ? b : { x0: b.x0 * k, y0: b.y0 * k, x1: b.x1 * k, y1: b.y1 * k });
  progressCb = onProgress;
  try {
    const { data } = await worker.recognize(input, {}, { text: true, blocks: true });
    const lines = [];
    for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
      const words = (l.words || []).filter(w => w.text.trim()).map(w => ({ text: w.text, bbox: sb(w.bbox), conf: w.confidence }));
      if (words.length) lines.push({ text: words.map(w => w.text).join(' '), bbox: sb(l.bbox), words });
    }
    return { text: data.text || '', lines };
  } finally {
    progressCb = null;
  }
}

// ---------- Auswertung für den Dateinamen ----------

const MONTHS = { jan: 1, januar: 1, feb: 2, februar: 2, 'mär': 3, mar: 3, mrz: 3, 'märz': 3, maerz: 3, apr: 4, april: 4, mai: 5, jun: 6, juni: 6, jul: 7, juli: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, okt: 10, oktober: 10, nov: 11, november: 11, dez: 12, dezember: 12 };

function validDate(y, m, d) {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990) return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getMonth() !== m - 1) return null;
  if (dt.getTime() > Date.now() + 400 * 864e5) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function findDates(text) {
  const out = [];
  const add = (iso, idx) => iso && out.push({ iso, idx });
  let m;
  const r1 = /(^|\D)(\d{1,2})\s?[.\/-]\s?(\d{1,2})\s?[.\/-]\s?(\d{4}|\d{2})(?!\d)/g;
  while ((m = r1.exec(text))) add(validDate(+m[4], +m[3], +m[2]), m.index + m[1].length);
  const r2 = /(^|\D)(\d{4})-(\d{2})-(\d{2})(?!\d)/g;
  while ((m = r2.exec(text))) add(validDate(+m[2], +m[3], +m[4]), m.index + m[1].length);
  const r3 = /(^|\D)(\d{1,2})\.?\s*(januar|februar|märz|maerz|april|mai|juni|juli|august|september|oktober|november|dezember|jan|feb|mär|mrz|apr|jun|jul|aug|sept|sep|okt|nov|dez)\.?\s*(\d{4})/gi;
  while ((m = r3.exec(text))) add(validDate(+m[4], MONTHS[m[3].toLowerCase()], +m[2]), m.index + m[1].length);
  return out;
}

export function guessDate(text) {
  const dates = findDates(text);
  if (!dates.length) return '';
  const lower = text.toLowerCase();
  // Datum direkt hinter einem passenden Stichwort bevorzugen
  const keys = ['rechnungsdatum', 'belegdatum', 'kaufdatum', 'datum', 'date', 'vom'];
  for (const k of keys) {
    let i = lower.indexOf(k);
    while (i >= 0) {
      const d = dates.find(d => d.idx >= i && d.idx - i < k.length + 25);
      if (d && !/liefer|fällig|faellig|leistungs|geburt/.test(lower.slice(Math.max(0, i - 12), i))) return d.iso;
      i = lower.indexOf(k, i + 1);
    }
  }
  return dates[0].iso;
}

const AMOUNT_RE = /(^|[^\d,.])(\d{1,3}(?:[.\s']\d{3})+|\d+)\s?[,.]\s?(\d{2})(?!\d|\.\d)/g;

export function amountsIn(s) {
  const out = [];
  let m;
  AMOUNT_RE.lastIndex = 0;
  while ((m = AMOUNT_RE.exec(s))) out.push(parseFloat(m[2].replace(/[.\s']/g, '') + '.' + m[3]));
  return out;
}

export function guessAmount(lines) {
  const strong = /(gesamtbetrag|gesamtsumme|rechnungsbetrag|endbetrag|zahlbetrag|zu zahlen|summe|gesamt|total|brutto|betrag)/i;
  const weak = /(netto|mwst|ust|steuer|rabatt|zwischensumme|gegeben|rückgeld|rueckgeld)/i;
  let best = null;
  lines.forEach((l, i) => {
    const t = l.text;
    if (!strong.test(t) || (weak.test(t) && !/brutto|gesamt/i.test(t))) return;
    let vals = amountsIn(t);
    if (!vals.length && lines[i + 1]) vals = amountsIn(lines[i + 1].text);
    for (const v of vals) if (!best || v > best) best = v;
  });
  if (best == null) {
    // sonst: größter Betrag mit Euro-Zeichen
    for (const l of lines) if (/€|eur/i.test(l.text)) for (const v of amountsIn(l.text)) if (!best || v > best) best = v;
  }
  return best == null ? '' : best.toFixed(2).replace('.', ',');
}

const SKIP_TITLE = /^(rechnung|quittung|kassenbon|beleg|lieferschein|datum|seite|page|tel|telefon|fax|e-?mail|www|http|kunden|nr|steuer|ust|iban|bic|herr|frau|an|von|betreff|kopie|original)\b/i;
const LEGAL = /\b(gmbh|ag|kg|ohg|ug|se|gbr|mbh|eg|e\.\s?v\.?|e\.\s?k\.?|ltd|inc|kgaa)\b\.?/i;
const LEGAL_G = new RegExp(LEGAL.source, 'gi');
const BANKLINE = /(iban|bic|bankverbindung|konto|blz|swift)/i;

// Bekannte Absender: [Name im Dateinamen, Muster]
const KNOWN = [
  ['Telekom', /telekom/i], ['Vodafone', /vodafone/i], ['O2', /\bo2\b|telef[oó]nica/i], ['1und1', /1\s?&\s?1\b|1und1/i], ['Congstar', /congstar/i],
  ['Amazon', /amazon/i], ['Ikea', /\bikea\b/i], ['PayPal', /paypal/i], ['Zalando', /zalando/i], ['MediaMarkt', /media\s?markt/i], ['Apple', /\bapple\b/i],
  ['DeutscheBahn', /deutsche bahn|\bdb fernverkehr|db vertrieb/i], ['Lufthansa', /lufthansa/i], ['ADAC', /\badac\b/i], ['DHL', /\bdhl\b/i],
  ['Allianz', /allianz/i], ['HUK', /huk[\s-]?coburg|\bhuk24\b/i], ['Ergo', /\bergo\b/i], ['AXA', /\baxa\b/i], ['Generali', /generali/i], ['DEVK', /\bdevk\b/i],
  ['RuV', /r\s?\+\s?v\s+(allgemeine|lebens|kranken|versicherung)/i], ['Debeka', /debeka/i], ['SignalIduna', /signal\s?iduna/i], ['Hanse Merkur', /hanse\s?merkur/i],
  ['Barmer', /barmer/i], ['DAK', /\bdak\b/i], ['AOK', /\baok\b/i], ['TK', /techniker krankenkasse/i], ['IKK', /\bikk\b/i],
  ['Rentenversicherung', /deutsche rentenversicherung/i], ['Finanzamt', /finanzamt/i], ['Rundfunkbeitrag', /rundfunkbeitrag|beitragsservice/i],
  ['Arbeitsagentur', /agentur f(ü|ue|u)r arbeit/i], ['Jobcenter', /jobcenter/i], ['Familienkasse', /familienkasse/i], ['Amtsgericht', /amtsgericht/i],
  ['KVR', /kreisverwaltungsreferat/i], ['StadtMuenchen', /landeshauptstadt m(ü|ue|u)nchen/i], ['StadtLeipzig', /\bstadt leipzig\b/i],
  ['SWM', /\bswm\b|stadtwerke m(ü|ue|u)nchen/i], ['StadtwerkeLeipzig', /leipziger stadtwerke|stadtwerke leipzig/i], ['EON', /\be\.?on\b/i], ['Vattenfall', /vattenfall/i], ['EnBW', /\benbw\b/i],
  ['Sparkasse', /sparkasse/i], ['Volksbank', /volksbank|raiffeisenbank/i], ['ING', /\bing[\s-]?diba\b|\bing deutschland\b/i], ['DKB', /\bdkb\b|deutsche kreditbank/i],
  ['Commerzbank', /commerzbank/i], ['Postbank', /postbank/i], ['DeutscheBank', /deutsche bank/i], ['Comdirect', /comdirect/i], ['Consorsbank', /consorsbank/i], ['TradeRepublic', /trade republic/i],
];
const KNOWN_DOMAIN = { telekom: 'Telekom', 'o2online': 'O2', '1und1': '1und1', ing: 'ING', dkb: 'DKB', tk: 'TK', aok: 'AOK', bahn: 'DeutscheBahn', elster: 'Finanzamt', 'huk24': 'HUK', 'huk': 'HUK', swm: 'SWM', paypal: 'PayPal', ikea: 'Ikea', adac: 'ADAC', dak: 'DAK', 'arbeitsagentur': 'Arbeitsagentur', 'deutsche-rentenversicherung': 'Rentenversicherung', 'rundfunkbeitrag': 'Rundfunkbeitrag' };
const MAILHOSTS = /^(gmail|googlemail|gmx|web|t-online|outlook|hotmail|live|icloud|me|yahoo|posteo|mailbox|freenet|aol|arcor|online|email|mail)$/i;

// Dokumentarten: das Wort endet auf einen dieser Stämme (Stromrechnung, Mietvertrag, Steuerbescheid …)
const DOCTYPE = /(rechnung|mahnung|zahlungserinnerung|gutschrift|bescheid|vertrag|k(ü|ue)ndigung|best(ä|ae)tigung|angebot|kostenvoranschlag|lieferschein|kontoauszug|quittung|kassenbon|police|versicherungsschein|bescheinigung|nachweis|befund|arztbrief|rezept|protokoll|antrag|vollmacht|zeugnis|einladung|bestellung|beitragsanpassung|mitteilung|abrechnung|zertifikat|urkunde|ticket|buchung)$/i;
const NOT_TYPE = /^(ihre|ihrer|unsere|diese|eine|einer|der|die|das)$/i;

function letters(s) { return s.replace(/[^A-Za-zÄÖÜäöüß]/g, ''); }
function tidyName(s) {
  s = s.replace(/[|_~*#<>»«"„“©®™]/g, ' ').replace(/\b(dr|med|prof|dipl|ing|dent|vet|rer|nat|univ)\.(\s|$)/gi, ' ').replace(LEGAL_G, ' ').replace(/&|\bund\b|\bco\.?\b/gi, ' ').replace(/\s+/g, ' ').trim();
  const words = s.split(' ').filter(w => /[A-Za-zÄÖÜäöüß]{2,}/.test(w)).slice(0, 3);
  return words.join(' ');
}
function pageH(lines) { return Math.max(1, ...lines.map(l => (l.bbox ? l.bbox.y1 : 0))); }
function lineH(l) { return l.bbox ? l.bbox.y1 - l.bbox.y0 : 0; }
function median(a) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }

function domainSender(text) {
  const re = /(?:www\.|@|https?:\/\/|(?:^|[\s(<:,;]))((?:[a-z0-9-]+\.)*?)([a-z0-9-]{3,})\.(de|com|net|org|eu|info|at|ch|io|shop)\b/gi;
  const count = {}; let m;
  while ((m = re.exec(text))) { const lab = m[2].toLowerCase(); if (MAILHOSTS.test(lab)) continue; count[lab] = (count[lab] || 0) + 1; }
  const best = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
  if (!best) return null;
  const lab = best[0];
  const name = KNOWN_DOMAIN[lab] || (lab.length <= 3 ? lab.toUpperCase() : lab.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join(''));
  return { key: 'd:' + lab, name };
}

// Absender + Dokumentart aus den Zeilen der ersten Seite
export function senderAndType(lines) {
  const H = pageH(lines);
  const top = lines.filter(l => !l.bbox || l.bbox.y0 < H * 0.42);
  const foot = lines.slice(-8);
  const medH = median(lines.map(lineH).filter(Boolean)) || 1;
  const text = lines.map(l => l.text).join('\n');

  // --- Dokumentart: Wort-Kandidaten, bevorzugt Überschriften und weit oben
  let doctype = '', bestScore = -1;
  lines.forEach((l, i) => {
    if (l.bbox && l.bbox.y0 > H * 0.75) return;
    const words = l.text.split(/\s+/);
    for (let j = 0; j < words.length; j++) {
      const w = words[j].replace(/[^A-Za-zÄÖÜäöüß-]/g, '').replace(/^-+|-+$/g, '');
      if (w.length < 5 || w.length > 32 || !DOCTYPE.test(w) || NOT_TYPE.test(w)) continue;
      const rel = lineH(l) / medH;
      let s = (rel > 1.2 ? 3 : 0) + (words.length <= 5 ? 2 : 0) + (j === 0 ? 1 : 0) + (1 - i / Math.max(1, lines.length));
      if (/^betreff/i.test(l.text)) s += 2;
      if (/^(ihre|ihr|unsere|die|der|zur|zum|mit|in|zu|f(ü|u)r)$/i.test(words[j - 1] || '')) s -= 1.5;
      if (s > bestScore) { bestScore = s; doctype = w[0].toUpperCase() + w.slice(1); }
    }
  });
  if (/^zahlungserinnerung$/i.test(doctype)) doctype = 'Mahnung';

  // --- Absender
  let sender = null;
  const topText = top.filter(l => !BANKLINE.test(l.text)).map(l => l.text).join('\n');
  // 1. bekannter Absender im Briefkopf
  let kpos = Infinity;
  for (const [name, re] of KNOWN) { const m = topText.match(re); if (m && m.index < kpos) { kpos = m.index; sender = { key: 'k:' + name, name }; } }
  // 2. Zeile mit Rechtsform (GmbH, AG …) im Briefkopf oder in der Fußzeile
  if (!sender) {
    for (const l of [...top, ...foot]) {
      if (BANKLINE.test(l.text)) continue;
      for (const seg of l.text.split(/\s[·•|–-]\s|[·•|]|,\s/)) {
        if (!LEGAL.test(seg)) continue;
        const pre = seg.slice(0, seg.search(LEGAL));
        const n = tidyName(pre);
        if (letters(n).length >= 3 && !SKIP_TITLE.test(n)) { sender = { key: 'l:' + n.toLowerCase(), name: n }; break; }
      }
      if (sender) break;
    }
  }
  // 3. Webadresse / E-Mail
  const dom = domainSender(text);
  if (!sender && dom) sender = dom;
  // 4. größte Schrift im Briefkopf (meist das Logo)
  if (!sender) {
    const cands = top.filter(l => letters(l.text).length >= 3 && !SKIP_TITLE.test(l.text.trim()) && !/\d{4,}/.test(l.text) && lineH(l) >= medH * 1.3)
      .sort((a, b) => lineH(b) - lineH(a));
    for (const l of cands) {
      const n = tidyName(l.text);
      if (n && !(DOCTYPE.test(letters(n)) && n.split(' ').length === 1)) { sender = { key: 'f:' + n.toLowerCase(), name: n }; break; }
    }
  }
  // 5. alte Regel: erste brauchbare Zeile
  if (!sender) {
    for (const l of lines.slice(0, 8)) {
      const t = l.text.replace(/[|_~*#<>»«"„“]/g, ' ').trim();
      if (letters(t).length < 3 || SKIP_TITLE.test(t)) continue;
      if (/\d{4,}/.test(t) && !/[A-Za-z]{4,}/.test(t)) continue;
      const n = tidyName(t);
      if (n) { sender = { key: '', name: n }; break; }
    }
  }
  // Schlüssel zum Lernen: Webadresse ist am stabilsten
  const key = dom ? dom.key : (sender ? sender.key : '');
  return { sender: sender ? sender.name : '', doctype, key };
}

// ---------- Gelernte Titel je Absender ----------
const LKEY = 'sc_titles';
function getLearned() { try { return JSON.parse(localStorage.getItem(LKEY) || '{}'); } catch { return {}; } }
function setLearned(v) { try { localStorage.setItem(LKEY, JSON.stringify(v)); } catch {} }

export function learnedFor(meta) { return meta && meta.key ? getLearned()[meta.key] : undefined; }

export function composeTitle({ sender, doctype, key }, learned = getLearned()[key]) {
  if (learned && !learned.typed) return learned.name;
  const name = (learned && learned.name) || sender || '';
  if (!doctype) return name;
  if (camel(name).toLowerCase().includes(camel(doctype).toLowerCase())) return name;
  return (name ? name + ' ' : '') + doctype;
}

// Merkt sich, wie Sebastian den Titel für diesen Absender korrigiert hat
export function learnTitle(meta, userTitle) {
  if (!meta || !meta.key || !userTitle) return;
  const strip = t => camel(t || '').replace(/(MUC|LPZ)$/, '');
  const u = strip(userTitle);
  if (!u || u === strip(meta.title)) return;
  const parts = u.match(/[A-Z0-9][a-z0-9]*|[a-z0-9]+/g) || [u];
  const last = parts[parts.length - 1];
  const typed = parts.length > 1 && DOCTYPE.test(last);
  const name = typed ? parts.slice(0, -1).join('') : u;
  if (!name) return;
  const l = getLearned(); l[meta.key] = { name, typed }; setLearned(l);
}

export function camel(s) {
  return s
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/Ä/g, 'Ae').replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue').replace(/ß/g, 'ss')
    .replace(/[^A-Za-z0-9 -]/g, ' ')
    .split(/[\s-]+/).filter(Boolean)
    .map(w => (w.length > 3 && w === w.toUpperCase() ? w[0] + w.slice(1).toLowerCase() : w))
    .map(w => w[0].toUpperCase() + w.slice(1))
    .join('');
}

// Städtekürzel nach Sebastians Schema (Sitz des Ausstellers in München oder Leipzig)
export function citySuffix(lines) {
  // nur Briefkopf (erste Zeilen) und Fußzeile (letzte Zeilen) ansehen
  // Empfängeranschrift (Herrn/Frau … bzw. Leibold und die zwei Zeilen danach) zählt nicht – nur der Sitz des Ausstellers
  const skip = new Set();
  lines.forEach((l, i) => { if (/^(herrn?|frau|familie|firma)\b|leibold/i.test(l.text.trim())) for (let j = i; j <= i + 2; j++) skip.add(j); });
  const pick = (from, to) => lines.slice(from, to).filter((_, k) => !skip.has(from + k));
  const head = pick(0, 6).concat(pick(Math.max(0, lines.length - 5), lines.length)).map(l => l.text).join(' ');
  if (/m[üu]e?nchen/i.test(head)) return 'MUC';
  if (/leipzig/i.test(head)) return 'LPZ';
  return '';
}

export function analyse(ocrPages) {
  const lines = ocrPages.flatMap(p => p.lines);
  const text = ocrPages.map(p => p.text).join('\n');
  const first = ocrPages[0]?.lines || lines;
  const st = senderAndType(first);
  let title = composeTitle(st);
  const suf = citySuffix(first);
  if (title && suf && !camel(title).endsWith(suf)) title = title.replace(/M(ü|ue|u)nchen|Leipzig/gi, '').trim() + ' ' + suf;
  return { date: guessDate(text), title, amount: guessAmount(lines), meta: { ...st, title } };
}

export function buildName({ date, title, amount }) {
  const d = (date || '').replace(/-/g, '') || todayIso().replace(/-/g, '');
  const t = camel(title || '') || 'Scan';
  const a = (amount || '').trim().replace(/[€\s]/g, '');
  let parts = [d, t];
  if (a) {
    const m = a.match(/^(\d+(?:[.']\d{3})*|\d+)(?:[,.](\d{1,2}))?$/);
    if (m) parts.push(m[1].replace(/[.']/g, '') + '_' + (m[2] || '00').padEnd(2, '0'));
  }
  return parts.join('_') + '.pdf';
}

export function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ---------- Unterschriftsfelder finden ----------

const SIG_RE = /^(unterschrift|unterschriften|signature|unterzeichner|unterzeichnet|signatur|zeichnungsberechtigt)/i;
const DATE_RE = /^(datum|date)/i;
const ORT_RE = /^(ort|place)\b/i;

function union(bbs) {
  return { x0: Math.min(...bbs.map(b => b.x0)), y0: Math.min(...bbs.map(b => b.y0)), x1: Math.max(...bbs.map(b => b.x1)), y1: Math.max(...bbs.map(b => b.y1)) };
}

// Liefert Kandidaten { kind: 'sig'|'date', label, bbox } in Bildpixeln
export function findSignatureSpots(ocr) {
  const spots = [];
  for (const line of ocr.lines) {
    const ws = line.words;
    const lh = Math.max(...ws.map(w => w.bbox.y1 - w.bbox.y0));
    // Wörter einer Zeile in Gruppen teilen, wo große Lücken sind (z.B. "Ort, Datum      Unterschrift Mieter")
    const groups = [];
    let cur = [ws[0]];
    for (let i = 1; i < ws.length; i++) {
      if (ws[i].bbox.x0 - ws[i - 1].bbox.x1 > lh * 2.2) { groups.push(cur); cur = []; }
      cur.push(ws[i]);
    }
    groups.push(cur);
    for (const g of groups) {
      const clean = g.map(w => w.text.replace(/[^\wÄÖÜäöüß]/g, ''));
      const label = g.map(w => w.text).join(' ');
      const si = clean.findIndex(t => SIG_RE.test(t));
      if (si >= 0 && g.length <= 7) {
        spots.push({ kind: 'sig', label, bbox: union(g.map(w => w.bbox)), colon: /:\s*$/.test(label) });
      } else if (g.length <= 4 && clean.some(t => DATE_RE.test(t)) && clean.some(t => ORT_RE.test(t))) {
        spots.push({ kind: 'date', label, bbox: union(g.map(w => w.bbox)) });
      }
    }
  }
  return spots;
}

// Wählt das passende Feld (bevorzugtes Stichwort, sonst das letzte auf der Seite) und berechnet die Platzierung.
export function placeSignature(spots, prefer, pageW, pageH, sigAspect) {
  const sigs = spots.filter(s => s.kind === 'sig');
  if (!sigs.length) return null;
  let pick = null;
  if (prefer) pick = sigs.find(s => s.label.toLowerCase().includes(prefer.toLowerCase()));
  if (!pick) pick = sigs[sigs.length - 1];
  return { spot: pick, ...boxFor(pick, pageW, pageH, sigAspect), date: dateFor(spots, pick, pageW, pageH) };
}

export function boxFor(spot, pageW, pageH, sigAspect) {
  const b = spot.bbox, lh = b.y1 - b.y0;
  let h = lh * 3.6, w = h * sigAspect;
  const maxW = Math.max(b.x1 - b.x0, pageW * 0.22) * 1.5;
  if (w > maxW) { w = maxW; h = w / sigAspect; }
  let x, y;
  if (spot.colon) { x = b.x1 + lh; y = b.y1 - h * 0.85; }
  else { x = b.x0; y = b.y0 - lh * 0.55 - h; }
  x = Math.min(Math.max(0, x), pageW - w); y = Math.min(Math.max(0, y), pageH - h);
  return { x: x / pageW, y: y / pageH, w: w / pageW, h: h / pageH };
}

function dateFor(spots, sig, pageW, pageH) {
  const dates = spots.filter(s => s.kind === 'date');
  if (!dates.length) return null;
  const sy = (sig.bbox.y0 + sig.bbox.y1) / 2;
  const sx = sig.bbox.x0;
  dates.sort((a, b) => (Math.abs((a.bbox.y0 + a.bbox.y1) / 2 - sy) * 4 + Math.abs(a.bbox.x0 - sx)) - (Math.abs((b.bbox.y0 + b.bbox.y1) / 2 - sy) * 4 + Math.abs(b.bbox.x0 - sx)));
  const d = dates[0], lh = d.bbox.y1 - d.bbox.y0;
  if (Math.abs((d.bbox.y0 + d.bbox.y1) / 2 - sy) > lh * 6) return null;
  const size = lh * 1.25;
  return { x: d.bbox.x0 / pageW, y: (d.bbox.y0 - lh * 0.95 - size) / pageH, size: size / pageH };
}
