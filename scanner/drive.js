// Google Drive: Anmeldung über Google, Upload je Kategorie und Abgleich mit dem Ordner Scanner/<Kategorie>.
// Schreiben nur in eigene Dateien (drive.file), Lesen aller Dateien (drive.readonly) für den Abgleich.
const GSI = 'https://accounts.google.com/gsi/client';
const SCOPE = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.readonly';
const READ = 'https://www.googleapis.com/auth/drive.readonly';
const LS = k => 'sc_drive_' + k;
const get = (k, d) => { try { const v = localStorage.getItem(LS(k)); return v == null ? d : JSON.parse(v); } catch { return d; } };
const set = (k, v) => { try { localStorage.setItem(LS(k), JSON.stringify(v)); } catch {} };

export const driveCfg = {
  get clientId() { return get('clientId', (window.SCANNER_CONFIG || {}).googleClientId || ''); },
  set clientId(v) { set('clientId', v); },
  get root() { return get('root', 'Scanner'); },
  set root(v) { set('root', v); set('folders', {}); },
  get auto() { return get('auto', true); },
  set auto(v) { set('auto', v); },
};

export const driveConfigured = () => !!driveCfg.clientId;
export const hasToken = () => { const t = get('token', null); return !!(t && t.exp > Date.now() + 60000 && t.sc && t.sc.includes(READ)); };
export const lastSync = () => get('lastSync', 0);
export function signOut() {
  const t = get('token', null);
  set('token', null); set('folders', {});
  if (t && window.google && google.accounts) google.accounts.oauth2.revoke(t.v, () => {});
}

function loadGsi() {
  return new Promise((res, rej) => {
    if (window.google && google.accounts && google.accounts.oauth2) return res();
    const s = document.createElement('script');
    s.src = GSI; s.async = true; s.onload = () => res(); s.onerror = () => rej(new Error('Google-Anmeldung nicht erreichbar'));
    document.head.appendChild(s);
  });
}
// vorab laden, damit der Anmelde-Tipp direkt ein Popup öffnen darf
export function preload() { if (driveConfigured()) loadGsi().catch(() => {}); }

// muss direkt aus einem Tipp heraus aufgerufen werden (Popup)
export function signIn() {
  return new Promise((res, rej) => {
    if (!(window.google && google.accounts && google.accounts.oauth2)) { loadGsi().then(() => rej(new Error('Bitte nochmal tippen'))).catch(rej); return; }
    const c = google.accounts.oauth2.initTokenClient({
      client_id: driveCfg.clientId, scope: SCOPE,
      callback: r => {
        if (r.error) return rej(new Error(r.error_description || r.error));
        set('token', { v: r.access_token, exp: Date.now() + (r.expires_in || 3600) * 1000, sc: r.scope || '' });
        if (!(r.scope || '').includes(READ)) return rej(new Error('Bitte bei Google auch den Lesezugriff erlauben (für den Abgleich).'));
        res();
      },
      error_callback: e => rej(new Error(e && e.type === 'popup_closed' ? 'Anmeldung abgebrochen' : 'Anmeldung fehlgeschlagen')),
    });
    c.requestAccessToken({ prompt: '', include_granted_scopes: true });
  });
}

async function api(url, opts = {}) {
  const t = get('token', null);
  if (!t) throw new Error('Nicht bei Google angemeldet');
  const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + t.v } });
  if (r.status === 401) { set('token', null); throw new Error('Google-Anmeldung abgelaufen'); }
  if (!r.ok) throw new Error('Google Drive: ' + r.status + ' ' + (await r.text()).slice(0, 120));
  return r.json();
}

async function folder(name, parent) {
  const cache = get('folders', {});
  const key = (parent || 'root') + '/' + name;
  if (cache[key]) return cache[key];
  const q = `name='${name.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false and '${parent || 'root'}' in parents`;
  const found = await api('https://www.googleapis.com/drive/v3/files?fields=files(id)&q=' + encodeURIComponent(q));
  let id = found.files && found.files[0] && found.files[0].id;
  if (!id) {
    const made = await api('https://www.googleapis.com/drive/v3/files?fields=id', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parent || 'root'] }),
    });
    id = made.id;
  }
  cache[key] = id; set('folders', cache);
  return id;
}

