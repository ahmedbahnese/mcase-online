/**
 * BSCH Electron Main Process — thin client (v3).
 *
 * The desktop app no longer bundles or spawns a local API server and holds
 * NO database credentials. It simply loads the live hospital system
 * (https://mcase-online.vercel.app by default) in a desktop window, so every
 * hospital PC sees the same live data and updates ship by deploying the site.
 *
 * Server URL override: bsch.config.json containing { "serverUrl": "..." },
 * looked up next to the executable first, then in the userData folder.
 * Missing/invalid config falls back to the production URL.
 *
 * Development : npm start  (from electron/)
 * Production  : built with electron-builder (nsis / portable, ia32 + x64)
 */

const { app, BrowserWindow, shell, Menu, Tray, nativeImage, dialog, ipcMain, session } = require('electron');
const path = require('path');
const fs = require('fs');

// Windows 7 Chromium GPU drivers can render a completely white window.
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-gpu-compositing');
// Incoming WebRTC audio must start without a second click, including on
// Chromium 108/Electron 22 used by the Windows 7 build.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const DEFAULT_SERVER_URL = 'https://mcase-online.vercel.app';

let mainWindow = null;
let tray = null;
let isQuitting = false;
// Only the explicit startup shortcut argument should hide the window. Reading
// wasOpenedAtLogin here makes some Windows 7 builds stay hidden on every launch
// after the application has been added to startup.
const startHidden = process.argv.includes('--hidden');

function writeDiagnostic(message) {
  try {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'electron.log'), `[${new Date().toISOString()}] ${message}\n`);
  } catch (_) {}
}

process.on('uncaughtException', (err) => writeDiagnostic(`uncaughtException: ${err?.stack || err}`));
process.on('unhandledRejection', (err) => writeDiagnostic(`unhandledRejection: ${err?.stack || err}`));

// ─── Server URL resolution ────────────────────────────────────────────────────

function normalizeServerUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin + (url.pathname === '/' ? '' : url.pathname.replace(/\/$/, ''));
  } catch (_) {
    return null;
  }
}

function loadServerUrl() {
  const candidates = [
    // Next to the installed/portable exe — lets IT point a whole ward at a
    // different server by dropping one file beside the app.
    path.join(path.dirname(process.execPath), 'bsch.config.json'),
    // Per-user override.
    path.join(app.getPath('userData'), 'bsch.config.json'),
  ];
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue;
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      const url = normalizeServerUrl(parsed && parsed.serverUrl);
      if (url) {
        writeDiagnostic(`serverUrl from ${file}: ${url}`);
        return url;
      }
      writeDiagnostic(`ignoring invalid serverUrl in ${file}`);
    } catch (err) {
      writeDiagnostic(`could not read ${file}: ${err && err.message}`);
    }
  }
  return DEFAULT_SERVER_URL;
}

const SERVER_URL = loadServerUrl();
const SERVER_ORIGIN = new URL(SERVER_URL).origin;

// ─── Permissions (notifications + in-app calls) ───────────────────────────────

function allowAppPermissions() {
  // Trusted hospital app: grant notifications and microphone/camera (WebRTC
  // calls) without Chromium prompts, but only for our own server origin.
  const allowed = new Set(['notifications', 'media', 'audioCapture', 'videoCapture']);
  const isOurOrigin = (url) => {
    try { return new URL(url).origin === SERVER_ORIGIN; } catch (_) { return false; }
  };
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const origin = (details && details.requestingUrl) || webContents.getURL();
    callback(allowed.has(permission) && isOurOrigin(origin));
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) =>
    allowed.has(permission) && isOurOrigin(requestingOrigin));
}

// ─── IPC ──────────────────────────────────────────────────────────────────────

ipcMain.handle('save-pdf', async (event, payload) => {
  const sourceWindow = BrowserWindow.fromWebContents(event.sender);
  if (!sourceWindow || !payload || typeof payload.html !== 'string') return { canceled: true };
  const pdfWindow = new BrowserWindow({ show: false, webPreferences: { javascript: false, nodeIntegration: false, contextIsolation: true } });
  try {
    await pdfWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(payload.html));
    const pdf = await pdfWindow.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { marginType: 'custom', top: 10000, bottom: 10000, left: 9000, right: 9000 },
    });
    const result = await dialog.showSaveDialog(sourceWindow, {
      title: 'حفظ ملف PDF',
      defaultPath: payload.title || 'تقرير.pdf',
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    fs.writeFileSync(result.filePath, pdf);
    return { canceled: false, filePath: result.filePath };
  } finally {
    if (!pdfWindow.isDestroyed()) pdfWindow.close();
  }
});

