let bridgeOrigin = 'http://127.0.0.1:17637';
let bridgeUrl = `${bridgeOrigin}/tab-groups`;
let restoring = false;
let snapshotSequence = 0;
const snapshotSource = crypto.randomUUID();
let syncingFreezing = false;
let syncingFavicons = false;
let faviconOrigin;
const sentFavicons = new Map();

async function refreshBridge() {
  try {
    const saved = await chrome.storage.local.get('tablineBridgeOrigin');
    if (/^http:\/\/127\.0\.0\.1:\d+$/.test(saved.tablineBridgeOrigin || '')) {
      bridgeOrigin = saved.tablineBridgeOrigin;
      bridgeUrl = `${bridgeOrigin}/tab-groups`;
    }
  } catch {}
}

async function syncFreezingSetting() {
  if (syncingFreezing) return;
  syncingFreezing = true;
  try {
    const saved = await chrome.storage.local.get(['freezingEnabled', 'freezingPending']);
    if (!saved.freezingPending) return;
    const response = await fetch(`${bridgeOrigin}/extension/freezing-settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: saved.freezingEnabled !== false }), signal: AbortSignal.timeout(2500) });
    if (!response.ok) return;
    const latest = await chrome.storage.local.get('freezingEnabled');
    if (latest.freezingEnabled === saved.freezingEnabled) await chrome.storage.local.set({ freezingPending: false });
  } catch {} finally { syncingFreezing = false; }
}

// Keep events until the bridge acknowledges an exact mapping, including across
// MV3 worker restarts. Snapshot sequencing never discards creation events.
const knownTargets = new Map();
const replacedTabs = new Map();
let sourceOutbox = [];
let sourceFlushScheduled = false;
let sourceWork = chrome.storage.session.get('tablineSources').then((value) => {
  sourceOutbox = value.tablineSources || [];
});
function sourceTask(task) {
  sourceWork = sourceWork.then(task).catch((error) => console.warn('Tabline source tracking:', error));
  return sourceWork;
}
function scheduleSourceFlush() {
  if (sourceFlushScheduled) return;
  sourceFlushScheduled = true;
  sourceTask(async () => {
    try { await flushSources(); } finally { sourceFlushScheduled = false; }
  });
}
async function saveSources() {
  await chrome.storage.session.set({ tablineSources: sourceOutbox });
}
async function flushSources() {
  if (!sourceOutbox.length) return;
  const targets = await targetMap();
  for (const [id, target] of targets) knownTargets.set(id, target);
  for (const event of sourceOutbox) {
    event.targetId ||= knownTargets.get(event.tabId);
    event.sourceTargetId ||= knownTargets.get(event.sourceTabId);
  }
  const expired = sourceOutbox.filter((event) => Date.now() - event.queuedAt > 300000);
  for (const event of expired) console.warn('Tabline could not resolve source relationship within five minutes', event);
  sourceOutbox = sourceOutbox.filter((event) => !expired.includes(event));
  await saveSources();
  if (!sourceOutbox.length) return;
  const response = await fetch(`${bridgeOrigin}/tab-sources`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ relationships: sourceOutbox.slice(0, 1000).map(({ queuedAt, ...event }) => event) }),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Source bridge returned ${response.status}`);
  const { acknowledged } = await response.json();
  sourceOutbox = sourceOutbox.filter((event) => !acknowledged.some((ack) => ack.tabId === event.tabId && ack.sourceTabId === event.sourceTabId && ack.timeStamp === event.timeStamp));
  await saveSources();
}
chrome.webNavigation.onCreatedNavigationTarget.addListener((details) => {
  sourceTask(async () => {
    sourceOutbox.push({ sourceTabId: details.sourceTabId, tabId: details.tabId, timeStamp: details.timeStamp,
      sourceTargetId: knownTargets.get(details.sourceTabId), targetId: knownTargets.get(details.tabId), queuedAt: Date.now() });
    await saveSources();
    scheduleSourceFlush();
  });
});

async function targetMap() {
  try {
    if (!chrome.debugger?.getTargets) return new Map();
    const targets = await new Promise((resolve) => chrome.debugger.getTargets(resolve));
    return new Map(targets.filter((target) => target.type === 'page' && target.tabId !== undefined && typeof target.id === 'string' && target.id).map((target) => [target.tabId, target.id]));
  } catch { return new Map(); }
}

function queryTabs() {
  try {
    const result = chrome.tabs.query({});
    if (result?.then) return result;
  } catch {}
  return new Promise((resolve) => chrome.tabs.query({}, (tabs) => resolve(tabs || [])));
}

function queryWindows() {
  try {
    const result = chrome.windows.getAll({ populate: false });
    if (result?.then) return result;
  } catch {}
  return new Promise((resolve) => chrome.windows.getAll({ populate: false }, (windows) => resolve(windows || [])));
}

async function sendFavicons(tabs, targets) {
  if (syncingFavicons || !chrome.runtime.getURL) return;
  syncingFavicons = true;
  try {
    const origin = bridgeOrigin;
    if (faviconOrigin !== origin) {
      sentFavicons.clear();
      faviconOrigin = origin;
    }
    const openIds = new Set(tabs.map((tab) => tab.id));
    for (const id of sentFavicons.keys()) if (!openIds.has(id)) sentFavicons.delete(id);
    const pending = tabs.filter((tab) => !tab.discarded && targets.has(tab.id) && /^https?:\/\//.test(tab.url || '') &&
      !tab.url.startsWith(`${origin}/`) && tab.favIconUrl && sentFavicons.get(tab.id) !== `${tab.url}\n${tab.favIconUrl}`).slice(0, 24);
    const icons = (await Promise.all(pending.map(async (tab) => {
      const key = `${tab.url}\n${tab.favIconUrl}`;
      try {
        const iconUrl = new URL(chrome.runtime.getURL('_favicon/'));
        iconUrl.searchParams.set('pageUrl', tab.url);
        iconUrl.searchParams.set('size', '32');
        const response = await fetch(iconUrl.href, { signal: AbortSignal.timeout(2000) });
        if (!response.ok) return null;
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length > 8192 || !bytes.length) { sentFavicons.set(tab.id, key); return null; }
        return { tabId: tab.id, targetId: targets.get(tab.id), url: tab.url, key, favicon: `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}` };
      } catch { return null; }
    }))).filter(Boolean);
    if (!icons.length) return;
    const response = await fetch(`${origin}/tab-favicons`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ icons: icons.map(({ key, ...icon }) => icon) }), signal: AbortSignal.timeout(2500) });
    if (!response.ok) return;
    const { acknowledged } = await response.json();
    for (const icon of icons) if (acknowledged.includes(icon.targetId)) sentFavicons.set(icon.tabId, icon.key);
  } catch {} finally { syncingFavicons = false; }
}

