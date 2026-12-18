// KAT VR Hub, bridge. Gira sul PC dove c'è KAT Gateway e il KAT Walk C2 Core.
// Demo:    node server.js
// Reale:   set KAT_HELPER=C:\kat\katreader.exe && set STATION=KAT 1 && node server.js
// Variabili: PORT (7070), STATION (nome PC), IDLE_SEC (20), KAT_HELPER (eseguibile che legge l'SDK)
// Richiede solo Node.js 18+, nessun pacchetto npm.
const http = require('http'), os = require('os'), readline = require('readline');
const { spawn } = require('child_process');

const cfg = {
  port: +process.env.PORT || 7070,
  station: process.env.STATION || os.hostname(),
  idleSec: +process.env.IDLE_SEC || 20,
  helper: process.env.KAT_HELPER || '',
};

// Una riga JSON per aggiornamento dal helper (tutto opzionale tranne "connected"):
// { "connected":true, "busy":false, "deviceName":"KAT Walk C2 Core", "model":"KAT Walk C2 Core",
//   "serial":"...", "firmware":"...", "gatewayVersion":"...", "button":false, "speed":0.4, "bodyDirection":12,
//   "sensors":{ "leftFoot":{"connected":true,"battery":80,"charging":false,"direction":30},
//               "rightFoot":{...}, "body":{...} } }
let raw = { connected: false }, lastMove = 0, sessionStart = null, state = { station: cfg.station, connected: false };
let day = new Date().toDateString(), sessionsToday = 0, usageTodaySec = 0;
const clients = new Set();

function tick() {
  const now = Date.now();
  if (day !== new Date().toDateString()) { day = new Date().toDateString(); sessionsToday = 0; usageTodaySec = 0; }
  if ((raw.speed || 0) > 0.05) lastMove = now;
  const inUse = !!raw.connected && (raw.busy === true || now - lastMove < cfg.idleSec * 1000);
  if (inUse && !sessionStart) { sessionStart = now; sessionsToday++; }
  if (!inUse) sessionStart = null;
  if (inUse) usageTodaySec++;
  state = { ...raw, station: cfg.station, host: os.hostname(), inUse, sessionSec: sessionStart ? Math.round((now - sessionStart) / 1000) : 0, sessionsToday, usageTodaySec, ts: now };
  const msg = `data: ${JSON.stringify(state)}\n\n`;
  clients.forEach(c => c.write(msg));
}
setInterval(tick, 1000);

function runHelper() {
  const p = spawn(cfg.helper, [], { stdio: ['ignore', 'pipe', 'inherit'] });
  readline.createInterface({ input: p.stdout }).on('line', l => { try { raw = JSON.parse(l); } catch {} });
  p.on('exit', () => { raw = { connected: false }; setTimeout(runHelper, 5000); });
  p.on('error', e => { console.error('Helper non avviabile:', e.message); raw = { connected: false }; });
}

function runDemo() {
  const bat = { leftFoot: 88, rightFoot: 61, body: 17 };
  let walking = false, dir = 0;
  setInterval(() => { if (Math.random() < 0.15) walking = !walking; }, 4000);
  setInterval(() => {
    dir = (dir + (walking ? Math.random() * 12 - 6 : 0) + 360) % 360;
    for (const k in bat) bat[k] = Math.max(3, bat[k] - Math.random() * (walking ? 0.3 : 0.03));
    raw = {
      connected: true, busy: false, deviceName: 'KAT Walk C2 Core (demo)', model: 'KAT Walk C2 Core', serial: 'DEMO-' + cfg.port,
      firmware: '1.0.0', gatewayVersion: '4.x', button: false, speed: walking ? 0.3 + Math.random() : 0, bodyDirection: Math.round(dir),
      sensors: Object.fromEntries(Object.entries(bat).map(([k, v]) => [k, { connected: true, battery: Math.round(v), charging: false, direction: Math.round((dir + (k === 'leftFoot' ? -15 : k === 'rightFoot' ? 15 : 0) + 360) % 360) }])),
    };
  }, 1000);
}

http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.url === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify(state)}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
  } else if (req.url === '/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(state));
  } else { res.writeHead(404); res.end(); }
}).listen(cfg.port, () => console.log(`KAT bridge "${cfg.station}" su http://${os.hostname()}:${cfg.port} (${cfg.helper ? 'reale' : 'demo'})`));

cfg.helper ? runHelper() : runDemo();
