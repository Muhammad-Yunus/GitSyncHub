export type SyncDirection = 'bidirectional' | 'gh_to_gl' | 'gl_to_gh';

export type NavPage = 'dashboard' | 'repositories' | 'pipelines' | 'logs' | 'zip-imports' | 'settings';

export interface SafeCredentialView {
  configured: boolean;
  connected: boolean;
  tokenHint: string;
  baseUrlHost: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  scopes: string | null;
  lastTestedAt: string | null;
  lastError: string | null;
}

export interface SettingsResponse {
  github: SafeCredentialView;
  gitlab: SafeCredentialView;
  syncIntervalMinutes: number;
  defaultDirection: SyncDirection;
  autoCreateMirror: boolean;
  lastScheduledRunAt: string | null;
  downloadsDir?: string;
  effectiveDownloadsDir?: string;
  defaultDownloadsDir?: string;
  desktopNotifications?: boolean;
  zipExcludePatterns?: string[];
  defaultZipExcludePatterns?: string[];
  deleteZipAfterSync?: boolean;
  encryption?: {
    algorithm: string;
    keySource: string;
  };
}

export interface DailyPipelinePoint {
  date: string;
  label: string;
  github: number;
  gitlab: number;
}

export interface SyncLogRow {
  id: number;
  repoPairKey: string | null;
  repoName: string | null;
  direction: 'gh_to_gl' | 'gl_to_gh' | 'bidirectional' | 'system';
  status: 'success' | 'conflict' | 'error' | 'info';
  commitsSynced: number;
  durationMs: number;
  message: string;
  details: string | null;
  createdAt: string;
}

export interface StatsResponse {
  engine: {
    state: 'idle' | 'syncing' | 'error';
    activeDirection: SyncDirection | null;
    activeRepo: string | null;
    lastError: string | null;
    lastLatencyMs: number | null;
    syncIntervalMinutes: number;
    lastScheduledRunAt?: string | null;
    nextScheduledRunAt?: string | null;
    defaultDirection: SyncDirection;
    autoCreateMirror: boolean;
  };
  counts: {
    totalTracked: number;
    paired: number;
    synced: number;
    conflicts: number;
    errors: number;
    ignored?: number;
    unpairedActive?: number;
    pendingZipImports?: number;
    github: { total: number; public: number; private: number };
    gitlab: { total: number; public: number; private: number };
  };
  alerts?: {
    unpairedRepos: Array<{
      id: number;
      pairKey: string;
      name: string;
      sourcePlatform: 'github' | 'gitlab';
      targetPlatform: 'github' | 'gitlab';
      visibility: string;
    }>;
  };
  pipelines: {
    combinedSuccessRate: number | null;
    github: { totalRuns: number; successRate: number | null };
    gitlab: { totalRuns: number; successRate: number | null };
    dailySeries: DailyPipelinePoint[];
  };
  syncFidelity: number | null;
  lastSyncLog: SyncLogRow | null;
  serverTimeUtc: string;
}

export interface RepositoryRow {
  id: number;
  pairKey: string;
  name: string;
  direction: SyncDirection;
  autoSync: number;
  ignored?: number;
  mirrorDismissed?: number;
  githubRepoFullName: string | null;
  githubUrl: string | null;
  githubVisibility: string | null;
  githubDefaultBranch: string | null;
  githubLastCommitSha: string | null;
  githubLastPushedAt: string | null;
  githubStars: number;
  githubOpenIssues: number;
  githubLanguage: string | null;
  githubIsEmpty?: number;
  gitlabProjectId: number | null;
  gitlabPathWithNamespace: string | null;
  gitlabUrl: string | null;
  gitlabVisibility: string | null;
  gitlabDefaultBranch: string | null;
  gitlabLastCommitSha: string | null;
  gitlabLastPushedAt: string | null;
  gitlabStars: number;
  gitlabOpenIssues: number;
  gitlabIsEmpty?: number;
  syncStatus: 'synced' | 'pending' | 'conflict' | 'error' | 'unpaired' | 'syncing';
  lastSyncAt: string | null;
  lastSyncDurationMs: number | null;
  lastError: string | null;
  commitsAheadGh: number;
  commitsAheadGl: number;
  updatedAt: string;
}

export interface PipelineRunRow {
  id: number;
  platform: 'github' | 'gitlab';
  externalId: string;
  repoFullName: string;
  workflowName: string;
  branch: string;
  status: 'success' | 'failed' | 'running' | 'cancelled' | 'pending';
  durationSeconds: number | null;
  url: string | null;
  commitSha: string | null;
  createdAt: string;
}

export interface ZipMatchCandidate {
  repoId: number;
  pairKey: string;
  name: string;
  githubRepoFullName: string | null;
  gitlabPathWithNamespace: string | null;
  score: number;
  reason: string;
  matchedByPattern: boolean;
}

export interface ZipImportRow {
  id: number;
  fingerprint: string;
  fileName: string;
  source: string;
  stemPattern: string;
  fileSize: number;
  metadataHint: string | null;
  status: string;
  confirmedRepoPairKey: string | null;
  suggestedMatches: ZipMatchCandidate[];
  lastCommitSha: string | null;
  lastCommitMessage: string | null;
  detectedAt: string;
  mergedAt: string | null;
}

export interface ZipPatternRow {
  id: number;
  stemPattern: string;
  repoPairKey: string;
  repoName: string;
  lastUsedAt: string;
  createdAt: string;
}

export interface ZipDiffPreview {
  zipImportId: number;
  fileName: string;
  stemPattern: string;
  repoPairKey: string;
  repoName: string;
  branch: string;
  baseSha: string | null;
  added: string[];
  modified: string[];
  deleted: string[];
  addedCount: number;
  modifiedCount: number;
  deletedCount: number;
  unchangedCount: number;
  skippedCount: number;
  excludedCount?: number;
  excludedPatterns?: string[];
  trackedExcludedFiles?: string[];
  trackedExcludedCount?: number;
  missingGitignorePatterns?: string[];
  truncated: boolean;
  autoCommitMessage: string;
  autoCommitBody: string;
  hasGithub: boolean;
  hasGitlab: boolean;
  divergedWarning: string | null;
}
