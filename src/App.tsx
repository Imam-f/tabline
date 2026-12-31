import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, ArrowDownToLine, ArrowLeftRight, ArrowRight, ArrowUpDown, ArrowUpRight, ArrowUpFromLine, Check, ChevronDown,
  ChevronLeft, ChevronRight, CircleHelp, Clock3, ExternalLink, FolderClock, FolderOpen,
  FolderPlus, GitBranch, Globe2, Image, Layers3, LayoutList, Maximize2, Monitor,
  Pencil, Plus, Radio, RefreshCw, Search, Settings2, ShieldCheck, Snowflake, Square, Trash2, X, Minus,
} from 'lucide-react';
import type { AttachOptions, AppState, BrowserChoice, BrowserTab, Folder, LaunchOptions, NetworkState, Session, SessionSummary } from './types';
import { makeDemo } from './demo';
import NetworkPanel from './NetworkPanel';

const api = window.tabline;
const launchPreferencesKey = 'tabline.launch-preferences';
type BrowserId = 'helium' | 'chrome';
type LaunchPreferences = { browser?: BrowserId; executables?: Partial<Record<BrowserId, string>> };
function readLaunchPreferences(): LaunchPreferences {
  try {
    // Older versions stored a single `executable` that belonged to `browser`; keep it under that browser.
    const { executable, ...preferences } = JSON.parse(localStorage.getItem(launchPreferencesKey) || '{}') as LaunchPreferences & { executable?: string };
    if (executable && preferences.browser && !preferences.executables?.[preferences.browser]) preferences.executables = { ...preferences.executables, [preferences.browser]: executable };
    return preferences;
  } catch { return {}; }
}
function writeLaunchPreferences(preferences: LaunchPreferences) {
  try { localStorage.setItem(launchPreferencesKey, JSON.stringify(preferences)); } catch {}
}
const clock = (time: number) => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const clockWithSeconds = (time: number) => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const tabTitleAt = (tab: BrowserTab | undefined, time: number) => tab?.navigations.filter((navigation) => navigation.at <= time).at(-1)?.title || tab?.title || 'Unknown tab';
const date = (time: number) => new Date(time).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
const duration = (ms: number) => { const seconds = Math.max(0, Math.floor(ms / 1000)); return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s` : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`; };
function domain(url: string) { try { return new URL(url).hostname.replace(/^www\./, '') || 'New tab'; } catch { return 'New tab'; } }
function siteColor(tab: BrowserTab) {
  const host = domain(tab.originalUrl || tab.url);
  if (host.includes('react')) return 'cyan';
  if (host.includes('github')) return 'purple';
  if (host.includes('figma')) return 'pink';
  if (host.includes('linear')) return 'violet';
  if (host.includes('vercel')) return 'slate';
  return 'blue';
}
function SiteIcon({ tab, size = '' }: { tab: BrowserTab; size?: string }) {
  const className = `site-icon ${siteColor(tab)} ${size}`;
  if (tab.favicon) return <span className={className}><img src={tab.favicon} alt=""/></span>;
  const host = domain(tab.originalUrl || tab.url);
  return <span className={className}>
    {host.includes('react') ? <span className="react-symbol">⚛</span> : host.includes('github') ? <svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.18-3.37-1.18-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.9 1.53 2.34 1.09 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.26-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.03A9.6 9.6 0 0 1 12 7c.85 0 1.71.11 2.51.34 1.91-1.3 2.75-1.03 2.75-1.03.55 1.38.2 2.39.1 2.65.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.69-4.57 4.94.36.31.68.92.68 1.85v2.58c0 .27.18.58.69.48A10 10 0 0 0 12 2Z"/></svg> : host.includes('vercel') ? <span>▲</span> : host.includes('linear') ? <span className="linear-symbol">◒</span> : host.includes('figma') ? <span className="figma-symbol">F</span> : host.includes('google') ? <span className="google-symbol">G</span> : <Globe2 size={16} />}
  </span>;
}

export default function App() {
  const [state, setState] = useState<AppState>({ status: 'idle', session: null, debugPort: null, error: null, activeSessionId: null, sessions: [] });
  const [demo, setDemo] = useState<Session | null>(() => api ? null : makeDemo());
  const [archived, setArchived] = useState<Session | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(api ? null : 'react');
  const [view, setView] = useState<'timeline' | 'list'>('timeline');
  const [screenTabId, setScreenTabId] = useState<string | null>(null);
  const [page, setPage] = useState<'workspace' | 'sessions' | 'network'>('workspace');
  const [network, setNetwork] = useState<NetworkState | null>(null);
  const [remote, setRemote] = useState<{ peerId: string; sessionId: string } | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [showLaunch, setShowLaunch] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showStop, setShowStop] = useState(false);
  const [showThumbnails, setShowThumbnails] = useState(false);
  const [showConnections, setShowConnections] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [verticalZoom, setVerticalZoom] = useState(1);
  const [timelineTime, setTimelineTime] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [toast, setToast] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [importing, setImporting] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [creatingSubfolder, setCreatingSubfolder] = useState<string | null>(null);
  const [folderName, setFolderName] = useState('');
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [dragging, setDragging] = useState<{ type: 'folder'; id: string } | { type: 'session'; id: string; ids: string[] } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [sessionDropTarget, setSessionDropTarget] = useState<{ id: string; position: 'before' | 'after' } | null>(null);
  const [selectedSessionIds, setSelectedSessionIds] = useState<Set<string>>(new Set());
  const sessionSelectionAnchor = useRef<string | null>(null);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [sessionName, setSessionName] = useState('');
  const [deletingSessionIds, setDeletingSessionIds] = useState<string[] | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const remotePeer = network?.peers.find((peer) => peer.id === remote?.peerId);
  const remoteRuntime = remotePeer?.data?.state.sessions.find((runtime) => runtime.session.id === remote?.sessionId);
  const session = remote ? remoteRuntime?.session || null : demo || archived || state.session;
  const isLive = !remote && !demo && !archived && state.status === 'live';
  const canRestore = !!api && !remote && !demo && !!session && !isLive;
  const sessionNow = session?.endedAt || (remote && !remotePeer?.connected ? remotePeer?.lastSeen || now : now);
  const restoreTime = timelineTime ?? sessionNow;
  const selected = session?.tabs.find((tab) => tab.id === selectedId) || null;
  const activity = session?.activityHistory?.filter((entry) => entry.at <= restoreTime).at(-1) || null;
  const currentTabId = activity?.windows.find((window) => window.windowId === activity.focusedWindowId)?.tabId || null;
  const currentTab = activity ? session?.tabs.find((tab) => tab.id === currentTabId) || null : timelineTime === null ? session?.tabs.filter((tab) => !tab.closedAt && tab.active).sort((a, b) => Number(!!b.focused) - Number(!!a.focused) || Number(b.lastActiveAt || 0) - Number(a.lastActiveAt || 0))[0] || null : null;
  const activeTabIds = new Set(activity?.windows.map((window) => window.tabId).filter((id): id is string => !!id) || (currentTab ? [currentTab.id] : []));
  const visibleTabs = useMemo(() => {
    const tabs = session?.tabs || [];
    if (view !== 'list' || timelineTime === null) return tabs;
    return tabs.filter((tab) => tab.openedAt <= timelineTime && (!tab.closedAt || tab.closedAt > timelineTime ||
      (session?.endedAt && timelineTime >= session.endedAt && tab.openAtEnd !== false)));
  }, [session, view, timelineTime]);
  const atMarker = view === 'list' && timelineTime !== null;
  const matching = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? visibleTabs.filter((tab) => `${tab.title} ${tab.originalUrl || tab.url}`.toLowerCase().includes(term)) : visibleTabs;
  }, [visibleTabs, query]);
  const filters = useMemo(() => [
    { id: 'all', label: 'All', tabs: matching },
    { id: 'open', label: 'Open', tabs: atMarker ? matching : matching.filter((tab) => !tab.closedAt) },
    { id: 'closed', label: 'Closed', tabs: atMarker ? [] : matching.filter((tab) => !!tab.closedAt) },
    { id: 'linked', label: 'Linked', tabs: matching.filter((tab) => !!tab.openerId) },
  ], [matching, atMarker]);
  const filtered = filters.find((option) => option.id === filter)?.tabs ?? matching;
  const screenTab = selected ?? (currentTab?.thumbnail ? currentTab : session?.tabs.find((tab) => tab.thumbnail) ?? currentTab ?? session?.tabs[0]);
  const launching = state.status === 'launching' || state.status === 'stopping';
  const idle = !session && !remote;
  const tabRows = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!api) return;
    api.getState().then(setState).catch((error) => setToast(error.message));
    return api.onState(setState);
  }, []);
  useEffect(() => {
    if (!api) return;
    api.getNetwork().then(setNetwork).catch((error) => setToast(error.message));
    return api.onNetwork(setNetwork);
  }, []);
  const needsLiveClock = page === 'workspace' && !!session && !session.endedAt && !(remote && !remotePeer?.connected);
  useEffect(() => {
    if (!needsLiveClock) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [needsLiveClock]);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(null), 5000); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => {
    if (idle && page === 'workspace' && api) void action(refreshSessions);
  }, [idle, page]);
  useEffect(() => {
    function handler(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || screenTabId !== null || showLaunch || showHelp || showStop || deletingSessionIds) return;
      const target = event.target instanceof HTMLElement ? event.target : document.body;
      const workspace = page === 'workspace';
      if (event.ctrlKey || event.metaKey) {
        if (workspace && event.key.toLowerCase() === 'k' && searchRef.current) {
          event.preventDefault();
          searchRef.current.select();
        }
        return;
      }
      if (target === searchRef.current && event.key === 'Escape') {
        setQuery('');
        searchRef.current?.blur();
        return;
      }
      const fromSearch = target === searchRef.current && ['Enter', 'ArrowDown', 'ArrowUp'].includes(event.key);
      if (!fromSearch && target.matches('input, select, textarea, [contenteditable]')) return;
      const key = event.key.toLowerCase();
      if (key === '1') setPage('workspace');
      else if (key === '2') void openSessions();
      else if (key === '3') setPage('network');
      else if (key === 'n' && !launching) setShowLaunch(true);
      else if (key === '?') setShowHelp(true);
      else if (workspace && idle && key === 'd') exploreDemo();
      else if (workspace && session) {
        if (key === '/') searchRef.current?.focus();
        else if (key === 't') setView('timeline');
        else if (key === 'l') setView('list');
        else if (key === 's' && screenTab) openScreen();
        else if (key === 'escape') setSelectedId(null);
        else if (key === 'enter' && target.dataset.tabId && isLive) focusTab(target.dataset.tabId);
        else if (fromSearch || ['arrowdown', 'arrowup', 'j', 'k'].includes(key)) {
          const rows = Array.from(tabRows.current?.querySelectorAll<HTMLButtonElement>('[data-tab-id]') || []);
          const index = fromSearch ? -1 : rows.findIndex((row) => row.dataset.tabId === selectedId);
          const forward = key === 'arrowdown' || key === 'j' || key === 'enter';
          const row = rows[index < 0 ? (forward ? 0 : rows.length - 1) : index + (forward ? 1 : -1)];
          if (row) {
            setSelectedId(row.dataset.tabId!);
            row.focus({ preventScroll: true });
            row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          }
        } else return;
      } else return;
      event.preventDefault();
    }
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });
  useEffect(() => { if (state.error) setToast(state.error); }, [state.error]);
  useEffect(() => { setTimelineTime(null); }, [session?.id]);
  useEffect(() => {
    if (selectedSessionIds.size > 1 && editingSessionId) {
      setEditingSessionId(null);
      setSessionName('');
    }
  }, [editingSessionId, selectedSessionIds.size]);

  function openScreen() {
    if (screenTab) setScreenTabId(screenTab.id);
  }

  async function action(operation: () => Promise<unknown>, success?: string) {
    try { await operation(); if (success) setToast(success); } catch (error) { setToast(error instanceof Error ? error.message : 'Something went wrong. Please try again.'); }
  }
  function focusTab(id: string) {
    if (isLive && api && session?.tabs.some((tab) => tab.id === id && !tab.closedAt)) void action(() => api.focusTab(id));
  }
  async function exportSession() {
    if (!session) return;
    if (api) { await action(async () => { if (await api.exportSession(session)) setToast('Session exported with thumbnails and tab connections.'); }); return; }
    const url = URL.createObjectURL(new Blob([JSON.stringify(session, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'tabline-demo.json'; link.click(); URL.revokeObjectURL(url);
    setToast('Demo session exported.');
  }
  async function openSessions() {
    setPage('sessions');
    if (api) await action(refreshSessions);
  }
  async function importSession(peerId?: string, sessionId?: string) {
    if (!api || importing) return;
    setImporting(true);
    try {
      await action(async () => {
        const imported = peerId && sessionId ? await api.importPeerSession(peerId, sessionId) : await api.importSession();
        if (!imported) return;
        await refreshSessions();
        setSelectedSessionIds(new Set([imported.id]));
        sessionSelectionAnchor.current = imported.id;
        setCollapsedFolders((previous) => { const next = new Set(previous); next.delete('unfiled'); return next; });
        setPage('sessions');
        setToast(`Imported “${imported.name}” with ${imported.tabs.length} ${imported.tabs.length === 1 ? 'tab' : 'tabs'}. Open it to view or restore on this device.`);
      });
    } finally { setImporting(false); }
  }
  async function refreshSessions() {
    if (!api) return;
    const [nextSessions, nextFolders] = await Promise.all([api.listSessions(), api.listFolders()]);
    setSessions(nextSessions);
    const sessionIds = new Set(nextSessions.map((item) => item.id));
    setSelectedSessionIds((ids) => new Set([...ids].filter((id) => sessionIds.has(id))));
    if (sessionSelectionAnchor.current && !sessionIds.has(sessionSelectionAnchor.current)) sessionSelectionAnchor.current = null;
    setFolders(nextFolders);
  }
  async function restoreSessionById(id: string) {
    if (!api) return;
    await action(async () => {
      const preferences = readLaunchPreferences();
      const executable = preferences.browser ? preferences.executables?.[preferences.browser] : undefined;
      const result = await api.restoreSession(id, { browser: preferences.browser, executable: executable || undefined, at: id === session?.id ? restoreTime : undefined });
      setState(result.state);
      setArchived(null);
      setRemote(null); setDemo(null);
      setSelectedSessionIds(new Set());
      sessionSelectionAnchor.current = null;
      setSelectedId(null);
      setPage('workspace');
      setQuery('');
      setFilter('all');
      const issues = result.skipped + result.failed;
       const browserWarning = result.warnings?.find((warning) => warning.startsWith('Saved browser '));
       setToast(`Restored ${result.opened} ${result.opened === 1 ? 'tab' : 'tabs'}${issues ? `; ${issues} could not be restored` : ''}${result.desktopFailed ? '; virtual desktop placement was unavailable' : ''}${browserWarning ? `; ${browserWarning}` : ''}.`);
    });
  }
  async function restoreSession(item: SessionSummary) { await restoreSessionById(item.id); }
  async function openRuntimeSession(id: string) {
    if (!api) return;
    await action(async () => {
      setState(await api.selectSession(id));
      setRemote(null); setDemo(null);
      setArchived(null);
      setSelectedId(null);
      setPage('workspace');
      setQuery('');
      setFilter('all');
    });
  }
  async function closeRuntimeSession(id: string) {
    if (!api) return;
    await action(async () => {
      setState(await api.closeSession(id));
      setSelectedId(null);
      setQuery('');
      setFilter('all');
    });
  }
  async function viewSaved(id: string) {
    await action(async () => {
      setArchived(await api!.loadSession(id));
      setRemote(null);
      setDemo(null);
      setSelectedSessionIds(new Set());
      sessionSelectionAnchor.current = null;
      setSelectedId(null);
      setPage('workspace');
      setQuery('');
      setFilter('all');
    });
  }
  function exploreDemo() { setRemote(null); setDemo(makeDemo()); setTimelineTime(null); setArchived(null); setSelectedId('react'); setPage('workspace'); setShowLaunch(false); setQuery(''); setFilter('all'); }
  function toggleFolder(id: string) { setCollapsedFolders((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; }); }
  function startCreateFolder() { setCreatingFolder(true); setCreatingSubfolder(null); setFolderName(''); setEditingFolderId(null); }
  function startCreateSubfolder(parentId: string) { setCreatingSubfolder(parentId); setCreatingFolder(false); setFolderName(''); setEditingFolderId(null); }
  function cancelCreateFolder() { setCreatingFolder(false); setCreatingSubfolder(null); setFolderName(''); }
  async function createFolder() {
    if (!api) return;
    const name = folderName.trim();
    if (!name) return;
    const parentId = creatingSubfolder;
    await action(async () => { await api.createFolder(name, parentId); setFolderName(''); setCreatingFolder(false); setCreatingSubfolder(null); await refreshSessions(); }, 'Folder created.');
  }
  function startRenameFolder(folder: Folder) { setEditingFolderId(folder.id); setFolderName(folder.name); setCreatingFolder(false); setCreatingSubfolder(null); }
  function cancelEditFolder() { setEditingFolderId(null); setFolderName(''); }
  async function renameFolder() {
    if (!api || !editingFolderId) return;
    const id = editingFolderId;
    const name = folderName.trim();
    if (!name) return;
    await action(async () => { await api.renameFolder(id, name); setEditingFolderId(null); setFolderName(''); await refreshSessions(); }, 'Folder renamed.');
  }
  async function deleteFolder(id: string) {
    if (!api) return;
    await action(async () => { await api.deleteFolder(id); if (editingFolderId === id) { setEditingFolderId(null); setFolderName(''); } await refreshSessions(); }, 'Folder deleted.');
  }
  async function moveSession(sessionId: string, folderId: string | null) {
    if (!api) return;
    await action(async () => { await api.setSessionFolder(sessionId, folderId); await refreshSessions(); });
  }
  function beginDrag(type: 'folder' | 'session', id: string, event: React.DragEvent) {
    const ids = type === 'session' && selectedSessionIds.has(id)
      ? visibleSessionIds.filter((sessionId) => selectedSessionIds.has(sessionId))
      : [id];
    setDragging(type === 'session' ? { type, id, ids } : { type, id });
    setSessionDropTarget(null);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', id);
  }
  function endDrag() { setDragging(null); setDropTarget(null); setSessionDropTarget(null); }
  async function dropOnFolder(folderId: string) {
    const drag = dragging;
    endDrag();
    if (!api || !drag) return;
    if (drag.type === 'folder' && drag.id !== folderId) await action(async () => { await api.setFolderParent(drag.id, folderId); await refreshSessions(); });
    else if (drag.type === 'session') await action(async () => { for (const id of drag.ids) await api.setSessionFolder(id, folderId); await refreshSessions(); });
  }
  async function dropOnRoot() {
    const drag = dragging;
    endDrag();
    if (!api || !drag) return;
    if (drag.type === 'folder') await action(async () => { await api.setFolderParent(drag.id, null); await refreshSessions(); });
    else if (drag.type === 'session') await action(async () => { for (const id of drag.ids) await api.setSessionFolder(id, null); await refreshSessions(); });
  }
  function dragOverSession(sessionId: string, event: React.DragEvent) {
    if (!dragging || dragging.type !== 'session') return;
    event.preventDefault();
    event.stopPropagation();
    if (dragging.ids.includes(sessionId)) { setSessionDropTarget(null); return; }
    event.dataTransfer.dropEffect = 'move';
    const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
    setDropTarget(null);
    setSessionDropTarget({ id: sessionId, position: event.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after' });
  }
  async function dropOnSession(targetSessionId: string, event: React.DragEvent) {
    event.preventDefault();
    event.stopPropagation();
    const drag = dragging;
    const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const before = event.clientY < bounds.top + bounds.height / 2;
    endDrag();
    if (!api || !drag || drag.type !== 'session' || drag.ids.includes(targetSessionId)) return;
    const order = new Map(visibleSessionIds.map((id, index) => [id, index]));
    const ids = [...drag.ids].sort((a, b) => (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER)).reverse();
    await action(async () => { for (const id of ids) await api.reorderSession(id, targetSessionId, before); await refreshSessions(); });
  }
  function startRenameSession(item: SessionSummary) { setEditingSessionId(item.id); setSessionName(item.name); }
  function cancelRenameSession() { setEditingSessionId(null); setSessionName(''); }
  async function renameSession() {
    if (!api || !editingSessionId) return;
    const id = editingSessionId;
    const name = sessionName.trim();
    if (!name) return;
    await action(async () => { await api.renameSession(id, name); setEditingSessionId(null); setSessionName(''); await refreshSessions(); }, 'Session renamed.');
  }
  function requestDeleteSession(id: string) {
    setDeletingSessionIds(selectedSessionIds.size > 1 && selectedSessionIds.has(id) ? [...selectedSessionIds] : [id]);
  }
  async function deleteSessions() {
    if (!api || !deletingSessionIds?.length) return;
    const ids = deletingSessionIds;
    await action(async () => { for (const id of ids) await api.deleteSession(id); setDeletingSessionIds(null); await refreshSessions(); }, `${ids.length} ${ids.length === 1 ? 'session' : 'sessions'} deleted.`);
  }
  async function moveSelectedSessions(folderId: string | null) {
    if (!api || selectedSessionIds.size < 2) return;
    const ids = [...selectedSessionIds];
    await action(async () => { for (const id of ids) await api.setSessionFolder(id, folderId); await refreshSessions(); }, `${ids.length} sessions moved.`);
  }
  const folderChildren = useMemo(() => {
    const map = new Map<string | null, Folder[]>();
    for (const folder of folders) {
      const key = folder.parentId || null;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(folder);
    }
    return map;
  }, [folders]);
  const sessionsByFolder = useMemo(() => {
    const map = new Map<string | null, SessionSummary[]>();
    for (const item of sessions) {
      const key = item.folderId || null;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(item);
    }
    return map;
  }, [sessions]);
  const rootFolders = folderChildren.get(null) || [];
  const unfiledItems = sessionsByFolder.get(null) || [];
  const folderOptions = useMemo(() => {
    const options: { folder: Folder; depth: number }[] = [];
    const walk = (parentId: string | null, depth: number) => {
      for (const folder of folderChildren.get(parentId) || []) { options.push({ folder, depth }); walk(folder.id, depth + 1); }
    };
    walk(null, 0);
    return options;
  }, [folderChildren]);
  const visibleSessionIds = useMemo(() => {
    const ids: string[] = [];
    const addFolder = (folder: Folder) => {
      if (collapsedFolders.has(folder.id)) return;
      for (const child of folderChildren.get(folder.id) || []) addFolder(child);
      for (const item of sessionsByFolder.get(folder.id) || []) ids.push(item.id);
    };
    for (const folder of rootFolders) addFolder(folder);
    if (!collapsedFolders.has('unfiled')) for (const item of unfiledItems) ids.push(item.id);
    return ids;
  }, [collapsedFolders, folderChildren, rootFolders, sessionsByFolder, unfiledItems]);
  function selectSession(id: string, event: React.MouseEvent<HTMLButtonElement>) {
    const toggle = event.ctrlKey || event.metaKey;
    const anchor = sessionSelectionAnchor.current;
    const anchorIndex = anchor ? visibleSessionIds.indexOf(anchor) : -1;
    const clickedIndex = visibleSessionIds.indexOf(id);
    if (event.shiftKey && anchorIndex !== -1 && clickedIndex !== -1) {
      const start = Math.min(anchorIndex, clickedIndex);
      const end = Math.max(anchorIndex, clickedIndex);
      const range = visibleSessionIds.slice(start, end + 1);
      setSelectedSessionIds((previous) => {
        if (!toggle) return new Set(range);
        const next = new Set(previous);
        range.forEach((sessionId) => next.add(sessionId));
        return next;
      });
    } else if (toggle) {
      setSelectedSessionIds((previous) => {
        const next = new Set(previous);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
      });
    } else {
      setSelectedSessionIds(new Set([id]));
    }
    sessionSelectionAnchor.current = id;
  }
  const renderFolder = (folder: Folder, depth: number): React.ReactNode => {
    const items = sessionsByFolder.get(folder.id) || [];
    const children = folderChildren.get(folder.id) || [];
    const collapsed = collapsedFolders.has(folder.id);
    const indent = depth * 18;
    const contentIndent = indent + 18;
    return <div className={`folder-section ${dropTarget === folder.id ? 'drop-target' : ''} ${dragging?.type === 'folder' && dragging.id === folder.id ? 'dragging' : ''}`} key={folder.id} onDragOver={(event) => { if (!dragging || dragging.id === folder.id) return; event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move'; setDropTarget(folder.id); }} onDragLeave={(event) => { if (event.currentTarget === event.target) setDropTarget((target) => (target === folder.id ? null : target)); }} onDrop={(event) => { event.preventDefault(); event.stopPropagation(); dropOnFolder(folder.id); }}>
      <div className="folder-header" style={{ paddingLeft: indent }}><button className="folder-toggle" draggable onClick={() => toggleFolder(folder.id)} aria-expanded={!collapsed} onDragStart={(event) => beginDrag('folder', folder.id, event)} onDragEnd={endDrag}>{collapsed ? <ChevronRight size={14}/> : <ChevronDown size={14}/>}<FolderOpen size={15}/><strong>{folder.name}</strong><span className="folder-count">{items.length}</span></button>{editingFolderId === folder.id ? null : <div className="folder-actions"><button onClick={() => startCreateSubfolder(folder.id)} aria-label={`New folder inside ${folder.name}`}><FolderPlus size={13}/></button><button onClick={() => startRenameFolder(folder)} aria-label={`Rename ${folder.name}`}><Pencil size={13}/></button><button onClick={() => deleteFolder(folder.id)} aria-label={`Delete ${folder.name}`}><Trash2 size={13}/></button></div>}</div>
      {editingFolderId === folder.id && <div className="folder-edit" style={{ paddingLeft: indent }}><input autoFocus aria-label="Rename folder" value={folderName} onChange={(event) => setFolderName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') renameFolder(); if (event.key === 'Escape') cancelEditFolder(); }}/><button onClick={renameFolder} aria-label="Save folder name"><Check size={14}/></button><button onClick={cancelEditFolder} aria-label="Cancel"><X size={14}/></button></div>}
      {creatingSubfolder === folder.id && <div className="folder-edit" style={{ paddingLeft: indent + 18 }}><input autoFocus aria-label="Folder name" value={folderName} placeholder="Folder name" onChange={(event) => setFolderName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') createFolder(); if (event.key === 'Escape') cancelCreateFolder(); }}/><button onClick={createFolder} aria-label="Create folder"><Check size={14}/></button><button onClick={cancelCreateFolder} aria-label="Cancel"><X size={14}/></button></div>}
      {!collapsed && <>{children.map((child) => renderFolder(child, depth + 1))}{items.map((item) => renderSession(item, contentIndent))}{children.length === 0 && items.length === 0 && <div className="folder-empty" style={{ paddingLeft: contentIndent }}>No sessions in this folder.</div>}</>}
      {collapsed && <div className="folder-separator" style={{ marginLeft: contentIndent }}/>}
    </div>;
  };
  const renderSession = (item: SessionSummary, indent: number): React.ReactNode => <SessionRow key={item.id} item={item} options={folderOptions} indent={indent} onMove={moveSession} disabled={selectedSessionIds.size > 1} renameDisabled={selectedSessionIds.size > 1} selected={selectedSessionIds.has(item.id)} onSelect={(event) => selectSession(item.id, event)} dragging={dragging?.type === 'session' && dragging.ids.includes(item.id)} dropPosition={sessionDropTarget?.id === item.id ? sessionDropTarget.position : null} onDragStart={(event) => beginDrag('session', item.id, event)} onDragEnd={endDrag} onDragOver={(event) => dragOverSession(item.id, event)} onDrop={(event) => dropOnSession(item.id, event)} onView={() => viewSaved(item.id)} onRestore={() => restoreSession(item)} editing={editingSessionId === item.id && selectedSessionIds.size < 2} sessionName={sessionName} onSessionNameChange={setSessionName} onRenameStart={() => { if (selectedSessionIds.size < 2) startRenameSession(item); }} onRenameSave={renameSession} onRenameCancel={cancelRenameSession} onDelete={() => requestDeleteSession(item.id)}/>;

  return <div className="app-shell">
    <header className="window-titlebar page-heading">
      <button className="brand" onClick={() => setPage('workspace')} aria-label="Tabline home">
        <svg viewBox="0 0 24 20" width="24" height="20" fill="currentColor" aria-hidden="true">
          <path d="M0 1h18v4H0zm5 7h19v4H5zm-5 7h14v4H0z"/>
        </svg>tabline
      </button>
      <nav aria-label="Main">
        <button className="nav-item" aria-current={page === 'workspace' ? 'page' : undefined} onClick={() => setPage('workspace')}><kbd>1</kbd>Workspace</button>
        <button className="nav-item" aria-current={page === 'sessions' ? 'page' : undefined} onClick={openSessions}><kbd>2</kbd>Saved sessions</button>
        <button className="nav-item" aria-current={page === 'network' ? 'page' : undefined} onClick={() => setPage('network')}><kbd>3</kbd>Network instances</button>
      </nav>
      <button className="button primary" onClick={() => setShowLaunch(true)} disabled={launching}><Plus size={15}/>New session<kbd>N</kbd></button>
      <button className="icon-button help-button" onClick={() => setShowHelp(true)} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)"><CircleHelp size={16}/></button>
      {api && <div className="window-controls">
        <button onClick={() => api.minimizeWindow()} aria-label="Minimize window"><Minus size={15}/></button>
        <button onClick={() => api.toggleMaximizeWindow()} aria-label="Maximize or restore window"><Maximize2 size={13}/></button>
        <button className="window-close" onClick={() => api.closeWindow()} aria-label="Close to tray" title="Close to tray"><X size={16}/></button>
      </div>}
    </header>
    <main>
         {!!state.sessions.length && <div className="session-tabs" role="tablist" aria-label="Open sessions">{state.sessions.map((runtime) => { const active = state.activeSessionId === runtime.session.id && !remote && !archived && !demo; return <div className={`session-tab ${active ? 'active' : ''}`} key={runtime.session.id}><button role="tab" aria-selected={active} onClick={() => openRuntimeSession(runtime.session.id)}><span className={`tiny-dot ${runtime.status === 'live' ? 'green' : 'gray'}`}/><span>{runtime.session.name}</span><small>{runtime.session.tabs.length}</small></button>{active && runtime.status === 'idle' && <button className="session-tab-close" aria-label={`Close ${runtime.session.name}`} title="Close session tab" onClick={() => closeRuntimeSession(runtime.session.id)}><X size={13}/></button>}</div>; })}</div>}

        {page === 'network' ? network && api ? <NetworkPanel network={network} onImport={(peerId, sessionId) => importSession(peerId, sessionId)} onConfigure={async (config) => { await action(async () => { const next = await api.configureNetwork(config); setNetwork(next); if (!next.error) setToast('Network settings applied.'); }); }} onView={(peerId, sessionId) => { setRemote({ peerId, sessionId }); setDemo(null); setArchived(null); setSelectedId(null); setTimelineTime(null); setQuery(''); setFilter('all'); setPage('workspace'); }} onRestore={async (peerId, sessionId) => { await action(async () => { const result = await api.restorePeerSession(peerId, sessionId); setToast(`Resumed ${result.opened} tabs on the client${result.skipped + result.failed ? `; ${result.skipped + result.failed} tabs could not be restored` : ''}${result.warnings?.length ? `; ${result.warnings.join(' ')}` : ''}.`); }); }}/> : <div className="empty-state"><h3>Network instances</h3><p>Requires the desktop app.</p></div> : page === 'sessions' ? <section className="sessions-panel">
           <div className="section-heading"><h2>Saved sessions</h2><div className="section-heading-actions">{selectedSessionIds.size > 1 && <div className="session-selection-toolbar"><span>{selectedSessionIds.size} selected</span><label><span>Move to</span><select aria-label="Move selected sessions to folder" value="" onChange={(event) => moveSelectedSessions(event.target.value === '__unfiled' ? null : event.target.value || null)}><option value="">Choose folder</option><option value="__unfiled">Unfiled</option>{folderOptions.map(({ folder, depth: optionDepth }) => <option key={folder.id} value={folder.id}>{'\u00A0'.repeat(optionDepth * 2)}{folder.name}</option>)}</select></label><button className="button secondary" onClick={() => setDeletingSessionIds([...selectedSessionIds])}><Trash2 size={14}/>Delete selected</button></div>}{api && <><button className="button secondary" disabled={importing} onClick={() => importSession()}><ArrowUpFromLine size={15}/>{importing ? 'Importing…' : 'Import session'}</button><button className="button secondary" onClick={() => setPage('network')}><Globe2 size={15}/>Import from remote</button></>}<span className="section-count">{sessions.length} {sessions.length === 1 ? 'session' : 'sessions'}</span>{api && (creatingFolder ? <div className="folder-edit folder-edit-inline"><input autoFocus aria-label="Folder name" value={folderName} placeholder="Folder name" onChange={(event) => setFolderName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') createFolder(); if (event.key === 'Escape') cancelCreateFolder(); }}/><button onClick={createFolder} aria-label="Create folder"><Check size={14}/></button><button onClick={cancelCreateFolder} aria-label="Cancel"><X size={14}/></button></div> : <button className="button secondary folder-new" onClick={startCreateFolder}><FolderPlus size={15}/>New folder</button>)}</div></div>
          {folders.length || sessions.length ? <div className={`sessions-groups ${dropTarget === 'root' ? 'drop-root' : ''}`} onDragOver={(event) => { if (dragging) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropTarget('root'); } }} onDrop={(event) => { event.preventDefault(); dropOnRoot(); }}>
            {rootFolders.map((folder) => renderFolder(folder, 0))}
            {unfiledItems.length > 0 && <div className={`folder-section unfiled ${dropTarget === 'unfiled' ? 'drop-target' : ''}`} onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move'; setDropTarget('unfiled'); }} onDrop={(event) => { event.preventDefault(); event.stopPropagation(); dropOnRoot(); }}><div className="folder-header"><button className="folder-toggle" onClick={() => toggleFolder('unfiled')} aria-expanded={!collapsedFolders.has('unfiled')}>{collapsedFolders.has('unfiled') ? <ChevronRight size={14}/> : <ChevronDown size={14}/>}<FolderOpen size={15}/><strong>Unfiled</strong><span className="folder-count">{unfiledItems.length}</span></button></div>{!collapsedFolders.has('unfiled') && unfiledItems.map((item) => renderSession(item, 18))}<div className="folder-separator" style={{ marginLeft: 18 }}/></div>}
          </div> : <div className="empty-state"><h3>No saved sessions</h3><p>{api ? 'Sessions are saved automatically when tracking ends.' : 'Session storage requires the desktop app.'}</p></div>}
        </section> : <>
          {remote && <div className="network-view-banner"><Globe2 size={16}/><strong>{remotePeer?.data?.name || 'Remote instance'}</strong><span>{remotePeer?.connected ? 'Timeline updates automatically · browser runs on that machine' : 'Disconnected · showing the last received timeline'}</span><button className="text-button" onClick={() => setPage('network')}>Network instances <ArrowRight size={13}/></button></div>}
          {!remote && (session?.mirror || session?.twoWayMirror) && <div className="network-view-banner"><Globe2 size={16}/><strong>Two-way mirror</strong><span>{state.error || (isLive ? 'Windows, tabs, navigation, and desktop numbers sync in both directions' : 'Mirror ended · session saved')}</span><button className="text-button" onClick={() => setPage('network')}>Network instances <ArrowRight size={13}/></button></div>}
          {idle ? <section className="launch-empty">
            <div className="start-menu">
              <div>
                <h2>Session commands</h2>
                <button onClick={() => setShowLaunch(true)} disabled={launching}><Plus/>New session<kbd>N</kbd></button>
                <button onClick={openSessions}><FolderClock/>Saved sessions<kbd>2</kbd></button>
                <button onClick={() => setPage('network')}><Globe2/>Network instances<kbd>3</kbd></button>
                <button onClick={exploreDemo}><Activity/>Open demo<kbd>D</kbd></button>
              </div>
              <div>
                <h2>Recent sessions</h2>
                {sessions.length ? [...sessions].sort((a, b) => b.startedAt - a.startedAt).slice(0, 5).map((item) =>
                  <button key={item.id} onClick={() => viewSaved(item.id)}><span>{item.name}</span><small>{date(item.startedAt)}</small></button>
                ) : <p>No saved sessions</p>}
              </div>
            </div>
          </section> : <section className="timeline-panel">
            <div className="session-bar">
              <div className="session-title">
                <span className={`badge ${isLive ? 'live-badge' : demo ? 'demo-badge' : ''}`}>
                  {demo ? 'DEMO' : remote ? remotePeer?.connected ? remoteRuntime?.status === 'live' ? 'REMOTE LIVE' : 'REMOTE' : 'OFFLINE' : isLive ? 'LIVE' : 'SAVED'}
                </span>
                <h2 title={session?.name}>{session?.name || 'Remote session'}</h2>
              </div>
              {session && <>
                <span className="session-date">{date(session.startedAt)} · {clock(session.startedAt)}</span>
                <span className="elapsed"><Clock3 size={13}/>{duration(sessionNow - session.startedAt)}</span>
                <div className="session-actions">
                  <button className="button secondary" onClick={exportSession} aria-label="Export session" title="Export session as JSON"><ArrowDownToLine size={14}/>Export</button>
                  {canRestore && <button className="button restore-session-inline" onClick={() => restoreSessionById(session.id)} title={`Restore tabs open at ${clock(restoreTime)}`}><RefreshCw size={13}/>Restore from here</button>}
                  {isLive && <button className="button stop-button" onClick={() => setShowStop(true)}><Square size={10} fill="currentColor"/>End session</button>}
                </div>
              </>}
              {(remote || demo || archived) && api && <button className="icon-button" title="Return to current session" aria-label="Return to current session" onClick={() => { setRemote(null); setDemo(null); setArchived(null); setSelectedId(null); setQuery(''); setFilter('all'); }}><X size={16}/></button>}
            </div>
            <div className="timeline-toolbar">
              <div className="view-switch">
                <button aria-pressed={view === 'timeline'} onClick={() => setView('timeline')} title="Timeline (T)"><Activity size={15}/>Timeline</button>
                <button aria-pressed={view === 'list'} onClick={() => setView('list')} title="Tab list (L)"><LayoutList size={15}/>Tab list</button>
                <button onClick={openScreen} disabled={!screenTab} aria-haspopup="dialog" title="Screen view (S)"><Monitor size={15}/>Screen view</button>
              </div>
              <div className="filters" role="group" aria-label="Filter tabs">
                {filters.map(({ id, label, tabs }) => <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}<span>{tabs.length}</span></button>)}
              </div>
              <label className="search-field"><Search size={14}/><input ref={searchRef} aria-label="Search tabs" placeholder="Search title or URL" value={query} onChange={(event) => setQuery(event.target.value)}/>{query ? <button aria-label="Clear search" onClick={() => setQuery('')}><X size={13}/></button> : <kbd>/</kbd>}</label>
            </div>
            <div className={`timeline-content ${selected ? 'has-detail' : ''}`}>
              <div className="timeline-main" ref={tabRows}>
                {!session || !session.tabs.length ? <div className="empty-state"><h3>{remote ? 'No remote tabs' : 'No tabs recorded'}</h3>{remote && <button className="button secondary" onClick={() => setPage('network')}>Network instances</button>}</div>
                  : !filtered.length ? <div className="empty-state"><h3>{!visibleTabs.length ? 'No tabs open at this time' : 'No matching tabs'}</h3><button className="button secondary" onClick={() => { setQuery(''); setFilter('all'); if (!visibleTabs.length) setTimelineTime(null); }}>{!visibleTabs.length ? 'Show all times' : 'Clear filters'}</button></div>
                  : view === 'timeline' ? <Timeline tabs={filtered} allTabs={session.tabs} session={session} now={sessionNow} time={restoreTime} onTimeChange={setTimelineTime} selectedId={selectedId} onSelect={setSelectedId} onFocus={focusTab} thumbnails={showThumbnails} connections={showConnections} zoom={zoom} verticalZoom={verticalZoom} activeTabIds={activeTabIds} focusedWindowId={activity?.focusedWindowId ?? null}/> : <TabList tabs={filtered} now={restoreTime} atMarker={atMarker} selectedId={selectedId} currentTabId={currentTab?.id || null} activeTabIds={activeTabIds} focusedWindowId={activity?.focusedWindowId ?? null} onSelect={setSelectedId} onFocus={focusTab}/>}
                <div className="timeline-footer">
                  {view === 'timeline' ? <>
                    <div className="legend">
                      <span><i className="legend-line"/>Open</span><span><i className="legend-line closed"/>Closed</span>
                      <button aria-pressed={showConnections} onClick={() => setShowConnections(!showConnections)} title="Toggle opener connections"><GitBranch size={14}/>Links</button>
                      <button aria-pressed={showThumbnails} onClick={() => setShowThumbnails(!showThumbnails)} title="Toggle thumbnails" aria-label="Toggle thumbnails"><Image size={15}/></button>
                    </div>
                    <div className="zoom-controls">
                      <TimelineZoomControl axis="horizontal" zoom={zoom} min={0.25} max={4} onChange={setZoom}/>
                      <TimelineZoomControl axis="vertical" zoom={verticalZoom} min={0.5} max={2} onChange={setVerticalZoom}/>
                      <button onClick={() => { setZoom(1); setVerticalZoom(1); }} aria-label="Reset timeline zoom" title="Reset both axes to 100%"><Maximize2 size={13}/></button>
                    </div>
                  </> : <span>{filtered.length} of {visibleTabs.length} tabs · {timelineTime === null ? 'All times' : `Open at ${clockWithSeconds(restoreTime)}`}</span>}
                </div>
              </div>
              {selected && session && <TabDetail tab={selected} session={session} now={sessionNow} onClose={() => setSelectedId(null)} onSelect={setSelectedId} isLive={isLive} onFocus={() => action(() => api!.focusTab(selected.id))} onScreen={openScreen} onCapture={() => action(async () => { const image = await api!.capture(selected.id); if (!image) throw new Error('This tab is no longer available for capture.'); }, 'Thumbnail refreshed.')} onFreeze={() => action(async () => { const result = await api!.freezeTab(selected.id); if (!result.shortUrl) throw new Error('This tab could not be frozen.'); }, 'Tab frozen into a local snapshot.')} onUnfreeze={() => action(async () => { const result = await api!.unfreezeTab(selected.id); if (!result.originalUrl) throw new Error('This tab could not be returned.'); }, 'Returned to the original page.')} onCloseTab={() => action(() => api!.closeTab(selected.id), 'Tab closed.')}/>}
            </div>
          </section>}
        </>}
    </main>
    <footer className="status-bar">
      <span className="status-mode"><span className={`tiny-dot ${isLive ? 'green' : ''}`}/>{remote ? remotePeer?.data?.name || 'Remote' : demo ? 'Demo' : isLive ? `${session?.browser === 'helium' ? 'Helium' : 'Chrome'}${state.debugPort ? ' · 127.0.0.1:' + state.debugPort : ''}` : session ? 'Saved locally' : 'Local'}</span>
      {page === 'workspace' && session && <>
        {timelineTime !== null && <button className="reset-time" onClick={() => setTimelineTime(null)}>{clockWithSeconds(restoreTime)} × Reset time</button>}
        <span className="current-context" title={currentTab ? `${currentTab.desktopId} · Window ${currentTab.windowId} · ${currentTab.url}` : undefined}>
          {currentTab ? `W${currentTab.windowId || '?'} · ${tabTitleAt(currentTab, restoreTime)}` : 'No focused tab'}
        </span>
        <span className="key-hint"><kbd>↑↓</kbd> Select</span>
        <span className="key-hint"><kbd>T</kbd><kbd>L</kbd><kbd>S</kbd> View</span>
        <span className="key-hint"><kbd>Esc</kbd> Dismiss</span>
      </>}
      <button className="shortcuts" onClick={() => setShowHelp(true)}><kbd>?</kbd> Shortcuts</button>
    </footer>
    {screenTabId !== null && <ScreenView tabs={session?.tabs ?? []} initialTabId={screenTabId} onClose={() => setScreenTabId(null)}/>}
    {showLaunch && <LaunchDialog
      network={network}
      onClose={() => setShowLaunch(false)}
      running={false}
      onDemo={exploreDemo}
      onAttach={async (options) => { if (!api) return; setState(await api.attach(options)); setRemote(null); setDemo(null); setArchived(null); setSelectedId(null); setPage('workspace'); setQuery(''); setFilter('all'); setShowLaunch(false); }}
      onLaunch={async (options) => { if (!api) return; setState(await api.launch(options)); setRemote(null); setDemo(null); setArchived(null); setSelectedId(null); setPage('workspace'); setQuery(''); setFilter('all'); setShowLaunch(false); }}
    />}
    {showHelp && <Modal title="Keyboard shortcuts" onClose={() => setShowHelp(false)}>
      <dl className="help-list">
        <dt>Workspace / Saved sessions / Network</dt><dd>1 / 2 / 3</dd>
        <dt>New session / demo from idle screen</dt><dd>N / D</dd>
        <dt>Timeline / Tab list / Screen view</dt><dd>T / L / S</dd>
        <dt>Search tabs</dt><dd>/ or Ctrl+K</dd>
        <dt>Select first search result / focus live tab</dt><dd>Enter</dd>
        <dt>Previous / next visible tab</dt><dd>↑ / ↓ or K / J</dd>
        <dt>Move focused time marker</dt><dd>← / →</dd>
        <dt>Dismiss search, details or dialog</dt><dd>Esc</dd>
        <dt>Keyboard shortcuts</dt><dd>?</dd>
      </dl>
      <p className="modal-description">Select a row to inspect a tab. Double-click an open tab to focus it in a live browser. Dashed arrows indicate inferred links.</p>
    </Modal>}
    {showStop && <Modal title="End session?" onClose={() => setShowStop(false)}><p className="modal-description">{session?.connectionMode === 'attached' ? 'This disconnects tracking and saves your timeline. Your browser and tabs stay open.' : 'This closes the browser launched by Tabline and saves your timeline, thumbnails, and connections on this device.'}</p><div className="modal-actions"><button className="button secondary" onClick={() => setShowStop(false)}>Cancel</button><button className="button primary" onClick={() => action(async () => { await api!.stop(); setShowStop(false); }, 'Session saved.')}><Check size={16}/>{session?.connectionMode === 'attached' ? 'Disconnect & save' : 'End & save session'}</button></div></Modal>}
    {deletingSessionIds && <Modal title={deletingSessionIds.length === 1 ? 'Delete this session?' : `Delete ${deletingSessionIds.length} sessions?`} subtitle="This can’t be undone." onClose={() => setDeletingSessionIds(null)}><p className="modal-description">{deletingSessionIds.length === 1 ? `“${sessions.find((item) => item.id === deletingSessionIds[0])?.name || 'This session'}” and its saved tabs, thumbnails, and connections will be removed from this device.` : `${deletingSessionIds.length} saved sessions and their tabs, thumbnails, and connections will be removed from this device.`}</p><div className="modal-actions"><button className="button secondary" onClick={() => setDeletingSessionIds(null)}>Cancel</button><button className="button primary" onClick={deleteSessions}><Trash2 size={16}/>{deletingSessionIds.length === 1 ? 'Delete session' : 'Delete sessions'}</button></div></Modal>}
    {toast && <div className="toast" role="status"><span>{toast}</span><button aria-label="Dismiss notification" onClick={() => setToast(null)}><X size={16}/></button></div>}
  </div>;
}

type WindowTabGroup = { key: string; window: string; tabs: BrowserTab[] };
type DesktopTabGroup = { key: string; desktop: string; tabs: BrowserTab[]; windows: WindowTabGroup[] };

function groupTabsByDesktop(tabs: BrowserTab[]): DesktopTabGroup[] {
  const desktops = new Map<string, DesktopTabGroup>();
  for (const tab of tabs) {
    const desktop = tab.desktopId || 'unknown';
    const window = tab.windowId || 'unknown';
    let desktopGroup = desktops.get(desktop);
    if (!desktopGroup) {
      desktopGroup = { key: `desktop:${desktop}`, desktop, tabs: [], windows: [] };
      desktops.set(desktop, desktopGroup);
    }
    let windowGroup = desktopGroup.windows.find((group) => group.window === window);
    if (!windowGroup) {
      windowGroup = { key: `window:${desktop}:${window}`, window, tabs: [] };
      desktopGroup.windows.push(windowGroup);
    }
    desktopGroup.tabs.push(tab);
    windowGroup.tabs.push(tab);
  }
  return [...desktops.values()];
}

function locationLabel(value: string, unavailable: string) {
  return value === 'unknown' ? unavailable : value;
}

function desktopLabel(value: string) {
  return value === 'unknown' ? 'Desktop unknown' : `Desktop ${value.length > 14 ? `${value.slice(0, 8)}...` : value}`;
}

function TabList({ tabs, now, atMarker, selectedId, currentTabId, activeTabIds, focusedWindowId, onSelect, onFocus }: { tabs: BrowserTab[]; now: number; atMarker: boolean; selectedId: string | null; currentTabId: string | null; activeTabIds: Set<string>; focusedWindowId: string | null; onSelect: (id: string) => void; onFocus: (id: string) => void }) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (key: string) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const groups = groupTabsByDesktop(tabs);
  function renderRow(tab: BrowserTab) {
    const closed = !atMarker && !!tab.closedAt;
    const status = closed ? 'Closed' : tab.discarded ? 'Discarded' : tab.frozen ? 'Frozen' : activeTabIds.has(tab.id)
      ? tab.id === currentTabId ? 'Focused' : 'Active'
      : 'Open';
    return <button key={tab.id} data-tab-id={tab.id} aria-pressed={tab.id === selectedId}
      className={`tab-list-row ${tab.id === selectedId ? 'selected' : ''}`}
      title={tab.title} onClick={() => onSelect(tab.id)} onDoubleClick={() => onFocus(tab.id)}>
      <div className="tab-list-title">
        <SiteIcon tab={tab}/>
        <div><strong>{tab.title}</strong><span>{domain(tab.originalUrl || tab.url)}</span></div>
      </div>
      <span>{clock(tab.openedAt)}</span>
      <span>{duration(Math.min(tab.closedAt || now, now) - tab.openedAt)}</span>
      <span className={`status-label ${closed ? 'closed' : tab.frozen || tab.discarded ? 'frozen' : 'open'}`}><span className="tiny-dot"/>{status}</span>
    </button>;
  }

  function heading(group: DesktopTabGroup | WindowTabGroup) {
    const desktop = 'desktop' in group;
    const focused = focusedWindowId !== null && group.tabs.some((tab) => tab.windowId === focusedWindowId);
    const expanded = !collapsed.has(group.key);
    return <button type="button" className={`tab-list-separator ${desktop ? 'desktop-separator' : 'window-separator'}`}
      title={desktop && group.desktop !== 'unknown' ? group.desktop : undefined}
      onClick={() => toggle(group.key)} aria-expanded={expanded}>
      <span className="group-mark"><Monitor size={12}/></span>
      {desktop ? <strong>{desktopLabel(group.desktop)}</strong> : <span>Window {locationLabel(group.window, 'unknown')}</span>}
      <span className="group-count">{group.tabs.length} {group.tabs.length === 1 ? 'tab' : 'tabs'}</span>
      {focused && <span className="current-group-label">FOCUSED</span>}
      <span className="separator-chevron">{expanded ? <ChevronDown size={12}/> : <ChevronRight size={12}/>}</span>
    </button>;
  }

  return <div className="tab-list">
    <div className="tab-list-heading"><span>Page</span><span>Opened</span><span>Duration</span><span>Status</span></div>
    {groups.map((desktop) => <Fragment key={desktop.key}>
      {heading(desktop)}
      {!collapsed.has(desktop.key) && desktop.windows.map((window) => <Fragment key={window.key}>
        {heading(window)}
        {!collapsed.has(window.key) && window.tabs.map(renderRow)}
      </Fragment>)}
    </Fragment>)}
  </div>;
}

function SessionRow({ item, options, onMove, onView, onRestore, disabled, renameDisabled, indent, selected, onSelect, dragging, dropPosition, onDragStart, onDragEnd, onDragOver, onDrop, editing, sessionName, onSessionNameChange, onRenameStart, onRenameSave, onRenameCancel, onDelete }: { item: SessionSummary; options: { folder: Folder; depth: number }[]; onMove: (sessionId: string, folderId: string | null) => void; onView: () => void; onRestore: () => void; disabled: boolean; renameDisabled: boolean; indent: number; selected: boolean; onSelect: (event: React.MouseEvent<HTMLButtonElement>) => void; dragging: boolean; dropPosition: 'before' | 'after' | null; onDragStart: (event: React.DragEvent) => void; onDragEnd: () => void; onDragOver: (event: React.DragEvent) => void; onDrop: (event: React.DragEvent) => void; editing: boolean; sessionName: string; onSessionNameChange: (value: string) => void; onRenameStart: () => void; onRenameSave: () => void; onRenameCancel: () => void; onDelete: () => void }) {
  return <div className={`saved-session ${selected ? 'selected' : ''} ${dragging ? 'dragging' : ''} ${dropPosition ? `drop-${dropPosition}` : ''} ${editing ? 'editing' : ''}`} style={{ paddingLeft: indent }} onDragOver={onDragOver} onDrop={onDrop}>{editing ? <div className="session-rename"><input autoFocus aria-label="Rename session" value={sessionName} onChange={(event) => onSessionNameChange(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') onRenameSave(); if (event.key === 'Escape') onRenameCancel(); }}/><button onClick={onRenameSave} aria-label="Save session name"><Check size={14}/></button><button onClick={onRenameCancel} aria-label="Cancel"><X size={14}/></button></div> : <><button className="saved-session-view" draggable onClick={onSelect} onDoubleClick={onView}
      onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); onView(); } }} onDragStart={onDragStart} onDragEnd={onDragEnd} title="Click to select, double-click or press Enter to open"><span className="saved-session-icon"><FolderClock size={22}/></span><div><strong>{item.name}</strong><span>{date(item.startedAt)} · {clock(item.startedAt)} · {item.browser === 'helium' ? 'Helium' : 'Chrome'}</span></div><span>{item.tabCount} tabs</span><ArrowRight size={18}/></button><label className="saved-session-folder" title="Move to folder"><FolderOpen size={13}/><span className="select-wrap"><select aria-label={`Move ${item.name} to folder`} value={item.folderId || ''} onChange={(event) => onMove(item.id, event.target.value || null)}><option value="">Unfiled</option>{options.map(({ folder, depth: optionDepth }) => <option key={folder.id} value={folder.id}>{'\u00A0'.repeat(optionDepth * 2)}{folder.name}</option>)}</select><ChevronDown size={13}/></span></label><div className="saved-session-actions"><button disabled={renameDisabled} onClick={onRenameStart} aria-label={`Rename ${item.name}`} title="Rename session"><Pencil size={13}/></button><button onClick={onDelete} aria-label={`Delete ${item.name}`} title="Delete session"><Trash2 size={13}/></button></div><button className="button secondary restore-session" disabled={disabled} onClick={onRestore}><RefreshCw size={14}/>Restore</button></>}</div>;
}

function TimelineZoomControl({ axis, zoom, min, max, onChange }: { axis: 'horizontal' | 'vertical'; zoom: number; min: number; max: number; onChange: (zoom: number) => void }) {
  return <div className="axis-zoom-control" role="group" aria-label={`${axis} timeline zoom`}>
    <span className="axis-zoom-label" title={axis === 'horizontal' ? 'Horizontal time scale' : 'Vertical lane height'}>{axis === 'horizontal' ? <ArrowLeftRight size={13}/> : <ArrowUpDown size={13}/>}<span>{axis === 'horizontal' ? 'Time' : 'Lanes'}</span></span>
    <button onClick={() => onChange(Math.max(min, zoom - 0.25))} disabled={zoom <= min} aria-label={`Zoom out ${axis}`} title={`Zoom out ${axis}`}><Minus size={13}/></button>
    <output aria-label={`${axis} zoom level`}>{Math.round(zoom * 100)}%</output>
    <button onClick={() => onChange(Math.min(max, zoom + 0.25))} disabled={zoom >= max} aria-label={`Zoom in ${axis}`} title={`Zoom in ${axis}`}><Plus size={13}/></button>
  </div>;
}

function Timeline({ tabs, allTabs, session, now, time, onTimeChange, selectedId, onSelect, onFocus, thumbnails, connections, zoom, verticalZoom, activeTabIds, focusedWindowId }: { tabs: BrowserTab[]; allTabs: BrowserTab[]; session: Session; now: number; time: number; onTimeChange: (time: number) => void; selectedId: string | null; onSelect: (id: string) => void; onFocus: (id: string) => void; thumbnails: boolean; connections: boolean; zoom: number; verticalZoom: number; activeTabIds: Set<string>; focusedWindowId: string | null }) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (key: string) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  return <TimelineCanvas groups={groupTabsByDesktop(tabs)} allTabs={allTabs} session={session} now={now} time={time} onTimeChange={onTimeChange} selectedId={selectedId} onSelect={onSelect} onFocus={onFocus} thumbnails={thumbnails} connections={connections} zoom={zoom} verticalZoom={verticalZoom} activeTabIds={activeTabIds} focusedWindowId={focusedWindowId} collapsed={collapsed} onToggle={toggle}/>;
}

function TimelineCanvas({ groups, allTabs, session, now, time, onTimeChange, selectedId, onSelect, onFocus, thumbnails, connections, zoom, verticalZoom, activeTabIds, focusedWindowId, collapsed, onToggle }: { groups: DesktopTabGroup[]; allTabs: BrowserTab[]; session: Session; now: number; time: number; onTimeChange: (time: number) => void; selectedId: string | null; onSelect: (id: string) => void; onFocus: (id: string) => void; thumbnails: boolean; connections: boolean; zoom: number; verticalZoom: number; activeTabIds: Set<string>; focusedWindowId: string | null; collapsed: Set<string>; onToggle: (key: string) => void }) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [draggingTime, setDraggingTime] = useState(false);
  const [activityHoverTime, setActivityHoverTime] = useState<number | null>(null);
  const [containerWidth, setContainerWidth] = useState(700);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setContainerWidth(entry.contentRect.width));
    if (viewportRef.current) observer.observe(viewportRef.current);
    return () => observer.disconnect();
  }, []);
  const labelWidth = Math.round(Math.min(300, Math.max(165, containerWidth * 0.28)));
  const padding = labelWidth + 30;
  const plotWidth = Math.max(120, (containerWidth - padding - 30) * zoom);
  const width = padding + plotWidth + 30;
  const tickIntervals = Math.max(1, Math.floor(plotWidth / 100));
  const span = Math.max(60000, now - session.startedAt) * 1.075;
  const x = (time: number) => padding + Math.max(0, (time - session.startedAt) / span) * plotWidth;
  const nowX = x(time);
  const setTimeFromPointer = (event: React.PointerEvent) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const bounds = canvas.getBoundingClientRect();
    const position = Math.max(padding, Math.min(width - 30, event.clientX - bounds.left));
    const end = session.endedAt || now;
    onTimeChange(Math.round(Math.max(session.startedAt, Math.min(end, session.startedAt + ((position - padding) / plotWidth) * span))));
  };
  const startTimeDrag = (event: React.PointerEvent) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraggingTime(true);
    setTimeFromPointer(event);
  };
  const moveTimeDrag = (event: React.PointerEvent) => { if (draggingTime) setTimeFromPointer(event); };
  const endTimeDrag = (event: React.PointerEvent) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setDraggingTime(false);
  };
  const rowHeight = Math.max(23, (thumbnails ? 52 : 36) * verticalZoom);
  const barHeight = Math.min(34, rowHeight - 10);
  const headerHeight = 30;
  const activityRowHeight = 36;
  const headingHeight = 27;
  const tabsById = useMemo(() => {
    const map = new Map<string, { tab: BrowserTab; index: number }>();
    allTabs.forEach((tab, index) => map.set(tab.id, { tab, index }));
    return map;
  }, [allTabs]);
  const activityHistory = session.activityHistory || [];
  const activityTime = activityHoverTime ?? time;
  const activity = activityHistory.filter((entry) => entry.at <= activityTime).at(-1) || null;
  const activityDescription = activity ? `${activity.focusedWindowId === null ? 'Browser unfocused · ' : ''}${activity.windows.filter((window) => window.tabId).map((window) => `Window ${window.windowId}: ${tabTitleAt(tabsById.get(window.tabId!)?.tab, activityTime)}${window.windowId === activity.focusedWindowId ? ' (focused)' : ''}`).join(' · ') || 'No active tabs'}` : 'No activity recorded yet';
  const activitySegments = activityHistory.map((entry, index) => ({ entry, start: Math.max(session.startedAt, entry.at), end: Math.min(session.endedAt || now, activityHistory[index + 1]?.at || session.endedAt || now) })).filter((segment) => segment.end > segment.start);
  const activityTimeFromPointer = (event: { clientX: number }) => {
    const bounds = canvasRef.current?.getBoundingClientRect();
    if (!bounds) return null;
    if (event.clientX < bounds.left + (viewportRef.current?.scrollLeft || 0) + labelWidth) return null;
    const position = event.clientX - bounds.left;
    if (position < padding || position > width - 30) return null;
    const instant = session.startedAt + ((position - padding) / plotWidth) * span;
    return Math.max(session.startedAt, Math.min(session.endedAt || now, Math.floor(instant / 1000) * 1000));
  };

  const sections = groups.map((group) => ({ ...group, isCollapsed: collapsed.has(group.key), windows: group.windows.map((window) => ({ ...window, isCollapsed: collapsed.has(window.key) })) }));
  let cursor = headerHeight + activityRowHeight;
  const rowY = new Map<string, number>();
  const visibleTabs: BrowserTab[] = [];
  for (const section of sections) {
    cursor += headingHeight;
    if (!section.isCollapsed) {
      for (const window of section.windows) {
        cursor += headingHeight;
        if (!window.isCollapsed) {
          for (const tab of window.tabs) {
            rowY.set(tab.id, cursor + rowHeight / 2);
            visibleTabs.push(tab);
            cursor += rowHeight;
          }
        }
      }
    }
  }
  const contentHeight = cursor;
  const previousScale = useRef({ zoom, verticalZoom, plotWidth, contentHeight });
  // Keep the draggable marker behind the pinned page labels when panning.
  const updateMarker = () => {
    const viewport = viewportRef.current;
    if (viewport) viewport.style.setProperty('--marker-offset', `${nowX - viewport.scrollLeft - labelWidth}px`);
  };
  useLayoutEffect(updateMarker, [nowX, labelWidth]);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const previous = previousScale.current;
    if (viewport) {
      if (previous.zoom !== zoom) viewport.scrollLeft = Math.max(0, padding + (viewport.scrollLeft + viewport.clientWidth / 2 - padding) * plotWidth / previous.plotWidth - viewport.clientWidth / 2);
      if (previous.verticalZoom !== verticalZoom) viewport.scrollTop = Math.max(0, (viewport.scrollTop + viewport.clientHeight / 2) * contentHeight / previous.contentHeight - viewport.clientHeight / 2);
    }
    previousScale.current = { zoom, verticalZoom, plotWidth, contentHeight };
  }, [zoom, verticalZoom, plotWidth, contentHeight]);

  const renderTab = (tab: BrowserTab) => {
    const left = x(tab.openedAt);
    const barWidth = Math.max(8, x(tab.closedAt || now) - left);
    const number = (tabsById.get(tab.id)?.index ?? -1) + 1;
    return <div className={`timeline-row ${selectedId === tab.id ? 'selected' : ''} ${activeTabIds.has(tab.id) ? 'active-tab' : ''}`} key={tab.id} style={{ height: rowHeight }}>
      <button className="row-label" data-tab-id={tab.id} aria-pressed={selectedId === tab.id}
        title={`${tab.title}\n${tab.originalUrl || tab.url}${tab.groupTitle ? '\nGroup: ' + tab.groupTitle : ''}`}
        onClick={() => onSelect(tab.id)} onDoubleClick={() => { if (!tab.closedAt) onFocus(tab.id); }}>
        <span className="row-number">{String(number).padStart(2, '0')}</span>
        {thumbnails && tab.thumbnail ? <img src={tab.thumbnail} alt=""/> : <SiteIcon tab={tab} size="small"/>}
        <span className="row-title">{tab.title || domain(tab.url)}</span>
        {(tab.frozen || tab.discarded) && <Snowflake size={13} aria-label={tab.discarded ? 'Discarded' : 'Frozen'}/>}
        {tab.groupTitle && <i className="group-dot" style={{ background: tab.groupColor || 'currentColor' }} aria-label={tab.groupTitle}/>}
      </button>
      <button title={`${tab.title}\n${tab.originalUrl || tab.url}\nOpened ${clock(tab.openedAt)}${tab.closedAt ? ' · Closed ' + clock(tab.closedAt) : ' · Open'}`}
        aria-label={`View ${tab.title}`} tabIndex={-1}
        className={`tab-bar ${tab.closedAt ? 'is-closed' : ''} ${tab.frozen || tab.discarded ? 'is-frozen' : ''} ${selectedId === tab.id ? 'is-selected' : ''}`}
        style={{ left, width: barWidth, height: barHeight, top: (rowHeight - barHeight) / 2 }}
        onClick={() => onSelect(tab.id)} onDoubleClick={() => { if (!tab.closedAt) onFocus(tab.id); }}>
        {barWidth >= 65 && barHeight >= 16 && <>
          {barWidth > 140 && <span>{domain(tab.originalUrl || tab.url)}</span>}
          <time>{duration((tab.closedAt || now) - tab.openedAt)}</time>
        </>}
      </button>
    </div>;
  };

  return <div className="timeline-scroll" ref={viewportRef} onScroll={updateMarker}><div className="timeline-canvas" ref={canvasRef} style={{ width: Math.max(width, containerWidth), minHeight: contentHeight, '--label-width': `${labelWidth}px`, '--heading-height': `${headingHeight}px`, '--axis-height': `${headerHeight}px` } as React.CSSProperties}>
    <div className="axis-header">
      <span className="axis-start">#　 Page</span>
      {Array.from({ length: tickIntervals + 1 }, (_, i) => {
        const left = padding + i * plotWidth / tickIntervals;
        const tick = session.startedAt + span * i / tickIntervals;
        return tick <= now && Math.abs(left - nowX) > 64 &&
          <span key={i} style={{ left }}>{span < 300000 ? clockWithSeconds(tick) : clock(tick)}</span>;
      })}
    </div>
    <div className="grid-lines">{Array.from({ length: tickIntervals + 1 }, (_, i) => <i key={i} style={{ left: padding + i * plotWidth / tickIntervals }}/>)}</div>
    <div className={`now-line ${draggingTime ? 'dragging' : ''}`} style={{ left: nowX }} role="slider" aria-label="Timeline position" aria-valuetext={clockWithSeconds(time)} aria-valuemin={session.startedAt} aria-valuemax={session.endedAt || now} aria-valuenow={time} tabIndex={0} onPointerDown={startTimeDrag} onPointerMove={moveTimeDrag} onPointerUp={endTimeDrag} onPointerCancel={endTimeDrag} onKeyDown={(event) => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); onTimeChange(Math.max(session.startedAt, Math.min(session.endedAt || now, time + (event.key === 'ArrowRight' ? 1000 : -1000)))); } }}><span>{clockWithSeconds(time)}</span></div>
    {connections && <svg className="connections" width={width} height={contentHeight} aria-label="Tab opener connections"><defs><marker id="arrow" markerWidth="7" markerHeight="7" refX="5" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6" fill="none" stroke="var(--muted)" strokeWidth="1.2"/></marker><marker id="arrow-selected" markerWidth="7" markerHeight="7" refX="5" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6" fill="none" stroke="var(--lime)" strokeWidth="1.2"/></marker></defs>{visibleTabs.map((tab) => {
      const openerId = tab.openerId;
      if (!openerId) return null;
      const parentY = rowY.get(openerId);
      if (parentY === undefined) return null;
      const parent = tabsById.get(openerId)?.tab;
      if (!parent) return null;
      const targetY = rowY.get(tab.id)!;
      const targetX = x(tab.openedAt);
      const sourceX = Math.min(x(parent.closedAt || now), targetX - 14);
      const sourceY = sourceX < x(parent.openedAt) ? parentY : parentY + (parentY < targetY ? barHeight / 2 : -barHeight / 2);
      const startX = Math.max(x(parent.openedAt), sourceX);
      const bend = parentY < targetY ? 5 : -5;
      const active = tab.id === selectedId || tab.openerId === selectedId;
      return <path key={tab.id} d={`M ${startX} ${sourceY} H ${sourceX} L ${sourceX} ${targetY - bend} Q ${sourceX} ${targetY} ${sourceX + 5} ${targetY} L ${targetX - 3} ${targetY}`} stroke={active ? 'var(--lime)' : 'var(--muted)'} strokeWidth={active ? 1.6 : 1.2} opacity={active ? 1 : 0.65} strokeDasharray={tab.openerSource === 'focused-tab' ? '4 3' : undefined} fill="none" markerEnd={`url(#${active ? 'arrow-selected' : 'arrow'})`}/>;
    })}</svg>}
    <div className="timeline-rows"><div className="activity-row" style={{ height: activityRowHeight }} role="slider" aria-label="Active tabs by second" aria-valuemin={session.startedAt} aria-valuemax={session.endedAt || now} aria-valuenow={activityTime} aria-valuetext={`${clockWithSeconds(activityTime)}: ${activityDescription}`} tabIndex={0} title={`${clockWithSeconds(activityTime)} · ${activityDescription}`} onPointerMove={(event) => setActivityHoverTime(activityTimeFromPointer(event))} onPointerLeave={() => setActivityHoverTime(null)} onClick={(event) => { const second = activityTimeFromPointer(event); if (second !== null) onTimeChange(second); }} onKeyDown={(event) => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); onTimeChange(Math.max(session.startedAt, Math.min(session.endedAt || now, time + (event.key === 'ArrowRight' ? 1000 : -1000)))); } }}>
      <div className="activity-row-summary"><Activity size={14}/><strong>Active</strong><span>{activityDescription}</span></div>
      <div className="activity-row-track" style={{ left: padding, width: plotWidth }}>{activitySegments.map(({ entry, start, end }, index) => { const focused = entry.windows.find((window) => window.windowId === entry.focusedWindowId)?.tabId; const active = entry.windows.filter((window) => window.tabId); const tabId = focused || active[0]?.tabId; const palette = ['#8fbafa', '#75d6bc', '#e8ba7b', '#beabfa', '#eda1b6']; const hash = [...(tabId || '')].reduce((value, character) => value + character.charCodeAt(0), 0); const segmentWidth = Math.max(1, x(end) - x(start)); const title = tabId ? tabTitleAt(tabsById.get(tabId)?.tab, start) : 'No active tab'; return <span key={`${entry.at}-${index}`} className={`activity-segment ${focused ? 'focused' : ''}`} style={{ left: x(start) - padding, width: segmentWidth, backgroundColor: tabId ? palette[hash % palette.length] : '#83909e' }}>{segmentWidth > 80 && <span>{title}{active.length > 1 ? ` +${active.length - 1}` : ''}</span>}</span>; })}{plotWidth * 1000 / span >= 4 && <span className="activity-second-ticks" style={{ backgroundSize: `${plotWidth * 1000 / span}px 100%` }}/>}</div>
    </div>{sections.map((section) => <Fragment key={section.key}>
      <button type="button" className={`timeline-separator desktop-separator ${section.isCollapsed ? 'collapsed' : ''}`} onClick={() => onToggle(section.key)} aria-expanded={!section.isCollapsed}><span className="group-mark"><Monitor size={13}/></span><strong>{desktopLabel(section.desktop)}</strong><span className="group-count">{section.tabs.length} {section.tabs.length === 1 ? 'tab' : 'tabs'}</span><span className="separator-chevron">{section.isCollapsed ? <ChevronRight size={13}/> : <ChevronDown size={13}/>}</span></button>
      {!section.isCollapsed && section.windows.map((window) => <Fragment key={window.key}>
        <button type="button" className={`timeline-separator timeline-window-separator ${window.isCollapsed ? 'collapsed' : ''} ${window.tabs.some((tab) => focusedWindowId !== null && tab.windowId === focusedWindowId) ? 'focused-window' : ''}`} onClick={() => onToggle(window.key)} aria-expanded={!window.isCollapsed}><span className="group-mark"><Monitor size={12}/></span><strong>Window {locationLabel(window.window, 'unknown')}</strong><span className="group-count">{window.tabs.length} {window.tabs.length === 1 ? 'tab' : 'tabs'}</span>{window.tabs.some((tab) => focusedWindowId !== null && tab.windowId === focusedWindowId) && <span className="current-group-label">FOCUSED</span>}<span className="separator-chevron">{window.isCollapsed ? <ChevronRight size={12}/> : <ChevronDown size={12}/>}</span></button>
        {!window.isCollapsed && window.tabs.map(renderTab)}
      </Fragment>)}
    </Fragment>)}</div>

  </div></div>;
}

