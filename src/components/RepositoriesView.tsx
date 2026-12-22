import {
  AlertTriangle,
  ArrowLeftRight,
  ExternalLink,
  GitBranch,
  Globe,
  Link2,
  Lock,
  PlusCircle,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { api, formatRelativeTime, safeExternalUrl } from '../api';
import type { NavPage, RepositoryRow, SyncDirection } from '../types';
import { GitHubMark, GitLabMark } from './BrandIcons';

interface RepositoriesViewProps {
  repositories: RepositoryRow[];
  isLoading: boolean;
  onRefresh: () => Promise<void>;
  onNavigate: (page: NavPage) => void;
  onNotify: (msg: string, tone: 'success' | 'error' | 'info') => void;
}

export function RepositoriesView({
  repositories,
  isLoading,
  onRefresh,
  onNavigate,
  onNotify,
}: RepositoriesViewProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'paired' | 'public' | 'private' | 'conflict' | 'unpaired' | 'empty' | 'ignored'>('all');
  const [syncingKey, setSyncingKey] = useState<string | null>(null);
  const [ghSelection, setGhSelection] = useState('');
  const [glSelection, setGlSelection] = useState('');
  const [mappingBusy, setMappingBusy] = useState(false);
  const [creatingMirrorId, setCreatingMirrorId] = useState<number | null>(null);
  const [dismissingId, setDismissingId] = useState<number | null>(null);

  // Remove repository warning modal state
  const [deleteTarget, setDeleteTarget] = useState<RepositoryRow | null>(null);
  const [deleteGithub, setDeleteGithub] = useState(false);
  const [deleteGitlab, setDeleteGitlab] = useState(false);
  const [confirmGithubInput, setConfirmGithubInput] = useState('');
  const [confirmGitlabInput, setConfirmGitlabInput] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const isGhEmpty = (r: RepositoryRow) => Boolean(r.githubRepoFullName) && r.githubIsEmpty === 1;
  const isGlEmpty = (r: RepositoryRow) => Boolean(r.gitlabPathWithNamespace) && r.gitlabIsEmpty === 1;
  const isAnyEmpty = (r: RepositoryRow) => isGhEmpty(r) || isGlEmpty(r);
  const isAllEmpty = (r: RepositoryRow) => {
    const hasGh = Boolean(r.githubRepoFullName);
    const hasGl = Boolean(r.gitlabPathWithNamespace);
    if (!hasGh && !hasGl) return false;
    return (!hasGh || r.githubIsEmpty === 1) && (!hasGl || r.gitlabIsEmpty === 1);
  };

  const unpairedGh = useMemo(
    () => repositories.filter((r) => r.ignored !== 1 && r.githubRepoFullName && !r.gitlabProjectId),
    [repositories]
  );
  const unpairedGl = useMemo(
    () => repositories.filter((r) => r.ignored !== 1 && !r.githubRepoFullName && r.gitlabProjectId),
    [repositories]
  );
  const unpairedQueue = useMemo(
    () => repositories.filter((r) => r.ignored !== 1 && (!r.githubRepoFullName || !r.gitlabProjectId) && r.mirrorDismissed !== 1),
    [repositories]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return repositories.filter((r) => {
      if (q) {
        const hay = `${r.name} ${r.githubRepoFullName || ''} ${r.gitlabPathWithNamespace || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filter === 'ignored') return r.ignored === 1;
      if (filter === 'empty') return isAnyEmpty(r);
      if (filter === 'paired') return r.ignored !== 1 && Boolean(r.githubRepoFullName && r.gitlabProjectId);
      if (filter === 'unpaired') return r.ignored !== 1 && (!r.githubRepoFullName || !r.gitlabProjectId);
      if (filter === 'conflict') return r.syncStatus === 'conflict' || r.syncStatus === 'error';
      if (filter === 'public') return r.githubVisibility === 'public' || r.gitlabVisibility === 'public';
      if (filter === 'private') return r.githubVisibility === 'private' || r.gitlabVisibility === 'private';
      return true;
    });
  }, [repositories, search, filter]);

  const handleSyncOne = async (repo: RepositoryRow) => {
    setSyncingKey(repo.pairKey);
    try {
      const res = await api.runSync({ pairKey: repo.pairKey, direction: repo.direction });
      onNotify(res.result?.message || `Synced ${repo.name}`, res.result?.status === 'error' ? 'error' : 'success');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Sync failed', 'error');
    } finally {
      setSyncingKey(null);
    }
  };

  const handleUpdateRepo = async (
    repo: RepositoryRow,
    patch: { direction?: SyncDirection; autoSync?: boolean; ignored?: boolean }
  ) => {
    try {
      await api.updateRepository(repo.id, patch);
      if (patch.ignored !== undefined) {
        onNotify(
          patch.ignored
            ? `"${repo.name}" ditandai Ignore (dikecualikan dari sync & notifikasi).`
            : `"${repo.name}" diaktifkan kembali untuk sinkronisasi.`,
          'info'
        );
      }
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update repository setting', 'error');
    }
  };

  const handleManualMap = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ghSelection || !glSelection) return;
    setMappingBusy(true);
    try {
      await api.mapRepositories({
        githubRepoFullName: ghSelection,
        gitlabPathWithNamespace: glSelection,
        direction: 'bidirectional',
      });
      setGhSelection('');
      setGlSelection('');
      onNotify('Repository pair mapped successfully.', 'success');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Mapping failed', 'error');
    } finally {
      setMappingBusy(false);
    }
  };

  const handleCreateMirror = async (repo: RepositoryRow, targetPlatform: 'github' | 'gitlab') => {
    const rawVis = targetPlatform === 'gitlab' ? repo.githubVisibility : repo.gitlabVisibility;
    const visibility: 'public' | 'private' = rawVis === 'public' ? 'public' : 'private';
    setCreatingMirrorId(repo.id);
    try {
      const res = await api.createMirror(repo.id, {
        targetPlatform,
        visibility,
        initialSync: true,
      });
      const label = targetPlatform === 'gitlab' ? 'GitLab' : 'GitHub';
      onNotify(
        res.syncResult?.message || `Mirror "${repo.name}" berhasil dibuat di ${label} (${visibility}).`,
        res.syncResult?.status === 'error' ? 'error' : 'success'
      );
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal membuat mirror repository', 'error');
    } finally {
      setCreatingMirrorId(null);
    }
  };

  const handleDismissMirror = async (repo: RepositoryRow) => {
    setDismissingId(repo.id);
    try {
      await api.updateRepository(repo.id, { mirrorDismissed: true });
      onNotify(`"${repo.name}" disembunyikan dari daftar saran mirror.`, 'info');
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Gagal menyembunyikan repository', 'error');
    } finally {
      setDismissingId(null);
    }
  };

  const openDeleteModal = (repo: RepositoryRow) => {
    setDeleteTarget(repo);
    setDeleteGithub(Boolean(repo.githubRepoFullName));
    setDeleteGitlab(Boolean(repo.gitlabPathWithNamespace && repo.gitlabProjectId));
    setConfirmGithubInput('');
    setConfirmGitlabInput('');
    setDeleteError(null);
  };

  const closeDeleteModal = () => {
    if (deleteBusy) return;
    setDeleteTarget(null);
    setConfirmGithubInput('');
    setConfirmGitlabInput('');
    setDeleteError(null);
  };

  const ghConfirmValid =
    !deleteGithub ||
    (Boolean(deleteTarget?.githubRepoFullName) &&
      confirmGithubInput.trim() === deleteTarget?.githubRepoFullName);
  const glConfirmValid =
    !deleteGitlab ||
    (Boolean(deleteTarget?.gitlabPathWithNamespace) &&
      confirmGitlabInput.trim() === deleteTarget?.gitlabPathWithNamespace);
  const canSubmitDelete = Boolean(
    deleteTarget && (deleteGithub || deleteGitlab) && ghConfirmValid && glConfirmValid && !deleteBusy
  );

  const handleConfirmDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteTarget || !canSubmitDelete) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      const res = await api.deleteRepository(deleteTarget.id, {
        deleteGithub,
        deleteGitlab,
        confirmGithubFullName: deleteGithub ? confirmGithubInput.trim() : undefined,
        confirmGitlabPath: deleteGitlab ? confirmGitlabInput.trim() : undefined,
      });
      const okParts: string[] = [];
      const errParts: string[] = [];
      if (res.results.github) {
        if (res.results.github.ok) okParts.push(`GitHub (${res.results.github.target})`);
        else errParts.push(`GitHub: ${res.results.github.error}`);
      }
      if (res.results.gitlab) {
        if (res.results.gitlab.ok) okParts.push(`GitLab (${res.results.gitlab.target})`);
        else errParts.push(`GitLab: ${res.results.gitlab.error}`);
      }
      await onRefresh();
      if (errParts.length > 0) {
        onNotify(
          `Terhapus: ${okParts.join(', ') || '-'}. Gagal: ${errParts.join(' | ')}`,
          'error'
        );
        setDeleteError(errParts.join(' | '));
        if (res.results.github?.ok) {
          setDeleteGithub(false);
          setConfirmGithubInput('');
        }
        if (res.results.gitlab?.ok) {
          setDeleteGitlab(false);
          setConfirmGitlabInput('');
        }
        if (res.remainingRepository) {
          setDeleteTarget(res.remainingRepository);
        }
      } else {
        onNotify(`Repository berhasil dihapus permanen: ${okParts.join(' & ')}.`, 'success');
        setDeleteTarget(null);
        setConfirmGithubInput('');
        setConfirmGitlabInput('');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal menghapus repository.';
      setDeleteError(msg);
      onNotify(msg, 'error');
    } finally {
      setDeleteBusy(false);
    }
  };

  const statusLabel = (s: RepositoryRow['syncStatus']) => {
    switch (s) {
      case 'synced':
        return { text: 'Synced', cls: 'text-emerald-700' };
      case 'syncing':
        return { text: 'Syncing...', cls: 'text-indigo-700' };
      case 'conflict':
        return { text: 'Conflict', cls: 'text-amber-700' };
      case 'error':
        return { text: 'Error', cls: 'text-rose-700' };
      case 'pending':
        return { text: 'Pending', cls: 'text-sky-700' };
      default:
        return { text: 'Unpaired', cls: 'text-slate-500' };
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Repositories &amp; Mirror Mapping
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Inspect public and private repositories across GitHub and GitLab, configure sync direction, and pair mirrors.
          </p>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={isLoading}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-full glass-pill-control text-xs font-semibold text-slate-800 hover:bg-white/90 transition-colors whitespace-nowrap self-start md:self-auto cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          Refresh Catalog
        </button>
      </div>

      {/* New / Unpaired repositories queue prompting mirror creation on opposite side */}
      {unpairedQueue.length > 0 && (
        <div className="glass-card rounded-[24px] p-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-bold text-slate-900">
                Repo Baru / Belum Punya Mirror ({unpairedQueue.length})
              </h2>
              <p className="text-[11.5px] text-slate-600 mt-0.5">
                Ditemukan hanya di salah satu sisi (GitHub atau GitLab). Pilih apakah ingin membuat repository mirror di sisi lainnya.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
            {unpairedQueue.map((repo) => {
              const onlyOnGh = Boolean(repo.githubRepoFullName && !repo.gitlabProjectId);
              const targetPlatform: 'github' | 'gitlab' = onlyOnGh ? 'gitlab' : 'github';
              const targetLabel = onlyOnGh ? 'GitLab' : 'GitHub';
              const visibility = (onlyOnGh ? repo.githubVisibility : repo.gitlabVisibility) || 'private';
              const busy = creatingMirrorId === repo.id;
              return (
                <div
                  key={repo.id}
                  className="rounded-2xl bg-white/75 border border-white/90 px-3.5 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {onlyOnGh ? (
                      <GitHubMark className="w-4 h-4 text-slate-900 shrink-0" />
                    ) : (
                      <GitLabMark className="w-4 h-4 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 truncate flex items-center gap-1.5">
                        <span className="truncate">{repo.name}</span>
                        {isAnyEmpty(repo) && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold shrink-0">
                            Kosong
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                        <span>Hanya di {onlyOnGh ? 'GitHub' : 'GitLab'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{visibility}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleCreateMirror(repo, targetPlatform)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-[11px] font-semibold hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      <PlusCircle className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                      {busy ? 'Membuat...' : `Buat di ${targetLabel}`}
                    </button>
                    <button
                      type="button"
                      disabled={dismissingId === repo.id}
                      onClick={() => handleDismissMirror(repo)}
                      title="Abaikan saran mirror"
                      aria-label={`Abaikan ${repo.name}`}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Manual pairing bar when unpaired repos exist on both sides */}
      {unpairedGh.length > 0 && unpairedGl.length > 0 && (
        <form
          onSubmit={handleManualMap}
          className="glass-card rounded-[20px] p-4 flex flex-col lg:flex-row items-stretch lg:items-center gap-3"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 whitespace-nowrap">
            <Link2 className="w-4 h-4 text-indigo-600" />
            Pair Mirror
          </div>
          <select
            value={ghSelection}
            onChange={(e) => setGhSelection(e.target.value)}
            className="flex-1 rounded-xl bg-white/80 border border-slate-200/80 px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
          >
            <option value="">Select GitHub repository...</option>
            {unpairedGh.map((r) => (
              <option key={r.id} value={r.githubRepoFullName || ''}>
                {r.githubRepoFullName} ({r.githubVisibility})
              </option>
            ))}
          </select>
          <ArrowLeftRight className="w-4 h-4 text-slate-400 hidden lg:block shrink-0" />
          <select
            value={glSelection}
            onChange={(e) => setGlSelection(e.target.value)}
            className="flex-1 rounded-xl bg-white/80 border border-slate-200/80 px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-orange-400"
          >
            <option value="">Select GitLab project...</option>
            {unpairedGl.map((r) => (
              <option key={r.id} value={r.gitlabPathWithNamespace || ''}>
                {r.gitlabPathWithNamespace} ({r.gitlabVisibility})
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={!ghSelection || !glSelection || mappingBusy}
            className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
          >
            {mappingBusy ? 'Linking...' : 'Link Pair'}
          </button>
        </form>
      )}

      {/* Search & Filter Toolbar */}
      <div className="glass-card rounded-[20px] p-3 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by repository or namespace..."
            className="w-full pl-9 pr-3 py-2 rounded-xl bg-white/75 border border-white/90 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-400"
          />
        </div>

        <div className="flex items-center gap-1 p-1 rounded-xl bg-white/50 overflow-x-auto">
          {(['all', 'paired', 'public', 'private', 'conflict', 'unpaired', 'empty', 'ignored'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors whitespace-nowrap cursor-pointer ${
                filter === tab
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {/* Data Grid */}
      <div className="glass-card rounded-[24px] overflow-hidden">
        {repositories.length === 0 ? (
          <div className="py-16 px-6 text-center flex flex-col items-center gap-3">
            <GitBranch className="w-9 h-9 text-slate-400" />
            <h2 className="font-display text-lg font-bold text-slate-900">No repositories indexed yet</h2>
            <p className="text-sm text-slate-600 max-w-md">
              Connect your GitHub and GitLab Personal Access Tokens in Settings to fetch your real repositories and pair them for mirroring.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="mt-2 px-4 py-2 rounded-full bg-slate-900 text-white text-xs font-semibold hover:bg-slate-800 transition-colors cursor-pointer"
            >
              Configure PATs
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-12 px-6 text-center text-sm text-slate-600">
            No repositories match your current search or filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200/70 text-[11.5px] font-semibold text-slate-500">
                  <th className="py-3 px-4">Repository</th>
                  <th className="py-3 px-4">GitHub Source</th>
                  <th className="py-3 px-4">GitLab Mirror</th>
                  <th className="py-3 px-4">Direction</th>
                  <th className="py-3 px-4">Policy</th>
                  <th className="py-3 px-4">Auto</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Last Sync</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50 text-xs">
                {filtered.map((repo) => {
                  const isIgnored = repo.ignored === 1;
                  const st = isIgnored ? { text: 'Ignored', cls: 'text-slate-400' } : statusLabel(repo.syncStatus);
                  const paired = Boolean(repo.githubRepoFullName && repo.gitlabProjectId);
                  return (
                    <tr
                      key={repo.id}
                      className={`transition-colors ${isIgnored ? 'opacity-65 bg-slate-50/40' : 'hover:bg-white/45'}`}
                    >
                      <td className="py-3 px-4 font-semibold text-slate-900 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span>{repo.name}</span>
                          {isAllEmpty(repo) && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">
                              Kosong
                            </span>
                          )}
                        </div>
                        {repo.githubLanguage && (
                          <div className="text-[11px] font-normal text-slate-500 mt-0.5">{repo.githubLanguage}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {repo.githubRepoFullName ? (
                          <div className="flex items-center gap-1.5">
                            <GitHubMark className="w-3.5 h-3.5 text-slate-800 shrink-0" />
                            {safeExternalUrl(repo.githubUrl) ? (
                              <a
                                href={safeExternalUrl(repo.githubUrl)!}
                                target="_blank"
                                rel="noreferrer"
                                className="text-slate-800 hover:text-indigo-700 inline-flex items-center gap-1"
                              >
                                {repo.githubRepoFullName}
                                <ExternalLink className="w-3 h-3 opacity-50" />
                              </a>
                            ) : (
                              <span className="text-slate-800">{repo.githubRepoFullName}</span>
                            )}
                            <span className="text-slate-400 inline-flex items-center gap-0.5 text-[11px] ml-1">
                              {repo.githubVisibility === 'public' ? (
                                <Globe className="w-3 h-3" />
                              ) : (
                                <Lock className="w-3 h-3" />
                              )}
                              {repo.githubVisibility}
                            </span>
                            {isGhEmpty(repo) && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">
                                Kosong
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">Not linked</span>
                        )}
                        {repo.githubLastCommitSha ? (
                          <div className="font-mono text-[10.5px] text-slate-500 mt-0.5 tabular-nums">
                            {repo.githubDefaultBranch} · {repo.githubLastCommitSha}
                          </div>
                        ) : isGhEmpty(repo) ? (
                          <div className="text-[10.5px] text-amber-700/90 italic mt-0.5">
                            Belum ada commit
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {repo.gitlabPathWithNamespace ? (
                          <div className="flex items-center gap-1.5">
                            <GitLabMark className="w-3.5 h-3.5 shrink-0" />
                            {safeExternalUrl(repo.gitlabUrl) ? (
                              <a
                                href={safeExternalUrl(repo.gitlabUrl)!}
                                target="_blank"
                                rel="noreferrer"
                                className="text-slate-800 hover:text-orange-700 inline-flex items-center gap-1"
                              >
                                {repo.gitlabPathWithNamespace}
                                <ExternalLink className="w-3 h-3 opacity-50" />
                              </a>
                            ) : (
                              <span className="text-slate-800">{repo.gitlabPathWithNamespace}</span>
                            )}
                            <span className="text-slate-400 inline-flex items-center gap-0.5 text-[11px] ml-1">
                              {repo.gitlabVisibility === 'public' ? (
                                <Globe className="w-3 h-3" />
                              ) : (
                                <Lock className="w-3 h-3" />
                              )}
                              {repo.gitlabVisibility}
                            </span>
                            {isGlEmpty(repo) && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">
                                Kosong
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">Not linked</span>
                        )}
                        {repo.gitlabLastCommitSha ? (
                          <div className="font-mono text-[10.5px] text-slate-500 mt-0.5 tabular-nums">
                            {repo.gitlabDefaultBranch} · {repo.gitlabLastCommitSha}
                          </div>
                        ) : isGlEmpty(repo) ? (
                          <div className="text-[10.5px] text-amber-700/90 italic mt-0.5">
                            Belum ada commit
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <select
                          value={repo.direction}
                          onChange={(e) =>
                            handleUpdateRepo(repo, { direction: e.target.value as SyncDirection })
                          }
                          aria-label={`Sync direction for ${repo.name}`}
                          className="rounded-lg bg-white/80 border border-slate-200/80 px-2 py-1 text-[11.5px] text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                        >
                          <option value="bidirectional">GH ⇄ GL</option>
                          <option value="gh_to_gl">GH → GL</option>
                          <option value="gl_to_gh">GL → GH</option>
                        </select>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleUpdateRepo(repo, { ignored: !isIgnored })}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                            isIgnored
                              ? 'bg-slate-200 text-slate-700 hover:bg-emerald-100 hover:text-emerald-800'
                              : 'bg-emerald-100 text-emerald-800 hover:bg-slate-200 hover:text-slate-700'
                          }`}
                        >
                          {isIgnored ? 'Ignored' : 'Synced'}
                        </button>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <button
                          type="button"
                          disabled={isIgnored}
                          onClick={() => handleUpdateRepo(repo, { autoSync: repo.autoSync !== 1 })}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-40 ${
                            repo.autoSync === 1 && !isIgnored
                              ? 'bg-indigo-100 text-indigo-800'
                              : 'bg-slate-100 text-slate-500'
                          }`}
                        >
                          {repo.autoSync === 1 && !isIgnored ? 'On' : 'Off'}
                        </button>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span className={`font-semibold ${st.cls}`}>{st.text}</span>
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-[11px] text-slate-600 tabular-nums whitespace-nowrap">
                        {formatRelativeTime(repo.lastSyncAt)}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={!paired || isIgnored || syncingKey === repo.pairKey}
                            onClick={() => handleSyncOne(repo)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-[11px] font-semibold hover:bg-slate-800 disabled:opacity-40 transition-colors cursor-pointer"
                          >
                            <RefreshCw className={`w-3 h-3 ${syncingKey === repo.pairKey ? 'animate-spin' : ''}`} />
                            Sync
                          </button>
                          <button
                            type="button"
                            onClick={() => openDeleteModal(repo)}
                            title={`Hapus repository ${repo.name}`}
                            aria-label={`Remove ${repo.name}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-200 bg-rose-50/70 text-rose-700 text-[11px] font-semibold hover:bg-rose-600 hover:text-white hover:border-rose-600 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            Remove
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Warning Confirmation Modal for Permanent Repository Deletion */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/45 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-repo-modal-title"
          onKeyDown={(e) => {
            if (e.key === 'Escape') closeDeleteModal();
          }}
        >
          <div className="w-full max-w-lg rounded-[24px] bg-white/95 border border-rose-200/80 shadow-2xl p-6 flex flex-col gap-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="p-2.5 rounded-2xl bg-rose-100 text-rose-700 shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h2 id="delete-repo-modal-title" className="font-display text-lg font-bold text-slate-900">
                    Hapus Repository Permanen
                  </h2>
                  <p className="text-xs text-slate-600 mt-1">
                    Tindakan ini akan menghapus repository langsung dari GitHub dan/atau GitLab dan{' '}
                    <span className="font-semibold text-rose-700">tidak dapat dibatalkan</span>.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={closeDeleteModal}
                aria-label="Tutup peringatan"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmDelete} className="flex flex-col gap-3.5">
              {/* GitHub Target */}
              {deleteTarget.githubRepoFullName && (
                <div
                  className={`rounded-2xl border p-3.5 flex flex-col gap-2.5 transition-colors ${
                    deleteGithub
                      ? 'border-rose-300 bg-rose-50/55'
                      : 'border-slate-200 bg-slate-50/60'
                  }`}
                >
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="flex items-center gap-2 text-xs font-semibold text-slate-900 min-w-0">
                      <input
                        type="checkbox"
                        checked={deleteGithub}
                        disabled={deleteBusy}
                        onChange={(e) => {
                          setDeleteGithub(e.target.checked);
                          setConfirmGithubInput('');
                        }}
                        className="rounded border-slate-300 accent-rose-600"
                      />
                      <GitHubMark className="w-4 h-4 text-slate-900 shrink-0" />
                      <span className="truncate font-mono">{deleteTarget.githubRepoFullName}</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 shrink-0">
                      {isGhEmpty(deleteTarget) && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">
                          Kosong
                        </span>
                      )}
                      <span className="text-[10.5px] text-slate-500 capitalize">
                        {deleteTarget.githubVisibility || 'private'}
                      </span>
                    </span>
                  </label>
                  {deleteGithub && (
                    <div className="flex flex-col gap-1">
                      <span className="text-[11px] text-slate-600">
                        Ketik <code className="px-1 py-0.5 rounded bg-white border border-rose-200 font-mono text-rose-700 select-all">{deleteTarget.githubRepoFullName}</code> untuk konfirmasi:
                      </span>
                      <input
                        type="text"
                        value={confirmGithubInput}
                        disabled={deleteBusy}
                        onChange={(e) => setConfirmGithubInput(e.target.value)}
                        placeholder={deleteTarget.githubRepoFullName}
                        autoComplete="off"
                        spellCheck={false}
                        className="w-full rounded-xl bg-white border border-rose-200 px-3 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-400"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* GitLab Target */}
              {deleteTarget.gitlabPathWithNamespace && deleteTarget.gitlabProjectId && (
                <div
                  className={`rounded-2xl border p-3.5 flex flex-col gap-2.5 transition-colors ${
                    deleteGitlab
                      ? 'border-rose-300 bg-rose-50/55'
                      : 'border-slate-200 bg-slate-50/60'
                  }`}
                >
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="flex items-center gap-2 text-xs font-semibold text-slate-900 min-w-0">
                      <input
                        type="checkbox"
                        checked={deleteGitlab}
                        disabled={deleteBusy}
                        onChange={(e) => {
                          setDeleteGitlab(e.target.checked);
                          setConfirmGitlabInput('');
                        }}
                        className="rounded border-slate-300 accent-rose-600"
                      />
                      <GitLabMark className="w-4 h-4 shrink-0" />
                      <span className="truncate font-mono">{deleteTarget.gitlabPathWithNamespace}</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 shrink-0">
                      {isGlEmpty(deleteTarget) && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">
                          Kosong
                        </span>
                      )}
                      <span className="text-[10.5px] text-slate-500 capitalize">
                        {deleteTarget.gitlabVisibility || 'private'}
                      </span>
                    </span>
                  </label>
                  {deleteGitlab && (
                    <div className="flex flex-col gap-1">
                      <span className="text-[11px] text-slate-600">
                        Ketik <code className="px-1 py-0.5 rounded bg-white border border-rose-200 font-mono text-rose-700 select-all">{deleteTarget.gitlabPathWithNamespace}</code> untuk konfirmasi:
                      </span>
                      <input
                        type="text"
                        value={confirmGitlabInput}
                        disabled={deleteBusy}
                        onChange={(e) => setConfirmGitlabInput(e.target.value)}
                        placeholder={deleteTarget.gitlabPathWithNamespace}
                        autoComplete="off"
                        spellCheck={false}
                        className="w-full rounded-xl bg-white border border-rose-200 px-3 py-2 text-xs font-mono text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-rose-400"
                      />
                    </div>
                  )}
                </div>
              )}

              <p className="text-[11px] text-slate-500 leading-relaxed">
                Syarat izin token: GitHub PAT memerlukan scope <code className="font-mono text-slate-700">delete_repo</code>, dan GitLab PAT memerlukan scope <code className="font-mono text-slate-700">api</code> dengan peran Owner.
              </p>

              {deleteError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                  {deleteError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={deleteBusy}
                  onClick={closeDeleteModal}
                  className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-40"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={!canSubmitDelete}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {deleteBusy ? 'Menghapus...' : 'Hapus Permanen'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
