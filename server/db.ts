import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import path from 'path';
import { getDataDir } from './crypto.ts';
import * as schema from './schema.ts';

const dbPath = path.resolve(getDataDir(), 'gitsync.db');
const sqlite = new Database(dbPath);
sqlite.pragma('journal_mode = WAL');
sqlite.pragma('foreign_keys = ON');

sqlite.exec(`
  CREATE TABLE IF NOT EXISTS credentials (
    id TEXT PRIMARY KEY,
    iv TEXT NOT NULL,
    auth_tag TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    token_hint TEXT NOT NULL,
    base_url_host TEXT,
    username TEXT,
    display_name TEXT,
    avatar_url TEXT,
    scopes TEXT,
    connected INTEGER NOT NULL DEFAULT 0,
    last_tested_at TEXT,
    last_error TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS app_settings (
    id INTEGER PRIMARY KEY,
    sync_interval_minutes INTEGER NOT NULL DEFAULT 0,
    default_direction TEXT NOT NULL DEFAULT 'bidirectional',
    auto_create_mirror INTEGER NOT NULL DEFAULT 0,
    last_scheduled_run_at TEXT,
    engine_state TEXT NOT NULL DEFAULT 'idle',
    last_latency_ms INTEGER,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS repositories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pair_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    direction TEXT NOT NULL DEFAULT 'bidirectional',
    auto_sync INTEGER NOT NULL DEFAULT 1,
    github_repo_full_name TEXT,
    github_url TEXT,
    github_clone_url TEXT,
    github_visibility TEXT,
    github_default_branch TEXT,
    github_last_commit_sha TEXT,
    github_last_pushed_at TEXT,
    github_stars INTEGER NOT NULL DEFAULT 0,
    github_open_issues INTEGER NOT NULL DEFAULT 0,
    github_language TEXT,
    gitlab_project_id INTEGER,
    gitlab_path_with_namespace TEXT,
    gitlab_url TEXT,
    gitlab_clone_url TEXT,
    gitlab_visibility TEXT,
    gitlab_default_branch TEXT,
    gitlab_last_commit_sha TEXT,
    gitlab_last_pushed_at TEXT,
    gitlab_stars INTEGER NOT NULL DEFAULT 0,
    gitlab_open_issues INTEGER NOT NULL DEFAULT 0,
    sync_status TEXT NOT NULL DEFAULT 'unpaired',
    last_sync_at TEXT,
    last_sync_duration_ms INTEGER,
    last_error TEXT,
    commits_ahead_gh INTEGER NOT NULL DEFAULT 0,
    commits_ahead_gl INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pipeline_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    platform TEXT NOT NULL,
    external_id TEXT NOT NULL UNIQUE,
    repo_full_name TEXT NOT NULL,
    workflow_name TEXT NOT NULL,
    branch TEXT NOT NULL,
    status TEXT NOT NULL,
    duration_seconds INTEGER,
    url TEXT,
    commit_sha TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sync_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo_pair_key TEXT,
    repo_name TEXT,
    direction TEXT NOT NULL DEFAULT 'system',
    status TEXT NOT NULL DEFAULT 'info',
    commits_synced INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    message TEXT NOT NULL,
    details TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sync_cache (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS zip_patterns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    stem_pattern TEXT NOT NULL UNIQUE,
    repo_pair_key TEXT NOT NULL,
    repo_name TEXT NOT NULL,
    last_used_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS zip_imports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fingerprint TEXT NOT NULL UNIQUE,
    file_name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'downloads',
    stem_pattern TEXT NOT NULL,
    file_size INTEGER NOT NULL DEFAULT 0,
    metadata_hint TEXT,
    status TEXT NOT NULL DEFAULT 'detected',
    confirmed_repo_pair_key TEXT,
    suggested_matches_json TEXT NOT NULL DEFAULT '[]',
    last_commit_sha TEXT,
    last_commit_message TEXT,
    detected_at TEXT NOT NULL,
    merged_at TEXT
  );
`);

function ensureColumn(table: string, column: string, definition: string) {
  const cols = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn('app_settings', 'downloads_dir', 'TEXT');
ensureColumn('app_settings', 'desktop_notifications', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('app_settings', 'zip_exclude_patterns', 'TEXT');
ensureColumn('app_settings', 'delete_zip_after_sync', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('repositories', 'mirror_dismissed', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('repositories', 'ignored', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('repositories', 'github_is_empty', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('repositories', 'gitlab_is_empty', 'INTEGER NOT NULL DEFAULT 0');

const DEFAULT_EXCLUDE_JSON = JSON.stringify(['.aistudio/artifacts/', 'public/assets/']);

const now = new Date().toISOString();
sqlite
  .prepare(
    `INSERT OR IGNORE INTO app_settings (id, sync_interval_minutes, default_direction, auto_create_mirror, engine_state, desktop_notifications, zip_exclude_patterns, delete_zip_after_sync, updated_at)
     VALUES (1, 0, 'bidirectional', 0, 'idle', 1, ?, 1, ?)`
  )
  .run(DEFAULT_EXCLUDE_JSON, now);

sqlite
  .prepare(`UPDATE app_settings SET zip_exclude_patterns = ? WHERE id = 1 AND zip_exclude_patterns IS NULL`)
  .run(DEFAULT_EXCLUDE_JSON);

export const db = drizzle(sqlite, { schema });
export { sqlite, dbPath };
