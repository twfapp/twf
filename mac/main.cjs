// TWF – echte Mac-app (Electron, net als ShowCue en RigView).
// Het venster laadt de live site https://twfapp.github.io/twf/: updates komen dus vanzelf, login en data gaan via Supabase.
// Er is geen eigen server: de app hoeft niets te starten of te stoppen.
// Links naar andere sites openen in je gewone browser. Geen internet = nette melding met "Opnieuw proberen".
const { app, BrowserWindow, Menu, shell, session, ipcMain, screen, systemPreferences } = require('electron');
const path = require('path');
const fs = require('fs');

const SITE = 'https://twfapp.github.io/twf/';
const OFFLINE = path.join(__dirname, 'offline.html');

// eigen pagina's: alles onder https://twfapp.github.io/twf/ (plus lege printvensters)
const isOwn = (url) => {
  try { const u = new URL(url); return u.origin === 'https://twfapp.github.io' && (u.pathname === '/twf' || u.pathname.startsWith('/twf/')); }
  catch (_) { return false; }
};
const isBlank = (url) => !url || url === 'about:blank';
const isExternal = (url) => /^(https?:|mailto:|tel:)/i.test(url || '');

const webPrefs = () => ({ preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true });

function guard(win) {
  const wc = win.webContents;
  // eigen vensters (bv. printen van een certificaat) mogen in de app; links naar andere sites gaan naar de browser
  wc.setWindowOpenHandler(({ url }) => {
    if (isOwn(url) || isBlank(url)) return { action: 'allow', overrideBrowserWindowOptions: { width: 1000, height: 800, backgroundColor: '#0b0d11', webPreferences: webPrefs() } };
    if (isExternal(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (isOwn(url) || url.startsWith('file:')) return;
    e.preventDefault(); if (isExternal(url)) shell.openExternal(url);
  });
  wc.on('did-create-window', (w) => guard(w));
}

// ---------------------------------------------------------------- hoofdvenster
let main = null, retryTimer = null, quitting = false;
function loadSite() { if (main && !main.isDestroyed()) main.loadURL(SITE); }
function showOffline() {
  if (!main || main.isDestroyed()) return;
  main.loadFile(OFFLINE, { query: { lang: state.lang === 'en' ? 'en' : 'nl' } });
  // vanzelf opnieuw proberen zodra er weer internet is
  clearInterval(retryTimer);
  retryTimer = setInterval(() => {
    const { net } = require('electron');
    if (net.isOnline()) { clearInterval(retryTimer); loadSite(); }
  }, 5000);
}
// venster onthouden: grootte, plek, zoom (Cmd+/Cmd-) en achtergrondkleur
const STATE = () => path.join(app.getPath('userData'), 'venster.json');
const readState = () => { try { return JSON.parse(fs.readFileSync(STATE(), 'utf8')); } catch (_) { return {}; } };
let state = {}, saveTimer = null;
function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!main || main.isDestroyed()) return;
    if (!main.isMinimized() && !main.isFullScreen()) state.bounds = main.getNormalBounds();
    state.maximized = main.isMaximized(); state.zoom = main.webContents.getZoomFactor();
    try { fs.writeFileSync(STATE(), JSON.stringify(state)); } catch (_) {}
  }, 400);
}
function startBounds() {
  const wa = screen.getPrimaryDisplay().workArea;
  const b = state.bounds;
  // opgeslagen plek alleen gebruiken als hij nog op een scherm valt
  if (b && screen.getAllDisplays().some((d) => { const a = d.workArea; return b.x < a.x + a.width - 100 && b.x + b.width > a.x + 100 && b.y >= a.y - 20 && b.y < a.y + a.height - 100; })) return b;
  return { x: wa.x, y: wa.y, width: wa.width, height: wa.height }; // eerste keer: groot (hele scherm, geen volledig-scherm-modus)
}
function createMain() {
  state = readState();
  main = new BrowserWindow({ ...startBounds(), minWidth: 800, minHeight: 560, backgroundColor: state.bg || '#06080c', title: 'TWF', show: false, webPreferences: { ...webPrefs(), backgroundThrottling: false } });
  if (state.maximized) main.maximize();
  guard(main);
  main.once('ready-to-show', () => { main.show(); main.focus(); });
  // de site zet de hoogte via een eigen variabele (--vvh, bedoeld voor iPhone) die bij groter/kleiner maken achterloopt: in de app gewoon 100% van het venster
  main.webContents.on('dom-ready', () => {
    if (!isOwn(main.webContents.getURL())) return;
    main.webContents.insertCSS('#app,#login,#session,#updScr{height:100vh!important}', { cssOrigin: 'user' }).catch(() => {});
    main.webContents.executeJavaScript(PASSKEY_JS).catch(() => {});
    if (state.zoom && state.zoom !== 1) main.webContents.setZoomFactor(state.zoom);
  });
  main.webContents.on('zoom-changed', saveState);
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) main.on(ev, saveState);
  main.on('close', (e) => { // meteen opslaan (ook zoom via het menu)
    // venster dicht = alleen verbergen: TWF blijft op de achtergrond meldingen ophalen. Cmd+Q stopt hem echt.
    if (!quitting) { e.preventDefault(); if (main.isFullScreen()) { main.once('leave-full-screen', () => main.hide()); main.setFullScreen(false); } else main.hide(); }
    clearTimeout(saveTimer);
    try {
      if (!main.isMinimized() && !main.isFullScreen()) state.bounds = main.getNormalBounds();
      state.maximized = main.isMaximized(); state.zoom = main.webContents.getZoomFactor();
      fs.writeFileSync(STATE(), JSON.stringify(state));
    } catch (_) {}
  });
  main.webContents.on('did-fail-load', (_e, code, _desc, url, isMain) => {
    if (!isMain || code === -3 /* afgebroken, bv. door een nieuwe navigatie */ || !isOwn(url)) return;
    showOffline();
  });
  main.webContents.on('did-finish-load', () => { if (isOwn(main.webContents.getURL())) clearInterval(retryTimer); });
  main.on('page-title-updated', (e) => { e.preventDefault(); main.setTitle('TWF'); });
  main.on('closed', () => { main = null; clearInterval(retryTimer); });
  loadSite();
}
ipcMain.on('twf:retry', loadSite);