async function sendSnapshot(tabIds = null) {
  if (!bridgeUrl) return;
  const sequence = ++snapshotSequence;
  const targets = await targetMap();
  for (const [id, target] of targets) knownTargets.set(id, target);
  scheduleSourceFlush();
  const tabs = await queryTabs();
  const windows = await queryWindows();
  const focusedWindows = new Set(windows.filter((window) => window.focused).map((window) => window.id));
  const fallbackColors = ['blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];
  const payload = tabs.filter((tab) => tab.id !== undefined && (!tabIds || tabIds.has(tab.id))).map((tab) => ({
    targetId: targets.get(tab.id), tabId: tab.id, windowId: tab.windowId, index: tab.index, pinned: !!tab.pinned, active: !!tab.active, focused: focusedWindows.has(tab.windowId), url: tab.url, title: tab.title, groupId: tab.groupId ?? -1,
    discarded: !!tab.discarded, replacesTabId: replacedTabs.get(tab.id),
    groupTitle: tab.groupId > -1 ? `Group ${tab.groupId}` : null,
    groupColor: tab.groupId > -1 ? fallbackColors[tab.groupId % fallbackColors.length] : null,
    groupCollapsed: false,
  }));
  for (const item of payload) {
    if (item.groupId > -1 && chrome.tabGroups?.get) {
      try { const group = await new Promise((resolve, reject) => chrome.tabGroups.get(item.groupId, (value) => chrome.runtime.lastError ? reject(chrome.runtime.lastError) : resolve(value))); Object.assign(item, { groupTitle: group.title || null, groupColor: group.color || null, groupCollapsed: !!group.collapsed }); } catch {}
    }
  }
  await fetch(bridgeUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mirrorProtocol: 2, tabs: payload, focusedWindowId: [...focusedWindows][0] ?? null, sequence, source: snapshotSource }) }).catch(() => {});
  void sendFavicons(tabs, targets);
}

function callChrome(method, ...args) {
  return new Promise((resolve, reject) => method(...args, (value) => chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(value)));
}