function ScreenView({ tabs, initialTabId, onClose }: { tabs: BrowserTab[]; initialTabId: string; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const desktops = useMemo(() => groupTabsByDesktop(tabs), [tabs]);
  const [initialSelection] = useState(() => {
    const desktop = desktops.find((group) => group.tabs.some((tab) => tab.id === initialTabId));
    const browserWindow = desktop?.windows.find((group) => group.tabs.some((tab) => tab.id === initialTabId));
    return { desktopId: desktop?.desktop, windowKey: browserWindow?.key };
  });
  const [desktopId, setDesktopId] = useState(initialSelection.desktopId);
  const [selectedWindows, setSelectedWindows] = useState(() => new Map(initialSelection.desktopId && initialSelection.windowKey ? [[initialSelection.desktopId, initialSelection.windowKey]] : []));
  const [selectedTabs, setSelectedTabs] = useState(() => new Map(initialSelection.windowKey ? [[initialSelection.windowKey, initialTabId]] : []));
  const desktop = desktops.find((group) => group.desktop === desktopId) ?? desktops[0];
  const browserWindow = desktop && (desktop.windows.find((group) => group.key === selectedWindows.get(desktop.desktop))
    ?? desktop.windows.find((group) => group.tabs.some((item) => item.thumbnail)) ?? desktop.windows[0]);
  const windowTabs = [...(browserWindow?.tabs ?? [])].sort((a, b) => (a.tabIndex ?? Infinity) - (b.tabIndex ?? Infinity) || a.openedAt - b.openedAt);
  const tab = windowTabs.find((item) => item.id === selectedTabs.get(browserWindow?.key ?? ''))
    ?? windowTabs.find((item) => item.thumbnail) ?? windowTabs[0];
  useLayoutEffect(() => { dialogRef.current?.showModal(); }, []);
  useLayoutEffect(() => {
    dialogRef.current?.querySelectorAll('[role="tab"][aria-selected="true"]').forEach((button) => {
      button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }, [desktop?.desktop, browserWindow?.key, tab?.id]);

  function close() {
    dialogRef.current?.close();
    onClose();
  }

  function handleTabKeys(event: React.KeyboardEvent<HTMLDivElement>) {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const index = buttons.findIndex((button) => button === event.target);
    if (index < 0) return;
    event.preventDefault();
    const offset = event.key === 'ArrowLeft' ? -1 : 1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + offset + buttons.length) % buttons.length;
    buttons[next].focus();
    buttons[next].click();
  }

  return <dialog className="screen-view" ref={dialogRef} aria-label="Screen view" onCancel={(event) => { event.preventDefault(); close(); }}>
    <div className="screen-view-toolbar">
      <div className="screen-view-tabs" role="tablist" aria-label="Desktops" onKeyDown={handleTabKeys}>
        {desktops.map((group, index) => {
          const desktopIndex = group.tabs.find((item) => item.desktopIndex != null)?.desktopIndex;
          const active = group === desktop;
          return <button key={group.key} id={`screen-desktop-${index}`} role="tab" aria-selected={active} tabIndex={active ? 0 : -1}
            aria-controls="screen-desktop-panel" onClick={() => setDesktopId(group.desktop)} title={group.desktop === 'unknown' ? undefined : group.desktop}>
            <Monitor size={14}/>{desktopIndex == null ? desktopLabel(group.desktop) : `Desktop ${desktopIndex + 1}`}
          </button>;
        })}
      </div>
      <button className="icon-button" onClick={close} aria-label="Close Screen view" title="Close Screen view (Esc)"><X size={17}/></button>
    </div>
    {desktop ? <div className="screen-view-desktop" id="screen-desktop-panel" role="tabpanel" aria-labelledby={`screen-desktop-${desktops.indexOf(desktop)}`}>
      <div key={desktop.key} className="screen-view-tabs screen-view-windows" role="tablist" aria-label="Windows" onKeyDown={handleTabKeys}>
        {desktop.windows.map((group, index) => <button key={group.key} id={`screen-window-${index}`} role="tab" aria-selected={group === browserWindow}
          tabIndex={group === browserWindow ? 0 : -1} aria-controls="screen-window-panel" title={group.window === 'unknown' ? undefined : `Window ID ${group.window}`}
          onClick={() => setSelectedWindows((previous) => new Map(previous).set(desktop.desktop, group.key))}>
          <Layers3 size={14}/>{group.window === 'unknown' ? 'Window unknown' : `Window ${index + 1}`}
        </button>)}
      </div>
      {browserWindow && <div className="screen-view-window" id="screen-window-panel" role="tabpanel" aria-labelledby={`screen-window-${desktop.windows.indexOf(browserWindow)}`}>
        <div key={browserWindow.key} className="screen-view-tabs screen-view-browser-tabs" role="tablist" aria-label="Browser tabs" onKeyDown={handleTabKeys}
          style={{ '--screen-tab-count': windowTabs.length } as React.CSSProperties}>
          {windowTabs.map((item, index) => <button key={item.id} id={`screen-tab-${index}`} role="tab" aria-selected={item === tab}
            tabIndex={item === tab ? 0 : -1} aria-controls="screen-tab-panel" title={item.title}
            onClick={() => setSelectedTabs((previous) => new Map(previous).set(browserWindow.key, item.id))}>
            <SiteIcon tab={item} size="small"/><span className="screen-view-tab-title">{item.title}</span>
          </button>)}
        </div>
        <div className="screen-view-content" id="screen-tab-panel" role="tabpanel" aria-labelledby={tab && `screen-tab-${windowTabs.indexOf(tab)}`}>
          {tab?.thumbnail ? <button className="screen-view-image" onClick={close} aria-label={`Close screenshot of ${tab.title}`}>
            <img src={tab.thumbnail} alt={`Screenshot of ${tab.title}`} draggable={false}/>
          </button> : <p className="screen-view-empty" role="status">No screenshot captured</p>}
        </div>
      </div>}
    </div> : <p className="screen-view-empty" role="status">No tabs recorded</p>}
  </dialog>;
}

function TabDetail({ tab, session, now, onClose, onSelect, isLive, onFocus, onScreen, onCapture, onFreeze, onUnfreeze, onCloseTab }: { tab: BrowserTab; session: Session; now: number; onClose: () => void; onSelect: (id: string) => void; isLive: boolean; onFocus: () => void; onScreen: () => void; onCapture: () => void; onFreeze: () => void; onUnfreeze: () => void; onCloseTab: () => void }) {
  const [busy, setBusy] = useState(false);
  const paused = tab.frozen || tab.discarded;
  const opener = session.tabs.find((item) => item.id === tab.openerId);
  const children = session.tabs.filter((item) => item.openerId === tab.id);
  const index = session.tabs.indexOf(tab);
  return <aside className="tab-detail"><div className="detail-heading"><span>Tab details <b>#{String(index + 1).padStart(2, '0')}</b></span><div><button className="icon-button" title="Previous tab" aria-label="Previous tab" disabled={index === 0} onClick={() => onSelect(session.tabs[index - 1].id)}><ChevronLeft size={15}/></button><button className="icon-button" title="Next tab" aria-label="Next tab" disabled={index === session.tabs.length - 1} onClick={() => onSelect(session.tabs[index + 1].id)}><ChevronRight size={15}/></button><button className="icon-button" aria-label="Close tab details" onClick={onClose}><X size={16}/></button></div></div><div className="detail-body">
     <div className="detail-preview">
       {tab.thumbnail ? <button className="preview-image" onClick={onScreen} aria-haspopup="dialog" aria-label={`Open screenshot of ${tab.title}`} title="Open Screen view"><img src={tab.thumbnail} alt=""/></button> : <div className="no-preview"><Globe2 size={32}/><span>{tab.closedAt || paused ? 'No preview captured' : 'Waiting for a preview'}</span></div>}
       <span className="preview-badge"><span className={`tiny-dot ${tab.closedAt || paused ? 'gray' : 'green'}`}/>{tab.closedAt || tab.discarded ? 'Last snapshot' : tab.frozen ? 'Frozen snapshot' : 'Latest snapshot'}</span>
       {isLive && !tab.closedAt && !paused && <button className="preview-refresh" disabled={busy} aria-label="Refresh thumbnail" title="Refresh thumbnail" onClick={async () => { setBusy(true); try { await onCapture(); } finally { setBusy(false); } }}><RefreshCw size={13} className={busy ? 'spinning' : ''}/></button>}
     </div>
     <div className="detail-tab-title"><SiteIcon tab={tab}/><div><h3>{tab.title}</h3>{tab.groupTitle && <span className="detail-group" style={{ '--group-color': tab.groupColor || '#9ca8bb' } as React.CSSProperties}><span/> {tab.groupTitle}</span>}</div></div><div className="detail-url" title={tab.originalUrl || tab.url}>{(tab.originalUrl || tab.url).replace(/^https?:\/\//, '')}</div><span className={`status-label ${tab.closedAt && tab.closedAt <= now ? 'closed' : paused ? 'frozen' : 'open'}`}><span className="tiny-dot"/>{tab.closedAt ? 'Closed tab' : tab.discarded ? 'Discarded by browser' : tab.frozen ? 'Frozen snapshot' : 'Currently open'}</span>
    <div className="detail-metadata"><div><span>Opened at</span><strong>{clock(tab.openedAt)}<span className="seconds">:{String(new Date(tab.openedAt).getSeconds()).padStart(2, '0')}</span></strong></div><div><span>Duration</span><strong>{duration(Math.min(tab.closedAt || now, now) - tab.openedAt)}</strong></div>{tab.closedAt && <div><span>Closed at</span><strong>{clock(tab.closedAt)}</strong></div>}</div>
    <div className="detail-section"><div className="detail-section-label"><GitBranch size={14}/><span>CONNECTIONS</span></div>{opener ? <><p>{tab.openerSource === 'focused-tab' ? 'Inferred from focused tab' : 'Opened from'}</p><button className="related-tab" onClick={() => onSelect(opener.id)}><SiteIcon tab={opener} size="small"/><span>{opener.title}</span><ArrowUpRight size={13}/></button></> : <p className="root-note">No parent tab</p>}{children.length > 0 && <><p>Opened {children.length} {children.length === 1 ? 'tab' : 'tabs'}</p>{children.map((child) => <button className="related-tab" key={child.id} onClick={() => onSelect(child.id)}><SiteIcon tab={child} size="small"/><span>{child.title}</span><ArrowDownToLine size={12}/></button>)}</>}</div>
    <div className="detail-section navigation-section"><div className="detail-section-label"><Clock3 size={14}/><span>PAGE HISTORY</span><span className="count-pill">{tab.navigations.length}</span></div>{tab.navigations.slice(-4).reverse().map((nav, i) => <div className="navigation-item" key={`${nav.at}-${i}`}><span className="navigation-dot"/><div><strong title={nav.url}>{nav.title || domain(nav.url)}</strong><span>{clock(nav.at)}</span></div></div>)}{tab.navigations.length > 4 && <span className="history-more">+ {tab.navigations.length - 4} earlier pages in the export</span>}</div>
    {tab.groupHistory.length > 1 && <div className="detail-section navigation-section"><div className="detail-section-label"><Layers3 size={14}/><span>GROUP HISTORY</span><span className="count-pill">{tab.groupHistory.length - 1}</span></div>{tab.groupHistory.slice(1).reverse().map((group, i) => <div className="navigation-item" key={`${group.at}-${i}`}><span className="navigation-dot"/><div><strong>{group.title || 'Removed from tab group'}</strong><span>{clock(group.at)}</span></div></div>)}</div>}
    {tab.windowHistory.length > 1 && <div className="detail-section navigation-section"><div className="detail-section-label"><Monitor size={14}/><span>WINDOW MOVEMENT</span><span className="count-pill">{tab.windowHistory.length - 1}</span></div>{tab.windowHistory.slice(1).reverse().map((move, i) => <div className="navigation-item" key={`${move.at}-${i}`}><span className="navigation-dot"/><div><strong>Moved to window {move.windowId}</strong><span>{clock(move.at)}</span></div></div>)}</div>}
      {isLive && !tab.closedAt ? <div className="detail-actions"><button className="button secondary full-width" onClick={onFocus}>{tab.discarded ? 'Wake tab' : 'Go to tab'}<ExternalLink size={14}/></button>{tab.frozen ? <button className="button secondary full-width" onClick={onUnfreeze}><RefreshCw size={14}/>Return to original page</button> : !tab.discarded && session.connectionMode !== 'attached' && <button className="button secondary full-width" onClick={onFreeze}><Snowflake size={14}/>Freeze tab</button>}<button className="text-button close-tab-button" onClick={onCloseTab}><X size={13}/>Close browser tab</button></div> : null}
  </div></aside>;
}

function Modal({ title, subtitle, children, onClose }: { title: string; subtitle?: string; children: React.ReactNode; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    const element = dialogRef.current;
    const focusable = () => Array.from(element?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]') || []);
    focusable()[0]?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const items = focusable();
      if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1)?.focus(); }
      else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0]?.focus(); }
    };
    element?.addEventListener('keydown', trap);
    return () => { element?.removeEventListener('keydown', trap); previous?.focus(); };
  }, []);
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><div className="modal" role="dialog" onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } }} aria-modal="true" aria-labelledby="modal-title" ref={dialogRef}><div className="modal-top"><h2 id="modal-title">{title}</h2><button className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={17}/></button></div>{subtitle && <p className="modal-subtitle">{subtitle}</p>}{children}</div></div>;
}

