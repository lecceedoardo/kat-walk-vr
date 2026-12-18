// Ponte sicuro tra la pagina e il processo principale: la pagina può solo chiamare queste funzioni.
const { contextBridge, ipcRenderer } = require('electron');
const call = ch => (...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('kat', {
  scan: call('games:scan'), launch: call('games:launch'), setVr: call('games:setVr'),
  addManual: call('games:addManual'), removeManual: call('games:removeManual'),
  status: call('sys:status'), openLink: call('sys:openLink'), openSteamVR: call('sys:openSteamVR'),
});