async function executeRestore(plan) {
  const created = new Map();
  const restoredWindows = [];
  const errors = [];
  let opened = 0;
  for (let windowIndex = 0; windowIndex < plan.windows.length; windowIndex++) {
    const sourceWindow = plan.windows[windowIndex];
    let windowId;
    let firstTab;
    try {
      if (windowIndex === 0) {
        const current = await callChrome(chrome.windows.getCurrent.bind(chrome.windows), { populate: true });
        windowId = current.id;
        firstTab = current.tabs.find((tab) => tab.active) || current.tabs[0];
        await callChrome(chrome.tabs.update.bind(chrome.tabs), firstTab.id, { url: sourceWindow.tabs[0].url, pinned: sourceWindow.tabs[0].pinned, active: false });
      } else {
        const browserWindow = await callChrome(chrome.windows.create.bind(chrome.windows), { url: sourceWindow.tabs[0].url, focused: false });
        windowId = browserWindow.id;
        firstTab = browserWindow.tabs[0];
        if (sourceWindow.tabs[0].pinned) await callChrome(chrome.tabs.update.bind(chrome.tabs), firstTab.id, { pinned: true });
      }
      created.set(sourceWindow.tabs[0].sourceId, { id: firstTab.id, windowId });
      restoredWindows.push({ sourceWindowId: sourceWindow.sourceWindowId, extensionWindowId: windowId });
      opened++;
    } catch (error) { errors.push(error.message); continue; }

    for (const sourceTab of sourceWindow.tabs.slice(1)) {
      try {
        const opener = created.get(sourceTab.openerSourceId);
        const tab = await callChrome(chrome.tabs.create.bind(chrome.tabs), { windowId, index: Math.min(sourceTab.index, 10000), url: sourceTab.url, pinned: sourceTab.pinned, active: false, ...(opener?.windowId === windowId ? { openerTabId: opener.id } : {}) });
        created.set(sourceTab.sourceId, { id: tab.id, windowId });
        opened++;
      } catch (error) { errors.push(error.message); }
    }

    const grouped = new Map();
    for (const sourceTab of sourceWindow.tabs) {
      if (sourceTab.groupId === null || !created.has(sourceTab.sourceId)) continue;
      const key = String(sourceTab.groupId);
      if (!grouped.has(key)) grouped.set(key, { sourceTab, tabIds: [] });
      grouped.get(key).tabIds.push(created.get(sourceTab.sourceId).id);
    }
    for (const { sourceTab, tabIds } of grouped.values()) {
      try {
        const groupId = await callChrome(chrome.tabs.group.bind(chrome.tabs), { tabIds, createProperties: { windowId } });
        await callChrome(chrome.tabGroups.update.bind(chrome.tabGroups), groupId, { title: sourceTab.groupTitle || '', color: sourceTab.groupColor || 'grey', collapsed: sourceTab.groupCollapsed });
      } catch (error) { errors.push(error.message); }
    }
    const active = sourceWindow.tabs.find((tab) => tab.active && created.has(tab.sourceId)) || sourceWindow.tabs.find((tab) => created.has(tab.sourceId));
    if (active) await callChrome(chrome.tabs.update.bind(chrome.tabs), created.get(active.sourceId).id, { active: true }).catch((error) => errors.push(error.message));
  }
  await fetch(`${bridgeOrigin}/restore-result`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ opened, failed: errors.length, groupsRestored: true, windows: restoredWindows, warnings: errors }) });
  sendSnapshot();
}

async function checkRestore() {
  if (restoring) return;
  try {
    const response = await fetch(`${bridgeOrigin}/restore`);
    if (response.status !== 200) return;
    restoring = true;
    await executeRestore(await response.json());
  } catch {} finally { restoring = false; }
}

