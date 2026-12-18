// KAT VR Hub: app desktop. Mostra la dashboard, l'elenco dei giochi VR del PC e, se il PC ha un KAT, avvia anche il bridge.
const { app, BrowserWindow, Tray, Menu, shell, ipcMain, dialog } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os');
const games = require('./games.js');

const iconPath = path.join(__dirname, 'build', 'icon.png');
const cfgPath = path.join(app.getPath('userData'), 'config.json');
const cachePath = path.join(app.getPath('userData'), 'games-cache.json');
const defaults = {
  bridge: false, station: os.hostname(), helper: '', port: 7070,
  steamPath: '', oculusPath: '', gatewayPath: '', // opzionali: percorsi personalizzati (gatewayPath = KAT Gateway.exe da avviare insieme al gioco)
  vrOverrides: {}, manualGames: [],
};
let cfg = { ...defaults };
try { cfg = { ...defaults, ...JSON.parse(fs.readFileSync(cfgPath, 'utf8')) }; }
catch { try { fs.mkdirSync(path.dirname(cfgPath), { recursive: true }); fs.writeFileSync(cfgPath, JSON.stringify(defaults, null, 2)); } catch {} }
const saveCfg = () => { try { fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2)); } catch {} };

let cache = {};
try { cache = JSON.parse(fs.readFileSync(cachePath, 'utf8')); } catch {}
let last = { steam: null, oculusBase: null, games: [] }, scanning = null;
const pub = g => ({ id: g.id, source: g.source, appid: g.appid, name: g.name, vr: g.vr, override: g.override });

let win, tray, quitting = false;

function createWindow() {
  win = new BrowserWindow({
    width: 1100, height: 840, backgroundColor: '#060a12', autoHideMenuBar: true, icon: iconPath, title: 'KAT VR Hub',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide(); } });
}

function setBridge(on) {
  cfg.bridge = on;
  saveCfg();
  app.relaunch();
  quitting = true;
  app.exit(0);
}

function createTray() {
  tray = new Tray(iconPath);
  tray.setToolTip('KAT VR Hub');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Apri KAT VR Hub', click: () => win.show() },
    { label: 'Questo PC ha un KAT (avvia il bridge)', type: 'checkbox', checked: cfg.bridge, click: m => setBridge(m.checked) },
    { label: 'Apri file di configurazione', click: () => shell.showItemInFolder(cfgPath) },
    { type: 'separator' },
    { label: 'Esci', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', () => win.show());
}

// --- Giochi VR: la pagina vede solo id e nome; i percorsi restano qui nel processo principale ---
ipcMain.handle('games:scan', async () => {
  if (!scanning) scanning = games.scanAll({ cfg, cache }).finally(() => { scanning = null; });
  last = await scanning;
  try { fs.writeFileSync(cachePath, JSON.stringify(cache)); } catch {}
  return { steam: !!last.steam, oculus: !!last.oculusBase, games: last.games.map(pub) };
});

ipcMain.handle('games:launch', async (_e, id) => {
  const g = last.games.find(x => x.id === id);
  if (!g) return { ok: false, error: 'Gioco non trovato: aggiorna l\u2019elenco.' };
  try { return await games.launch(g, cfg, { openExternal: u => shell.openExternal(u) }); }
  catch (err) { return { ok: false, error: String(err.message || err) }; }
});

ipcMain.handle('games:setVr', (_e, id, value) => {
  if (typeof id !== 'string') return false;
  if (typeof value === 'boolean') cfg.vrOverrides[id] = value; else delete cfg.vrOverrides[id];
  saveCfg();
  return true;
});

ipcMain.handle('games:addManual', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Scegli il gioco da aggiungere', filters: [{ name: 'Programmi', extensions: ['exe'] }], properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return false;
  const exe = r.filePaths[0];
  cfg.manualGames.push({ id: 'manual:' + Date.now().toString(36), name: path.basename(exe, path.extname(exe)), exe });
  saveCfg();
  return true;
});

ipcMain.handle('games:removeManual', (_e, id) => {
  cfg.manualGames = cfg.manualGames.filter(m => m.id !== id);
  saveCfg();
  return true;
});

ipcMain.handle('sys:status', async () => ({ ...(await games.getStatus(last)), bridge: { on: cfg.bridge, port: cfg.port } }));
ipcMain.handle('sys:openLink', () => games.openMetaLink(last.oculusBase));
ipcMain.handle('sys:openSteamVR', () => shell.openExternal('steam://run/250820'));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => win && win.show());
  app.whenReady().then(() => {
    if (cfg.bridge) {
      process.env.PORT = String(cfg.port);
      process.env.STATION = cfg.station;
      process.env.KAT_HELPER = cfg.helper || '';
      require('./bridge/server.js');
    }
    createWindow();
    createTray();
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: true });
  });
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => {});
}
