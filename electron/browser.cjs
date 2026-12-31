const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const { CDP } = require('./cdp.cjs');
const { readJson, writeJson, jsonFiles, deleteJson } = require('./storage.cjs');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inactivityScreenshotAfter = 5 * 60 * 1000;
const inactivityFreezeAfter = 10 * 60 * 1000;
const transientProfileFiles = new Set(['DevToolsActivePort', 'SingletonCookie', 'SingletonLock', 'SingletonSocket']);

function availableDebugPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function freezableUrl(url, localBridgeOrigin = null) {
  try { const parsed = new URL(url); return ['http:', 'https:'].includes(parsed.protocol) && parsed.origin !== localBridgeOrigin; } catch { return false; }
}

function copyBrowserDataDir(source, destination, onSkip = () => {}) {
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  if (!source || !fs.existsSync(source)) return false;
  const copy = (from, to) => {
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      if (transientProfileFiles.has(entry.name)) continue;
      const sourceEntry = path.join(from, entry.name);
      const destinationEntry = path.join(to, entry.name);
      if (entry.isDirectory()) {
        fs.mkdirSync(destinationEntry, { recursive: true });
        copy(sourceEntry, destinationEntry);
      } else {
        try { fs.copyFileSync(sourceEntry, destinationEntry); }
        catch (error) {
          if (!['EACCES', 'EBUSY', 'ENOENT', 'EPERM'].includes(error.code)) throw error;
          onSkip(path.relative(source, sourceEntry));
        }
      }
    }
  };
  copy(source, destination);
  return true;
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function isFavicon(value) {
  return typeof value === 'string' && value.length <= 11000 && /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(value);
}