// ---------------------------------------------------------------- Touch ID i.p.v. passkey
// macOS geeft passkeys alleen aan apps met een betaald Apple-account. De passkey van TWF is een slot op dit apparaat
// (de site ontgrendelt er een lokaal opgeslagen login mee), dus in de app doet Touch ID hetzelfde werk.
ipcMain.handle('twf:touchid', async (e, kind) => {
  if (!isOwn(e.sender.getURL())) throw new Error('niet toegestaan');
  if (!systemPreferences.canPromptTouchID()) throw new Error('Touch ID is niet beschikbaar');
  const en = state.lang === 'en';
  await systemPreferences.promptTouchID(kind === 'create' ? (en ? 'set up Touch ID login for TWF' : 'Touch ID-login voor TWF instellen') : (en ? 'log in to TWF' : 'inloggen bij TWF'));
  return true;
});
const PASSKEY_JS = `(()=>{ if(window.__twfPk||!window.twfTouch||!navigator.credentials) return; window.__twfPk=1;
  const c=navigator.credentials, oc=c.create.bind(c), og=c.get.bind(c);
  const enc=u=>{ const b=new Uint8Array(u); let s=''; b.forEach(x=>s+=String.fromCharCode(x)); return btoa(s).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'') };
  const dec=t=>Uint8Array.from(atob(String(t).replace(/-/g,'+').replace(/_/g,'/')),ch=>ch.charCodeAt(0)).buffer;
  const mk=raw=>({ id:enc(raw), rawId:raw, type:'public-key', authenticatorAttachment:'platform', response:{}, getClientExtensionResults:()=>({}) });
  const ask=async k=>{ try{ await window.twfTouch.prompt(k) }catch(e){ throw new DOMException('Touch ID: '+((e&&e.message)||'geannuleerd'),'NotAllowedError') } };
  c.create=async o=>{ if(!o||!o.publicKey) return oc(o); await ask('create'); return mk(crypto.getRandomValues(new Uint8Array(16)).buffer) };
  c.get=async o=>{ if(!o||!o.publicKey) return og(o); await ask('get'); let id=null; try{ id=(JSON.parse(localStorage.getItem('twfbt_pk')||'null')||{}).id }catch(e){} return mk(id?dec(id):new Uint8Array(16).buffer) };
  if(window.PublicKeyCredential) window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable=async()=>true;
  /* bij het opstarten van de app meteen om Touch ID vragen als die is ingesteld (één keer per start) */
  try{ if(localStorage.getItem('twfbt_pk')&&!sessionStorage.getItem('twfmac_autopk')){ sessionStorage.setItem('twfmac_autopk','1');
    let n=0; const t=setInterval(()=>{ const lg=document.querySelector('#login'), b=document.querySelector('#lgPk');
      if(++n>40){ clearInterval(t); return } if(lg&&getComputedStyle(lg).display!=='none'&&b&&!b.disabled&&b.offsetParent){ clearInterval(t); b.click() } },250) } }catch(e){}
})()`;
ipcMain.on('twf:lang', (e, l) => {
  l = l === 'en' ? 'en' : 'nl';
  if (BrowserWindow.fromWebContents(e.sender) !== main || state.lang === l) return;
  state.lang = l; saveState(); menu();
});
ipcMain.on('twf:bg', (e, c) => {
  if (!/^#[0-9a-f]{6}$/.test(c)) return;
  const w = BrowserWindow.fromWebContents(e.sender); if (w && !w.isDestroyed()) w.setBackgroundColor(c);
  if (w === main && state.bg !== c) { state.bg = c; saveState(); }
});
const bringFront = () => { if (main && !main.isDestroyed()) { if (main.isMinimized()) main.restore(); main.show(); main.focus(); } else createMain(); };

// ---------------------------------------------------------------- kopie van de back-up op deze Mac
// De site geeft de wekelijkse back-up door; de app bewaart hem in ~/twf/TWF back-ups (gekozen door Floris; buiten Documenten vraagt macOS geen toestemming).
// De app bepaalt zelf de map en de naam, overschrijft alleen dezelfde back-up en gooit nooit iets weg.
const BACKUPS = () => path.join(app.getPath('home'), 'twf', 'TWF back-ups');
const backupFiles = () => { try { return fs.readdirSync(BACKUPS()).filter((f) => /^twf-backup-\d{4}-\d{2}-\d{2}-\d+\.json$/.test(f)).sort(); } catch (_) { return []; } };
const ownPage = (e) => { if (!e.senderFrame || !isOwn(e.senderFrame.url)) throw new Error('niet toegestaan'); };
ipcMain.handle('twf:backup-list', (e) => { ownPage(e); return backupFiles(); });
ipcMain.handle('twf:backup-save', (e, day, id, text) => {
  ownPage(e);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{1,15}$/.test(id) || typeof text !== 'string' || text.length > 100e6 || JSON.parse(text).app !== 'TWF') throw new Error('geen geldige back-up');
  const name = `twf-backup-${day}-${id}.json`, file = path.join(BACKUPS(), name);
  fs.mkdirSync(BACKUPS(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file + '.tmp', text, { mode: 0o600 }); fs.renameSync(file + '.tmp', file); // nooit een half bestand
  return name;
});
ipcMain.handle('twf:backup-show', (e) => {
  ownPage(e); const f = backupFiles().pop();
  if (f) shell.showItemInFolder(path.join(BACKUPS(), f));
  return !!f;
});

// ---------------------------------------------------------------- toestemmingen (meldingen, klembord, volledig scherm)
function permissions() {
  // toestemming geldt per site (origin = https://twfapp.github.io, zonder /twf/)
  const ok = new Set(['notifications', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'wakeLock']);
  const ownSite = (url) => { try { return new URL(url).origin === 'https://twfapp.github.io'; } catch (_) { return false; } };
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => cb(ok.has(perm) && ownSite(details.requestingUrl || wc.getURL())));
  session.defaultSession.setPermissionCheckHandler((wc, perm, origin) => ok.has(perm) && ownSite(origin || (wc && wc.getURL()) || ''));
}