function LaunchDialog({ onClose, onLaunch, onAttach, onDemo, running, network }: { onAttach: (options: AttachOptions) => Promise<void>; onClose: () => void; onLaunch: (options: LaunchOptions) => Promise<void>; onDemo: () => void; running: boolean; network: NetworkState | null }) {
  const preferences = useRef<LaunchPreferences | null>(null);
  if (!preferences.current) preferences.current = readLaunchPreferences();
  const [browsers, setBrowsers] = useState<BrowserChoice[]>([]);
  const [browser, setBrowser] = useState<BrowserId>(preferences.current.browser || 'helium');
  const [executables, setExecutables] = useState<Partial<Record<BrowserId, string>>>(preferences.current.executables || {});
  const executable = executables[browser] || '';
  const setExecutable = (value: string, target: BrowserId = browser) => setExecutables((current) => ({ ...current, [target]: value }));
  const [mode, setMode] = useState<'launch' | 'attach' | 'mirror'>('launch');
  const [userDataDir, setUserDataDir] = useState('');
  const [address, setAddress] = useState('');
  const [setupMessage, setSetupMessage] = useState('');
  const [openingSettings, setOpeningSettings] = useState(false);
  const attachOptions = { browser, executable: executable || undefined, userDataDir: userDataDir || undefined, address: address || undefined };
  const [name, setName] = useState(() => `Session ${clock(Date.now())}`);
  const [url, setUrl] = useState('https://www.google.com');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [source, setSource] = useState('');
  const sources = network?.config.mode !== 'off' ? network?.peers.filter((peer) => peer.connected).flatMap((peer) => (peer.data?.state.sessions || []).filter((runtime) => runtime.status === 'live' && !runtime.session.mirror).map((runtime) => ({ key: `${peer.id}/${runtime.session.id}`, peerId: peer.id, sessionId: runtime.session.id, label: `${peer.data?.name} · ${runtime.session.name}` }))) || [] : [];
  const selectedSource = sources.find((item) => item.key === source);
  useEffect(() => { api?.getBrowsers().then((items) => { setBrowsers(items); const saved = preferences.current; const savedBrowser = saved?.browser || 'helium'; const savedUsable = !!saved?.executables?.[savedBrowser] || !!items.find((item) => item.id === savedBrowser)?.path; if (!savedUsable) setBrowser(items.find((item) => item.id === 'helium')?.path ? 'helium' : 'chrome'); }).catch((err) => setError(err.message)); }, []);
  return <Modal title="New session" onClose={busy || openingSettings ? () => {} : onClose}>
    {!api ? <div className="desktop-notice"><Monitor size={19}/><div><strong>Web preview</strong><p>Browser controls require the desktop app.</p></div></div> : running ? <div className="desktop-notice"><Radio size={19}/><div><strong>A session is already running.</strong><p>End your current session before starting a new one.</p></div></div> : null}
    <div className="session-mode-options" role="group" aria-label="Session type"><button type="button" className={`button ${mode === 'launch' ? 'primary' : 'secondary'}`} disabled={busy || openingSettings} onClick={() => { setMode('launch'); setError(''); }}>Launch new browser</button><button type="button" className={`button ${mode === 'attach' ? 'primary' : 'secondary'}`} disabled={busy || openingSettings} onClick={() => { setMode('attach'); setError(''); }}>Track active session</button><button type="button" className={`button ${mode === 'mirror' ? 'primary' : 'secondary'}`} disabled={busy || openingSettings} onClick={() => { setMode('mirror'); setError(''); }}>Remote mirror</button></div>
    <form aria-busy={busy} onSubmit={async (event) => { event.preventDefault(); if (mode === 'mirror' && !selectedSource) { setError('Choose a connected remote session.'); return; } setBusy(true); setError(''); try { writeLaunchPreferences({ browser, executables }); if (mode === 'attach') await onAttach({ ...attachOptions, name }); else if (mode === 'mirror' && selectedSource) await onLaunch({ url: 'about:blank', name, mirror: { peerId: selectedSource.peerId, sessionId: selectedSource.sessionId }, mirrorExecutables: executables }); else await onLaunch({ browser, executable: executable || undefined, url, name }); } catch (err) { setError(err instanceof Error ? err.message : 'Unable to launch the browser.'); } finally { setBusy(false); } }}>
      <fieldset className="session-fields" disabled={busy || openingSettings}>{mode === 'mirror' && <><label className="field-label" htmlFor="mirror-source">REMOTE SESSION</label><select id="mirror-source" className="form-input" value={source} onChange={(event) => setSource(event.target.value)}><option value="">Choose a live remote session</option>{sources.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}</select><p className="modal-description">Follow remote windows, navigation, and active tabs. On Windows, desktops map by number (1 → 1, 2 → 2); create the needed local desktops first. Changes on either machine update the other. Connection loss pauses syncing; local edits sync after reconnection.</p>{!sources.length && <p className="form-error">Connect an instance with a live session in Network instances first.</p>}</>}{mode !== 'mirror' && <><label className="field-label">BROWSER</label><div className="browser-options">{(['helium', 'chrome'] as const).map((item) => <button type="button" key={item} aria-pressed={browser === item} className={`browser-option ${browser === item ? 'selected' : ''}`} onClick={() => setBrowser(item)}><span className={`browser-logo ${item}`}>{item === 'helium' ? <span>He</span> : <Globe2 size={24}/>}</span><span><strong>{item === 'helium' ? 'Helium' : 'Google Chrome'}</strong><small>{api ? browsers.find((b) => b.id === item)?.path ? 'Detected' : 'Choose an executable' : 'Chromium-powered'}</small></span><span className="radio-circle">{browser === item && <span/>}</span></button>)}</div></>}
      <label className="field-label" htmlFor="session-name">SESSION NAME</label><input id="session-name" className="form-input" value={name} onChange={(event) => setName(event.target.value)} placeholder="Session name" maxLength={80}/>
      {mode === 'launch' && <><label className="field-label" htmlFor="start-url">STARTING PAGE</label><input id="start-url" className="form-input" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://www.google.com"/></>}
      {mode === 'attach' && <div className="debugging-setup"><p>Track open tabs and browsing from now on. If debugging is off, connecting opens the browser’s setup tab. Enable remote debugging, then connect again.</p><p><strong>When your browser asks to allow debugging, click Allow.</strong> Keep an eye on the browser while Tabline connects.</p><button type="button" className="button secondary" disabled={!api || openingSettings} onClick={async () => { setError(''); setOpeningSettings(true); try { await api!.openDebuggingSettings(attachOptions); setSetupMessage('In the browser tab, enable remote debugging. Return here and click Track active session, then Allow in the browser prompt.'); } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setOpeningSettings(false); } }}><ExternalLink size={15}/>{openingSettings ? 'Opening…' : 'Open debugging settings'}</button><p className="debugging-address">chrome://inspect/#remote-debugging</p>{setupMessage && <p role="status">{setupMessage}</p>}</div>}
      {mode !== 'mirror' && <><button type="button" className="advanced-toggle" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}><Settings2 size={14}/>{mode === 'attach' ? 'Connection settings' : 'Browser executable'} <ChevronDown size={13} className={advanced ? 'rotate' : ''}/></button>
      {advanced && <>{mode === 'attach' && <><label className="field-label" htmlFor="active-profile">USER DATA DIRECTORY (OPTIONAL)</label><input id="active-profile" className="form-input" value={userDataDir} onChange={(event) => setUserDataDir(event.target.value)} placeholder="Auto-detect the browser’s default profile"/><label className="field-label" htmlFor="debugging-address">LOCAL DEBUGGING ADDRESS (OPTIONAL)</label><input id="debugging-address" className="form-input" value={address} onChange={(event) => setAddress(event.target.value)} placeholder="http://127.0.0.1:9222"/></>}<div className="executable-field"><input className="form-input" aria-label="Browser executable path" value={executable} onChange={(event) => setExecutable(event.target.value)} placeholder={browsers.find((item) => item.id === browser)?.path || 'Full path to browser executable'}/><button type="button" className="button secondary" disabled={!api} onClick={async () => { const target = browser; try { const result = await api!.chooseExecutable(); if (result) setExecutable(result, target); } catch (err) { setError(String(err)); } }}><FolderOpen size={16}/>Browse</button></div></>}</>}
      <div className="profile-note"><ShieldCheck size={15}/><span>{mode === 'mirror' ? <>The local browser is chosen automatically to match the source when available.<br/>A dedicated profile keeps your usual browser separate.</> : mode === 'attach' ? <>Your current browser stays open when tracking ends.<br/>Existing history is not imported. Groups and freezing require a launched session.</> : <>Uses a separate browser profile and a localhost connection.</>}</span></div></fieldset>
      {error && <div className="form-error" role="alert">{error}</div>}
      <button type="submit" className="button primary full-width launch-submit" disabled={!api || running || busy || openingSettings || (mode === 'mirror' && !selectedSource)}>{busy ? <RefreshCw size={16} className="spinning"/> : <ArrowUpRight size={17}/>} {busy ? (mode === 'attach' ? 'Click Allow in your browser…' : 'Connecting your browser…') : mode === 'attach' ? 'Track active session' : mode === 'mirror' ? 'Start remote mirror' : `Launch ${browser === 'helium' ? 'Helium' : 'Chrome'}`}</button>
      {!running && <button type="button" className="text-button demo-link" disabled={busy || openingSettings} onClick={onDemo}>Open demo <ArrowRight size={14}/></button>}
    </form>
  </Modal>;
}