// Manual update flow used by the Settings page: pick a newer BSCH installer
// and launch it. Kept from the previous desktop build.
ipcMain.handle('select-update-package', async () => {
  const result = await dialog.showOpenDialog({
    title: 'اختيار حزمة تحديث BSCH',
    filters: [{ name: 'BSCH Setup', extensions: ['exe'] }],
    properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  const selected = result.filePaths[0];
  if (!/^BSCH[-_].*\.exe$/i.test(path.basename(selected))) {
    return { canceled: true, error: 'اختر ملف تثبيت BSCH فقط' };
  }
  return { canceled: false, path: selected, name: path.basename(selected) };
});

ipcMain.handle('launch-update-package', async (_event, selectedPath) => {
  if (typeof selectedPath !== 'string' || !/^BSCH[-_].*\.exe$/i.test(path.basename(selectedPath))) {
    return { ok: false, error: 'ملف التحديث غير صالح' };
  }
  const error = await shell.openPath(selectedPath);
  if (error) return { ok: false, error };
  setTimeout(() => app.quit(), 500);
  return { ok: true };
});

// Error page retry: reload the real server URL (not the error page itself).
ipcMain.handle('retry-load', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadURL(SERVER_URL);
  return { ok: true };
});

// ─── Single instance ──────────────────────────────────────────────────────────

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// ─── Main window ──────────────────────────────────────────────────────────────

function showErrorPage(details) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const message = encodeURIComponent(details || 'سبب غير معروف');
  mainWindow.loadURL('file://' + path.join(__dirname, 'error.html') + '?message=' + message);
  if (!startHidden) mainWindow.show();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: 'BSCH - نظام إدارة الحالات الطبية',
    icon: path.join(__dirname, 'icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
    autoHideMenuBar: true,
  });

  mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    writeDiagnostic(`renderer console level=${level}: ${message} (${sourceId}:${line})`);
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    writeDiagnostic(`renderer gone: ${JSON.stringify(details)}`);
  });

  // Load failure (offline ward network, DNS, TLS, server down) → Arabic error
  // page with a retry button instead of a blank window. Subframe failures and
  // aborted navigations (user clicked another link) are ignored.
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    writeDiagnostic(`did-fail-load: ${errorCode} ${errorDescription} ${validatedURL}`);
    if (isQuitting || !isMainFrame || errorCode === -3) return; // -3 = ERR_ABORTED
    showErrorPage(`${errorDescription} (${errorCode})\n${validatedURL}`);
  });

  mainWindow.loadURL(SERVER_URL);
  mainWindow.once('ready-to-show', () => {
    if (!startHidden) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  // Restore the standard copy/paste context menu inside the desktop shell.
  mainWindow.webContents.on('context-menu', (_event, params) => {
    const menu = Menu.buildFromTemplate([
      { role: 'cut', enabled: params.isEditable },
      { role: 'copy', enabled: Boolean(params.selectionText) },
      { role: 'paste', enabled: params.isEditable },
      { type: 'separator' },
      { role: 'selectAll' },
    ]);
    menu.popup({ window: mainWindow });
  });

  // Same-origin app links stay in the app window; anything else (WhatsApp,
  // tel:, external sites) opens in the system browser / default handler.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    let sameOrigin = false;
    try { sameOrigin = new URL(url).origin === SERVER_ORIGIN; } catch (_) {}
    if (sameOrigin) {
      mainWindow.loadURL(url);
    } else if (/^(https?|tel|mailto):/i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  // Guard top-level navigation the same way: never let the app window wander
  // off to an external site (which would lose the hospital session view).
  mainWindow.webContents.on('will-navigate', (event, url) => {
    let sameOrigin = false;
    try { sameOrigin = new URL(url).origin === SERVER_ORIGIN; } catch (_) {}
    if (!sameOrigin && !url.startsWith('file://')) {
      event.preventDefault();
      if (/^(https?|tel|mailto):/i.test(url)) shell.openExternal(url);
    }
  });

  // Close button hides to tray (notifications/calls keep working); quitting
  // is explicit from the tray menu.
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

// ─── System tray ──────────────────────────────────────────────────────────────

function createTray() {
  try {
    const icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
    tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon.resize({ width: 16, height: 16 }));
  } catch (err) {
    writeDiagnostic(`tray unavailable: ${err?.stack || err}`);
    tray = null;
    return;
  }
  tray.setToolTip('BSCH - نظام إدارة الحالات الطبية');

  const showApp = () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow();
    }
  };

  const contextMenu = Menu.buildFromTemplate([
    { label: 'فتح التطبيق', click: showApp },
    { label: 'تشغيل تلقائيًا مع Windows', type: 'checkbox', checked: true, click: (item) => {
      app.setLoginItemSettings({ openAtLogin: item.checked, args: ['--hidden'] });
    } },
    { label: 'إعادة تشغيل', click: () => { app.relaunch(); app.exit(0); } },
    { type: 'separator' },
    { label: 'إغلاق التطبيق', click: () => app.quit() },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('double-click', showApp);
}

// ─── App lifecycle ────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return;
  writeDiagnostic(`thin client starting, server: ${SERVER_URL}`);
  allowAppPermissions();
  app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
  createTray();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// The window hides to tray on close; the app exits only from the tray menu.
app.on('window-all-closed', () => {});

app.on('before-quit', () => {
  isQuitting = true;
  if (tray && !tray.isDestroyed()) tray.destroy();
});