// ---------------------------------------------------------------- menu
function menu() {
  const en = state.lang === 'en', T = (nl, eng) => (en ? eng : nl);
  const reload = (hard) => () => { const w = BrowserWindow.getFocusedWindow() || main; if (!w) return; if (!isOwn(w.webContents.getURL())) return loadSite(); hard ? w.webContents.reloadIgnoringCache() : w.webContents.reload(); };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'TWF', submenu: [
      { role: 'about', label: T('Over TWF', 'About TWF') }, { type: 'separator' },
      { label: T('Open in browser', 'Open in browser'), click: () => shell.openExternal(SITE) }, { type: 'separator' },
      { role: 'hide', label: T('Verberg TWF', 'Hide TWF') }, { role: 'hideOthers', label: T('Verberg andere', 'Hide others') }, { type: 'separator' },
      { role: 'quit', label: T('Stop TWF', 'Quit TWF') }] },
    { label: T('Wijzig', 'Edit'), submenu: [{ role: 'undo', label: T('Ongedaan maken', 'Undo') }, { role: 'redo', label: T('Opnieuw', 'Redo') }, { type: 'separator' },
      { role: 'cut', label: T('Knippen', 'Cut') }, { role: 'copy', label: T('Kopiëren', 'Copy') }, { role: 'paste', label: T('Plakken', 'Paste') }, { role: 'selectAll', label: T('Alles selecteren', 'Select all') }] },
    { label: T('Weergave', 'View'), submenu: [
      { label: T('Herladen', 'Reload'), accelerator: 'Cmd+R', click: reload(false) },
      { label: T('Helemaal herladen', 'Force reload'), accelerator: 'Shift+Cmd+R', click: reload(true) }, { type: 'separator' },
      { role: 'resetZoom', label: T('Normale grootte', 'Actual size') }, { role: 'zoomIn', label: T('Groter', 'Zoom in') }, { role: 'zoomOut', label: T('Kleiner', 'Zoom out') }, { type: 'separator' },
      { role: 'togglefullscreen', label: T('Volledig scherm', 'Full screen') },
      { role: 'toggleDevTools', label: T('Ontwikkelaarsgereedschap', 'Developer tools') }] },
    { label: T('Venster', 'Window'), submenu: [{ role: 'minimize', label: T('Minimaliseer', 'Minimize') }, { role: 'zoom', label: 'Zoom' }, { role: 'close', label: T('Venster sluiten', 'Close window') }] },
  ]));
}

// ---------------------------------------------------------------- start / stop
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', bringFront);
app.whenReady().then(() => {
  app.setName('TWF');
  state = readState();
  menu(); permissions();
  createMain();
});
// venster dicht = verborgen, app blijft in het Dock en haalt meldingen op; klik op het icoon = venster terug
app.on('window-all-closed', () => {});
app.on('before-quit', () => { quitting = true; });
app.on('activate', bringFront);
