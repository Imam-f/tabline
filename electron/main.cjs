const { app, BrowserWindow, ipcMain, dialog, Menu, Tray } = require('electron');
const path = require('node:path');
const { existsSync } = require('node:fs');
const fs = require('node:fs/promises');
const { detectBrowsers } = require('./browser.cjs');
const { openDebuggingSettings } = require('./active-browser.cjs');
const { SessionManager } = require('./session-manager.cjs');
const { VirtualDesktopResolver } = require('./virtual-desktop.cjs');
const { NetworkManager } = require('./network.cjs');
const { readSessionImport } = require('./session-import.cjs');
const { IoWorkerClient } = require('./io-worker-client.cjs');
const { startAppUpdates } = require('./app-updates.cjs');

let window;
let tray;
let manager;
let ioWorker;
let quitting = false;
let stoppingSessions = false;
let virtualDesktopResolver;
let network;
let updates;
const isDev = process.env.TABLINE_DEV === '1';

// Separate data directories allow independent instances on the same machine.
if (process.env.TABLINE_DATA_DIR) app.setPath('userData', path.resolve(process.env.TABLINE_DATA_DIR));

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', showWindow);
  app.whenReady().then(() => {
    const externalFilesPath = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked', 'electron') : __dirname;
    const extensionPath = path.join(externalFilesPath, 'tabline-extension');
    if (process.platform === 'win32') virtualDesktopResolver = new VirtualDesktopResolver(path.join(externalFilesPath, 'virtual-desktop.ps1'));
    ioWorker = new IoWorkerClient();
    manager = new SessionManager(path.join(app.getPath('userData'), 'browser-data'), extensionPath, (controller) => {
      if (!virtualDesktopResolver) return;
      controller.desktopIndexResolver = (id) => virtualDesktopResolver.index(id);
      controller.desktopIndexMover = (windowId, bounds, processId, index) => virtualDesktopResolver.moveIndex(windowId, processId, bounds, index);
      controller.desktopResolver = (windowId, bounds, processId) => virtualDesktopResolver.resolve(windowId, processId, bounds);
      controller.desktopMover = (windowId, bounds, processId, desktopId) => virtualDesktopResolver.move(windowId, processId, bounds, desktopId);
    }, ioWorker);
    manager.on('change', (state) => { if (window && !window.isDestroyed()) window.webContents.send('state:changed', state); });
    network = new NetworkManager(manager, path.join(app.getPath('userData'), 'browser-data'));
    network.on('change', (state) => { if (window && !window.isDestroyed()) window.webContents.send('network:changed', state); });
    void network.start();
    ipcMain.handle('network:get', () => network.snapshot());
    ipcMain.handle('network:configure', (_event, options) => network.configure(options));
    ipcMain.handle('network:restore', (_event, peerId, sessionId, at) => network.restorePeer(peerId, sessionId, at));
    ipcMain.handle('network:import', (_event, peerId, sessionId) => network.importPeer(peerId, sessionId));
    ipcMain.handle('state:get', () => manager.snapshot());
    ipcMain.handle('browsers:list', () => detectBrowsers());
    ipcMain.handle('browser:choose', async () => {
      const result = await dialog.showOpenDialog(window, { title: 'Choose Helium or Chrome executable', properties: ['openFile'], ...(process.platform === 'win32' ? { filters: [{ name: 'Browser executable', extensions: ['exe'] }] } : {}) });
      return result.canceled ? null : result.filePaths[0];
    });
    ipcMain.handle('browser:launch', (_event, options) => options?.mirror ? network.launchMirror(options) : manager.launch(options));
    ipcMain.handle('browser:debugging-settings', (_event, options) => openDebuggingSettings(options || {}, detectBrowsers()));
    ipcMain.handle('browser:attach', async (_event, options) => {
      try { return await manager.attach(options || {}); }
      catch (error) {
        if (['DEBUGGING_UNAVAILABLE', 'DEBUGGING_CONNECTION_FAILED'].includes(error.code)) {
          try { await openDebuggingSettings(options || {}, detectBrowsers()); }
          catch (setupError) { throw new Error(`${error.message} ${setupError.message}`); }
        }
        throw error;
      }
    });
    ipcMain.handle('browser:stop', (_event, id) => manager.stop(id));
    ipcMain.handle('session:select', (_event, id) => manager.selectSession(id));
    ipcMain.handle('session:close', (_event, id) => manager.closeSession(id));
    ipcMain.handle('tab:focus', (_event, id) => manager.focusTab(id));
    ipcMain.handle('tab:close', (_event, id) => manager.closeTab(id));
    ipcMain.handle('tab:capture', (_event, id) => manager.capture(id));
    ipcMain.handle('tab:freeze', (_event, id) => manager.freezeTabById(id));
    ipcMain.handle('tab:unfreeze', (_event, id) => manager.unfreezeTabById(id));
    ipcMain.handle('tabs:freeze-all', () => manager.freezeAllTabs());
    ipcMain.handle('sessions:list', () => manager.listSessionsAsync());
    ipcMain.handle('sessions:load', (_event, id) => manager.loadSessionAsync(id));
    ipcMain.handle('sessions:restore', (_event, id, options) => manager.restoreSession(id, options));
    ipcMain.handle('session:import', async () => {
      const result = await dialog.showOpenDialog(window, { title: 'Import session', properties: ['openFile'], filters: [{ name: 'JSON session', extensions: ['json'] }] });
      if (result.canceled) return null;
      return manager.importSession(await readSessionImport(result.filePaths[0]));
    });
    ipcMain.handle('folders:list', () => manager.listFolders());
    ipcMain.handle('folder:create', (_event, name, parentId) => manager.createFolder(name, parentId));
    ipcMain.handle('folder:rename', (_event, id, name) => manager.renameFolder(id, name));
    ipcMain.handle('folder:delete', (_event, id) => manager.deleteFolder(id));
    ipcMain.handle('folder:move', (_event, id, parentId) => manager.setFolderParent(id, parentId));
    ipcMain.handle('session:set-folder', (_event, sessionId, folderId) => manager.setSessionFolder(sessionId, folderId));
    ipcMain.handle('session:reorder', (_event, sessionId, targetSessionId, before) => manager.reorderSessionAsync(sessionId, targetSessionId, before));
    ipcMain.handle('session:rename', (_event, id, name) => manager.renameSession(id, name));
    ipcMain.handle('session:delete', (_event, id) => manager.deleteSessionAsync(id));
    ipcMain.handle('window:minimize', (event) => BrowserWindow.fromWebContents(event.sender)?.minimize());
    ipcMain.handle('window:toggle-maximize', (event) => {
      const senderWindow = BrowserWindow.fromWebContents(event.sender);
      if (!senderWindow) return;
      if (senderWindow.isMaximized()) senderWindow.unmaximize();
      else senderWindow.maximize();
    });
    ipcMain.handle('window:close', (event) => BrowserWindow.fromWebContents(event.sender)?.close());
    ipcMain.handle('session:export', async (_event, session) => {
      const result = await dialog.showSaveDialog(window, { title: 'Export session', defaultPath: `tabline-${new Date(session.startedAt).toISOString().slice(0, 10)}.json`, filters: [{ name: 'JSON session', extensions: ['json'] }] });
      if (result.canceled) return false;
      await ioWorker.exportSession(result.filePath, session);
      return true;
    });
    Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]) : null);
    if (process.platform === 'win32' && app.isPackaged && !isDev && !process.env.TABLINE_DATA_DIR &&
        existsSync(path.join(path.dirname(process.execPath), 'Uninstall Tabline.exe'))) {
      updates = startAppUpdates(require('electron-updater').autoUpdater, updateTrayMenu);
    }
    createTray();
    createWindow();
    app.on('activate', showWindow);
  });

  app.on('before-quit', (event) => {
    if (quitting) return;
    if (stoppingSessions) {
      event.preventDefault();
      return;
    }
    network?.stop();
    if (!manager?.hasRunningSessions()) {
      quitting = true;
      return;
    }
    event.preventDefault();
    stoppingSessions = true;
    manager.stopAll().catch((error) => {
      updates?.deferInstall();
      console.error('Could not stop all sessions before quitting:', error);
    }).finally(() => {
      if (manager.hasRunningSessions()) updates?.deferInstall();
      quitting = true;
      app.quit();
    });
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('will-quit', () => { updates?.dispose(); tray?.destroy(); network?.stop(); virtualDesktopResolver?.dispose(); void ioWorker?.dispose(); });
}

function createTray() {
  tray = new Tray(path.join(__dirname, 'tray.png'));
  tray.setToolTip('Tabline');
  updateTrayMenu();
  tray.on('click', showWindow);
}

function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const updateItems = [];
  if (updates?.status === 'ready') {
    updateItems.push({ label: `Restart to update to ${updates.version}`, click: restartForUpdate });
  } else if (updates) {
    const labels = { idle: 'Check for updates', checking: 'Checking for updates…', downloading: 'Downloading update…', installing: 'Installing update…' };
    updateItems.push({ label: labels[updates.status], enabled: updates.status === 'idle', click: checkForUpdates });
  }
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Tabline', click: showWindow },
    ...updateItems,
    { label: 'Quit Tabline', click: () => app.quit() },
  ]));
}

