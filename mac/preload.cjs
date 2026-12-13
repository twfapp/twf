// Laat de webpagina weten dat hij in de echte TWF Mac-app draait (niet in Safari/Chrome).
// Het offline-scherm gebruikt retry() om de site opnieuw te laden.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('twfApp', {
  isApp: true, version: process.versions.electron,
  retry: () => ipcRenderer.send('twf:retry'),
});
