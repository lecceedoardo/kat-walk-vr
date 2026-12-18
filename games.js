// KAT VR Hub: scansione giochi VR installati sul PC e avvio verso Quest 3 (Quest Link / Air Link / Virtual Desktop).
// Nessuna dipendenza da Electron: main.js passa le funzioni che servono (es. openExternal).
const fs = require('fs'), fsp = fs.promises, path = require('path');
const { execFile, spawn } = require('child_process');

const WIN = process.platform === 'win32';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const exists = async p => { try { await fsp.access(p); return true; } catch { return false; } };

// File che indicano che un gioco Steam usa OpenVR / OpenXR / Oculus (cioè è un gioco VR)
const MARKERS = new Set(['openvr_api.dll', 'openxr_loader.dll', 'ovrplugin.dll', 'unityopenxr.dll', 'vrclient_x64.dll']);
const NAME_VR = /\bVR\b|virtual reality/i;
const SKIP = /redistributable|steamworks|proton|steam linux runtime|steamvr/i;

// Parser minimale per il formato VDF/ACF di Steam
function parseVdf(txt) {
  const re = /"((?:[^"\\]|\\.)*)"|([{}])/g;
  const stack = [{}];
  let key = null, m;
  while ((m = re.exec(txt))) {
    if (m[2] === '{') { const o = {}; stack[stack.length - 1][key] = o; stack.push(o); key = null; }
    else if (m[2] === '}') { if (stack.length > 1) stack.pop(); key = null; }
    else {
      const s = m[1].replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
      if (key === null) key = s; else { stack[stack.length - 1][key] = s; key = null; }
    }
  }
  return stack[0];
}

function regQuery(key, value) {
  return new Promise(res => {
    if (!WIN) return res(null);
    execFile('reg', ['query', key, '/v', value], { windowsHide: true }, (e, out) => {
      if (e) return res(null);
      const m = out.match(new RegExp(value + '\\s+REG_\\w+\\s+(.+)'));
      res(m ? m[1].trim() : null);
    });
  });
}

function processes() {
  return new Promise(res => {
    if (!WIN) return res(new Set());
    execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 1 << 24 }, (e, out) => {
      if (e) return res(new Set());
      res(new Set(out.split(/\r?\n/).map(l => (l.match(/^"([^"]+)"/) || [])[1]).filter(Boolean).map(s => s.toLowerCase())));
    });
  });
}

async function findSteam(cfg) {
  const c = [cfg.steamPath, await regQuery('HKCU\\Software\\Valve\\Steam', 'SteamPath'),
    'C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam'].filter(Boolean).map(p => path.normalize(p));
  for (const p of c) if (await exists(path.join(p, 'steamapps'))) return p;
  return null;
}

async function steamLibraries(steam) {
  const libs = [steam];
  try {
    const v = parseVdf(await fsp.readFile(path.join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8'));
    const root = v.libraryfolders || v.LibraryFolders || {};
    for (const k of Object.keys(root)) {
      const e = root[k], p = typeof e === 'string' ? e : e && e.path;
      if (p && /^\d+$/.test(k)) libs.push(path.normalize(p));
    }
  } catch {}
  return [...new Set(libs)];
}

// Cerca in ampiezza (max 7 livelli, max 40.000 voci) una libreria VR dentro la cartella del gioco
async function hasVrMarker(root) {
  let seen = 0;
  const q = [[root, 0]];
  while (q.length) {
    const [d, depth] = q.shift();
    let ents;
    try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (++seen > 40000) return false;
      if (e.isDirectory()) { if (depth < 7) q.push([path.join(d, e.name), depth + 1]); }
      else { const n = e.name.toLowerCase(); if (MARKERS.has(n) || n.startsWith('libovrplatform')) return true; }
    }
  }
  return false;
}

async function scanSteam(cfg, cache) {
  const steam = await findSteam(cfg);
  if (!steam) return { steam: null, games: [] };
  const known = new Set(); // giochi già avviati almeno una volta con SteamVR
  try { for (const f of await fsp.readdir(path.join(steam, 'config', 'vrappconfig'))) { const m = f.match(/steam\.app\.(\d+)/i); if (m) known.add(m[1]); } } catch {}

  const items = [];
  for (const lib of await steamLibraries(steam)) {
    let files = [];
    try { files = await fsp.readdir(path.join(lib, 'steamapps')); } catch { continue; }
    for (const f of files) {
      const m = f.match(/^appmanifest_(\d+)\.acf$/);
      if (!m) continue;
      try {
        const s = parseVdf(await fsp.readFile(path.join(lib, 'steamapps', f), 'utf8')).AppState || {};
        if (!(parseInt(s.StateFlags || '0', 10) & 4)) continue; // solo giochi installati
        if (SKIP.test(s.name || '')) continue;
        items.push({ appid: m[1], name: s.name || 'App ' + m[1], dir: path.join(lib, 'steamapps', 'common', s.installdir || '') });
      } catch {}
    }
  }

  const games = [];
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < items.length) {
      const it = items[i++], key = 'steam:' + it.appid;
      let marker;
      if (cache[key] && cache[key].dir === it.dir) marker = cache[key].marker;
      else { marker = await hasVrMarker(it.dir); cache[key] = { dir: it.dir, marker }; }
      games.push({ id: key, source: 'steam', appid: it.appid, name: it.name, vrAuto: !!(marker || known.has(it.appid) || NAME_VR.test(it.name)) });
    }
  }));
  return { steam, games };
}