async function checkForUpdates() {
  if (quitting || stoppingSessions) return;
  const result = await updates.check();
  if (quitting || stoppingSessions) return;
  const messages = {
    current: 'You’re running the latest version of Tabline.',
    ready: `Tabline ${result.version} is ready. Restart from the tray or quit Tabline to install it.`,
    error: 'Tabline couldn’t check for updates or download the release from GitHub. Try again later.',
  };
  if (messages[result.status]) void dialog.showMessageBox({ title: 'Tabline updates', message: messages[result.status] });
}

function restartForUpdate() {
  if (quitting || stoppingSessions) return;
  if (manager.hasRunningSessions()) {
    void dialog.showMessageBox({ title: 'Tabline update ready', message: 'End your running browser sessions before restarting, or choose Quit Tabline to save your sessions and install the update.' });
    return;
  }
  updates.restart();
}

function showWindow() {
  if (quitting || stoppingSessions) return;
  if (!window) createWindow();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function createWindow() {
  window = new BrowserWindow({
    width: 1480, height: 960, minWidth: 1000, minHeight: 700,
    title: 'Tabline', backgroundColor: '#111417', autoHideMenuBar: true, frame: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  window.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    window.hide();
  });
  window.once('closed', () => { window = null; });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== window.webContents.getURL()) event.preventDefault();
  });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.webRequest.onHeadersReceived((details, callback) => callback({
    responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [isDev
      ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws://127.0.0.1:5173 ws://localhost:5173"
      : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'"] },
  }));
  if (isDev) window.loadURL('http://127.0.0.1:5173');
  else window.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}
