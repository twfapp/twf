// Laat de webpagina weten dat hij in de echte TWF Mac-app draait (niet in Safari/Chrome).
// Het offline-scherm gebruikt retry() om de site opnieuw te laden.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('twfApp', {
  isApp: true, version: process.versions.electron,
  retry: () => ipcRenderer.send('twf:retry'),
});

// Touch ID (alleen op de eigen site): gebruikt door de passkey-vervanging die main.cjs in de pagina zet
if (location.origin === 'https://twfapp.github.io') {
  contextBridge.exposeInMainWorld('twfTouch', { prompt: (kind) => ipcRenderer.invoke('twf:touchid', String(kind || 'get')) });
}

// Wekelijkse back-up ook als bestand op deze Mac (map ~/twf/TWF back-ups)
if (location.origin === 'https://twfapp.github.io') {
  contextBridge.exposeInMainWorld('twfBackup', {
    list: () => ipcRenderer.invoke('twf:backup-list'),
    save: (day, id, text) => ipcRenderer.invoke('twf:backup-save', String(day), String(id), String(text)),
    show: () => ipcRenderer.invoke('twf:backup-show'),
  });
}

if (location.origin === 'https://twfapp.github.io') {
  // Schaal: de site schaalt zich standaard automatisch naar de venstergrootte. In de app gaf dat een te klein beeld
  // en haperen bij groter/kleiner maken. Eenmalig vast 100% (eigen keuze via TWF-instellingen blijft daarna gelden).
  try {
    if (!localStorage.getItem('twfmac_uiz_init')) {
      if (!localStorage.getItem('twf_uiscale') || localStorage.getItem('twf_uiscale') === 'auto') localStorage.setItem('twf_uiscale', '1');
      localStorage.setItem('twfmac_uiz_init', '1');
    }
  } catch (_) {}

  // Venster-achtergrond = achtergrond van de site (licht/donker thema), dan geen gekleurde randen bij groter/kleiner maken.
  const hex = (c) => { const m = String(c).match(/\d+(\.\d+)?/g); if (!m || m.length < 3 || (m[3] !== undefined && +m[3] === 0)) return null;
    return '#' + m.slice(0, 3).map((x) => Math.round(+x).toString(16).padStart(2, '0')).join(''); };
  let last = '';
  const send = () => { try { const c = hex(getComputedStyle(document.body).backgroundColor); if (c && c !== last) { last = c; ipcRenderer.send('twf:bg', c); } } catch (_) {} };
  // taal van TWF (NL/EN) doorgeven, zodat menu en offline-scherm dezelfde taal gebruiken
  let lastLang = '';
  const sendLang = () => { try { const l = localStorage.getItem('twfbt_lang') === 'en' ? 'en' : 'nl'; if (l !== lastLang) { lastLang = l; ipcRenderer.send('twf:lang', l); } } catch (_) {} };
  window.addEventListener('DOMContentLoaded', () => {
    send(); sendLang();
    const mo = new MutationObserver(() => setTimeout(() => { send(); sendLang(); }, 50));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'lang'] });
    mo.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
  });
}
