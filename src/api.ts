import type {
  PipelineRunRow,
  RepositoryRow,
  SettingsResponse,
  StatsResponse,
  SyncDirection,
  SyncLogRow,
  ZipDiffPreview,
  ZipImportRow,
  ZipPatternRow,
} from './types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getStats: () => requestJson<StatsResponse>('/api/stats'),
  getSettings: () => requestJson<SettingsResponse>('/api/settings'),
  saveSettings: (payload: {
    githubToken?: string;
    clearGithubToken?: boolean;
    gitlabToken?: string;
    clearGitlabToken?: boolean;
    gitlabBaseUrl?: string;
    syncIntervalMinutes?: number;
    defaultDirection?: SyncDirection;
    autoCreateMirror?: boolean;
    downloadsDir?: string;
    desktopNotifications?: boolean;
    zipExcludePatterns?: string[];
    deleteZipAfterSync?: boolean;
  }) =>
    requestJson<SettingsResponse>('/api/settings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  testConnection: (payload: {
    githubToken?: string;
    gitlabToken?: string;
    gitlabBaseUrl?: string;
    target?: 'all' | 'github' | 'gitlab';
  }) =>
    requestJson<{
      results: {
        github?: { ok: boolean; username?: string; scopes?: string; latencyMs?: number; error?: string };
        gitlab?: { ok: boolean; username?: string; scopes?: string; latencyMs?: number; error?: string };
      };
      github: SettingsResponse['github'];
      gitlab: SettingsResponse['gitlab'];
    }>('/api/settings/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  refreshCatalog: () =>
    requestJson<{ summary: { githubRepos: number; gitlabRepos: number; githubRuns: number; gitlabRuns: number; latencyMs: number }; stats: StatsResponse }>(
      '/api/refresh',
      { method: 'POST' }
    ),
  getRepositories: () => requestJson<{ repositories: RepositoryRow[] }>('/api/repositories'),
  updateRepository: (
    id: number,
    patch: { direction?: SyncDirection; autoSync?: boolean; ignored?: boolean; mirrorDismissed?: boolean }
  ) =>
    requestJson<{ repository: RepositoryRow; stats: StatsResponse }>(`/api/repositories/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  createMirror: (
    id: number,
    payload: { targetPlatform: 'github' | 'gitlab'; visibility?: 'public' | 'private'; initialSync?: boolean }
  ) =>
    requestJson<{
      repository: RepositoryRow;
      syncResult: { status: string; commitsSynced: number; message: string; durationMs: number } | null;
      stats: StatsResponse;
    }>(`/api/repositories/${id}/create-mirror`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  mapRepositories: (payload: {
    githubRepoFullName: string;
    gitlabPathWithNamespace: string;
    direction?: SyncDirection;
  }) =>
    requestJson<{ repository: RepositoryRow }>('/api/repositories/map', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteRepository: (
    id: number,
    payload: {
      deleteGithub: boolean;
      deleteGitlab: boolean;
      confirmGithubFullName?: string;
      confirmGitlabPath?: string;
    }
  ) =>
    requestJson<{
      results: {
        github?: { ok: boolean; target: string; error?: string };
        gitlab?: { ok: boolean; target: string; error?: string };
      };
      removedRow: boolean;
      remainingRepository: RepositoryRow | null;
      stats: StatsResponse;
    }>(`/api/repositories/${id}/delete`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getPipelines: (platform: 'all' | 'github' | 'gitlab' = 'all') =>
    requestJson<{ runs: PipelineRunRow[] }>(`/api/pipelines?platform=${encodeURIComponent(platform)}`),
  getLogs: (status = 'all') =>
    requestJson<{ logs: SyncLogRow[] }>(`/api/logs?status=${encodeURIComponent(status)}`),
  clearLogs: () => requestJson<{ ok: boolean }>('/api/logs', { method: 'DELETE' }),
  runSync: (payload?: { pairKey?: string; direction?: SyncDirection }) =>
    requestJson<{
      result?: { status: string; commitsSynced: number; message: string; durationMs: number };
      summary?: { totalProcessed: number; succeeded: number; conflicts: number; errors: number; durationMs: number };
      stats: StatsResponse;
    }>('/api/sync', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),
  restartEngine: () => requestJson<{ ok: boolean; stats: StatsResponse }>('/api/engine/restart', { method: 'POST' }),
  getZipImports: () =>
    requestJson<{
      watchedDir: string;
      dirExists: boolean;
      excludePatterns?: string[];
      deleteZipAfterSync?: boolean;
      imports: ZipImportRow[];
      patterns: ZipPatternRow[];
    }>('/api/zip-imports'),
  scanZipDownloads: () =>
    requestJson<{
      scannedDir: string;
      dirExists: boolean;
      newlyDetected: ZipImportRow[];
      totalPending: number;
      imports: ZipImportRow[];
      patterns: ZipPatternRow[];
      stats: StatsResponse;
    }>('/api/zip-imports/scan', { method: 'POST' }),
  uploadZipFile: (payload: { fileName: string; contentBase64: string }) =>
    requestJson<{ zipImport: ZipImportRow; imports: ZipImportRow[]; stats: StatsResponse }>('/api/zip-imports/upload', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  confirmZipMatch: (id: number, payload: { repoPairKey: string; rememberPattern?: boolean }) =>
    requestJson<{ zipImport: ZipImportRow; patterns: ZipPatternRow[] }>(`/api/zip-imports/${id}/confirm`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  inspectZipDiff: (id: number, repoPairKey: string) =>
    requestJson<{ diff: ZipDiffPreview; imports: ZipImportRow[] }>(`/api/zip-imports/${id}/inspect`, {
      method: 'POST',
      body: JSON.stringify({ repoPairKey }),
    }),
  syncDetectedZips: () =>
    requestJson<{
      summary: {
        scannedDir: string;
        dirExists: boolean;
        newlyDetectedCount: number;
        rematchedCount: number;
        inspectedCount: number;
        errors: string[];
      };
      imports: ZipImportRow[];
      patterns: ZipPatternRow[];
      stats: StatsResponse;
    }>('/api/zip-imports/sync-detected', { method: 'POST' }),
  rematchZip: (id: number) =>
    requestJson<{ zipImport: ZipImportRow; imports: ZipImportRow[] }>(`/api/zip-imports/${id}/rematch`, {
      method: 'POST',
    }),
  commitAndPushZip: (
    id: number,
    payload: {
      repoPairKey: string;
      commitMessage: string;
      commitBody?: string;
      expectedBaseSha?: string;
      targets: 'both' | 'github' | 'gitlab';
      includeDeletes: boolean;
      purgeExcludedFromGit?: boolean;
      deleteZipAfterSuccess?: boolean;
      rememberPattern: boolean;
    }
  ) =>
    requestJson<{
      result: {
        commitSha: string;
        pushedTo: string[];
        commitMessage: string;
        durationMs: number;
        purgedExcludedCount?: number;
        gitignoreUpdated?: boolean;
        deletedSourceZip?: boolean;
        deleteZipError?: string | null;
      };
      imports: ZipImportRow[];
      patterns: ZipPatternRow[];
      stats: StatsResponse;
    }>(`/api/zip-imports/${id}/commit-push`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  purgeExcludedFromRepo: (id: number, payload: { dryRun: boolean; targets?: 'both' | 'github' | 'gitlab' }) =>
    requestJson<{
      result: {
        repoName: string;
        branch: string;
        excludePatterns: string[];
        trackedExcludedFiles: string[];
        trackedExcludedCount: number;
        missingGitignorePatterns: string[];
        purgedCount: number;
        gitignoreUpdated: boolean;
        commitSha: string | null;
        pushedTo: string[];
      };
      stats: StatsResponse;
    }>(`/api/repositories/${id}/purge-excluded`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  dismissZipImport: (id: number) =>
    requestJson<{ zipImport: ZipImportRow; stats: StatsResponse }>(`/api/zip-imports/${id}/dismiss`, {
      method: 'PATCH',
    }),
  deleteZipImport: (id: number) =>
    requestJson<{ ok: boolean; stats: StatsResponse }>(`/api/zip-imports/${id}`, {
      method: 'DELETE',
    }),
  getZipPatterns: () => requestJson<{ patterns: ZipPatternRow[] }>('/api/zip-imports/patterns'),
  deleteZipPattern: (id: number) =>
    requestJson<{ ok: boolean; patterns: ZipPatternRow[] }>(`/api/zip-imports/patterns/${id}`, {
      method: 'DELETE',
    }),
};

export function safeExternalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}
