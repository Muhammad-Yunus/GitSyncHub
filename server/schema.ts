import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const credentials = sqliteTable('credentials', {
  id: text('id').primaryKey(), // 'github' | 'gitlab'
  iv: text('iv').notNull(),
  authTag: text('auth_tag').notNull(),
  ciphertext: text('ciphertext').notNull(),
  tokenHint: text('token_hint').notNull(),
  baseUrlHost: text('base_url_host'), // display-safe origin/host only
  username: text('username'),
  displayName: text('display_name'),
  avatarUrl: text('avatar_url'),
  scopes: text('scopes'),
  connected: integer('connected').notNull().default(0),
  lastTestedAt: text('last_tested_at'),
  lastError: text('last_error'),
  updatedAt: text('updated_at').notNull(),
});

export const appSettings = sqliteTable('app_settings', {
  id: integer('id').primaryKey(), // always 1
  syncIntervalMinutes: integer('sync_interval_minutes').notNull().default(0),
  defaultDirection: text('default_direction').notNull().default('bidirectional'), // 'bidirectional' | 'gh_to_gl' | 'gl_to_gh'
  autoCreateMirror: integer('auto_create_mirror').notNull().default(0),
  lastScheduledRunAt: text('last_scheduled_run_at'),
  engineState: text('engine_state').notNull().default('idle'), // 'idle' | 'syncing' | 'error'
  lastLatencyMs: integer('last_latency_ms'),
  downloadsDir: text('downloads_dir'),
  desktopNotifications: integer('desktop_notifications').notNull().default(1),
  zipExcludePatterns: text('zip_exclude_patterns'),
  deleteZipAfterSync: integer('delete_zip_after_sync').notNull().default(1),
  updatedAt: text('updated_at').notNull(),
});

export const repositories = sqliteTable('repositories', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  pairKey: text('pair_key').notNull().unique(),
  name: text('name').notNull(),
  direction: text('direction').notNull().default('bidirectional'),
  autoSync: integer('auto_sync').notNull().default(1),
  ignored: integer('ignored').notNull().default(0),
  mirrorDismissed: integer('mirror_dismissed').notNull().default(0),

  githubRepoFullName: text('github_repo_full_name'),
  githubUrl: text('github_url'),
  githubCloneUrl: text('github_clone_url'),
  githubVisibility: text('github_visibility'), // 'public' | 'private'
  githubDefaultBranch: text('github_default_branch'),
  githubLastCommitSha: text('github_last_commit_sha'),
  githubLastPushedAt: text('github_last_pushed_at'),
  githubStars: integer('github_stars').notNull().default(0),
  githubOpenIssues: integer('github_open_issues').notNull().default(0),
  githubLanguage: text('github_language'),
  githubIsEmpty: integer('github_is_empty').notNull().default(0),

  gitlabProjectId: integer('gitlab_project_id'),
  gitlabPathWithNamespace: text('gitlab_path_with_namespace'),
  gitlabUrl: text('gitlab_url'),
  gitlabCloneUrl: text('gitlab_clone_url'),
  gitlabVisibility: text('gitlab_visibility'), // 'public' | 'private' | 'internal'
  gitlabDefaultBranch: text('gitlab_default_branch'),
  gitlabLastCommitSha: text('gitlab_last_commit_sha'),
  gitlabLastPushedAt: text('gitlab_last_pushed_at'),
  gitlabStars: integer('gitlab_stars').notNull().default(0),
  gitlabOpenIssues: integer('gitlab_open_issues').notNull().default(0),
  gitlabIsEmpty: integer('gitlab_is_empty').notNull().default(0),

  syncStatus: text('sync_status').notNull().default('unpaired'), // 'synced' | 'pending' | 'conflict' | 'error' | 'unpaired' | 'syncing'
  lastSyncAt: text('last_sync_at'),
  lastSyncDurationMs: integer('last_sync_duration_ms'),
  lastError: text('last_error'),
  commitsAheadGh: integer('commits_ahead_gh').notNull().default(0),
  commitsAheadGl: integer('commits_ahead_gl').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
});

export const pipelineRuns = sqliteTable('pipeline_runs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  platform: text('platform').notNull(), // 'github' | 'gitlab'
  externalId: text('external_id').notNull().unique(),
  repoFullName: text('repo_full_name').notNull(),
  workflowName: text('workflow_name').notNull(),
  branch: text('branch').notNull(),
  status: text('status').notNull(), // 'success' | 'failed' | 'running' | 'cancelled' | 'pending'
  durationSeconds: integer('duration_seconds'),
  url: text('url'),
  commitSha: text('commit_sha'),
  createdAt: text('created_at').notNull(),
});

export const syncLogs = sqliteTable('sync_logs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  repoPairKey: text('repo_pair_key'),
  repoName: text('repo_name'),
  direction: text('direction').notNull().default('system'), // 'gh_to_gl' | 'gl_to_gh' | 'bidirectional' | 'system'
  status: text('status').notNull().default('info'), // 'success' | 'conflict' | 'error' | 'info'
  commitsSynced: integer('commits_synced').notNull().default(0),
  durationMs: integer('duration_ms').notNull().default(0),
  message: text('message').notNull(),
  details: text('details'),
  createdAt: text('created_at').notNull(),
});

export const syncCache = sqliteTable('sync_cache', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const zipPatterns = sqliteTable('zip_patterns', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  stemPattern: text('stem_pattern').notNull().unique(),
  repoPairKey: text('repo_pair_key').notNull(),
  repoName: text('repo_name').notNull(),
  lastUsedAt: text('last_used_at').notNull(),
  createdAt: text('created_at').notNull(),
});

export const zipImports = sqliteTable('zip_imports', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  fingerprint: text('fingerprint').notNull().unique(),
  fileName: text('file_name').notNull(),
  filePath: text('file_path').notNull(),
  source: text('source').notNull().default('downloads'), // 'downloads' | 'upload'
  stemPattern: text('stem_pattern').notNull(),
  fileSize: integer('file_size').notNull().default(0),
  metadataHint: text('metadata_hint'),
  status: text('status').notNull().default('detected'), // 'detected' | 'inspected' | 'merged' | 'dismissed'
  confirmedRepoPairKey: text('confirmed_repo_pair_key'),
  suggestedMatchesJson: text('suggested_matches_json').notNull().default('[]'),
  lastCommitSha: text('last_commit_sha'),
  lastCommitMessage: text('last_commit_message'),
  detectedAt: text('detected_at').notNull(),
  mergedAt: text('merged_at'),
});