let mirroring = false;
async function mirrorObservation(state) {
  const tabs = (await queryTabs()).filter((tab) => tab.id !== state.parkingId && !tab.url?.startsWith('chrome-extension://'));
  const windows = await queryWindows();
  const observed = { windows: [] };
  for (const window of windows) {
    const members = tabs.filter((tab) => tab.windowId === window.id);
    if (!members.length) continue;
    let sourceWindowId = Object.keys(state.windows).find((key) => state.windows[key] === window.id);
    if (!sourceWindowId) { sourceWindowId = `${state.actor}:window:${window.id}`; state.windows[sourceWindowId] = window.id; }
    observed.windows.push({ sourceWindowId, extensionWindowId: window.id, desktopIndex: state.desktops?.[sourceWindowId] ?? null, focused: !!window.focused, tabs: members.map((tab) => {
      let sourceId = Object.keys(state.tabs).find((key) => state.tabs[key] === tab.id);
      if (!sourceId) { sourceId = `${state.actor}:tab:${tab.id}`; state.tabs[sourceId] = tab.id; }
      const candidate = tab.pendingUrl || tab.url || 'about:blank';
      let url = 'about:blank';
      try { const parsed = new URL(candidate); if (['http:', 'https:'].includes(parsed.protocol)) url = parsed.href; } catch {}
      return { sourceId, url, pinned: !!tab.pinned, active: !!tab.active, index: tab.index };
    }) });
  }
  return observed;
}