// lädt hoch bzw. ersetzt eine früher hochgeladene Datei; gibt { id, folder } zurück
export async function upload(pdf, name, category, prev) {
  const root = await folder(driveCfg.root);
  const dir = category ? await folder(category, root) : root;
  const meta = { name, mimeType: 'application/pdf' };
  const body = new FormData();
  let url, method = 'POST';
  if (prev && prev.id) {
    url = `https://www.googleapis.com/upload/drive/v3/files/${prev.id}?uploadType=multipart&fields=id`;
    if (prev.folder && prev.folder !== dir) url += `&addParents=${dir}&removeParents=${prev.folder}`;
    method = 'PATCH';
  } else {
    url = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id';
    meta.parents = [dir];
  }
  body.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
  body.append('file', pdf);
  try {
    const r = await api(url, { method, body });
    return { id: r.id, folder: dir };
  } catch (e) {
    if (prev && prev.id && /404/.test(e.message)) return upload(pdf, name, category, null); // in Drive gelöscht -> neu
    throw e;
  }
}

const FIELDS = 'nextPageToken,files(id,name,mimeType,parents,modifiedTime,size,ownedByMe)';
async function listQ(q) {
  const out = []; let page = '';
  do {
    const r = await api(`https://www.googleapis.com/drive/v3/files?pageSize=1000&fields=${encodeURIComponent(FIELDS)}&q=${encodeURIComponent(q)}${page ? '&pageToken=' + page : ''}`);
    out.push(...(r.files || [])); page = r.nextPageToken || '';
  } while (page);
  return out;
}
// Alle PDFs in Scanner/ und Scanner/<Kategorie>/ (eine Ebene). Ergebnis: { files:[{id,name,folder,category,modified,size}], folders:{name:id} }
export async function listAll() {
  const roots = await listQ(`name='${driveCfg.root.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false and 'root' in parents`);
  if (!roots.length) return { files: [], folders: {} };
  const root = roots[0].id;
  const cache = get('folders', {}); cache['root/' + driveCfg.root] = root;
  const subs = await listQ(`'${root}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  const folders = {}; const names = { [root]: '' };
  for (const f of subs) { folders[f.name] = f.id; names[f.id] = f.name; cache[root + '/' + f.name] = f.id; }
  set('folders', cache);
  const ids = Object.keys(names);
  const files = [];
  for (let i = 0; i < ids.length; i += 40) {
    const part = ids.slice(i, i + 40).map(id => `'${id}' in parents`).join(' or ');
    for (const f of await listQ(`(${part}) and mimeType='application/pdf' and trashed=false`)) {
      const folder = (f.parents || []).find(p => p in names);
      files.push({ id: f.id, name: f.name, folder, category: names[folder] || '', modified: Date.parse(f.modifiedTime) || Date.now(), size: +f.size || 0 });
    }
  }
  set('lastSync', Date.now());
  return { files, folders };
}
export async function download(id) {
  const t = get('token', null);
  if (!t) throw new Error('Nicht bei Google angemeldet');
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`, { headers: { Authorization: 'Bearer ' + t.v } });
  if (r.status === 401) { set('token', null); throw new Error('Google-Anmeldung abgelaufen'); }
  if (!r.ok) throw new Error('Google Drive: ' + r.status);
  return r.blob();
}
// eigene Uploads in den Papierkorb (Drive behält sie 30 Tage)
export async function trash(id) {
  return api(`https://www.googleapis.com/drive/v3/files/${id}?fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) });
}

// Kategorie-Ordner unter Scanner/ anlegen (falls nicht vorhanden)
export async function ensureFolder(name) { return folder(name, await folder(driveCfg.root)); }
