// Kategorien: Stichwörter + gelernte Zuordnung je Absender/Titel.
const DEFAULT = [
  { name: 'GmbH', kw: 'leibold immobilien' },
  { name: 'Bewirtungsbelege', kw: 'restaurant, gaststätte, gasthaus, wirtshaus, brauhaus, trattoria, ristorante, pizzeria, osteria, bewirtung, trinkgeld' },
  { name: 'Wohnungen', kw: 'miete, mietvertrag, nebenkosten, betriebskosten, hausverwaltung, vermieter, mieter, wohnungsgeber, hausgeld, übergabeprotokoll, eigentümer, eigentumswohnung, wohnungseigentümergemeinschaft, weg-verwaltung, sondereigentum, eigentümerversammlung, wirtschaftsplan' },
  { name: 'Versicherung', kw: 'versicherung, police, versicherungsschein, versicherungsnummer, schadenmeldung' },
  { name: 'Steuer', kw: 'finanzamt, steuerbescheid, einkommensteuer, lohnsteuer, steuer-id, steuernummer, elster' },
  { name: 'Bank & Finanzen', kw: 'kontoauszug, depot, darlehen, kredit, sparkasse, volksbank, iban' },
  { name: 'Telefon & Internet', kw: 'telekom, vodafone, o2, telefónica, 1&1, mobilfunk, dsl, glasfaser, rundfunkbeitrag' },
  { name: 'Gesundheit', kw: 'arzt, praxis, apotheke, krankenkasse, rezept, zahnarzt, klinik, aok, tk ' },
  { name: 'Auto', kw: 'kfz, werkstatt, tüv, dekra, zulassung, autohaus, kennzeichen, tankstelle' },
  { name: 'Rechnungen', kw: 'rechnung, quittung, kassenbon, beleg, gesamtbetrag, summe, bestellung' },
  { name: 'Verträge', kw: 'vertrag, vereinbarung, kündigung, unterschrift' },
  { name: 'Sonstiges', kw: '' },
];
const get = (k, d) => { try { const v = localStorage.getItem('sc_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const set = (k, v) => { try { localStorage.setItem('sc_' + k, JSON.stringify(v)); } catch {} };

// Einmalige Umstellung gespeicherter Kategorien: Wohnung -> Wohnungen, neue Pflicht-Kategorien GmbH und Bewirtungsbelege
function migrate() {
  if (get('catsv', 1) >= 2) return;
  const cs = get('cats', null);
  if (cs) {
    for (const c of cs) if (c.name === 'Wohnung') c.name = 'Wohnungen';
    for (const d of DEFAULT.slice(0, 3).reverse()) {
      const c = cs.find(c => c.name === d.name);
      if (!c) cs.unshift({ ...d }); else if (d.name === 'Wohnungen') c.kw = d.kw;
    }
    set('cats', cs);
  }
  const l = get('learned', {});
  for (const k in l) if (l[k] === 'Wohnung') l[k] = 'Wohnungen';
  set('learned', l);
  set('catsv', 2);
}

export const getCats = () => { migrate(); return get('cats', DEFAULT); };

// Feste Regeln von Sebastian, sie gehen allem anderen vor
const GMBH_RE = /leibold\s*immobilien|immobilien\s*gmbh[^\n]{0,40}leibold/i;
const FOOD_STRONG = /\b(restaurant|gastst(ä|ae|a)tte|gasthaus|gasthof|wirtshaus|brauhaus|trattoria|ristorante|pizzeria|osteria|bistro|biergarten|steakhouse|sushi|bewirtung)\b/i;
const FOOD_ITEMS = /\b(speisen|getr(ä|ae)nke|pizza|pasta|schnitzel|bier|wein|espresso|cappuccino|dessert|hauptgang|vorspeise)\b/i;
const SERVICE = /\b(trinkgeld|tisch|bedienung|kellner|bedient|gedeck|tip)\b/gi;
export function ruleCategory(text) {
  const t = text || '';
  if (GMBH_RE.test(t)) return 'GmbH';
  const service = new Set((t.match(SERVICE) || []).map(w => w.toLowerCase())).size;
  if (/bewirtung/i.test(t) || (FOOD_STRONG.test(t) && (FOOD_ITEMS.test(t) || service)) || service >= 2) return 'Bewirtungsbelege';
  return '';
}
export const setCats = c => set('cats', c);
export const resetCats = () => set('cats', DEFAULT);

export function suggestCategory(text, title) {
  const cats = getCats();
  const learned = get('learned', {});
  const rule = ruleCategory(text);
  if (rule && cats.some(c => c.name === rule)) return rule;
  if (title && learned[title] && cats.some(c => c.name === learned[title])) return learned[title];
  const t = ' ' + (text || '').toLowerCase().replace(/\s+/g, ' ') + ' ';
  let best = null, bs = 0;
  for (const c of cats) {
    const kws = c.kw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    let s = 0;
    for (const k of kws) { let i = t.indexOf(k); while (i >= 0) { s++; i = t.indexOf(k, i + 1); } }
    if (s > bs) { bs = s; best = c.name; }
  }
  // ohne Treffer: „Sonstiges“, falls es den Ordner gibt, sonst direkt in Scanner/
  return best || (cats.find(c => c.name === 'Sonstiges') || { name: '' }).name;
}

export function learn(title, cat) {
  if (!title || !cat) return;
  const l = get('learned', {}); l[title] = cat; set('learned', l);
}