function browserCandidates(platform = process.platform, env = process.env) {
  const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const pf = env.PROGRAMFILES || 'C:\\Program Files';
  const pfx = env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  if (platform === 'win32') return {
    helium: [path.join(local, 'imput', 'Helium', 'Application', 'helium.exe'), path.join(local, 'imput', 'Helium', 'Application', 'chrome.exe'), path.join(local, 'Helium', 'Application', 'helium.exe'), path.join(local, 'Helium', 'helium.exe'), path.join(pf, 'Helium', 'Application', 'helium.exe'), path.join(pf, 'Helium', 'helium.exe')],
    chrome: [path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(pfx, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe')],
  };
  if (platform === 'darwin') return {
    helium: ['/Applications/Helium.app/Contents/MacOS/Helium', path.join(os.homedir(), 'Applications/Helium.app/Contents/MacOS/Helium')],
    chrome: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')],
  };
  return {
    helium: ['/usr/bin/helium', '/usr/local/bin/helium', '/opt/helium/helium', path.join(os.homedir(), '.local/bin/helium')],
    chrome: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'],
  };
}

function detectBrowsers() {
  return Object.entries(browserCandidates()).map(([id, candidates]) => ({ id, name: id === 'helium' ? 'Helium' : 'Google Chrome', path: candidates.find((candidate) => fs.existsSync(candidate)) || null }));
}

function validStartUrl(input) {
  if (!input || input === 'about:blank') return 'about:blank';
  let url;
  try { url = new URL(input); } catch { throw new Error('Enter a full URL, such as https://example.com.'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Use an http:// or https:// starting URL.');
  return url.href;
}

function upsertTarget(session, info, now = Date.now()) {
  if (info.type !== 'page') return null;
  if (info.url?.startsWith('chrome-extension://')) {
    const extensionTab = session.tabs.findIndex((item) => item.id === info.targetId);
    if (extensionTab >= 0) session.tabs.splice(extensionTab, 1);
    return null;
  }
  let tab = session.tabs.find((item) => item.id === info.targetId);
  if (!tab) {
    tab = { id: info.targetId, title: info.title || 'New tab', url: info.url || 'about:blank', openedAt: now, closedAt: null, openAtEnd: true, openerId: info.openerId || null, windowId: info.windowId || null, desktopId: info.desktopId || 'unknown', windowHistory: [], extensionTabId: null, extensionWindowId: null, tabIndex: null, pinned: false, active: false, focused: false, lastActiveAt: null, inactiveScreenshotAt: null, frozen: false, frozenSlug: null, originalUrl: null, orderHistory: [], groupId: null, groupTitle: null, groupColor: null, groupCollapsed: false, groupHistory: [], thumbnail: null, thumbnailAt: null, navigations: [] };
    session.tabs.push(tab);
  }
  if (info.openerId) { tab.openerId = info.openerId; tab.openerSource = 'cdp'; }
  if (info.windowId) tab.windowId = info.windowId;
  if (info.desktopId) tab.desktopId = info.desktopId;
  if (info.url && tab.url !== info.url) delete tab.favicon;
  if (info.url && (tab.navigations.length === 0 || tab.url !== info.url)) {
    tab.navigations.push({ url: info.url, title: info.title || info.url, at: now });
  } else if (info.title && tab.navigations.length) {
    tab.navigations[tab.navigations.length - 1].title = info.title;
  }
  tab.title = info.title || tab.title;
  tab.url = info.url || tab.url;
  return tab;
}

function restoreUrl(input) {
  if (input === 'about:blank') return input;
  try { const url = new URL(input); return ['http:', 'https:'].includes(url.protocol) ? url.href : null; } catch { return null; }
}

function buildRestorePlan(session, at = null, limit = 250) {
  const hasOpenSnapshot = session.tabs.some((tab) => typeof tab.openAtEnd === 'boolean');
  let candidates = Number.isFinite(at)
    ? session.tabs.filter((tab) => tab.openedAt <= at && (!tab.closedAt || tab.closedAt > at || (at >= session.endedAt && tab.openAtEnd !== false)))
    : hasOpenSnapshot
    ? session.tabs.filter((tab) => tab.openAtEnd)
    : session.tabs.filter((tab) => session.endedAt && tab.closedAt && Math.abs(tab.closedAt - session.endedAt) < 2000);
  if (!candidates.length && !hasOpenSnapshot) candidates = session.tabs;
  const windows = new Map();
  let skipped = 0;
  for (const tab of candidates.slice(0, limit)) {
    const url = restoreUrl(tab.originalUrl || tab.url);
    if (!url) { skipped++; continue; }
    const sourceWindowId = String(tab.extensionWindowId ?? tab.windowId ?? 'default');
    if (!windows.has(sourceWindowId)) windows.set(sourceWindowId, { sourceWindowId, desktopId: tab.desktopId || 'unknown', bounds: tab.windowBounds || null, tabs: [] });
    windows.get(sourceWindowId).tabs.push({ sourceId: tab.id, url, title: tab.title, index: Number.isInteger(tab.tabIndex) ? tab.tabIndex : Number.MAX_SAFE_INTEGER, pinned: !!tab.pinned, active: !!tab.active, openerSourceId: tab.openerId || null, groupId: tab.groupId, groupTitle: tab.groupTitle, groupColor: tab.groupColor, groupCollapsed: !!tab.groupCollapsed, openedAt: tab.openedAt });
  }
  for (const window of windows.values()) window.tabs.sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.index - b.index || a.openedAt - b.openedAt);
  return { sourceSessionId: session.id, windows: [...windows.values()].filter((window) => window.tabs.length), requested: candidates.length, skipped };
}

function compareSavedSessions(a, b) {
  const aOrder = Number.isInteger(a.order) ? a.order : null;
  const bOrder = Number.isInteger(b.order) ? b.order : null;
  if (aOrder === null && bOrder !== null) return -1;
  if (aOrder !== null && bOrder === null) return 1;
  if (aOrder !== null && bOrder !== null && aOrder !== bOrder) return aOrder - bOrder;
  return b.startedAt - a.startedAt;
}

class BrowserController extends EventEmitter {
  constructor(dataDir, extensionPath = path.join(__dirname, 'tabline-extension')) {
    super();
    this.dataDir = dataDir;
    this.freezerFile = path.join(dataDir, 'freezer.json');
    this.freezingSettingsFile = path.join(dataDir, 'freezing-settings.json');
    this.freezer = this.readFreezer();
    this.status = 'idle';
    this.session = null;
    this.client = null;
    this.companionTargets = new Set();
    this.process = null;
    this.captureBusy = false;
    this.captureTimers = new Map();
    this.inactivityInterval = null;
    this.inactivityBusy = false;
    this.activityInterval = null;
    this.activityBusy = false;
    this.lastCompanionSnapshotAt = 0;
    this.exactTabTargets = new Map();
    this.tabIdsByTarget = new Map();
    this.targetIdsByTab = new Map();
    this.pendingTabSources = new Map();
    this.explicitOpeners = new Map();
    this.snapshotSequences = new Map();
    this.debugPort = null;
    this.lastError = null;
    this.lastPersistedSession = null;
    this.extensionPath = extensionPath;
    this.groupBridge = null;
    this.bridgePort = null;
    this.groupToken = null;
    this.pendingRestore = null;
    this.restoreResolve = null;
    this.closingBrowser = false;
    this.launchCancelled = false;
    this.ioWorker = null;
    this.persistInFlight = null;
    this.persistQueued = false;
    this.persistGeneration = 0;
    fs.mkdirSync(path.join(dataDir, 'sessions'), { recursive: true });
  }

  snapshot() { return { status: this.status, session: this.session, debugPort: this.debugPort, error: this.lastError }; }
  publish() {
    // Save before notifying the renderer: crashes must not strand acknowledged
    // changes behind a debounce timer, especially during continuous activity.
    if (this.ioWorker && this.session && !this.session.endedAt) {
      this.schedulePersistAsync();
      return;
    }
    this.persist();
    this.emit('change', this.snapshot());
  }
  schedulePersistAsync() {
    if (this.persistInFlight) {
      this.persistQueued = true;
      return;
    }
    const generation = this.persistGeneration;
    const run = async () => {
      try {
        do {
          this.persistQueued = false;
          if (generation !== this.persistGeneration) return;
          if (!this.session || !/^[a-f0-9-]{36}$/.test(this.session.id || '')) {
            this.emit('change', this.snapshot());
            continue;
          }
          const result = await this.ioWorker.persistSession(this.dataDir, this.session, this.lastPersistedSession);
          if (generation !== this.persistGeneration || result?.stale) return;
          if (result?.metadata) {
            for (const [key, value] of Object.entries(result.metadata)) this.session[key] = value;
          }
          if (result?.changed) {
            this.session.savedAt = result.savedAt;
            this.lastPersistedSession = result.persisted;
          }
          this.emit('change', this.snapshot());
        } while (this.persistQueued && generation === this.persistGeneration);
      } catch (error) {
        if (generation === this.persistGeneration) this.emit('storage-error', error.message);
      } finally {
        if (this.persistInFlight === promise) this.persistInFlight = null;
      }
    };
    const promise = run();
    this.persistInFlight = promise;
  }
  async flushPersist() {
    if (this.persistInFlight) await this.persistInFlight;
  }
  persist() {
    this.persistGeneration++;
    this.persistQueued = false;
    if (!this.session || !/^[a-f0-9-]{36}$/.test(this.session.id || '')) return;
    const destination = path.join(this.dataDir, 'sessions', `${this.session.id}.json`);
    try {
      // Folder/order edits are made through the shared storage controller.
      // Preserve them when the live browser next saves its timeline.
      let saved;
      try { saved = this.readSessionFile(destination); } catch {}
      for (const key of ['folderId', 'order']) if (saved && Object.hasOwn(saved, key)) this.session[key] = saved[key];
      const contents = JSON.stringify(this.session);
      if (contents === this.lastPersistedSession) return;
      const savedAt = Date.now();
      const persisted = writeJson(destination, { ...this.session, savedAt }, (value) => value?.id === this.session.id && Array.isArray(value.tabs));
      this.session.savedAt = savedAt;
      this.lastPersistedSession = persisted;
    } catch (error) { this.emit('storage-error', error.message); }
  }

  readSessionFile(file) {
    const id = path.basename(file, '.json');
    return readJson(file, (value) => value?.id === id && Array.isArray(value.tabs));
  }

  readFreezer() {
    try {
      const value = readJson(this.freezerFile, (item) => Array.isArray(item?.entries) && Array.isArray(item.whitelist));
      return { entries: Array.isArray(value.entries) ? value.entries : [], whitelist: Array.isArray(value.whitelist) ? value.whitelist : [] };
    } catch { return { entries: [], whitelist: [] }; }
  }

  freezingEnabled() {
    try { return readJson(this.freezingSettingsFile, (value) => typeof value?.enabled === 'boolean').enabled; }
    catch { return true; }
  }

  setFreezingEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('Choose whether freezing is enabled.');
    writeJson(this.freezingSettingsFile, { enabled }, (value) => typeof value?.enabled === 'boolean');
    return { freezingEnabled: enabled };
  }

  persistFreezer() {
    try {
      writeJson(this.freezerFile, this.freezer, (item) => Array.isArray(item?.entries) && Array.isArray(item.whitelist));
    } catch (error) { this.emit('storage-error', error.message); }
  }

  bridgeOrigin() { return this.bridgePort ? `http://127.0.0.1:${this.bridgePort}` : null; }
  freezerUrl(slug) { return `${this.bridgeOrigin()}/s/${encodeURIComponent(slug)}`; }
  entryForSlug(slug) { return this.freezer.entries.find((entry) => entry.slug === slug) || null; }
  entryForUrl(url) {
    return this.freezer.entries.find((entry) => entry.active && this.freezerUrl(entry.slug) === url) || null;
  }
  entryForTab(tab) {
    if (!tab) return null;
    return (tab.frozenSlug && this.entryForSlug(tab.frozenSlug)) || this.freezer.entries.find((entry) => entry.active && entry.targetId === tab.id) || null;
  }
  tabForExtensionInfo(info = {}) {
    const tabs = this.session?.tabs || [];
    return tabs.find((tab) => info.targetId && tab.id === this.tabIdForTarget(info.targetId))
      || tabs.find((tab) => Number.isInteger(info.tabId) && tab.extensionTabId === info.tabId && (!Number.isInteger(info.windowId) || tab.extensionWindowId === info.windowId))
      || tabs.find((tab) => tab.windowId === String(info.windowId) && tab.url === info.url && tab.title === info.title)
      || null;
  }
  isWhitelisted(url) { return this.freezer.whitelist.includes(url); }

  listSessions() {
    return jsonFiles(path.join(this.dataDir, 'sessions')).flatMap((name) => {
      try {
        const session = this.readSessionFile(path.join(this.dataDir, 'sessions', name));
        return [{ id: session.id, name: session.name, startedAt: session.startedAt, endedAt: session.endedAt, browser: session.browser, ...(session.connectionMode ? { connectionMode: session.connectionMode } : {}), tabCount: session.tabs.length, folderId: session.folderId || null, order: Number.isInteger(session.order) ? session.order : null }];
      } catch { return []; }
    }).sort((a, b) => a.folderId === b.folderId ? compareSavedSessions(a, b) : b.startedAt - a.startedAt);
  }

  async listSessionsAsync() {
    if (this.ioWorker) return this.ioWorker.listSessions(this.dataDir);
    return this.listSessions();
  }

  foldersFile() { return path.join(this.dataDir, 'folders.json'); }
  readFolders() { try { return readJson(this.foldersFile(), Array.isArray); } catch { return []; } }
  writeFolders(folders) { writeJson(this.foldersFile(), folders, Array.isArray); }
  listFolders() { return this.readFolders().sort((a, b) => a.createdAt - b.createdAt); }
  createFolder(name, parentId = null) {
    const trimmed = String(name || '').trim().slice(0, 60);
    if (!trimmed) throw new Error('Enter a folder name.');
    if (parentId && !/^[a-f0-9-]{36}$/.test(parentId)) throw new Error('Invalid folder ID');
    const folders = this.readFolders();
    if (parentId && !folders.some((folder) => folder.id === parentId)) throw new Error('Folder not found.');
    const parentKey = parentId || null;
    if (folders.some((folder) => (folder.parentId || null) === parentKey && folder.name.toLowerCase() === trimmed.toLowerCase())) throw new Error('A folder with that name already exists here.');
    const folder = { id: randomUUID(), name: trimmed, createdAt: Date.now(), parentId: parentKey };
    folders.push(folder);
    this.writeFolders(folders);
    return folder;
  }
  renameFolder(id, name) {
    const trimmed = String(name || '').trim().slice(0, 60);
    if (!trimmed) throw new Error('Enter a folder name.');
    const folders = this.readFolders();
    const folder = folders.find((item) => item.id === id);
    if (!folder) throw new Error('Folder not found.');
    if (folders.some((item) => item.id !== id && (item.parentId || null) === (folder.parentId || null) && item.name.toLowerCase() === trimmed.toLowerCase())) throw new Error('A folder with that name already exists here.');
    folder.name = trimmed;
    this.writeFolders(folders);
    return folder;
  }
  setFolderParent(id, parentId) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid folder ID');
    if (parentId && !/^[a-f0-9-]{36}$/.test(parentId)) throw new Error('Invalid folder ID');
    const folders = this.readFolders();
    const folder = folders.find((item) => item.id === id);
    if (!folder) throw new Error('Folder not found.');
    if (parentId) {
      if (parentId === id) throw new Error('A folder cannot be inside itself.');
      if (!folders.some((item) => item.id === parentId)) throw new Error('Folder not found.');
      let current = folders.find((item) => item.id === parentId);
      while (current && current.parentId) {
        if (current.parentId === id) throw new Error('A folder cannot be moved inside one of its own subfolders.');
        current = folders.find((item) => item.id === current.parentId);
      }
    }
    folder.parentId = parentId || null;
    this.writeFolders(folders);
    return folder;
  }
  deleteFolder(id) {
    const folders = this.readFolders();
    const toDelete = new Set([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const item of folders) {
        if (item.parentId && toDelete.has(item.parentId) && !toDelete.has(item.id)) { toDelete.add(item.id); grew = true; }
      }
    }
    this.writeFolders(folders.filter((item) => !toDelete.has(item.id)));
    const dir = path.join(this.dataDir, 'sessions');
    for (const name of jsonFiles(dir)) {
      const full = path.join(dir, name);
      try {
        const session = this.readSessionFile(full);
        if (session.folderId && toDelete.has(session.folderId)) { session.folderId = null; writeJson(full, session); }
      } catch {}
    }
  }
  setSessionFolder(sessionId, folderId) {
    if (!/^[a-f0-9-]{36}$/.test(sessionId)) throw new Error('Invalid session ID');
    if (folderId && !/^[a-f0-9-]{36}$/.test(folderId)) throw new Error('Invalid folder ID');
    const full = path.join(this.dataDir, 'sessions', `${sessionId}.json`);
    const session = this.readSessionFile(full);
    const nextFolderId = folderId || null;
    if ((session.folderId || null) !== nextFolderId) session.order = null;
    session.folderId = nextFolderId;
    writeJson(full, session);
  }

  reorderSession(sessionId, targetSessionId, before) {
    if (!/^[a-f0-9-]{36}$/.test(sessionId) || !/^[a-f0-9-]{36}$/.test(targetSessionId)) throw new Error('Invalid session ID');
    if (sessionId === targetSessionId) return;
    const dir = path.join(this.dataDir, 'sessions');
    const records = jsonFiles(dir).flatMap((name) => {
      try {
        const file = path.join(dir, name);
        return [{ file, session: this.readSessionFile(file) }];
      } catch { return []; }
    });
    const source = records.find((record) => record.session.id === sessionId);
    const target = records.find((record) => record.session.id === targetSessionId);
    if (!source || !target) throw new Error('Session not found.');

    const sourceFolderId = source.session.folderId || null;
    const targetFolderId = target.session.folderId || null;
    source.session.folderId = targetFolderId;
    const targetItems = records.filter((record) => (record.session.folderId || null) === targetFolderId && record.session.id !== sessionId).sort((a, b) => compareSavedSessions(a.session, b.session));
    const targetIndex = targetItems.findIndex((record) => record.session.id === targetSessionId);
    targetItems.splice(Math.max(0, targetIndex + (before ? 0 : 1)), 0, source);
    targetItems.forEach((record, index) => { record.session.order = index; });

    if (sourceFolderId !== targetFolderId) {
      records.filter((record) => (record.session.folderId || null) === sourceFolderId && record.session.id !== sessionId).sort((a, b) => compareSavedSessions(a.session, b.session)).forEach((record, index) => { record.session.order = index; });
    }
    const changed = new Set(sourceFolderId === targetFolderId ? targetItems : [...targetItems, ...records.filter((record) => (record.session.folderId || null) === sourceFolderId && record.session.id !== sessionId)]);
    for (const record of changed) {
      writeJson(record.file, record.session);
    }
  }

  async reorderSessionAsync(sessionId, targetSessionId, before) {
    if (this.ioWorker) return this.ioWorker.reorderSession(this.dataDir, sessionId, targetSessionId, before);
    return this.reorderSession(sessionId, targetSessionId, before);
  }

  renameSession(id, name) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid session ID');
    const trimmed = String(name || '').trim().slice(0, 80);
    if (!trimmed) throw new Error('Enter a session name.');
    const full = path.join(this.dataDir, 'sessions', `${id}.json`);
    const session = this.readSessionFile(full);
    session.name = trimmed;
    writeJson(full, session);
  }

  deleteSession(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid session ID');
    deleteJson(path.join(this.dataDir, 'sessions', `${id}.json`));
    fs.rmSync(path.join(this.dataDir, 'profiles', id), { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  }

  async deleteSessionAsync(id) {
    if (this.ioWorker) return this.ioWorker.deleteSession(this.dataDir, id);
    this.deleteSession(id);
  }

  loadSession(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid session ID');
    const session = this.readSessionFile(path.join(this.dataDir, 'sessions', `${id}.json`));
    session.activityHistory ||= [];
    session.tabs.forEach((tab) => { tab.windowHistory ||= []; tab.desktopId ||= 'unknown'; tab.windowId ||= null; tab.extensionTabId ??= null; tab.extensionWindowId ??= null; tab.tabIndex ??= null; tab.pinned ||= false; tab.active ||= false; tab.focused ||= false; tab.lastActiveAt ??= null; tab.inactiveScreenshotAt ??= null; tab.frozen ||= false; tab.frozenSlug ??= null; tab.originalUrl ??= null; tab.orderHistory ||= []; tab.groupId ??= null; tab.groupTitle ??= null; tab.groupColor ??= null; tab.groupCollapsed ||= false; tab.groupHistory ||= []; });
    // A session interrupted by an app/process crash has no explicit end time.
    if (!session.endedAt && session.id !== this.session?.id) {
      let endedAt = Math.max(session.startedAt, session.savedAt || 0);
      for (const activity of session.activityHistory) endedAt = Math.max(endedAt, activity.at);
      for (const tab of session.tabs) {
        endedAt = Math.max(endedAt, tab.openedAt, tab.closedAt || 0, tab.thumbnailAt || 0, tab.lastActiveAt || 0);
        for (const entry of [...(tab.navigations || []), ...tab.windowHistory, ...tab.groupHistory, ...tab.orderHistory]) endedAt = Math.max(endedAt, entry.at);
      }
      session.endedAt = endedAt;
      session.recovered = true;
      session.tabs.forEach((tab) => { tab.openAtEnd ??= !tab.closedAt; tab.closedAt ||= endedAt; });
    }
    return session;
  }

  async loadSessionAsync(id) {
    if (this.ioWorker) return this.ioWorker.loadSession(this.dataDir, id, this.session?.id || null);
    return this.loadSession(id);
  }

  importSession(value) {
    const { normalizeImportedSession } = require('./session-import.cjs');
    const session = normalizeImportedSession(value);
    writeJson(path.join(this.dataDir, 'sessions', `${session.id}.json`), session);
    return this.loadSession(session.id);
  }

  async launch(options = {}) {
    if (this.status === 'live' || this.status === 'launching' || this.status === 'stopping') throw new Error('A browser session is already running.');
    const browser = options.browser === 'chrome' ? 'chrome' : 'helium';
    const executable = options.executable || detectBrowsers().find((item) => item.id === browser)?.path;
    if (!executable || !fs.existsSync(executable)) throw new Error(`${browser === 'helium' ? 'Helium' : 'Chrome'} was not found. Choose its executable in the launch settings.`);
    const url = validStartUrl(options.url);
    this.lastError = null;
    this.closingBrowser = false;
    this.launchCancelled = false;
    this.lastCompanionSnapshotAt = 0;
    this.status = 'launching';
    this.publish();
    const sessionId = /^[a-f0-9-]{36}$/.test(options.sessionId || '') ? options.sessionId : randomUUID();
    const profile = path.join(this.dataDir, 'profiles', sessionId);
    let sourceProfile = /^[a-f0-9-]{36}$/.test(options.profileSourceSessionId || '')
      ? path.join(this.dataDir, 'profiles', options.profileSourceSessionId)
      : null;
    if ((!sourceProfile || !fs.existsSync(sourceProfile)) && ['chrome', 'helium'].includes(options.profileSourceBrowser)) {
      sourceProfile = path.join(this.dataDir, 'profiles', options.profileSourceBrowser);
    }
    let launchError;
    let exited = false;
    try {
      await this.startGroupBridge();
      const profileCopySkipped = [];
      if (this.ioWorker) {
        const copyResult = await this.ioWorker.copyBrowserDataDir(sourceProfile, profile);
        if (copyResult?.skipped?.length) profileCopySkipped.push(...copyResult.skipped);
      } else {
        copyBrowserDataDir(sourceProfile, profile, (entry) => profileCopySkipped.push(entry));
      }
      if (this.launchCancelled) throw new Error('Browser launch cancelled.');
      const runtimeExtensionPath = path.join(profile, 'tabline-companion');
      fs.rmSync(runtimeExtensionPath, { recursive: true, force: true });
      fs.cpSync(this.extensionPath, runtimeExtensionPath, { recursive: true });
      const extensionOrigin = this.bridgeOrigin();
      for (const file of ['background.js', 'popup.js']) {
        const full = path.join(runtimeExtensionPath, file);
        let code = fs.readFileSync(full, 'utf8').replaceAll('http://127.0.0.1:17637', extensionOrigin);
        // A cloned profile may remember the previous session's bridge. A mirror
        // has an embedded address and must never switch back to that stale one.
        if (file === 'background.js') code = code.replace('await refreshBridge();', '');
        fs.writeFileSync(full, code);
      }
      // Port 0 (and --enable-automation) puts Chrome in automation mode, which
      // displays an infobar and can prevent Google account sign-in.
      const debugPort = await availableDebugPort();
      const loadOverPipe = browser === 'chrome';
      this.mirrorCompanionManaged = true;
      const child = spawn(executable, [
        `--remote-debugging-port=${debugPort}`, '--remote-debugging-address=127.0.0.1',
        `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
        '--disable-background-mode', '--new-window',
        '--enable-extensions', `--load-extension=${runtimeExtensionPath}`,
        ...(loadOverPipe ? ['--remote-debugging-pipe', '--enable-unsafe-extension-debugging'] : []),
        ...(process.env.TABLINE_BROWSER_LOG ? ['--enable-logging=stderr', '--vmodule=extensions*=2'] : []),
        url,
      ], { stdio: loadOverPipe ? ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] : process.env.TABLINE_BROWSER_LOG ? 'inherit' : 'ignore', windowsHide: false });
      this.process = child;
      child.once('error', (error) => { launchError = error; });
      child.once('exit', () => { exited = true; if (this.process === child && (this.status === 'live' || this.status === 'stopping')) this.finish(); });
      let endpoint;
      for (let attempt = 0; attempt < 100; attempt++) {
        if (this.launchCancelled) throw new Error('Browser launch cancelled.');
        if (launchError) throw launchError;
        if (exited) throw new Error('The browser exited before debugging was ready. Check the executable and close any browser using the Tabline profile.');
        try {
          const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`, { signal: AbortSignal.timeout(500) });
          if (response.ok) {
            const candidate = new URL((await response.json()).webSocketDebuggerUrl);
            if (candidate.protocol === 'ws:' && candidate.hostname === '127.0.0.1' && candidate.port === String(debugPort) && candidate.pathname.startsWith('/devtools/browser/')) {
              this.debugPort = debugPort;
              endpoint = candidate.href;
            }
          }
          if (endpoint) break;
        } catch {}
        await delay(150);
      }
      if (!endpoint) throw new Error('The browser did not expose a debug connection within 15 seconds.');
      this.client = new CDP(endpoint);
      await this.client.connect();
      this.exactTabTargets.clear();
      this.pendingTabSources.clear();
      this.explicitOpeners.clear();
      this.snapshotSequences.clear();
      this.session = { id: sessionId, name: options.name?.trim().slice(0, 80) || 'Untitled session', browser, startedAt: Date.now(), endedAt: null, browserDataDir: sessionId, profileSourceSessionId: options.profileSourceSessionId || null, profileCopySkipped, activityHistory: [], tabs: [] };
      await this.startTracking();
      if (loadOverPipe) {
        const { id } = await require('./extension-loader.cjs').loadCompanion(child, runtimeExtensionPath);
        const page = this.session.tabs.find((tab) => !tab.closedAt);
        const { sessionId: workerSession } = await this.client.send('Target.attachToTarget', { targetId: page.id, flatten: true });
        try {
          await this.client.send('ServiceWorker.enable', {}, workerSession);
          await this.client.send('ServiceWorker.startWorker', { scopeURL: `chrome-extension://${id}/` }, workerSession);
        } finally { await this.client.send('Target.detachFromTarget', { sessionId: workerSession }).catch(() => {}); }
      }
      return this.snapshot();
    } catch (error) {
      this.client?.close();
      this.process?.kill();
      this.finish();
      this.status = 'error';
      this.lastError = error.message;
      this.publish();
      throw error;
    }
  }

  async attach(options, endpoint) {
    this.status = 'launching';
    this.lastError = null;
    this.launchCancelled = false;
    this.closingBrowser = false;
    this.debugPort = Number(new URL(endpoint).port);
    this.publish();
    try {
      await this.startGroupBridge();
      this.client = new CDP(endpoint);
      await this.client.connect({ timeout: 60000 });
      if (this.launchCancelled) throw new Error('Connection cancelled.');
      this.session = { id: options.sessionId || randomUUID(), name: options.name?.trim().slice(0, 80) || 'Active browser session', browser: options.browser === 'chrome' ? 'chrome' : 'helium', connectionMode: 'attached', startedAt: Date.now(), endedAt: null, activityHistory: [], tabs: [] };
      await this.startTracking();
      return this.snapshot();
    } catch (error) {
      this.finish();
      this.status = 'error';
      this.lastError = `Could not connect to the active browser. Enable remote debugging and click Allow in your browser, then try again. ${error.message}`;
      this.publish();
      const connectionError = new Error(this.lastError);
      connectionError.code = 'DEBUGGING_CONNECTION_FAILED';
      throw connectionError;
    }
  }

  async startTracking() {
    this.exactTabTargets.clear();
    this.tabIdsByTarget.clear();
    this.targetIdsByTab.clear();
    this.pendingTabSources.clear();
    this.explicitOpeners.clear();
    this.snapshotSequences.clear();
    this.lastActivityObservedAt = 0;
    let discoveryReady = false;
    this.client.on('Target.targetCreated', ({ targetInfo }) => this.onTarget(targetInfo, { created: discoveryReady }));
    this.client.on('Target.targetInfoChanged', ({ targetInfo }) => this.onTarget(targetInfo));
    this.client.on('Target.targetDestroyed', ({ targetId }) => {
      const tabId = this.tabIdForTarget(targetId);
      if (this.targetIdForTab(tabId) !== targetId) return;
      const tab = this.session?.tabs.find((item) => item.id === tabId);
      if (tab && !tab.closedAt) { tab.closedAt = Date.now(); if (!this.closingBrowser) tab.openAtEnd = false; this.publish(); }
      clearTimeout(this.captureTimers.get(tabId));
      this.captureTimers.delete(tabId);
    });
    this.client.on('disconnect', () => this.finish());
    this.status = 'live';
    await this.client.send('Target.setDiscoverTargets', { discover: true });
    const { targetInfos } = await this.client.send('Target.getTargets');
    if (this.status !== 'live' || !this.client) throw new Error('Browser disconnected while starting tracking.');
    targetInfos.forEach((info) => this.onTarget(info));
    discoveryReady = true;
    this.interval = setInterval(() => this.captureAll(), 60000);
    this.locationInterval = setInterval(() => this.refreshAllTargetLocations().catch(() => {}), 1000);
    if (this.session.connectionMode !== 'attached') this.inactivityInterval = setInterval(() => this.checkInactiveTabs().catch(() => {}), 1000);
    this.activityInterval = setInterval(() => this.refreshActivityFromCdp().catch(() => {}), 1000);
    await this.refreshAllTargetLocations();
    this.refreshActivityFromCdp().catch(() => {});
    this.publish();
  }

  onTarget(info, { created = false } = {}) {
    if (!this.session) return;
    if (info.type === 'service_worker' && /^chrome-extension:\/\/[^/]+\/background\.js$/.test(info.url || '')) {
      // Attaching and detaching while a newly installed MV3 worker starts can
      // stop it before its startup code runs. Managed mirrors embed the address.
      if (!this.mirrorCompanionManaged) this.configureCompanion(info.targetId).catch(() => {});
      return;
    }
    const tabId = this.tabIdForTarget(info.targetId);
    if (this.targetIdForTab(tabId) !== info.targetId) return;
    info = { ...info, targetId: tabId, openerId: this.tabIdForTarget(info.openerId) };
    if (info.type === 'page' && info.url?.startsWith('chrome-extension://')) {
      const index = this.session.tabs.findIndex((item) => item.id === info.targetId);
      if (index >= 0) { this.session.tabs.splice(index, 1); this.publish(); }
      return;
    }
    const previous = this.session.tabs.find((tab) => tab.id === info.targetId);
    // Capture the last observed focus before inserting the new target. Never
    // infer ancestry for initial discovery, restored history, or later updates.
    const focused = created && !previous ? this.session.tabs.filter((tab) => tab.focused && tab.active && !tab.closedAt) : [];
    const inferredParent = focused.length === 1 && Date.now() - (this.lastActivityObservedAt || 0) <= 4000 ? focused[0] : null;
    const frozenEntry = this.entryForUrl(info.url);
    const previousFrozenEntry = this.entryForTab(previous);
    const shouldCapture = !frozenEntry && !previous?.discarded && (!previous || previous.url !== info.url || previous.title !== info.title) && !previous?.inactiveScreenshotAt;
    const tab = upsertTarget(this.session, info);
    if (!tab) return;
    if (!tab.openerId && inferredParent && inferredParent.id !== tab.id) {
      tab.openerId = inferredParent.id;
      tab.openerSource = 'focused-tab';
    }
    this.resolveTabSources();
    if (this.explicitOpeners.has(tab.id)) {
      tab.openerId = this.explicitOpeners.get(tab.id).openerId;
      tab.openerSource = 'navigation';
    }
    if (frozenEntry) {
      tab.frozen = true;
      tab.frozenSlug = frozenEntry.slug;
      tab.originalUrl = frozenEntry.originalUrl;
      tab.title = frozenEntry.title || tab.title;
      if (isFavicon(frozenEntry.favicon)) tab.favicon = frozenEntry.favicon;
      if (frozenEntry.screenshot) {
        tab.thumbnail = frozenEntry.screenshot;
        tab.thumbnailAt = frozenEntry.updatedAt || frozenEntry.createdAt;
      }
    } else if (previousFrozenEntry && previous?.frozen && info.url !== this.freezerUrl(previousFrozenEntry.slug)) {
      previousFrozenEntry.active = false;
      tab.frozen = false;
      tab.frozenSlug = null;
      tab.originalUrl = null;
      this.persistFreezer();
    }
    this.refreshTargetLocation(tab).then(() => this.publish()).catch(() => {});
    this.publish();
    // Avoid repainting the page the user is currently viewing.
    if (shouldCapture && (!tab.active || !tab.thumbnail)) {
      clearTimeout(this.captureTimers.get(tab.id));
      this.captureTimers.set(tab.id, setTimeout(() => {
        this.captureTimers.delete(tab.id);
        if (!tab.active || !tab.thumbnail) this.capture(tab.id).catch(() => {});
      }, 1600));
    }
  }

  async configureCompanion(targetId) {
    const client = this.client;
    const origin = this.bridgeOrigin();
    if (!client || !origin || this.companionTargets.has(targetId)) return;
    this.companionTargets.add(targetId);
    let sessionId;
    try {
      ({ sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true }));
      const result = await client.send('Runtime.evaluate', {
        expression: `(async () => { if (chrome.runtime.getManifest().name !== 'Tabline companion' || !chrome.storage?.local) return false; await chrome.storage.local.set({ tablineBridgeOrigin: ${JSON.stringify(origin)} }); return true; })()`,
        awaitPromise: true, returnByValue: true,
      }, sessionId);
      if (result.exceptionDetails || result.result?.value !== true) this.companionTargets.delete(targetId);
    } catch { this.companionTargets.delete(targetId); }
    finally { if (sessionId) await client.send('Target.detachFromTarget', { sessionId }).catch(() => {}); }
  }

  frozenPage(entry) {
    const screenshot = typeof entry.screenshot === 'string' && entry.screenshot.startsWith('data:image/') ? entry.screenshot : '';
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(entry.title || 'Frozen tab')}</title>${isFavicon(entry.favicon) ? `<link rel="icon" href="${entry.favicon}">` : ''}<style>*{box-sizing:border-box}html,body{margin:0;min-height:100%;background:#f5f1ea;color:#2b302f;font-family:Inter,Segoe UI,Arial,sans-serif}body{padding:40px 28px 130px}.shell{max-width:1120px;margin:auto}.eyebrow{font-size:11px;letter-spacing:2px;color:#887968;font-weight:700}.heading{display:flex;align-items:flex-start;justify-content:space-between;gap:24px;margin:10px 0 26px}.heading h1{font-size:clamp(22px,4vw,42px);line-height:1.08;letter-spacing:-1.5px;margin:0;max-width:800px}.url{color:#887968;font-size:13px;word-break:break-all;margin-top:10px}.preview{background:#fff;border:1px solid #e2d9cd;border-radius:16px;padding:12px;box-shadow:0 20px 55px #654d3317}.preview img{display:block;width:100%;height:auto;border-radius:9px}.empty{min-height:300px;display:grid;place-items:center;color:#887968}.return{position:fixed;z-index:2;left:50%;bottom:24px;transform:translateX(-50%);border:1px solid #3f554c;background:#314840;color:#f6f4ed;border-radius:999px;padding:15px 24px;font:600 15px Segoe UI,Arial,sans-serif;box-shadow:0 12px 30px #31484042;cursor:pointer}.return:hover{background:#253a33}.return:disabled{opacity:.6;cursor:wait}@media(max-width:600px){body{padding:24px 14px 112px}.heading{display:block}.url{font-size:11px}.return{width:calc(100% - 28px);bottom:14px}}</style></head><body><main class="shell"><div class="eyebrow">TABLINE SNAPSHOT</div><div class="heading"><div><h1>${escapeHtml(entry.title || 'Frozen tab')}</h1><div class="url">${escapeHtml(entry.originalUrl)}</div></div></div><div class="preview">${screenshot ? `<img src="${screenshot}" alt="Screenshot of ${escapeHtml(entry.title || 'the frozen tab')}">` : '<div class="empty">No screenshot was available for this tab.</div>'}</div></main><button class="return" id="return">Return to original page</button><script>const button=document.getElementById('return');button.addEventListener('click',async()=>{button.disabled=true;button.textContent='Returning...';try{const response=await fetch('/unfreeze/${encodeURIComponent(entry.slug)}',{method:'POST'});if(!response.ok)throw new Error('Unable to restore this tab');const result=await response.json();location.href=result.originalUrl}catch(error){button.disabled=false;button.textContent=error.message}});</script></body></html>`;
  }

  async startGroupBridge() {
    if (this.groupBridge) return;
    this.groupToken = randomUUID();
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
    const sendJson = (response, status, value) => { response.writeHead(status, { ...headers, 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
    const readJson = (request) => new Promise((resolve, reject) => {
      let body = '';
      request.on('data', (chunk) => { body += chunk; if (body.length > 1024 * 1024) reject(new Error('Request too large')); });
      request.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('Invalid JSON')); } });
      request.on('error', reject);
    });
    this.groupBridge = http.createServer(async (request, response) => {
      if (request.method === 'OPTIONS') { response.writeHead(204, headers); response.end(); return; }
      try {
        if (request.method === 'GET' && request.url === '/mirror') {
          sendJson(response, this.mirrorPlan && this.status === 'live' ? 200 : 204, this.mirrorPlan ? { ...this.mirrorPlan, adoptExisting: !!this.mirrorRoom } : null); return;
        }
        if (request.method === 'GET' && request.url === '/restore') {
          if (!this.pendingRestore || this.pendingRestore.delivered) { response.writeHead(204, headers); response.end(); return; }
          this.pendingRestore.delivered = true;
          sendJson(response, 200, this.pendingRestore.plan);
          return;
        }
        const frozenMatch = request.url?.match(/^\/s\/([^/?#]+)$/);
        if (request.method === 'GET' && frozenMatch) {
          const entry = this.entryForSlug(decodeURIComponent(frozenMatch[1]));
          if (!entry) { response.writeHead(404, headers); response.end('Frozen page not found'); return; }
          response.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          response.end(this.frozenPage(entry));
          return;
        }
        const unfreezeMatch = request.url?.match(/^\/unfreeze\/([^/?#]+)$/);
        if (request.method === 'POST' && unfreezeMatch) { sendJson(response, 200, this.unfreezeSlug(decodeURIComponent(unfreezeMatch[1]))); return; }
        if (request.method !== 'POST') { response.writeHead(404, headers); response.end(); return; }
        const message = await readJson(request);
        if (request.url === '/mirror-sync') {
          if (!this.mirrorSync || !this.mirrorPlan) throw new Error('Two-way mirror is paused.');
          for (const window of message.observed?.windows || []) {
            const tab = this.session.tabs.find((item) => !item.closedAt && item.extensionWindowId === window.extensionWindowId);
            if (tab && Number.isInteger(tab.desktopIndex)) window.desktopIndex = tab.desktopIndex;
          }
          sendJson(response, 200, await this.mirrorSync(message));
        } else if (request.url === '/mirror-result') {
          await this.applyMirrorDesktops(message);
          sendJson(response, 200, { ok: true, desktops: Object.fromEntries((message.windows || []).map((window) => [window.sourceWindowId, this.session.tabs.find((tab) => !tab.closedAt && tab.extensionWindowId === window.extensionWindowId)?.desktopIndex ?? null])) });
        } else if (request.url === '/restore-result') {
          this.restoreResolve?.(message);
          this.restoreResolve = null;
          response.writeHead(204, headers); response.end();
        } else if (request.url === '/tab-sources') {
          sendJson(response, 200, this.onTabSources(message));
        } else if (request.url === '/tab-groups') {
          this.onTabSnapshot(message);
          response.writeHead(204, headers); response.end();
        } else if (request.url === '/tab-favicons') {
          sendJson(response, 200, this.onTabFavicons(message.icons));
        } else if (request.url === '/extension/status') {
          sendJson(response, 200, this.freezerStatus(message));
        } else if (request.url === '/extension/freezing-settings') {
          sendJson(response, 200, this.setFreezingEnabled(message.enabled));
        } else if (request.url === '/extension/freeze') {
          sendJson(response, 200, await this.freezeTab(message));
        } else if (request.url === '/extension/freeze-all') {
          sendJson(response, 200, await this.freezeAllTabs(Array.isArray(message.tabs) ? message.tabs : [], message.exclude));
        } else if (request.url === '/extension/close') {
          await this.closeTabByInfo(message);
          sendJson(response, 200, { closed: true });
        } else if (request.url === '/extension/whitelist') {
          sendJson(response, 200, this.setWhitelist(message, message.enabled !== false));
        } else if (request.url === '/extension/unfreeze') {
          sendJson(response, 200, this.unfreezeTab(message));
        } else {
          response.writeHead(404, headers); response.end();
        }
      } catch (error) { sendJson(response, 400, { error: error.message || 'Request failed' }); }
    });
    await new Promise((resolve, reject) => { this.groupBridge.once('error', reject); this.groupBridge.listen(0, '127.0.0.1', resolve); });
    this.bridgePort = this.groupBridge.address().port;
  }

  tabIdForTarget(targetId) { return this.tabIdsByTarget.get(targetId) || targetId; }
  targetIdForTab(tabId) { return this.targetIdsByTab.get(tabId) || tabId; }

  rememberTabTarget(tabId, targetId) {
    if (Number.isSafeInteger(tabId) && tabId >= 0 && typeof targetId === 'string' && targetId.length > 0 && targetId.length <= 256) {
      // Only debugger-provided bindings enter this map, never URL-derived metadata.
      if (!this.exactTabTargets.has(tabId)) this.exactTabTargets.set(tabId, this.tabIdForTarget(targetId));
    }
  }

  reconcileDiscardedTab(info) {
    if (!info.discarded || typeof info.targetId !== 'string' || !info.targetId || !Number.isSafeInteger(info.tabId) || !Number.isSafeInteger(info.replacesTabId)) return;
    const tabs = this.session.tabs;
    const previousId = this.exactTabTargets.get(info.replacesTabId);
    const previous = tabs.find((tab) => tab.id === previousId || tab.extensionTabId === info.replacesTabId);
    if (!previous || previous.url !== info.url || previous.id === this.tabIdForTarget(info.targetId)) return;
    const replacement = tabs.find((tab) => tab.id === info.targetId);
    this.tabIdsByTarget.set(info.targetId, previous.id);
    this.targetIdsByTab.set(previous.id, info.targetId);
    this.exactTabTargets.set(info.tabId, previous.id);
    previous.closedAt = null;
    previous.openAtEnd = true;
    previous.discarded = true;
    for (const id of [previous.id, info.targetId]) {
      clearTimeout(this.captureTimers.get(id));
      this.captureTimers.delete(id);
    }
    if (!replacement) return;
    tabs.splice(tabs.indexOf(replacement), 1);
    for (const tab of tabs) if (tab.openerId === replacement.id) tab.openerId = previous.id;
    for (const entry of this.session.activityHistory || []) {
      for (const window of entry.windows) if (window.tabId === replacement.id) window.tabId = previous.id;
    }
    for (const [id, opener] of this.explicitOpeners) {
      if (opener.openerId === replacement.id) this.explicitOpeners.set(id, { ...opener, openerId: previous.id });
    }
    this.explicitOpeners.delete(replacement.id);
  }

  onTabSources(message) {
    if (!message || !Array.isArray(message.relationships) || message.relationships.length > 1000) throw new Error('Invalid tab relationships');
    for (const event of message.relationships) {
      if (!event || !Number.isSafeInteger(event.tabId) || event.tabId < 0 || !Number.isSafeInteger(event.sourceTabId) || event.sourceTabId < 0 || event.tabId === event.sourceTabId || !Number.isFinite(event.timeStamp) || event.timeStamp < 0) throw new Error('Invalid tab relationship');
      for (const key of ['targetId', 'sourceTargetId']) if (event[key] !== undefined && (typeof event[key] !== 'string' || !event[key] || event[key].length > 256)) throw new Error('Invalid target binding');
    }
    if (!this.session || this.session.endedAt) return { acknowledged: [] };
    for (const event of message.relationships) {
      this.rememberTabTarget(event.tabId, event.targetId);
      this.rememberTabTarget(event.sourceTabId, event.sourceTargetId);
      const previous = this.pendingTabSources.get(event.tabId);
      if (!previous) this.pendingTabSources.set(event.tabId, { ...event, receivedAt: Date.now() });
    }
    this.resolveTabSources();
    this.publish();
    return { acknowledged: message.relationships.filter((event) => {
      const applied = this.explicitOpeners.get(this.exactTabTargets.get(event.tabId));
      return applied && applied.sourceTabId === event.sourceTabId && applied.timeStamp === event.timeStamp;
    }).map((event) => ({ tabId: event.tabId, sourceTabId: event.sourceTabId, timeStamp: event.timeStamp })) };
  }

  resolveTabSources() {
    if (!this.session) return;
    for (const [tabId, event] of this.pendingTabSources) {
      if (Date.now() - event.receivedAt > 300000) { this.pendingTabSources.delete(tabId); continue; }
      const targetId = this.exactTabTargets.get(tabId);
      const sourceId = this.exactTabTargets.get(event.sourceTabId);
      const child = this.session.tabs.find((tab) => tab.id === targetId);
      const parent = this.session.tabs.find((tab) => tab.id === sourceId);
      if (!child || !parent || child === parent) continue;
      // Creation is immutable. Late metadata must not reparent an explicit link.
      if (!this.explicitOpeners.has(targetId)) {
        this.explicitOpeners.set(targetId, { openerId: sourceId, sourceTabId: event.sourceTabId, timeStamp: event.timeStamp });
        child.openerId = sourceId;
        child.openerSource = 'navigation';
      }
      this.pendingTabSources.delete(tabId);
    }
  }

  onTabSnapshot(message) {
    if (!this.session || !Array.isArray(message.tabs)) return;
    if (message.mirrorProtocol === 2) this.companionMirrorProtocol = 2;
    const source = typeof message.source === 'string' ? message.source : 'legacy';
    if (Number.isInteger(message.sequence)) {
      if (message.sequence <= (this.snapshotSequences.get(source) || 0)) return;
      this.snapshotSequences.set(source, message.sequence);
    }
    for (const info of message.tabs) {
      this.reconcileDiscardedTab(info);
      this.rememberTabTarget(info.tabId, info.targetId);
    }
    this.resolveTabSources();
    for (const info of message.tabs) this.onGroupInfo(info, false);
    if (!Object.hasOwn(message, 'focusedWindowId')) { this.publish(); return; }
    const openTabs = this.session.tabs.filter((tab) => !tab.closedAt);
    const resolveWindowId = (extensionWindowId) => openTabs.find((tab) => tab.extensionWindowId === extensionWindowId)?.windowId || String(extensionWindowId);
    const windows = [...new Set(message.tabs.map((info) => info.windowId).filter(Number.isInteger))].map((extensionWindowId) => ({
      windowId: resolveWindowId(extensionWindowId),
      tabId: openTabs.find((tab) => tab.extensionWindowId === extensionWindowId && message.tabs.some((info) => info.active && info.tabId === tab.extensionTabId))?.id || null,
    }));
    const focusedWindowId = Number.isInteger(message.focusedWindowId) ? resolveWindowId(message.focusedWindowId) : null;
    this.lastCompanionSnapshotAt = Date.now();
    this.recordActivity(windows, focusedWindowId);
  }

  onTabFavicons(icons) {
    const acknowledged = [];
    if (!this.session || !Array.isArray(icons)) return { acknowledged };
    let changed = false;
    for (const icon of icons.slice(0, 24)) {
      if (!icon?.targetId || !isFavicon(icon.favicon)) continue;
      const tab = this.session.tabs.find((item) => item.id === this.tabIdForTarget(icon.targetId) && !item.closedAt);
      if (!tab || tab.frozen || tab.discarded || tab.url !== icon.url || !freezableUrl(tab.url, this.bridgeOrigin())) continue;
      if (tab.favicon !== icon.favicon) {
        tab.favicon = icon.favicon;
        changed = true;
      }
      acknowledged.push(icon.targetId);
    }
    if (changed) this.publish();
    return { acknowledged };
  }

  recordActivity(windows, focusedWindowId) {
    if (!this.session) return;
    const now = Date.now();
    this.lastActivityObservedAt = now;
    const ordered = windows.filter((window) => window.windowId).sort((a, b) => a.windowId.localeCompare(b.windowId));
    const activeIds = new Set(ordered.map((window) => window.tabId).filter(Boolean));
    for (const tab of this.session.tabs.filter((item) => !item.closedAt)) {
      const wasActive = !!tab.active;
      tab.active = activeIds.has(tab.id);
      tab.focused = tab.active && focusedWindowId !== null && tab.windowId === focusedWindowId;
      if (tab.active) {
        if (!wasActive || !tab.lastActiveAt) tab.lastActiveAt = now;
        tab.inactiveScreenshotAt = null;
        if (tab.thumbnail) {
          clearTimeout(this.captureTimers.get(tab.id));
          this.captureTimers.delete(tab.id);
        }
      } else if (!tab.lastActiveAt) tab.lastActiveAt = now;
    }
    const history = this.session.activityHistory ||= [];
    const last = history.at(-1);
    if (!last || last.focusedWindowId !== focusedWindowId || JSON.stringify(last.windows) !== JSON.stringify(ordered)) {
      history.push({ at: now, focusedWindowId, windows: ordered });
    }
    this.publish();
  }

  async refreshActivityFromCdp() {
    if (this.activityBusy || this.status !== 'live' || !this.session || !this.client || Date.now() - this.lastCompanionSnapshotAt < 4000) return;
    this.activityBusy = true;
    const client = this.client;
    try {
      const observations = [];
      const tabs = this.session.tabs.filter((tab) => !tab.closedAt && !tab.discarded && tab.windowId);
      // Sleeping renderers may never answer Runtime.evaluate. Keep focus probes
      // short and publish each batch instead of waiting for the entire browser.
      const probeOptions = { timeout: 300 };
      for (let index = 0; index < tabs.length; index += 16) {
        const batch = await Promise.all(tabs.slice(index, index + 16).map(async (tab) => {
          let sessionId;
          try {
            ({ sessionId } = await client.send('Target.attachToTarget', { targetId: this.targetIdForTab(tab.id), flatten: true }, undefined, probeOptions));
            const result = await client.send('Runtime.evaluate', { expression: '({ visible: document.visibilityState === "visible", focused: document.hasFocus() })', returnByValue: true }, sessionId, probeOptions);
            const value = result.result?.value;
            return value && typeof value.visible === 'boolean' && typeof value.focused === 'boolean' ? { tab, ...value } : null;
          } catch { return null; }
          finally { if (sessionId) await client.send('Target.detachFromTarget', { sessionId }, undefined, probeOptions).catch(() => {}); }
        }));
        observations.push(...batch.filter(Boolean));
        if (!observations.length || this.status !== 'live' || this.client !== client || Date.now() - this.lastCompanionSnapshotAt < 4000) continue;
        const observedIds = new Set(observations.map((item) => item.tab.id));
        const previousFocused = tabs.find((tab) => tab.focused && !observedIds.has(tab.id));
        const windows = [...new Set(tabs.map((tab) => tab.windowId))].map((windowId) => ({
          windowId,
          tabId: (observations.find((item) => item.tab.windowId === windowId && item.focused) || observations.find((item) => item.tab.windowId === windowId && item.visible))?.tab.id
            || tabs.find((tab) => tab.windowId === windowId && tab.active && !observedIds.has(tab.id))?.id || null,
        }));
        const focusedWindowId = observations.find((item) => item.focused)?.tab.windowId || previousFocused?.windowId || null;
        this.recordActivity(windows, focusedWindowId);
      }
    } finally { this.activityBusy = false; }
  }

  onGroupInfo(info, publish = true) {
    const tabs = this.session?.tabs || [];
    const unique = (candidates) => candidates.length === 1 ? candidates[0] : null;
    // A supplied target ID is authoritative even before CDP discovers it.
    // Never apply that target's metadata to another tab sharing its URL.
    const tab = info.targetId ? tabs.find((item) => item.id === this.tabIdForTarget(info.targetId)) : (
      unique(tabs.filter((item) => item.windowId === String(info.windowId) && item.url === info.url && item.title === info.title))
      || unique(tabs.filter((item) => item.windowId === String(info.windowId) && item.url === info.url))
      || unique(tabs.filter((item) => item.url === info.url && item.title === info.title))
      || unique(tabs.filter((item) => item.url === info.url)));
    if (!tab) return;
    if (typeof info.discarded === 'boolean' && !!tab.discarded !== info.discarded) {
      tab.discarded = info.discarded;
      if (tab.discarded) {
        clearTimeout(this.captureTimers.get(tab.id));
        this.captureTimers.delete(tab.id);
      }
    }
    const groupId = Number.isInteger(info.groupId) && info.groupId >= 0 ? info.groupId : null;
    const changed = tab.groupId !== groupId || tab.groupTitle !== (info.groupTitle || null) || tab.groupColor !== (info.groupColor || null) || tab.groupCollapsed !== (info.groupCollapsed || false);
    const orderChanged = Number.isInteger(info.index) && (tab.tabIndex !== info.index || tab.extensionWindowId !== info.windowId);
    const now = Date.now();
    const wasActive = tab.active === true;
    const nextActive = typeof info.active === 'boolean' ? info.active : wasActive;
    tab.extensionTabId = Number.isInteger(info.tabId) ? info.tabId : tab.extensionTabId ?? null;
    tab.extensionWindowId = Number.isInteger(info.windowId) ? info.windowId : tab.extensionWindowId ?? null;
    tab.tabIndex = Number.isInteger(info.index) ? info.index : tab.tabIndex ?? null;
    tab.pinned = typeof info.pinned === 'boolean' ? info.pinned : !!tab.pinned;
    tab.active = nextActive;
    tab.focused = typeof info.focused === 'boolean' ? info.focused : !!tab.focused;
    if (nextActive) {
      if (!wasActive || !tab.lastActiveAt) tab.lastActiveAt = now;
      tab.inactiveScreenshotAt = null;
      if (tab.thumbnail) {
        clearTimeout(this.captureTimers.get(tab.id));
        this.captureTimers.delete(tab.id);
      }
    } else if (!nextActive && !tab.lastActiveAt) tab.lastActiveAt = now;
    if (!tab.orderHistory) tab.orderHistory = [];
    if (orderChanged) tab.orderHistory.push({ windowId: tab.extensionWindowId, index: tab.tabIndex, at: Date.now() });
    tab.groupId = groupId;
    tab.groupTitle = groupId === null ? null : info.groupTitle || null;
    tab.groupColor = groupId === null ? null : info.groupColor || null;
    tab.groupCollapsed = groupId === null ? false : !!info.groupCollapsed;
    if (!tab.groupHistory) tab.groupHistory = [];
    if (changed) {
      tab.groupHistory.push({ groupId, title: tab.groupTitle, color: tab.groupColor, at: Date.now() });
    }
    if (publish) this.publish();
  }

  async freezeTab(tabInfo, options = {}) {
    if (!this.freezingEnabled()) throw new Error('Freezing is disabled. Enable it in the Tabline extension to freeze tabs.');
    if (this.status !== 'live' || !this.session) throw new Error('Start a browser session before freezing tabs.');
    const session = this.session;
    const tab = this.tabForExtensionInfo(tabInfo);
    if (!tab || tab.closedAt) throw new Error('This tab is no longer open.');
    if (tab.discarded) return { tabId: tab.extensionTabId, targetId: tab.id, skipped: 'The browser has already discarded this tab.' };
    const url = tab.url;
    const currentEntry = this.entryForTab(tab);
    if (currentEntry && currentEntry.active && tab.url === this.freezerUrl(currentEntry.slug)) return { tabId: tab.extensionTabId, targetId: tab.id, shortUrl: this.freezerUrl(currentEntry.slug), slug: currentEntry.slug, frozen: true };
    const originalUrl = currentEntry?.originalUrl || tab.originalUrl || tab.url;
    if (!freezableUrl(originalUrl, this.bridgeOrigin())) return { tabId: tab.extensionTabId, targetId: tab.id, skipped: 'This tab does not contain a web page.' };
    if (this.isWhitelisted(originalUrl)) return { tabId: tab.extensionTabId, targetId: tab.id, skipped: 'This tab is whitelisted.' };
    clearTimeout(this.captureTimers.get(tab.id));
    this.captureTimers.delete(tab.id);
    const screenshot = options.capture === false ? tab.thumbnail || null : await this.capture(tab.id).catch(() => tab.thumbnail || null);
    if (!this.freezingEnabled()) throw new Error('Freezing is disabled.');
    if (tab.closedAt || this.session !== session || this.status !== 'live' || tab.url !== url) throw new Error('This tab changed while its screenshot was being captured.');
    let entry = currentEntry || this.freezer.entries.find((item) => !item.active && item.targetId === tab.id && item.originalUrl === originalUrl);
    if (!entry) {
      let slug;
      do { slug = randomUUID().replaceAll('-', '').slice(0, 10); } while (this.entryForSlug(slug));
      entry = { slug, originalUrl, title: tab.title || originalUrl, screenshot, createdAt: Date.now(), updatedAt: Date.now(), targetId: tab.id, extensionTabId: tab.extensionTabId ?? null, extensionWindowId: tab.extensionWindowId ?? null, active: true };
      this.freezer.entries.push(entry);
    } else {
      entry.originalUrl = originalUrl;
      entry.title = tab.title || entry.title || originalUrl;
      entry.screenshot = screenshot || entry.screenshot || null;
      entry.updatedAt = Date.now();
      entry.targetId = tab.id;
      entry.extensionTabId = tab.extensionTabId ?? entry.extensionTabId ?? null;
      entry.extensionWindowId = tab.extensionWindowId ?? entry.extensionWindowId ?? null;
      entry.active = true;
    }
    if (isFavicon(tab.favicon)) entry.favicon = tab.favicon;
    this.persistFreezer();
    this.publish();
    return { tabId: tab.extensionTabId, targetId: tab.id, shortUrl: this.freezerUrl(entry.slug), slug: entry.slug, frozen: true };
  }

  async freezeTabById(id) {
    if (this.session?.connectionMode === 'attached') throw new Error('Tab freezing is available in sessions launched by Tabline.');
    const result = await this.freezeTab({ targetId: id });
    if (result.shortUrl) await this.navigateTab(id, result.shortUrl);
    return result;
  }

  unfreezeSlug(slug) {
    const entry = this.entryForSlug(slug);
    if (!entry) throw new Error('This frozen page is no longer available.');
    entry.active = false;
    const tab = this.session?.tabs.find((item) => item.id === entry.targetId || item.frozenSlug === slug);
    if (tab) {
      tab.frozen = false;
      tab.frozenSlug = null;
      tab.originalUrl = null;
    }
    this.persistFreezer();
    this.publish();
    return { originalUrl: entry.originalUrl, slug: entry.slug };
  }

  unfreezeTab(tabInfo) {
    const tab = this.tabForExtensionInfo(tabInfo);
    const entry = this.entryForTab(tab) || this.entryForUrl(tab?.url);
    if (!entry) throw new Error('This tab is not frozen.');
    return this.unfreezeSlug(entry.slug);
  }

  async unfreezeTabById(id) {
    const result = this.unfreezeTab({ targetId: id });
    if (result.originalUrl) await this.navigateTab(id, result.originalUrl);
    return result;
  }

  async closeTabByInfo(info) {
    const tab = this.tabForExtensionInfo(info);
    if (!tab || tab.closedAt) throw new Error('This tab is no longer open.');
    return this.closeTab(tab.id);
  }

  freezerStatus(tabInfo) {
    const tab = this.tabForExtensionInfo(tabInfo);
    const entry = this.entryForTab(tab) || this.entryForUrl(tab?.url);
    const originalUrl = entry?.originalUrl || tab?.originalUrl || tab?.url || '';
    const currentUrl = tabInfo.url || tab?.url;
    return { freezingEnabled: this.freezingEnabled(), frozen: !!entry?.active && (tab?.frozen || currentUrl === this.freezerUrl(entry.slug)), whitelisted: this.isWhitelisted(originalUrl), freezable: freezableUrl(originalUrl), slug: entry?.slug || null };
  }

  setWhitelist(tabInfo, enabled) {
    const tab = this.tabForExtensionInfo(tabInfo);
    const entry = this.entryForTab(tab) || this.entryForUrl(tab?.url);
    const url = entry?.originalUrl || tab?.originalUrl || tab?.url;
    if (!freezableUrl(url, this.bridgeOrigin())) throw new Error('Only web pages can be whitelisted.');
    this.freezer.whitelist = this.freezer.whitelist.filter((item) => item !== url);
    if (enabled) this.freezer.whitelist.push(url);
    this.persistFreezer();
    return { whitelisted: enabled, url };
  }

  async freezeAllTabs(tabInfos = [], exclude = null) {
    if (!this.freezingEnabled()) throw new Error('Freezing is disabled. Enable it in the Tabline extension to freeze tabs.');
    if (this.status !== 'live' || !this.session) throw new Error('Start a browser session before freezing tabs.');
    if (this.session?.connectionMode === 'attached') throw new Error('Tab freezing is available in sessions launched by Tabline.');
    if (this.bulkFreezing) throw new Error('Tabline is already freezing other tabs.');
    const session = this.session;
    const infos = tabInfos.length ? tabInfos : session.tabs.filter((tab) => !tab.closedAt).map((tab) => ({ targetId: tab.id, tabId: tab.extensionTabId, windowId: tab.extensionWindowId, url: tab.url, title: tab.title }));
    const excludedTab = exclude && this.tabForExtensionInfo(exclude);
    const filteredInfos = infos.filter((info) => !(exclude?.targetId && info.targetId === exclude.targetId) &&
      !(Number.isInteger(exclude?.tabId) && info.tabId === exclude.tabId && info.windowId === exclude.windowId));
    const items = [];
    const skipped = [];
    this.bulkFreezing = true;
    try {
      for (const info of filteredInfos) {
        if (this.session !== session || this.status !== 'live') break;
        try {
          const tab = this.tabForExtensionInfo(info);
          if (!tab || tab.closedAt) throw new Error('This tab is no longer open.');
          if (tab === excludedTab) continue;
          if (info.url && tab.url !== info.url) throw new Error('This tab changed before it could be frozen.');
          const result = await this.freezeTab({ targetId: tab.id });
          if (!result.shortUrl) {
            skipped.push({ tabId: result.tabId, reason: result.skipped || 'Skipped' });
            continue;
          }
          if (tab.url !== result.shortUrl) {
            try { await this.navigateTab(result.targetId, result.shortUrl); }
            catch (error) { this.unfreezeSlug(result.slug); throw error; }
          }
          items.push(result);
        } catch (error) { skipped.push({ tabId: info.tabId, reason: error.message }); }
      }
    } finally {
      this.bulkFreezing = false;
    }
    return { items, skipped, windows: new Set(filteredInfos.map((info) => info.windowId).filter((id) => id !== undefined)).size };
  }

  async navigateTab(id, url) {
    if (!this.client) throw new Error('Browser is not connected.');
    let sessionId;
    try {
      ({ sessionId } = await this.client.send('Target.attachToTarget', { targetId: this.targetIdForTab(id), flatten: true }));
      const navigation = await this.client.send('Page.navigate', { url }, sessionId);
      if (navigation?.errorText) throw new Error(navigation.errorText);
    } finally {
      if (sessionId) await this.client.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
  }

  async checkInactiveTabs() {
    if (this.session?.mirror || this.mirrorRoom || this.inactivityBusy || this.bulkFreezing || this.status !== 'live' || !this.session || !this.freezingEnabled()) return;
    this.inactivityBusy = true;
    try {
      const now = Date.now();
      for (const tab of this.session.tabs.filter((item) => !item.closedAt && !item.frozen && !item.discarded && item.active === false && Number.isInteger(item.extensionTabId) && item.lastActiveAt)) {
        try {
          const inactiveFor = now - tab.lastActiveAt;
          if (inactiveFor >= inactivityScreenshotAfter && !tab.inactiveScreenshotAt) {
            await this.capture(tab.id).catch(() => {});
            tab.inactiveScreenshotAt = now;
            this.publish();
          }
          if (tab.active) { tab.inactiveScreenshotAt = null; continue; }
          if (inactiveFor >= inactivityFreezeAfter && !tab.active && !tab.frozen) {
            const result = await this.freezeTab({ targetId: tab.id }, { capture: false });
            if (result.shortUrl) await this.navigateTab(tab.id, result.shortUrl);
          }
        } catch {}
      }
    } finally { this.inactivityBusy = false; }
  }

  async waitForMirror(timeout = 15000) {
    const started = Date.now();
    while (this.status === 'live' && Date.now() - started < timeout) {
      if (this.lastMirrorAppliedAt) return;
      await delay(100);
    }
    throw new Error(this.lastError || 'Remote mirror could not connect to the browser companion. Restart Tabline and try again.');
  }

  async applyMirrorDesktops(message) {
    if (!this.mirrorPlan || this.status !== 'live') return;
    this.lastError = message.error ? `Remote mirror: ${message.error}` : null;
    for (const mapping of message.windows || []) {
      const source = this.mirrorPlan.windows.find((item) => item.sourceWindowId === mapping.sourceWindowId);
      const tab = this.session.tabs.find((item) => !item.closedAt && item.extensionWindowId === mapping.extensionWindowId);
      if (!tab || !Number.isInteger(source?.desktopIndex) || !this.desktopIndexMover) continue;
      await this.refreshTargetLocation(tab);
      if (tab.desktopIndex === source.desktopIndex) continue;
      const moved = await this.desktopIndexMover(tab.windowId, tab.windowBounds, this.process?.pid, source.desktopIndex);
      if (moved) await this.refreshTargetLocation(tab);
      if (!moved) this.lastError = `Remote mirror: local desktop ${source.desktopIndex + 1} is unavailable or Windows could not move the window.`;
    }
    if (!message.error) this.lastMirrorAppliedAt = Date.now();
    this.publish();
  }

  async refreshTargetLocation(tab) {
    if (!this.client || !tab || this.status !== 'live') return;
    try {
      const location = await this.client.send('Browser.getWindowForTarget', { targetId: this.targetIdForTab(tab.id) });
      const windowId = String(location.windowId);
      const moved = tab.windowId && tab.windowId !== windowId;
      tab.windowId = windowId;
      tab.windowBounds = location.bounds || null;
      tab.desktopId = await this.getDesktopId(tab.windowId, location.bounds);
      tab.desktopIndex = this.desktopIndexResolver?.(tab.desktopId) ?? null;
      if (!tab.windowHistory) tab.windowHistory = [];
      const last = tab.windowHistory.at(-1);
      if (!last || last.windowId !== tab.windowId || last.desktopId !== tab.desktopId) {
        const at = Date.now();
        tab.windowHistory.push({ windowId: tab.windowId, desktopId: tab.desktopId, at });
        if (moved) this.emit('tab-moved', { tabId: tab.id, windowId: tab.windowId, at });
      }
    } catch {}
  }

  async refreshAllTargetLocations() {
    if (this.status !== 'live' || !this.session) return;
    await Promise.all(this.session.tabs.filter((tab) => !tab.closedAt).map((tab) => this.refreshTargetLocation(tab)));
    this.publish();
  }

  async getDesktopId(windowId, bounds) {
    if (process.platform === 'win32' && typeof this.desktopResolver === 'function') {
      try { return (await this.desktopResolver(windowId, bounds, this.process?.pid)) || 'unknown'; } catch {}
    }
    return 'unknown';
  }

  async capture(id) {
    const tab = this.session?.tabs.find((item) => item.id === id);
    const client = this.client;
    if (!tab || tab.closedAt || this.status !== 'live' || !client) return;
    if (tab.frozen || tab.discarded) return tab.thumbnail;
    const targetId = this.targetIdForTab(id);
    let sessionId;
    try {
      ({ sessionId } = await client.send('Target.attachToTarget', { targetId, flatten: true }));
      const metrics = await client.send('Page.getLayoutMetrics', {}, sessionId);
      const viewport = metrics.cssLayoutViewport || metrics.layoutViewport;
      const width = Math.max(1, viewport.clientWidth);
      const height = Math.max(1, viewport.clientHeight);
      const { data } = await client.send('Page.captureScreenshot', {
        format: 'jpeg', quality: 55, captureBeyondViewport: false,
        clip: { x: viewport.pageX || 0, y: viewport.pageY || 0, width, height, scale: 1 },
      }, sessionId);
      if (tab.closedAt || tab.discarded || this.client !== client || targetId !== this.targetIdForTab(id)) return;
      tab.thumbnail = `data:image/jpeg;base64,${data}`;
      tab.thumbnailAt = Date.now();
      this.publish();
      return tab.thumbnail;
    } finally {
      if (sessionId) await client.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
  }

  async captureAll() {
    if (this.captureBusy || this.status !== 'live') return;
    this.captureBusy = true;
    try {
      for (const tab of this.session.tabs.filter((item) => !item.closedAt && !item.frozen && !item.discarded && !item.inactiveScreenshotAt)) {
        if (this.status !== 'live') break;
        await this.capture(tab.id).catch(() => {});
      }
    } finally { this.captureBusy = false; }
  }

  async focusTab(id) {
    if (this.status !== 'live' || !this.session?.tabs.some((tab) => tab.id === id && !tab.closedAt)) throw new Error('This tab is no longer open.');
    await this.client.send('Target.activateTarget', { targetId: this.targetIdForTab(id) });
  }

  async closeTab(id) {
    if (this.status !== 'live' || !this.session?.tabs.some((tab) => tab.id === id && !tab.closedAt)) throw new Error('This tab is no longer open.');
    await this.client.send('Target.closeTarget', { targetId: this.targetIdForTab(id) });
  }

  async stop() {
    if (this.status === 'launching') {
      this.launchCancelled = true;
      this.process?.kill();
      this.client?.close();
      this.groupBridge?.close();
      this.groupBridge = null;
      this.bridgePort = null;
      this.status = 'idle';
      this.publish();
      return;
    }
    if (this.status !== 'live') return;
    if (this.session?.connectionMode === 'attached') {
      this.closingBrowser = true;
      for (const tab of this.session.tabs) if (!tab.closedAt) tab.openAtEnd = true;
      await this.flushPersist();
      this.finish();
      return;
    }
    const child = this.process;
    await this.refreshAllTargetLocations().catch(() => {});
    this.status = 'stopping';
    this.closingBrowser = true;
    for (const tab of this.session.tabs) if (!tab.closedAt) tab.openAtEnd = true;
    this.publish();
    try { await this.client.send('Browser.close'); } catch {}
    if (child?.exitCode === null) {
      const exited = await Promise.race([
        new Promise((resolve) => child.exitCode === null ? child.once('exit', () => resolve(true)) : resolve(true)),
        delay(5000).then(() => false),
      ]);
      if (!exited && child.exitCode === null) {
        child.kill();
        await Promise.race([new Promise((resolve) => child.exitCode === null ? child.once('exit', resolve) : resolve()), delay(2000)]);
      }
    }
    await this.flushPersist();
    this.finish();
  }

  finish() {
    this.companionTargets.clear();
    clearInterval(this.interval);
    clearInterval(this.locationInterval);
    clearInterval(this.inactivityInterval);
    clearInterval(this.activityInterval);
    this.inactivityInterval = null;
    this.activityInterval = null;
    this.inactivityBusy = false;
    for (const timer of this.captureTimers.values()) clearTimeout(timer);
    this.captureTimers.clear();
    if (this.session && !this.session.endedAt) {
      this.session.endedAt = Date.now();
      this.session.tabs.forEach((tab) => { tab.closedAt ||= this.session.endedAt; });
      this.persist();
    }
    this.client?.removeAllListeners('disconnect');
    this.client?.close();
    this.client = null;
    this.groupBridge?.close();
    this.groupBridge = null;
    this.bridgePort = null;
    this.groupToken = null;
    this.pendingRestore = null;
    this.restoreResolve?.(null);
    this.restoreResolve = null;
    this.process = null;
    this.debugPort = null;
    if (this.status !== 'error') this.status = 'idle';
    this.publish();
  }

  async restoreSession(id, options = {}) {
    const saved = this.loadSession(id);
    const plan = buildRestorePlan(saved, options.at);
    if (!plan.windows.length) throw new Error('This session has no restorable web tabs.');
    let browser = options.browser === 'chrome' || options.browser === 'helium' ? options.browser : saved.browser;
    let executable = options.executable;
    let browserWarning = null;
    const detected = detectBrowsers();
    if (!executable || !fs.existsSync(executable)) executable = detected.find((item) => item.id === browser)?.path || null;
    if (!executable) {
      const fallback = detected.find((item) => item.path);
      if (fallback) {
        browserWarning = `Saved browser ${browser === 'helium' ? 'Helium' : 'Chrome'} was unavailable; restored with ${fallback.name}.`;
        browser = fallback.id;
        executable = fallback.path;
      }
    }
    this.pendingRestore = { plan, delivered: false };
    const resultPromise = new Promise((resolve) => { this.restoreResolve = resolve; });
    try {
      await this.launch({ browser, executable, name: `${saved.name} (restored)`, url: plan.windows[0].tabs[0].url, sessionId: options.sessionId, profileSourceSessionId: saved.browserDataDir || saved.id, profileSourceBrowser: saved.browser });
      this.session.restoredFromSessionId = saved.id;
      let result = await Promise.race([resultPromise, delay(5000).then(() => null)]);
      if (!result && this.pendingRestore?.delivered) result = await Promise.race([resultPromise, delay(30000).then(() => null)]);
      this.restoreResolve = null;
      if (!result && this.pendingRestore?.delivered) {
        result = { opened: this.session.tabs.filter((tab) => !tab.closedAt).length, failed: 0, groupsRestored: false, warnings: ['The companion extension is still finishing the restore in the browser.'] };
      }
      if (!result) {
        let opened = 1;
        const failures = [];
        let anchorTargetId = this.session.tabs.find((tab) => !tab.closedAt)?.id;
        const restoredWindows = [{ sourceWindowId: plan.windows[0].sourceWindowId, targetId: anchorTargetId }];
        for (let windowIndex = 0; windowIndex < plan.windows.length; windowIndex++) {
          const window = plan.windows[windowIndex];
          for (let tabIndex = windowIndex === 0 ? 1 : 0; tabIndex < window.tabs.length; tabIndex++) {
            try {
              if (tabIndex > 0 && anchorTargetId) await this.client.send('Target.activateTarget', { targetId: anchorTargetId });
              const created = await this.client.send('Target.createTarget', { url: window.tabs[tabIndex].url, newWindow: tabIndex === 0 && windowIndex > 0 });
              if (tabIndex === 0) {
                anchorTargetId = created.targetId;
                restoredWindows.push({ sourceWindowId: window.sourceWindowId, targetId: anchorTargetId });
              }
              opened++;
            } catch (error) { failures.push(error.message); }
          }
        }
        result = { opened, failed: failures.length, groupsRestored: false, windows: restoredWindows, warnings: ['The companion extension was unavailable; tab pinning, exact order, groups, and opener links could not be restored.', ...failures] };
      }
      const desktopWarnings = await this.restoreVirtualDesktops(plan, result.windows || []);
      result.warnings = [...(browserWarning ? [browserWarning] : []), ...(result.warnings || []), ...desktopWarnings];
      result.desktopFailed = desktopWarnings.length;
      this.pendingRestore = null;
      this.publish();
      return { ...result, requested: plan.requested, skipped: plan.skipped, state: this.snapshot() };
    } catch (error) {
      this.pendingRestore = null;
      this.restoreResolve = null;
      throw error;
    }
  }

  async restoreVirtualDesktops(plan, restoredWindows) {
    if (typeof this.desktopMover !== 'function') return [];
    const warnings = [];
    for (const restored of restoredWindows) {
      const source = plan.windows.find((window) => window.sourceWindowId === String(restored.sourceWindowId));
      if (!source || source.desktopId === 'unknown') continue;
      let tab;
      for (let attempt = 0; attempt < 50; attempt++) {
        tab = restored.targetId
          ? this.session?.tabs.find((item) => item.id === this.tabIdForTarget(restored.targetId))
          : this.session?.tabs.find((item) => item.extensionWindowId === restored.extensionWindowId);
        if (tab?.windowBounds) break;
        await delay(100);
      }
      if (tab) await this.refreshTargetLocation(tab);
      const moved = tab?.windowBounds && await this.desktopMover(tab.windowId, tab.windowBounds, this.process?.pid, source.desktopId);
      if (!moved) warnings.push(`Could not restore a browser window to virtual desktop ${source.desktopId}.`);
    }
    return warnings;
  }
}

module.exports = { BrowserController, browserCandidates, buildRestorePlan, copyBrowserDataDir, detectBrowsers, isFavicon, validStartUrl, upsertTarget };