const pretty = s => s.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

async function scanOculus(cfg) {
  const cands = [cfg.oculusPath,
    await regQuery('HKLM\\SOFTWARE\\Wow6432Node\\Oculus VR, LLC\\Oculus', 'Base'),
    await regQuery('HKLM\\SOFTWARE\\Oculus VR, LLC\\Oculus', 'Base'),
    'C:\\Program Files\\Oculus'].filter(Boolean).map(p => path.normalize(p));
  let base = null;
  for (const p of cands) if (await exists(path.join(p, 'Software', 'Manifests'))) { base = p; break; }
  if (!base) {
    for (const p of cands) if (await exists(p)) { base = p; break; } // app Meta presente ma senza giochi dello store
    return { base, games: [] };
  }
  const games = [];
  const dir = path.join(base, 'Software', 'Manifests');
  for (const f of await fsp.readdir(dir).catch(() => [])) {
    if (!f.endsWith('.json')) continue; // salta i .json.mini
    try {
      const m = JSON.parse(await fsp.readFile(path.join(dir, f), 'utf8'));
      if (!m.launchFile || !m.canonicalName) continue;
      const base2 = path.basename(m.launchFile.replace(/\\/g, '/'));
      const tries = [path.join(base, m.launchFile), path.join(base, 'Software', m.launchFile),
        path.join(base, 'Software', 'Software', m.canonicalName, base2)];
      let exe = null;
      for (const t of tries) if (await exists(t)) { exe = t; break; }
      if (!exe) continue;
      games.push({ id: 'oculus:' + m.canonicalName, source: 'oculus', name: m.displayName || pretty(m.canonicalName), exe, args: m.launchParameters || '', vrAuto: true });
    } catch {}
  }
  return { base, games };
}

async function scanAll({ cfg, cache }) {
  const [st, oc] = await Promise.all([scanSteam(cfg, cache), scanOculus(cfg)]);
  const games = [...st.games, ...oc.games];
  for (const m of cfg.manualGames || []) games.push({ id: m.id, source: 'manual', name: m.name, exe: m.exe, args: '', vrAuto: true });
  for (const g of games) {
    const o = (cfg.vrOverrides || {})[g.id];
    g.override = typeof o === 'boolean' ? o : null;
    g.vr = g.override ?? g.vrAuto;
  }
  games.sort((a, b) => (b.vr - a.vr) || a.name.localeCompare(b.name, 'it'));
  return { steam: st.steam, oculusBase: oc.base, games };
}

async function getStatus(last) {
  const p = await processes();
  return {
    steam: !!last.steam, steamRunning: p.has('steam.exe'), steamvrRunning: p.has('vrserver.exe'),
    oculusInstalled: !!last.oculusBase, oculusClientRunning: p.has('oculusclient.exe'),
    linkActive: p.has('ovrserver_x64.exe'), virtualDesktop: p.has('virtualdesktop.streamer.exe'),
  };
}

function detached(exe, args = []) {
  const c = spawn(exe, args, { cwd: path.dirname(exe), detached: true, stdio: 'ignore' });
  c.on('error', () => {});
  c.unref();
}

// Avvia il gioco. Prima, se configurato, accende KAT Gateway; poi avvisa se Quest Link non sembra attivo.
async function launch(game, cfg, { openExternal }) {
  const notes = [], p = await processes();
  if (cfg.gatewayPath && await exists(cfg.gatewayPath) && !p.has(path.basename(cfg.gatewayPath).toLowerCase())) {
    detached(cfg.gatewayPath);
    notes.push('Ho avviato KAT Gateway.');
    await sleep(3000);
  }
  if (!p.has('ovrserver_x64.exe') && !p.has('virtualdesktop.streamer.exe'))
    notes.push('Non vedo Quest Link / Air Link / Virtual Desktop attivi: indossa il Quest 3 e attiva il collegamento al PC.');
  if (game.source === 'steam') await openExternal('steam://rungameid/' + game.appid);
  else detached(game.exe, game.args ? game.args.split(' ').filter(Boolean) : []);
  return { ok: true, notes };
}

async function openMetaLink(base) {
  const exe = base && path.join(base, 'Support', 'oculus-client', 'OculusClient.exe');
  if (exe && await exists(exe)) { detached(exe); return true; }
  return false;
}

module.exports = { parseVdf, scanAll, getStatus, launch, openMetaLink };
