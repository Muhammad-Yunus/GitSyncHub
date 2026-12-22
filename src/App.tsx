import {
  Bell,
  FileArchive,
  FolderGit2,
  Home,
  RefreshCw,
  ScrollText,
  Settings,
  Sparkles,
  Workflow,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { GitSyncLogoMark } from './components/BrandIcons';
import { DashboardView } from './components/DashboardView';
import { LogsView } from './components/LogsView';
import { PipelinesView } from './components/PipelinesView';
import { RepositoriesView } from './components/RepositoriesView';
import { SettingsView } from './components/SettingsView';
import { ZipImportsView } from './components/ZipImportsView';
import { showDesktopNotification } from './notifications';
import type {
  NavPage,
  PipelineRunRow,
  RepositoryRow,
  SettingsResponse,
  StatsResponse,
  SyncLogRow,
} from './types';

const EMPTY_STATS: StatsResponse = {
  engine: {
    state: 'idle',
    activeDirection: null,
    activeRepo: null,
    lastError: null,
    lastLatencyMs: null,
    syncIntervalMinutes: 0,
    defaultDirection: 'bidirectional',
    autoCreateMirror: false,
  },
  counts: {
    totalTracked: 0,
    paired: 0,
    synced: 0,
    conflicts: 0,
    errors: 0,
    github: { total: 0, public: 0, private: 0 },
    gitlab: { total: 0, public: 0, private: 0 },
  },
  pipelines: {
    combinedSuccessRate: null,
    github: { totalRuns: 0, successRate: null },
    gitlab: { totalRuns: 0, successRate: null },
    dailySeries: [],
  },
  syncFidelity: null,
  lastSyncLog: null,
  serverTimeUtc: new Date().toISOString(),
};

const NAV_ITEMS: Array<{ id: NavPage; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'dashboard', label: 'Dashboard', icon: Home },
  { id: 'repositories', label: 'Repositories', icon: FolderGit2 },
  { id: 'zip-imports', label: 'AI Studio ZIP', icon: FileArchive },
  { id: 'pipelines', label: 'CI/CD Pipelines', icon: Workflow },
  { id: 'logs', label: 'Sync Logs', icon: ScrollText },
];

const SEEN_ZIPS_KEY = 'gitsync_seen_zip_fingerprints_v1';
const SEEN_UNPAIRED_KEY = 'gitsync_seen_unpaired_keys_v1';

