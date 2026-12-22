import {
  BellRing,
  CheckCircle2,
  FolderMinus,
  FolderSearch,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { api } from '../api';
import {
  type DesktopNotificationState,
  getDesktopNotificationPermission,
  requestDesktopNotificationPermission,
  showDesktopNotification,
} from '../notifications';
import type { SettingsResponse, SyncDirection } from '../types';
import { GitHubMark, GitLabMark } from './BrandIcons';

interface SettingsViewProps {
  settings: SettingsResponse | null;
  onSettingsUpdated: (next: SettingsResponse) => void;
  onCatalogRefresh: () => Promise<void>;
  onNotify: (msg: string, tone: 'success' | 'error' | 'info') => void;
}

export function SettingsView({
  settings,
  onSettingsUpdated,
  onCatalogRefresh,
  onNotify,
}: SettingsViewProps) {
  const [githubToken, setGithubToken] = useState('');
  const [gitlabToken, setGitlabToken] = useState('');
  const [gitlabBaseUrl, setGitlabBaseUrl] = useState('https://gitlab.com');
  const [syncIntervalMinutes, setSyncIntervalMinutes] = useState(0);
  const [defaultDirection, setDefaultDirection] = useState<SyncDirection>('bidirectional');
  const [autoCreateMirror, setAutoCreateMirror] = useState(false);
  const [downloadsDir, setDownloadsDir] = useState('');
  const [desktopNotifications, setDesktopNotifications] = useState(true);
  const [zipExcludeText, setZipExcludeText] = useState('.aistudio/artifacts/\npublic/assets/');
  const [deleteZipAfterSync, setDeleteZipAfterSync] = useState(true);
  const [notifPerm, setNotifPerm] = useState<DesktopNotificationState>(() => getDesktopNotificationPermission());

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResults, setTestResults] = useState<{
    github?: { ok: boolean; username?: string; scopes?: string; latencyMs?: number; error?: string };
    gitlab?: { ok: boolean; username?: string; scopes?: string; latencyMs?: number; error?: string };
  } | null>(null);

  const defaultExcludes = settings?.defaultZipExcludePatterns?.length
    ? settings.defaultZipExcludePatterns
    : ['.aistudio/artifacts/', 'public/assets/'];

  const presetExcludes = [
    '.aistudio/artifacts/',
    '.aistudio/',
    'public/assets/',
    'public/assets/aistudio/',
    'public/screenshots/',
    'publics/assets/',
  ];

  const parsedExcludeList = zipExcludeText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const toggleExcludePreset = (preset: string) => {
    const lower = preset.toLowerCase();
    const exists = parsedExcludeList.some((item) => item.toLowerCase() === lower);
    const next = exists
      ? parsedExcludeList.filter((item) => item.toLowerCase() !== lower)
      : [...parsedExcludeList, preset];
    setZipExcludeText(next.join('\n'));
  };

  useEffect(() => {
    if (settings) {
      setGitlabBaseUrl(settings.gitlab.baseUrlHost || 'https://gitlab.com');
      setSyncIntervalMinutes(settings.syncIntervalMinutes);
      setDefaultDirection(settings.defaultDirection);
      setAutoCreateMirror(settings.autoCreateMirror);
      setDownloadsDir(settings.downloadsDir || '');
      setDesktopNotifications(settings.desktopNotifications !== false);
      if (Array.isArray(settings.zipExcludePatterns)) {
        setZipExcludeText(settings.zipExcludePatterns.join('\n'));
      }
      setDeleteZipAfterSync(settings.deleteZipAfterSync !== false);
    }
  }, [settings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const updated = await api.saveSettings({
        ...(githubToken.trim() ? { githubToken: githubToken.trim() } : {}),
        ...(gitlabToken.trim() ? { gitlabToken: gitlabToken.trim() } : {}),
        gitlabBaseUrl: gitlabBaseUrl.trim() || 'https://gitlab.com',
        syncIntervalMinutes,
        defaultDirection,
        autoCreateMirror,
        downloadsDir: downloadsDir.trim(),
        desktopNotifications,
        zipExcludePatterns: parsedExcludeList,
        deleteZipAfterSync,
      });
      setGithubToken('');
      setGitlabToken('');
      onSettingsUpdated(updated);
      onNotify('Encrypted settings saved locally with AES-256-GCM.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (target: 'all' | 'github' | 'gitlab' = 'all') => {
    setTesting(true);
    try {
      const res = await api.testConnection({
        target,
        ...(githubToken.trim() ? { githubToken: githubToken.trim() } : {}),
        ...(gitlabToken.trim() ? { gitlabToken: gitlabToken.trim() } : {}),
        gitlabBaseUrl: gitlabBaseUrl.trim() || 'https://gitlab.com',
      });
      setTestResults(res.results);
      if (settings) {
        onSettingsUpdated({
          ...settings,
          github: res.github,
          gitlab: res.gitlab,
        });
      }
      if (githubToken.trim() && res.results.github?.ok) setGithubToken('');
      if (gitlabToken.trim() && res.results.gitlab?.ok) setGitlabToken('');

      const anyOk = res.results.github?.ok || res.results.gitlab?.ok;
      if (anyOk) {
        onNotify('Connection verified. Indexing repositories and pipelines...', 'success');
        await onCatalogRefresh();
      } else {
        onNotify('Connection check failed. Review the details below.', 'error');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Connection test failed', 'error');
    } finally {
      setTesting(false);
    }
  };

  const handleRemoveToken = async (platform: 'github' | 'gitlab') => {
    try {
      const updated = await api.saveSettings(
        platform === 'github' ? { clearGithubToken: true } : { clearGitlabToken: true }
      );
      onSettingsUpdated(updated);
      setTestResults(null);
      onNotify(`${platform === 'github' ? 'GitHub' : 'GitLab'} PAT removed from encrypted vault.`, 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to remove token', 'error');
    }
  };

  return (
    <form onSubmit={handleSave} className="flex flex-col gap-5 max-w-4xl">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Settings &amp; Encrypted PAT Vault
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Personal Access Tokens are encrypted server-side with AES-256-GCM and a unique random 12-byte IV before saving to SQLite. Decrypted tokens are never returned to the browser.
          </p>
        </div>

        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 whitespace-nowrap">
          <ShieldCheck className="w-4 h-4" />
          AES-256-GCM Active
        </div>
      </div>

      {/* Credentials Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* GitHub Card */}
        <div className="glass-card rounded-[24px] p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-full bg-white flex items-center justify-center shadow-xs">
                <GitHubMark className="w-5 h-5 text-slate-900" />
              </div>
              <div>
                <h2 className="font-display text-sm font-bold text-slate-900">GitHub PAT</h2>
                <div className="text-[11px] text-slate-500">Scopes: repo, workflow</div>
              </div>
            </div>
            {settings?.github.configured && (
              <button
                type="button"
                onClick={() => handleRemoveToken('github')}
                aria-label="Remove GitHub token"
                className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50/70 transition-colors cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>

          {settings?.github.configured && (
            <div className="rounded-xl bg-white/65 border border-white/80 px-3 py-2.5 flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <div className="font-mono text-slate-700 truncate">{settings.github.tokenHint}</div>
                {settings.github.username && (
                  <div className="text-[11px] text-emerald-700 mt-0.5 flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3" />@{settings.github.username}
                  </div>
                )}
              </div>
              {settings.github.avatarUrl && (
                <img
                  src={settings.github.avatarUrl}
                  alt={`GitHub avatar for ${settings.github.username || 'account'}`}
                  referrerPolicy="no-referrer"
                  className="w-8 h-8 rounded-full border border-white shrink-0"
                />
              )}
            </div>
          )}

          <div>
            <label htmlFor="gh-pat" className="block text-xs font-semibold text-slate-700 mb-1.5">
              {settings?.github.configured ? 'Replace GitHub Token' : 'GitHub Personal Access Token'}
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="gh-pat"
                type="password"
                autoComplete="off"
                value={githubToken}
                onChange={(e) => setGithubToken(e.target.value)}
                placeholder="ghp_... or github_pat_..."
                className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-white/80 border border-slate-200/80 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400"
              />
            </div>
          </div>

          {testResults?.github && (
            <div
              className={`rounded-xl px-3 py-2 text-xs flex items-start gap-2 ${
                testResults.github.ok
                  ? 'bg-emerald-50/90 text-emerald-900'
                  : 'bg-rose-50/90 text-rose-900'
              }`}
            >
              {testResults.github.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                {testResults.github.ok
                  ? `Authenticated as @${testResults.github.username} (${testResults.github.latencyMs}ms). Scopes: ${testResults.github.scopes}`
                  : testResults.github.error}
              </div>
            </div>
          )}
        </div>

        {/* GitLab Card */}
        <div className="glass-card rounded-[24px] p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-full bg-white flex items-center justify-center shadow-xs">
                <GitLabMark className="w-5 h-5" />
              </div>
              <div>
                <h2 className="font-display text-sm font-bold text-slate-900">GitLab PAT</h2>
                <div className="text-[11px] text-slate-500">Scopes: api, read_repository, write_repository</div>
              </div>
            </div>
            {settings?.gitlab.configured && (
              <button
                type="button"
                onClick={() => handleRemoveToken('gitlab')}
                aria-label="Remove GitLab token"
                className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50/70 transition-colors cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>

          {settings?.gitlab.configured && (
            <div className="rounded-xl bg-white/65 border border-white/80 px-3 py-2.5 flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <div className="font-mono text-slate-700 truncate">{settings.gitlab.tokenHint}</div>
                {settings.gitlab.username && (
                  <div className="text-[11px] text-emerald-700 mt-0.5 flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3" />@{settings.gitlab.username}
                  </div>
                )}
              </div>
              {settings.gitlab.avatarUrl && (
                <img
                  src={settings.gitlab.avatarUrl}
                  alt={`GitLab avatar for ${settings.gitlab.username || 'account'}`}
                  referrerPolicy="no-referrer"
                  className="w-8 h-8 rounded-full border border-white shrink-0"
                />
              )}
            </div>
          )}

          <div>
            <label htmlFor="gl-url" className="block text-xs font-semibold text-slate-700 mb-1.5">
              GitLab Base URL
            </label>
            <input
              id="gl-url"
              type="url"
              value={gitlabBaseUrl}
              onChange={(e) => setGitlabBaseUrl(e.target.value)}
              placeholder="https://gitlab.com"
              className="w-full px-3 py-2 rounded-xl bg-white/80 border border-slate-200/80 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-orange-400"
            />
          </div>

          <div>
            <label htmlFor="gl-pat" className="block text-xs font-semibold text-slate-700 mb-1.5">
              {settings?.gitlab.configured ? 'Replace GitLab Token' : 'GitLab Personal Access Token'}
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="gl-pat"
                type="password"
                autoComplete="off"
                value={gitlabToken}
                onChange={(e) => setGitlabToken(e.target.value)}
                placeholder="glpat-..."
                className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-white/80 border border-slate-200/80 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-orange-400"
              />
            </div>
          </div>

          {testResults?.gitlab && (
            <div
              className={`rounded-xl px-3 py-2 text-xs flex items-start gap-2 ${
                testResults.gitlab.ok
                  ? 'bg-emerald-50/90 text-emerald-900'
                  : 'bg-rose-50/90 text-rose-900'
              }`}
            >
              {testResults.gitlab.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                {testResults.gitlab.ok
                  ? `Authenticated as @${testResults.gitlab.username} (${testResults.gitlab.latencyMs}ms). Scopes: ${testResults.gitlab.scopes}`
                  : testResults.gitlab.error}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Sync Engine Preferences */}
      <div className="glass-card rounded-[24px] p-5 flex flex-col gap-4">
        <h2 className="font-display text-sm font-bold text-slate-900">Sync Schedule &amp; Mirroring Policy</h2>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="sync-interval" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Sync Schedule Interval
            </label>
            <select
              id="sync-interval"
              value={syncIntervalMinutes}
              onChange={(e) => setSyncIntervalMinutes(Number(e.target.value))}
              className="w-full px-3 py-2.5 rounded-xl bg-white/80 border border-slate-200/80 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400"
            >
              <option value={0}>Manual only</option>
              <option value={5}>Every 5 minutes</option>
              <option value={15}>Every 15 minutes</option>
              <option value={30}>Every 30 minutes</option>
              <option value={60}>Every 1 hour</option>
            </select>
          </div>

          <div>
            <label htmlFor="sync-dir" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Default Sync Direction
            </label>
            <select
              id="sync-dir"
              value={defaultDirection}
              onChange={(e) => setDefaultDirection(e.target.value as SyncDirection)}
              className="w-full px-3 py-2.5 rounded-xl bg-white/80 border border-slate-200/80 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400"
            >
              <option value="bidirectional">Bidirectional (GH ⇄ GL)</option>
              <option value="gh_to_gl">GitHub → GitLab</option>
              <option value="gl_to_gh">GitLab → GitHub</option>
            </select>
          </div>
        </div>

        <label className="flex items-start gap-3 pt-1 cursor-pointer">
          <input
            type="checkbox"
            checked={autoCreateMirror}
            onChange={(e) => setAutoCreateMirror(e.target.checked)}
            className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
          />
          <div className="text-xs">
            <div className="font-semibold text-slate-800">Auto-create missing mirror repository</div>
            <div className="text-slate-500 mt-0.5">
              When syncing an unpaired repo with auto-sync enabled, create the matching empty project on the opposite platform preserving public/private visibility.
            </div>
          </div>
        </label>

        {settings?.encryption && (
          <div className="pt-3 border-t border-slate-200/60 text-[11px] text-slate-600 flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>Cipher: {settings.encryption.algorithm}</span>
            <span aria-hidden="true">·</span>
            <span>Key source: {settings.encryption.keySource}</span>
            <span aria-hidden="true">·</span>
            <span>Database: ./data/gitsync.db</span>
          </div>
        )}
      </div>

      {/* Desktop Notifications & AI Studio Downloads Watcher */}
      <div className="glass-card rounded-[24px] p-5 flex flex-col gap-4">
        <div className="flex items-center gap-2">
          <BellRing className="w-4 h-4 text-indigo-600" />
          <h2 className="font-display text-sm font-bold text-slate-900">
            Notifikasi Desktop Chrome &amp; Pemantau Downloads/
          </h2>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl bg-white/65 border border-white/80 p-3.5">
          <div className="text-xs">
            <div className="font-semibold text-slate-900">
              Status Izin Browser:{' '}
              <span
                className={
                  notifPerm === 'granted'
                    ? 'text-emerald-700'
                    : notifPerm === 'denied'
                      ? 'text-rose-700'
                      : 'text-amber-700'
                }
              >
                {notifPerm === 'granted'
                  ? 'Aktif (muncul walau Chrome di-minimize)'
                  : notifPerm === 'denied'
                    ? 'Diblokir di pengaturan Chrome'
                    : notifPerm === 'unsupported'
                      ? 'Browser tidak mendukung'
                      : 'Belum diizinkan'}
              </span>
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              Mengirim notifikasi OS ketika ada repo baru di satu sisi atau file .zip baru masuk ke folder Downloads/.
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {notifPerm !== 'granted' && notifPerm !== 'unsupported' && (
              <button
                type="button"
                onClick={async () => {
                  const res = await requestDesktopNotificationPermission();
                  setNotifPerm(res);
                  if (res === 'granted') {
                    onNotify('Notifikasi Desktop Chrome diaktifkan.', 'success');
                  } else {
                    onNotify('Izin notifikasi ditolak atau ditutup.', 'info');
                  }
                }}
                className="px-3.5 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 cursor-pointer"
              >
                Aktifkan Notifikasi
              </button>
            )}
            {notifPerm === 'granted' && (
              <button
                type="button"
                onClick={() => {
                  const ok = showDesktopNotification({
                    title: 'GitSync Hub — Test Notifikasi',
                    body: 'Notifikasi desktop aktif! File ZIP & repo baru akan tampil di sini.',
                    tag: 'gitsync-test',
                  });
                  onNotify(ok ? 'Test notifikasi dikirim ke OS.' : 'Gagal mengirim test notifikasi.', ok ? 'success' : 'error');
                }}
                className="px-3.5 py-1.5 rounded-lg glass-pill-control text-xs font-semibold text-slate-800 hover:bg-white/95 cursor-pointer"
              >
                Test Notifikasi
              </button>
            )}
          </div>
        </div>

        <label className="flex items-start gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={desktopNotifications}
            onChange={(e) => setDesktopNotifications(e.target.checked)}
            className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
          />
          <div className="text-xs">
            <div className="font-semibold text-slate-800">Kirim notifikasi desktop otomatis</div>
            <div className="text-slate-500 mt-0.5">
              Aktifkan notifikasi otomatis untuk repo baru tanpa mirror dan file ZIP baru dari Google AI Studio.
            </div>
          </div>
        </label>

        <div>
          <label htmlFor="downloads-dir" className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 mb-1.5">
            <FolderSearch className="w-3.5 h-3.5 text-slate-500" />
            Path Folder Downloads yang Dipantau
          </label>
          <input
            id="downloads-dir"
            type="text"
            value={downloadsDir}
            onChange={(e) => setDownloadsDir(e.target.value)}
            placeholder={settings?.defaultDownloadsDir || '~/Downloads'}
            className="w-full px-3 py-2.5 rounded-xl bg-white/80 border border-slate-200/80 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400"
          />
          <p className="text-[11px] text-slate-500 mt-1">
            Kosongkan untuk memakai default: <span className="font-mono">{settings?.effectiveDownloadsDir || settings?.defaultDownloadsDir || '~/Downloads'}</span>
          </p>
        </div>

        <div className="pt-3 border-t border-slate-200/60 flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="zip-exclude-patterns" className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
              <FolderMinus className="w-3.5 h-3.5 text-indigo-600" />
              Folder / File Dikecualikan Saat Sync ZIP (AI Studio)
            </label>
            <button
              type="button"
              onClick={() => setZipExcludeText(defaultExcludes.join('\n'))}
              className="text-[11px] font-semibold text-indigo-700 hover:text-indigo-900 cursor-pointer"
            >
              Reset Default
            </button>
          </div>

          <textarea
            id="zip-exclude-patterns"
            rows={4}
            value={zipExcludeText}
            onChange={(e) => setZipExcludeText(e.target.value)}
            placeholder={'.aistudio/artifacts/\npublic/assets/'}
            className="w-full px-3 py-2.5 rounded-xl bg-white/80 border border-slate-200/80 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400"
          />

          <div className="flex flex-wrap items-center gap-1.5">
            {presetExcludes.map((preset) => {
              const active = parsedExcludeList.some((p) => p.toLowerCase() === preset.toLowerCase());
              return (
                <button
                  key={preset}
                  type="button"
                  onClick={() => toggleExcludePreset(preset)}
                  className={`px-2.5 py-1 rounded-full font-mono text-[11px] border transition-colors cursor-pointer ${
                    active
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-white/75 text-slate-700 border-slate-200/80 hover:bg-white'
                  }`}
                >
                  {active ? '− ' : '+ '}
                  {preset}
                </button>
              );
            })}
          </div>

          <p className="text-[11px] text-slate-500">
            Satu pola per baris (mis. <code className="font-mono">.aistudio/artifacts/</code>, <code className="font-mono">public/assets/</code>, atau <code className="font-mono">*.log</code>). File yang cocok akan dilewati saat ekstrak, diff, dan commit/push—serta tidak akan dihapus dari repo Git meskipun opsi hapus aktif. Jangan lupa klik <strong>Save Encrypted Settings</strong>.
          </p>

          <label className="flex items-start gap-3 pt-2 cursor-pointer">
            <input
              type="checkbox"
              checked={deleteZipAfterSync}
              onChange={(e) => setDeleteZipAfterSync(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <div className="text-xs">
              <div className="font-semibold text-slate-800">Hapus file ZIP dari Downloads/ setelah berhasil sync &amp; push</div>
              <div className="text-slate-500 mt-0.5">
                File sumber <code className="font-mono">.zip</code> hanya akan dihapus otomatis setelah commit dan seluruh push remote (GitHub/GitLab) sukses tanpa error.
              </div>
            </div>
          </label>
        </div>
      </div>

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => handleTest('all')}
          disabled={testing}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full glass-pill-control text-xs font-semibold text-slate-900 hover:bg-white/95 transition-colors disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${testing ? 'animate-spin' : ''}`} />
          {testing ? 'Testing...' : 'Test Connection'}
        </button>

        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer shadow-sm"
        >
          {saving ? 'Encrypting & Saving...' : 'Save Encrypted Settings'}
        </button>
      </div>
    </form>
  );
}
