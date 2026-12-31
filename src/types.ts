export interface Navigation { url: string; title: string; at: number }
export interface BrowserActivity { at: number; focusedWindowId: string | null; windows: Array<{ windowId: string; tabId: string | null }> }
export interface BrowserTab {
  id: string;
  title: string;
  url: string;
  openedAt: number;
  closedAt: number | null;
  openAtEnd?: boolean;
  openerId: string | null;
  openerSource?: 'navigation' | 'cdp' | 'focused-tab';
  windowId: string | null;
  desktopId: string;
  desktopIndex?: number | null;
  windowBounds?: { left: number; top: number; width: number; height: number; windowState?: string } | null;
  windowHistory: Array<{ windowId: string; desktopId: string; at: number }>;
  extensionTabId?: number | null;
  extensionWindowId?: number | null;
  tabIndex?: number | null;
  pinned?: boolean;
  active?: boolean;
  focused?: boolean;
  lastActiveAt?: number | null;
  inactiveScreenshotAt?: number | null;
  discarded?: boolean;
  frozen?: boolean;
  frozenSlug?: string | null;
  originalUrl?: string | null;
  favicon?: string | null;
  orderHistory?: Array<{ windowId: number | null; index: number; at: number }>;
  groupId: number | null;
  groupTitle: string | null;
  groupColor: string | null;
  groupCollapsed: boolean;
  groupHistory: Array<{ groupId: number | null; title: string | null; color: string | null; at: number }>;
  thumbnail: string | null;
  thumbnailAt: number | null;
  navigations: Navigation[];
}
export interface Session {
  id: string;
  name: string;
  browser: 'helium' | 'chrome';
  startedAt: number;
  endedAt: number | null;
  savedAt?: number;
  recovered?: boolean;
  restoredFromSessionId?: string;
  mirror?: { peerId: string; sessionId: string; instanceId: string; twoWay?: boolean };
  twoWayMirror?: boolean;
  browserDataDir?: string;
  connectionMode?: 'attached';
  profileSourceSessionId?: string | null;
  profileCopySkipped?: string[];
  activityHistory?: BrowserActivity[];
  tabs: BrowserTab[];
}
export interface RuntimeSessionState {
  status: 'idle' | 'launching' | 'live' | 'stopping' | 'error';
  session: Session;
  debugPort: number | null;
  error: string | null;
}
export interface AppState {
  status: 'idle' | 'launching' | 'live' | 'stopping' | 'error';
  session: Session | null;
  debugPort: number | null;
  error: string | null;
  activeSessionId: string | null;
  sessions: RuntimeSessionState[];
}
export interface BrowserChoice { id: 'helium' | 'chrome'; name: string; path: string | null }
export interface LaunchOptions { browser?: 'helium' | 'chrome'; executable?: string; url: string; name: string; mirror?: { peerId: string; sessionId: string }; mirrorExecutables?: Partial<Record<'helium' | 'chrome', string>> }
export interface AttachOptions { browser: 'helium' | 'chrome'; executable?: string; name?: string; userDataDir?: string; address?: string }
export interface SessionSummary { id: string; name: string; startedAt: number; endedAt: number | null; browser: string; tabCount: number; folderId: string | null; order: number | null }
export interface Folder { id: string; name: string; createdAt: number; parentId: string | null }
export interface RestoreResult { state: AppState; requested: number; opened: number; skipped: number; failed: number; desktopFailed: number; groupsRestored: boolean; warnings: string[] }
export interface NetworkConfig {
  mode: 'off' | 'host' | 'client';
  name: string;
  port: number;
  token: string;
  peers: Array<{ id: string; url: string; token: string }>;
}
export interface NetworkPeer {
  id: string;
  url: string;
  connected: boolean;
  error: string | null;
  lastSeen?: number | null;
  data: { instanceId: string; name: string; mode: NetworkConfig['mode']; mirrorProtocol?: number; restoring: boolean; state: AppState; savedSessions: SessionSummary[] } | null;
}
export interface NetworkState {
  config: NetworkConfig;
  instanceId: string;
  listening: boolean;
  port: number | null;
  addresses: string[];
  error: string | null;
  restoring: boolean;
  peers: NetworkPeer[];
}
export interface TablineAPI {
  getNetwork(): Promise<NetworkState>;
  configureNetwork(options: NetworkConfig): Promise<NetworkState>;
  restorePeerSession(peerId: string, sessionId: string, at?: number): Promise<{ opened: number; skipped: number; failed: number; warnings: string[] }>;
  importPeerSession(peerId: string, sessionId: string): Promise<Session>;
  onNetwork(callback: (state: NetworkState) => void): () => void;
  getState(): Promise<AppState>;
  getBrowsers(): Promise<BrowserChoice[]>;
  chooseExecutable(): Promise<string | null>;
  launch(options: LaunchOptions): Promise<AppState>;
  attach(options: AttachOptions): Promise<AppState>;
  openDebuggingSettings(options: AttachOptions): Promise<void>;
  stop(id?: string): Promise<void>;
  selectSession(id: string): Promise<AppState>;
  closeSession(id: string): Promise<AppState>;
  focusTab(id: string): Promise<void>;
  closeTab(id: string): Promise<void>;
  capture(id: string): Promise<string | undefined>;
  freezeTab(id: string): Promise<{ shortUrl: string; slug: string }>;
  unfreezeTab(id: string): Promise<{ originalUrl: string; slug: string }>;
  freezeAllTabs(): Promise<{ items: Array<{ targetId: string; shortUrl: string; slug: string }>; skipped: Array<{ reason: string }>; windows: number }>;
  listSessions(): Promise<SessionSummary[]>;
  loadSession(id: string): Promise<Session>;
  restoreSession(id: string, options?: { browser?: 'helium' | 'chrome'; executable?: string; at?: number }): Promise<RestoreResult>;
  exportSession(session: Session): Promise<boolean>;
  importSession(): Promise<Session | null>;
  listFolders(): Promise<Folder[]>;
  createFolder(name: string, parentId?: string | null): Promise<Folder>;
  renameFolder(id: string, name: string): Promise<Folder>;
  deleteFolder(id: string): Promise<void>;
  setFolderParent(id: string, parentId: string | null): Promise<Folder>;
  setSessionFolder(sessionId: string, folderId: string | null): Promise<void>;
  reorderSession(sessionId: string, targetSessionId: string, before: boolean): Promise<void>;
  renameSession(id: string, name: string): Promise<void>;
  deleteSession(id: string): Promise<void>;
  minimizeWindow(): Promise<void>;
  toggleMaximizeWindow(): Promise<void>;
  closeWindow(): Promise<void>;
  onState(callback: (state: AppState) => void): () => void;
}
declare global { interface Window { tabline?: TablineAPI } }