function readSeenSet(storageKey: string): Set<string> {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

function writeSeenSet(storageKey: string, set: Set<string>) {
  try {
    const trimmed = Array.from(set).slice(-300);
    localStorage.setItem(storageKey, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

export default function App() {
  const [page, setPage] = useState<NavPage>('dashboard');
  const [stats, setStats] = useState<StatsResponse>(EMPTY_STATS);
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [repositories, setRepositories] = useState<RepositoryRow[]>([]);
  const [pipelines, setPipelines] = useState<PipelineRunRow[]>([]);
  const [logs, setLogs] = useState<SyncLogRow[]>([]);

  const [isSyncing, setIsSyncing] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [utcNow, setUtcNow] = useState(() => new Date().toISOString().slice(11, 19));
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' | 'info' } | null>(null);
  const [showAlerts, setShowAlerts] = useState(false);

  const notify = useCallback((msg: string, tone: 'success' | 'error' | 'info') => {
    setToast({ msg, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4800);
    return () => clearTimeout(t);
  }, [toast]);

  // Live UTC Clock
  useEffect(() => {
    const id = setInterval(() => {
      setUtcNow(new Date().toISOString().slice(11, 19));
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const desktopNotifEnabledRef = useRef(true);
  useEffect(() => {
    desktopNotifEnabledRef.current = settings?.desktopNotifications !== false;
  }, [settings?.desktopNotifications]);

  const checkForDesktopAlerts = useCallback(async (latestStats: StatsResponse) => {
    if (!desktopNotifEnabledRef.current) return;

    // 1. New unpaired repos detected on GitHub or GitLab
    const unpairedList = latestStats.alerts?.unpairedRepos || [];
    if (unpairedList.length > 0) {
      const seenUnpaired = readSeenSet(SEEN_UNPAIRED_KEY);
      let changed = false;
      for (const r of unpairedList) {
        if (!seenUnpaired.has(r.pairKey)) {
          seenUnpaired.add(r.pairKey);
          changed = true;
          const srcLabel = r.sourcePlatform === 'github' ? 'GitHub' : 'GitLab';
          const dstLabel = r.targetPlatform === 'github' ? 'GitHub' : 'GitLab';
          showDesktopNotification({
            title: `Repo baru di ${srcLabel}: ${r.name}`,
            body: `Belum ada mirror di ${dstLabel}. Klik untuk membuat mirror atau abaikan.`,
            tag: `unpaired-${r.pairKey}`,
            onClick: () => setPage('repositories'),
          });
        }
      }
      if (changed) writeSeenSet(SEEN_UNPAIRED_KEY, seenUnpaired);
    }

    // 2. New ZIP files detected in Downloads/
    try {
      const zipData = await api.getZipImports();
      const pending = zipData.imports.filter((z) => z.status === 'detected');
      if (pending.length > 0) {
        const seenZips = readSeenSet(SEEN_ZIPS_KEY);
        let changed = false;
        for (const z of pending) {
          if (!seenZips.has(z.fingerprint)) {
            seenZips.add(z.fingerprint);
            changed = true;
            const top = z.suggestedMatches[0];
            showDesktopNotification({
              title: `ZIP baru terdeteksi: ${z.fileName}`,
              body: top
                ? `Apakah ini file version Google AI Studio (${top.name}, ${top.score}%)? Mau aku periksa?`
                : 'Apakah ini file version Google AI Studio? Mau aku periksa?',
              tag: `zip-${z.id}`,
              onClick: () => setPage('zip-imports'),
            });
          }
        }
        if (changed) writeSeenSet(SEEN_ZIPS_KEY, seenZips);
      }
    } catch {
      // Non-fatal polling error
    }
  }, []);

  const loadAllData = useCallback(async () => {
    try {
      const [statsRes, settingsRes, reposRes, pipeRes, logsRes] = await Promise.all([
        api.getStats(),
        api.getSettings(),
        api.getRepositories(),
        api.getPipelines('all'),
        api.getLogs('all'),
      ]);
      setStats(statsRes);
      setSettings(settingsRes);
      setRepositories(reposRes.repositories);
      setPipelines(pipeRes.runs);
      setLogs(logsRes.logs);
      checkForDesktopAlerts(statsRes);
    } catch {
      // Keep UI responsive while backend initializes
    }
  }, [checkForDesktopAlerts]);

  useEffect(() => {
    loadAllData();
    const poll = setInterval(() => {
      api
        .getStats()
        .then((nextStats) => {
          setStats(nextStats);
          checkForDesktopAlerts(nextStats);
        })
        .catch(() => {});
    }, 5000);
    return () => clearInterval(poll);
  }, [loadAllData, checkForDesktopAlerts]);

  const handleRefreshCatalog = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await api.refreshCatalog();
      await loadAllData();
      notify('Catalog and CI/CD runs refreshed from live APIs.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Refresh failed', 'error');
    } finally {
      setIsRefreshing(false);
    }
  }, [loadAllData, notify]);

  const handleSyncAll = useCallback(async () => {
    if (!settings?.github.configured || !settings?.gitlab.configured) {
      setPage('settings');
      notify('Configure both GitHub and GitLab PATs before running sync.', 'info');
      return;
    }
    setIsSyncing(true);
    try {
      const res = await api.runSync();
      setStats(res.stats);
      await loadAllData();
      const s = res.summary;
      notify(
        s
          ? `Sync complete: ${s.succeeded} synced, ${s.conflicts} conflicts, ${s.errors} errors.`
          : 'Sync completed.',
        s && s.errors > 0 ? 'error' : 'success'
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Sync failed', 'error');
    } finally {
      setIsSyncing(false);
    }
  }, [settings, loadAllData, notify]);

  const handleEngineRestart = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const res = await api.restartEngine();
      setStats(res.stats);
      await loadAllData();
      notify('Local sync daemon restarted and scheduler reloaded.', 'info');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Restart failed', 'error');
    } finally {
      setIsRefreshing(false);
    }
  }, [loadAllData, notify]);

  const alertLogs = logs.filter((l) => l.status === 'conflict' || l.status === 'error');
  const pendingZipCount = stats.counts.pendingZipImports || 0;
  const unpairedActiveCount = stats.counts.unpairedActive || 0;
  const totalAlertCount = alertLogs.length + pendingZipCount + unpairedActiveCount;

  return (
    <div className="min-h-screen w-full p-2.5 sm:p-4 lg:p-5 flex items-center justify-center relative">
      <div className="orbital-bg-layer" aria-hidden="true" />
      <div className="glass-shell w-full max-w-[1460px] min-h-[calc(100vh-2.5rem)] px-5 sm:px-7 py-5 sm:py-6 flex flex-col gap-5 relative overflow-x-clip">
        {/* Top Navigation Bar matching exact mockup spacing */}
        <header className="flex items-center justify-between gap-4 relative z-20">
          <div className="flex items-center gap-6 lg:gap-10 min-w-0">
            {/* Left: Brand Lockup */}
            <button
              type="button"
              onClick={() => setPage('dashboard')}
              className="flex items-center gap-3 text-left shrink-0 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-pink-400 rounded-xl"
            >
              <GitSyncLogoMark className="w-10 h-8 shrink-0" />
              <div className="leading-tight">
                <div className="font-display text-[17.5px] font-bold tracking-[-0.02em] text-[#0b1120] whitespace-nowrap">
                  GitSync Hub
                </div>
                <div className="text-[11px] font-medium text-slate-600 whitespace-nowrap">
                  Dual Git Platform OS
                </div>
              </div>
            </button>

            <div className="hidden sm:block h-8 w-px bg-slate-500/25 shrink-0 lg:ml-4" aria-hidden="true" />

            {/* Center-Left: Luminous Iridescent Sphere + Live UTC Clock & Latency */}
            <div className="hidden sm:flex items-center gap-3 lg:ml-4">
              <div className="relative w-8 h-8 rounded-full shrink-0 overflow-hidden shadow-inner border border-white/75">
                <div
                  className="absolute inset-0 orbital-sphere-spin"
                  style={{
                    background:
                      'conic-gradient(from 40deg, #93c5fd, #c084fc, #f472b6, #fdba74, #fde68a, #a5b4fc, #93c5fd)',
                  }}
                />
                <div
                  className="absolute inset-0"
                  style={{
                    background:
                      'radial-gradient(circle at 32% 28%, rgba(255,255,255,0.88) 0%, rgba(255,255,255,0.12) 48%, rgba(139,92,246,0.22) 100%)',
                  }}
                />
              </div>
              <div className="leading-[1.3] font-mono text-[11.5px] text-slate-800 tabular-nums">
                <div>UTC: {utcNow}</div>
                <div className="text-slate-600">
                  {stats.engine.state === 'syncing' || isSyncing
                    ? 'DAEMON: SYNCING'
                    : `LATENCY: ${stats.engine.lastLatencyMs != null ? `${stats.engine.lastLatencyMs}ms` : '—'}`}
                </div>
              </div>
            </div>
          </div>

          {/* Right Quick Actions: 3 sleek frosted circular buttons (NO login/profile menu) */}
          <div className="flex items-center gap-2.5 shrink-0 relative">
            <button
              type="button"
              onClick={handleSyncAll}
              disabled={isSyncing}
              title="Sync All Now"
              aria-label="Sync All Now"
              className="glass-circle-btn w-11 h-11 rounded-full inline-flex items-center justify-center text-slate-800 hover:bg-white/95 disabled:opacity-55 transition-all cursor-pointer"
            >
              <Sparkles className={`w-[18px] h-[18px] ${isSyncing ? 'animate-spin text-fuchsia-600' : 'text-slate-800'}`} />
            </button>

            <button
              type="button"
              onClick={() => setShowAlerts((v) => !v)}
              title="Conflicts & Errors"
              aria-label="Conflicts and Errors"
              className="glass-circle-btn relative w-11 h-11 rounded-full flex items-center justify-center text-slate-800 hover:bg-white/95 transition-all cursor-pointer"
            >
              <Bell className="w-[18px] h-[18px]" />
              {totalAlertCount > 0 && (
                <span className="absolute top-2.5 right-2.5 w-2 h-2 rounded-full bg-rose-500 ring-2 ring-white" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setPage('settings')}
              title="Settings & PAT"
              aria-label="Settings and PAT"
              className={`w-11 h-11 rounded-full flex items-center justify-center transition-all cursor-pointer ${
                page === 'settings'
                  ? 'bg-slate-900 text-white shadow-md'
                  : 'glass-circle-btn text-slate-800 hover:bg-white/95'
              }`}
            >
              <Settings className="w-[18px] h-[18px]" />
            </button>

            {/* Conflict/Error + Pending ZIP + Unpaired Mirror Alert Popover */}
            {showAlerts && (
              <div className="glass-card rounded-2xl p-3.5 w-80 absolute right-0 top-13 z-40 shadow-xl">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-bold text-slate-900">Notifikasi &amp; Peringatan</span>
                  <button
                    type="button"
                    onClick={() => setShowAlerts(false)}
                    className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {(pendingZipCount > 0 || unpairedActiveCount > 0) && (
                  <div className="space-y-1.5 mb-2.5">
                    {pendingZipCount > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowAlerts(false);
                          setPage('zip-imports');
                        }}
                        className="w-full text-left rounded-xl bg-indigo-50/90 hover:bg-indigo-100/90 px-3 py-2 text-[11.5px] text-indigo-900 cursor-pointer"
                      >
                        <div className="font-semibold">{pendingZipCount} file ZIP baru di Downloads/</div>
                        <div className="text-[11px] text-indigo-700 mt-0.5">Klik untuk periksa &amp; cocokkan repo</div>
                      </button>
                    )}
                    {unpairedActiveCount > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowAlerts(false);
                          setPage('repositories');
                        }}
                        className="w-full text-left rounded-xl bg-amber-50/90 hover:bg-amber-100/90 px-3 py-2 text-[11.5px] text-amber-900 cursor-pointer"
                      >
                        <div className="font-semibold">{unpairedActiveCount} repo baru belum punya mirror</div>
                        <div className="text-[11px] text-amber-700 mt-0.5">Klik untuk buat di sisi lainnya</div>
                      </button>
                    )}
                  </div>
                )}

                {alertLogs.length === 0 ? (
                  pendingZipCount === 0 && unpairedActiveCount === 0 ? (
                    <p className="text-xs text-slate-600 py-3">Tidak ada konflik, error, atau antrean baru.</p>
                  ) : null
                ) : (
                  <ul className="space-y-2 max-h-60 overflow-y-auto">
                    {alertLogs.slice(0, 6).map((log) => (
                      <li
                        key={log.id}
                        className="rounded-xl bg-white/75 px-3 py-2 text-[11.5px] text-slate-800"
                      >
                        <div className={`font-semibold capitalize ${log.status === 'error' ? 'text-rose-700' : 'text-amber-700'}`}>
                          {log.status} {log.repoName ? `· ${log.repoName}` : ''}
                        </div>
                        <div className="text-slate-600 mt-0.5 leading-snug">{log.message}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </header>

        {/* Main Workspace: Slim Floating Sidebar + Content Grid (bottom circular button aligned with bottom banner!) */}
        <div className="flex flex-col md:flex-row gap-5 flex-1 min-h-0">
          {/* Left Rail Column */}
          <aside className="flex md:flex-col items-center justify-between gap-4 shrink-0 z-20 md:w-[58px] md:pt-2 md:pb-5">
            {/* Upper Floating Vertical Pill Sidebar matching exact compact height */}
            <nav
              aria-label="Primary navigation"
              className="glass-rail rounded-full p-2 flex md:flex-col items-center gap-2.5 overflow-x-auto max-w-full"
            >
              {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
                const active = page === id;
                const hasBadge =
                  (id === 'zip-imports' && pendingZipCount > 0) ||
                  (id === 'repositories' && unpairedActiveCount > 0);
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setPage(id)}
                    title={label}
                    aria-label={label}
                    aria-current={active ? 'page' : undefined}
                    className={`relative w-10 h-10 rounded-full flex items-center justify-center transition-all duration-150 shrink-0 cursor-pointer ${
                      active
                        ? 'bg-slate-900/[0.07] text-slate-900 ring-1 ring-white/90 shadow-inner'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-white/60'
                    }`}
                  >
                    <Icon className="w-[18px] h-[18px]" />
                    {hasBadge && (
                      <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-indigo-500 ring-2 ring-white" />
                    )}
                  </button>
                );
              })}
            </nav>

            {/* Bottom Standalone Circular Refresh / Engine Restart Button aligned with bottom banner */}
            <button
              type="button"
              onClick={handleEngineRestart}
              disabled={isRefreshing}
              title="Force Refresh & Restart Engine"
              aria-label="Force Refresh and Restart Engine"
              className="glass-circle-btn w-12 h-12 rounded-full flex items-center justify-center text-slate-700 hover:bg-white/95 hover:text-slate-900 transition-all shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-[18px] h-[18px] ${isRefreshing ? 'animate-spin' : ''}`} />
            </button>
          </aside>

          {/* Active Page Viewport */}
          <main className="flex-1 min-w-0 relative z-10">
            {page === 'dashboard' && (
              <DashboardView
                stats={stats}
                settings={settings}
                isSyncing={isSyncing}
                onNavigate={setPage}
                onSyncAll={handleSyncAll}
              />
            )}
            {page === 'repositories' && (
              <RepositoriesView
                repositories={repositories}
                isLoading={isRefreshing}
                onRefresh={handleRefreshCatalog}
                onNavigate={setPage}
                onNotify={notify}
              />
            )}
            {page === 'pipelines' && (
              <PipelinesView
                stats={stats}
                runs={pipelines}
                isLoading={isRefreshing}
                onRefresh={handleRefreshCatalog}
                onNavigate={setPage}
              />
            )}
            {page === 'logs' && (
              <LogsView
                logs={logs}
                isLoading={isRefreshing}
                onRefresh={loadAllData}
                onNotify={notify}
              />
            )}
            {page === 'zip-imports' && (
              <ZipImportsView
                repositories={repositories}
                onRefreshAll={loadAllData}
                onOpenSettings={() => setPage('settings')}
                onNotify={notify}
              />
            )}
            {page === 'settings' && (
              <SettingsView
                settings={settings}
                onSettingsUpdated={setSettings}
                onCatalogRefresh={handleRefreshCatalog}
                onNotify={notify}
              />
            )}
          </main>
        </div>

        {/* Transient Toast Notification */}
        {toast && (
          <div
            role="status"
            className={`fixed bottom-6 right-6 z-50 glass-card rounded-2xl px-4 py-3 text-xs font-medium shadow-lg flex items-center gap-3 max-w-sm ${
              toast.tone === 'error'
                ? 'text-rose-900 border-rose-200/90'
                : toast.tone === 'success'
                  ? 'text-emerald-900 border-emerald-200/90'
                  : 'text-slate-900 border-white'
            }`}
          >
            <span>{toast.msg}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              aria-label="Dismiss notification"
              className="text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
