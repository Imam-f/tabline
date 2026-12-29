const fs = require('node:fs');
const path = require('node:path');
const { parentPort, isMainThread } = require('node:worker_threads');
const { readJson, writeJson, jsonFiles, deleteJson } = require('./storage.cjs');

const transientProfileFiles = new Set(['DevToolsActivePort', 'SingletonCookie', 'SingletonLock', 'SingletonSocket']);

function copyBrowserDataDirSync(source, destination, onSkip = () => {}) {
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

function compareSavedSessions(a, b) {
  const aOrder = Number.isInteger(a.order) ? a.order : null;
  const bOrder = Number.isInteger(b.order) ? b.order : null;
  if (aOrder === null && bOrder !== null) return -1;
  if (aOrder !== null && bOrder === null) return 1;
  if (aOrder !== null && bOrder !== null && aOrder !== bOrder) return aOrder - bOrder;
  return b.startedAt - a.startedAt;
}

function readSessionFile(file) {
  const id = path.basename(file, '.json');
  return readJson(file, (value) => value?.id === id && Array.isArray(value.tabs));
}

function normalizeLoadedSession(session, activeSessionId = null) {
  session.activityHistory ||= [];
  session.tabs.forEach((tab) => {
    tab.windowHistory ||= [];
    tab.desktopId ||= 'unknown';
    tab.windowId ||= null;
    tab.extensionTabId ??= null;
    tab.extensionWindowId ??= null;
    tab.tabIndex ??= null;
    tab.pinned ||= false;
    tab.active ||= false;
    tab.focused ||= false;
    tab.lastActiveAt ??= null;
    tab.inactiveScreenshotAt ??= null;
    tab.frozen ||= false;
    tab.frozenSlug ??= null;
    tab.originalUrl ??= null;
    tab.orderHistory ||= [];
    tab.groupId ??= null;
    tab.groupTitle ??= null;
    tab.groupColor ??= null;
    tab.groupCollapsed ||= false;
    tab.groupHistory ||= [];
  });
  if (!session.endedAt && session.id !== activeSessionId) {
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

const handlers = {
  copyBrowserDataDir({ source, destination }) {
    const skipped = [];
    const copied = copyBrowserDataDirSync(source, destination, (entry) => skipped.push(entry));
    return { copied, skipped };
  },

  deleteSession({ dataDir, id }) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid session ID');
    deleteJson(path.join(dataDir, 'sessions', `${id}.json`));
    fs.rmSync(path.join(dataDir, 'profiles', id), { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
    return true;
  },

  persistSession({ dataDir, session, lastPersistedSession }) {
    if (!session || !/^[a-f0-9-]{36}$/.test(session.id || '')) return { changed: false };
    const destination = path.join(dataDir, 'sessions', `${session.id}.json`);
    let saved;
    try { saved = readSessionFile(destination); } catch {}
    // Never overwrite a finalized session on disk with an older in-flight live snapshot.
    if (saved?.endedAt && !session.endedAt) {
      return { changed: false, stale: true };
    }
    const merged = { ...session };
    const metadata = {};
    for (const key of ['folderId', 'order']) {
      if (saved && Object.hasOwn(saved, key)) {
        merged[key] = saved[key];
        metadata[key] = saved[key];
      }
    }
    const contents = JSON.stringify(merged);
    if (contents === lastPersistedSession) return { changed: false, metadata };
    const savedAt = Date.now();
    const persisted = writeJson(destination, { ...merged, savedAt }, (value) => value?.id === merged.id && Array.isArray(value.tabs));
    return { changed: true, savedAt, persisted, metadata };
  },

  listSessions({ dataDir }) {
    const dir = path.join(dataDir, 'sessions');
    return jsonFiles(dir).flatMap((name) => {
      try {
        const session = readSessionFile(path.join(dir, name));
        return [{
          id: session.id,
          name: session.name,
          startedAt: session.startedAt,
          endedAt: session.endedAt,
          browser: session.browser,
          ...(session.connectionMode ? { connectionMode: session.connectionMode } : {}),
          tabCount: session.tabs.length,
          folderId: session.folderId || null,
          order: Number.isInteger(session.order) ? session.order : null,
        }];
      } catch { return []; }
    }).sort((a, b) => a.folderId === b.folderId ? compareSavedSessions(a, b) : b.startedAt - a.startedAt);
  },

  loadSession({ dataDir, id, activeSessionId = null }) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid session ID');
    const session = readSessionFile(path.join(dataDir, 'sessions', `${id}.json`));
    return normalizeLoadedSession(session, activeSessionId);
  },

  reorderSession({ dataDir, sessionId, targetSessionId, before }) {
    if (!/^[a-f0-9-]{36}$/.test(sessionId) || !/^[a-f0-9-]{36}$/.test(targetSessionId)) throw new Error('Invalid session ID');
    if (sessionId === targetSessionId) return;
    const dir = path.join(dataDir, 'sessions');
    const records = jsonFiles(dir).flatMap((name) => {
      try {
        const file = path.join(dir, name);
        return [{ file, session: readSessionFile(file) }];
      } catch { return []; }
    });
    const source = records.find((record) => record.session.id === sessionId);
    const target = records.find((record) => record.session.id === targetSessionId);
    if (!source || !target) throw new Error('Session not found.');

    const sourceFolderId = source.session.folderId || null;
    const targetFolderId = target.session.folderId || null;
    source.session.folderId = targetFolderId;
    const targetItems = records
      .filter((record) => (record.session.folderId || null) === targetFolderId && record.session.id !== sessionId)
      .sort((a, b) => compareSavedSessions(a.session, b.session));
    const targetIndex = targetItems.findIndex((record) => record.session.id === targetSessionId);
    targetItems.splice(Math.max(0, targetIndex + (before ? 0 : 1)), 0, source);
    targetItems.forEach((record, index) => { record.session.order = index; });

    if (sourceFolderId !== targetFolderId) {
      records
        .filter((record) => (record.session.folderId || null) === sourceFolderId && record.session.id !== sessionId)
        .sort((a, b) => compareSavedSessions(a.session, b.session))
        .forEach((record, index) => { record.session.order = index; });
    }
    const changed = new Set(sourceFolderId === targetFolderId
      ? targetItems
      : [...targetItems, ...records.filter((record) => (record.session.folderId || null) === sourceFolderId && record.session.id !== sessionId)]);
    for (const record of changed) {
      writeJson(record.file, record.session);
    }
  },

  exportSession({ filePath, session }) {
    fs.writeFileSync(filePath, JSON.stringify(session, null, 2));
    return true;
  },
};

if (!isMainThread && parentPort) {
  parentPort.on('message', ({ id, task, payload }) => {
    try {
      const handler = handlers[task];
      if (!handler) throw new Error(`Unknown worker task: ${task}`);
      const result = handler(payload);
      parentPort.postMessage({ id, ok: true, result });
    } catch (error) {
      parentPort.postMessage({
        id,
        ok: false,
        error: { message: error?.message || String(error), code: error?.code },
      });
    }
  });
}

module.exports = { handlers, copyBrowserDataDirSync, compareSavedSessions, readSessionFile, normalizeLoadedSession };