async function checkMirror() {
  if (mirroring || restoring) return;
  mirroring = true;
  let mappings = [];
  try {
    const response = await fetch(`${bridgeOrigin}/mirror`);
    if (response.status !== 200) return;
    let plan = await response.json();
    const saved = (await chrome.storage.session.get('mirror')).mirror;
    const sourceKey = plan.roomId || plan.sourceSessionId;
    const state = saved?.source === sourceKey ? saved : { source: sourceKey, actor: crypto.randomUUID(), tabs: {}, windows: {}, focus: null };
    const persist = () => chrome.storage.session.set({ mirror: state });
    if (plan.twoWay) {
      // The source already has these tabs. Bind them instead of replacing them.
      if (plan.adoptExisting && !state.baseline) {
        const targets = await targetMap();
        const tabs = await queryTabs();
        for (const window of plan.windows) for (const tab of window.tabs) {
          const existing = tabs.find((item) => targets.get(item.id) === tab.sourceId);
          if (existing) { state.tabs[tab.sourceId] = existing.id; state.windows[window.sourceWindowId] = existing.windowId; }
        }
        state.baseline = plan;
      }
      if (state.baseline) {
        for (let attempt = 0; attempt < 4; attempt++) {
          const observed = await mirrorObservation(state);
          await persist();
          const sync = await fetch(`${bridgeOrigin}/mirror-sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ base: state.baseline, observed }) });
          const result = await sync.json();
          if (!sync.ok) throw new Error(result.error || 'Two-way synchronization failed.');
          plan = result;
          state.baseline = observed;
          await persist();
          // Include edits made during the network round trip before applying
          // its response; otherwise an in-flight tab closure could be undone.
          if (JSON.stringify(await mirrorObservation(state)) === JSON.stringify(observed)) break;
          if (attempt === 3) return;
        }
      }
    }
    const currentTabs = await queryTabs();
    const currentWindows = await queryWindows();
    const existing = new Map(currentTabs.map((tab) => [tab.id, tab]));
    const used = new Set();
    for (const source of plan.windows) {
      let windowId = state.windows[source.sourceWindowId];
      if (!currentWindows.some((window) => window.id === windowId)) {
        // Reuse the launch window only before any source has been mapped.
        const initial = Object.keys(state.windows).length === 0 && currentWindows[0];
        const created = initial || await callChrome(chrome.windows.create.bind(chrome.windows), { url: 'about:blank', focused: false });
        windowId = created.id;
        state.windows[source.sourceWindowId] = windowId;
        await persist();
      }
      mappings.push({ sourceWindowId: source.sourceWindowId, extensionWindowId: windowId });
      for (let index = 0; index < source.tabs.length; index++) {
        const sourceTab = source.tabs[index];
        let tab = existing.get(state.tabs[sourceTab.sourceId]);
        if (!tab) {
          tab = await callChrome(chrome.tabs.create.bind(chrome.tabs), { windowId, url: sourceTab.url, pinned: sourceTab.pinned, active: false });
          state.tabs[sourceTab.sourceId] = tab.id;
          await persist();
        }
        const update = {};
        if (tab.url !== sourceTab.url && tab.pendingUrl !== sourceTab.url) update.url = sourceTab.url;
        if (tab.pinned !== sourceTab.pinned) update.pinned = sourceTab.pinned;
        if (Object.keys(update).length) await callChrome(chrome.tabs.update.bind(chrome.tabs), tab.id, update);
        if (tab.windowId !== windowId || tab.index !== index) await callChrome(chrome.tabs.move.bind(chrome.tabs), tab.id, { windowId, index });
        used.add(tab.id);
      }
      const active = source.tabs.find((tab) => tab.active);
      if (active) await callChrome(chrome.tabs.update.bind(chrome.tabs), state.tabs[active.sourceId], { active: true });
    }
    // Keep a blank parking tab when the source has no portable web tabs, so the
    // dedicated browser remains available for subsequent remote changes.
    if (!used.size) {
      const parking = currentTabs.find((tab) => tab.url === 'about:blank') || await callChrome(chrome.tabs.create.bind(chrome.tabs), { url: 'about:blank' });
      used.add(parking.id);
      state.parkingId = parking.id;
    }
    const unwanted = (await queryTabs()).filter((tab) => !used.has(tab.id)).map((tab) => tab.id);
    if (unwanted.length) await callChrome(chrome.tabs.remove.bind(chrome.tabs), unwanted);
    const wantedSources = new Set(plan.windows.map((window) => window.sourceWindowId));
    for (const key of Object.keys(state.windows)) if (!wantedSources.has(key)) delete state.windows[key];
    const wantedTabs = new Set(plan.windows.flatMap((window) => window.tabs.map((tab) => tab.sourceId)));
    for (const key of Object.keys(state.tabs)) if (!wantedTabs.has(key)) delete state.tabs[key];
    const focused = plan.windows.find((window) => window.focused);
    const focusKey = focused ? `${focused.sourceWindowId}:${focused.tabs.find((tab) => tab.active)?.sourceId}` : null;
    if (focused && focusKey !== state.focus) await callChrome(chrome.windows.update.bind(chrome.windows), state.windows[focused.sourceWindowId], { focused: true });
    state.focus = focusKey;
    await persist();
    await sendSnapshot();
    const applied = await fetch(`${bridgeOrigin}/mirror-result`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ windows: mappings }) });
    if (plan.twoWay) {
      state.desktops = (await applied.json()).desktops;
      const actualWindows = await queryWindows();
      // Record what we applied, not a fresh tab snapshot: a user can create,
      // navigate, or close a tab while reconciliation is in flight. Sampling
      // those edits into the baseline would silently swallow them.
      state.baseline = { windows: plan.windows.map((window) => ({ ...window,
        desktopIndex: state.desktops?.[window.sourceWindowId] ?? null,
        focused: !!actualWindows.find((item) => item.id === state.windows[window.sourceWindowId])?.focused,
        tabs: window.tabs.map((tab, index) => ({ ...tab, index })),
      })) };
      await persist();
    }
  } catch (error) {
    await fetch(`${bridgeOrigin}/mirror-result`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ windows: mappings, error: error.message }) }).catch(() => {});
  } finally { mirroring = false; }
}

chrome.tabs.onCreated.addListener(() => sendSnapshot());
chrome.tabs.onRemoved.addListener((id) => { replacedTabs.delete(id); sendSnapshot(); });
chrome.tabs.onAttached.addListener(() => sendSnapshot());
chrome.tabs.onDetached.addListener(() => sendSnapshot());
chrome.tabs.onUpdated.addListener((id, change) => {
  if (change?.url) sentFavicons.delete(id);
  sendSnapshot();
});
chrome.tabs.onActivated.addListener(() => sendSnapshot());
chrome.tabs.onHighlighted.addListener(() => sendSnapshot());
chrome.windows.onFocusChanged.addListener(() => sendSnapshot());
chrome.tabs.onMoved.addListener(() => sendSnapshot());
chrome.tabs.onReplaced.addListener((addedId, removedId) => {
  replacedTabs.set(addedId, removedId);
  replacedTabs.delete(removedId);
  sendSnapshot();
});
chrome.tabGroups?.onCreated?.addListener(() => sendSnapshot());
chrome.tabGroups?.onUpdated?.addListener(() => sendSnapshot());
chrome.tabGroups?.onRemoved?.addListener(() => sendSnapshot());
chrome.runtime.onInstalled.addListener(() => sendSnapshot());
chrome.runtime.onStartup.addListener(() => sendSnapshot());
chrome.alarms?.onAlarm?.addListener((alarm) => { if (alarm.name === 'tabline-group-refresh') sendSnapshot(); });
chrome.alarms?.create?.('tabline-group-refresh', { periodInMinutes: 1 });
async function refresh() {
  await refreshBridge();
  sendSnapshot();
  checkRestore();
  syncFreezingSetting();
  checkMirror();
}
refresh();
setInterval(refresh, 1000);
