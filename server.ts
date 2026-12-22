import 'dotenv/config';
import { desc, eq } from 'drizzle-orm';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { sanitizeLog } from './server/crypto.ts';
import {
  deleteCredential,
  getDecryptedCredential,
  getSafeCredentialView,
  saveEncryptedCredential,
  updateCredentialMeta,
} from './server/credentialsStore.ts';
import { db } from './server/db.ts';
import { verifyGitHubToken, verifyGitLabToken } from './server/gitClients.ts';
import { appSettings, pipelineRuns, repositories, syncLogs } from './server/schema.ts';
import {
  appendSyncLog,
  computeStatsSnapshot,
  createMirrorForRepository,
  deleteRemoteRepositories,
  getAppSettingsRow,
  refreshCatalogAndPipelines,
  RepoBusyError,
  restartScheduler,
  runFullSync,
  syncRepositoryPair,
} from './server/syncEngine.ts';
import {
  createMirrorSchema,
  deleteRepoSchema,
  mapRepoSchema,
  purgeRepoExcludedSchema,
  saveSettingsSchema,
  syncTriggerSchema,
  testConnectionSchema,
  updateRepoSchema,
  validateGitlabBaseUrl,
  zipCommitPushSchema,
  zipConfirmSchema,
} from './server/validators.ts';
import {
  commitAndPushZipMerge,
  confirmZipMatch,
  DEFAULT_ZIP_EXCLUDE_PATTERNS,
  deleteZipImport,
  deleteZipPattern,
  dismissZipImport,
  getDefaultDownloadsDir,
  getEffectiveDownloadsDir,
  getPendingZipCount,
  getZipExcludePatterns,
  inspectZipAgainstRepo,
  listZipImports,
  listZipPatterns,
  normalizeExcludePatterns,
  purgeExcludedFromRepository,
  registerUploadedZip,
  rematchZipImport,
  scanDownloadsFolder,
  startDownloadsWatcher,
  syncByDetectedZips,
  validateDownloadsDir,
} from './server/zipEngine.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
const globalJsonParser = express.json({ limit: '512kb' });
app.use((req: Request, res: Response, next: NextFunction) => {
  if (req.path === '/api/zip-imports/upload') {
    next();
    return;
  }
  globalJsonParser(req, res, next);
});

// Same-origin CSRF protection for state-changing requests (no wildcard CORS)
app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const origin = req.get('origin');
    if (origin) {
      const host = req.get('x-forwarded-host') || req.get('host');
      try {
        const originHost = new URL(origin).host;
        if (host && originHost !== host) {
          res.status(403).json({ error: 'Cross-origin mutation blocked.' });
          return;
        }
      } catch {
        res.status(403).json({ error: 'Invalid origin header.' });
        return;
      }
    }
  }
  next();
});

// Helper for async route error handling
const asyncHandler =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response) => {
    fn(req, res).catch((err) => {
      if (err instanceof RepoBusyError) {
        res.status(409).json({ error: err.message });
        return;
      }
      const msg = sanitizeLog(err);
      res.status(500).json({ error: msg || 'Unexpected server error.' });
    });
  };

// GET /api/settings — Never returns decrypted PATs
app.get('/api/settings', (_req: Request, res: Response) => {
  const settings = getAppSettingsRow();
  res.json({
    github: getSafeCredentialView('github'),
    gitlab: getSafeCredentialView('gitlab'),
    syncIntervalMinutes: settings.syncIntervalMinutes,
    defaultDirection: settings.defaultDirection,
    autoCreateMirror: settings.autoCreateMirror === 1,
    lastScheduledRunAt: settings.lastScheduledRunAt,
    downloadsDir: settings.downloadsDir || '',
    effectiveDownloadsDir: getEffectiveDownloadsDir(),
    defaultDownloadsDir: getDefaultDownloadsDir(),
    desktopNotifications: settings.desktopNotifications !== 0,
    zipExcludePatterns: getZipExcludePatterns(),
    defaultZipExcludePatterns: DEFAULT_ZIP_EXCLUDE_PATTERNS,
    deleteZipAfterSync: settings.deleteZipAfterSync !== 0,
    encryption: {
      algorithm: 'AES-256-GCM',
      keySource: process.env.ENCRYPTION_KEY ? 'ENCRYPTION_KEY env var' : './data/.master.key (0600)',
    },
  });
});

// POST /api/settings — Save encrypted PATs and sync settings
app.post(
  '/api/settings',
  asyncHandler(async (req, res) => {
    const parsed = saveSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings payload.' });
      return;
    }
    const data = parsed.data;
    const now = new Date().toISOString();

    if (data.clearGithubToken) {
      deleteCredential('github');
      appendSyncLog({
        direction: 'system',
        status: 'info',
        message: 'GitHub PAT removed from encrypted vault.',
      });
    } else if (data.githubToken && data.githubToken.length > 0) {
      saveEncryptedCredential({
        id: 'github',
        token: data.githubToken,
        baseUrl: 'https://api.github.com',
        connected: false,
      });
      appendSyncLog({
        direction: 'system',
        status: 'info',
        message: 'GitHub PAT encrypted with AES-256-GCM and saved locally.',
      });
    }

    let validatedGitlabUrl: string | undefined;
    if (data.gitlabBaseUrl !== undefined && data.gitlabBaseUrl.trim().length > 0) {
      const urlCheck = validateGitlabBaseUrl(data.gitlabBaseUrl);
      if (!urlCheck.valid) {
        res.status(400).json({ error: urlCheck.error });
        return;
      }
      validatedGitlabUrl = urlCheck.normalized;
    }

    if (data.clearGitlabToken) {
      deleteCredential('gitlab');
      appendSyncLog({
        direction: 'system',
        status: 'info',
        message: 'GitLab PAT removed from encrypted vault.',
      });
    } else if (data.gitlabToken && data.gitlabToken.length > 0) {
      const targetBaseUrl = validatedGitlabUrl || getDecryptedCredential('gitlab')?.baseUrl || 'https://gitlab.com';
      saveEncryptedCredential({
        id: 'gitlab',
        token: data.gitlabToken,
        baseUrl: targetBaseUrl,
        connected: false,
      });
      appendSyncLog({
        direction: 'system',
        status: 'info',
        message: 'GitLab PAT encrypted with AES-256-GCM and saved locally.',
      });
    } else if (validatedGitlabUrl) {
      const existingGl = getDecryptedCredential('gitlab');
      if (existingGl) {
        saveEncryptedCredential({
          id: 'gitlab',
          token: existingGl.token,
          baseUrl: validatedGitlabUrl,
          username: existingGl.username,
          displayName: existingGl.displayName,
          avatarUrl: existingGl.avatarUrl,
          scopes: existingGl.scopes,
          connected: existingGl.connected,
          lastTestedAt: existingGl.lastTestedAt,
        });
      }
    }

    let validatedDownloadsDir: string | undefined;
    if (data.downloadsDir !== undefined) {
      const dirCheck = validateDownloadsDir(data.downloadsDir);
      if (!dirCheck.valid) {
        res.status(400).json({ error: dirCheck.error });
        return;
      }
      validatedDownloadsDir = dirCheck.normalized;
    }

    const validatedExcludePatterns =
      data.zipExcludePatterns !== undefined
        ? normalizeExcludePatterns(data.zipExcludePatterns)
        : undefined;

    const current = getAppSettingsRow();
    db.update(appSettings)
      .set({
        syncIntervalMinutes: data.syncIntervalMinutes ?? current.syncIntervalMinutes,
        defaultDirection: data.defaultDirection ?? current.defaultDirection,
        autoCreateMirror:
          data.autoCreateMirror !== undefined ? (data.autoCreateMirror ? 1 : 0) : current.autoCreateMirror,
        downloadsDir: validatedDownloadsDir !== undefined ? (validatedDownloadsDir || null) : current.downloadsDir,
        desktopNotifications:
          data.desktopNotifications !== undefined
            ? (data.desktopNotifications ? 1 : 0)
            : current.desktopNotifications,
        zipExcludePatterns:
          validatedExcludePatterns !== undefined
            ? JSON.stringify(validatedExcludePatterns)
            : current.zipExcludePatterns,
        deleteZipAfterSync:
          data.deleteZipAfterSync !== undefined
            ? (data.deleteZipAfterSync ? 1 : 0)
            : current.deleteZipAfterSync,
        updatedAt: now,
      })
      .where(eq(appSettings.id, 1))
      .run();

    restartScheduler();
    startDownloadsWatcher();

    const updated = getAppSettingsRow();
    res.json({
      github: getSafeCredentialView('github'),
      gitlab: getSafeCredentialView('gitlab'),
      syncIntervalMinutes: updated.syncIntervalMinutes,
      defaultDirection: updated.defaultDirection,
      autoCreateMirror: updated.autoCreateMirror === 1,
      lastScheduledRunAt: updated.lastScheduledRunAt,
      downloadsDir: updated.downloadsDir || '',
      effectiveDownloadsDir: getEffectiveDownloadsDir(),
      defaultDownloadsDir: getDefaultDownloadsDir(),
      desktopNotifications: updated.desktopNotifications !== 0,
      zipExcludePatterns: getZipExcludePatterns(),
      defaultZipExcludePatterns: DEFAULT_ZIP_EXCLUDE_PATTERNS,
      deleteZipAfterSync: updated.deleteZipAfterSync !== 0,
      encryption: {
        algorithm: 'AES-256-GCM',
        keySource: process.env.ENCRYPTION_KEY ? 'ENCRYPTION_KEY env var' : './data/.master.key (0600)',
      },
    });
  })
);

// POST /api/settings/test — Verify live API connections against GitHub & GitLab
app.post(
  '/api/settings/test',
  asyncHandler(async (req, res) => {
    const parsed = testConnectionSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid test request.' });
      return;
    }

    const { target, githubToken, gitlabToken, gitlabBaseUrl } = parsed.data;
    const now = new Date().toISOString();
    const results: {
      github?: { ok: boolean; username?: string; scopes?: string; latencyMs?: number; error?: string };
      gitlab?: { ok: boolean; username?: string; scopes?: string; latencyMs?: number; error?: string };
    } = {};

    if (target === 'all' || target === 'github') {
      const existing = getDecryptedCredential('github');
      const tokenToTest = githubToken?.trim() || existing?.token || '';
      if (!tokenToTest) {
        results.github = { ok: false, error: 'GitHub PAT is not configured.' };
      } else {
        try {
          const { user, latencyMs } = await verifyGitHubToken(tokenToTest);
          if (githubToken?.trim()) {
            saveEncryptedCredential({
              id: 'github',
              token: tokenToTest,
              baseUrl: 'https://api.github.com',
              username: user.login,
              displayName: user.name,
              avatarUrl: user.avatar_url,
              scopes: user.scopes,
              connected: true,
              lastTestedAt: now,
              lastError: null,
            });
          } else {
            updateCredentialMeta('github', {
              username: user.login,
              displayName: user.name,
              avatarUrl: user.avatar_url,
              scopes: user.scopes,
              connected: true,
              lastTestedAt: now,
              lastError: null,
            });
          }
          results.github = { ok: true, username: user.login, scopes: user.scopes, latencyMs };
        } catch (err) {
          const msg = sanitizeLog(err, [tokenToTest]);
          if (existing && !githubToken?.trim()) {
            updateCredentialMeta('github', { connected: false, lastTestedAt: now, lastError: msg });
          }
          results.github = { ok: false, error: msg };
        }
      }
    }

    if (target === 'all' || target === 'gitlab') {
      const existing = getDecryptedCredential('gitlab');
      const tokenToTest = gitlabToken?.trim() || existing?.token || '';
      const rawUrl = gitlabBaseUrl?.trim() || existing?.baseUrl || 'https://gitlab.com';
      const urlCheck = validateGitlabBaseUrl(rawUrl);

      if (!urlCheck.valid) {
        results.gitlab = { ok: false, error: urlCheck.error };
      } else if (!tokenToTest) {
        results.gitlab = { ok: false, error: 'GitLab PAT is not configured.' };
      } else {
        try {
          const { user, latencyMs } = await verifyGitLabToken(urlCheck.normalized, tokenToTest);
          if (gitlabToken?.trim() || gitlabBaseUrl?.trim()) {
            saveEncryptedCredential({
              id: 'gitlab',
              token: tokenToTest,
              baseUrl: urlCheck.normalized,
              username: user.username,
              displayName: user.name,
              avatarUrl: user.avatar_url,
              scopes: user.scopes,
              connected: true,
              lastTestedAt: now,
              lastError: null,
            });
          } else {
            updateCredentialMeta('gitlab', {
              username: user.username,
              displayName: user.name,
              avatarUrl: user.avatar_url,
              scopes: user.scopes,
              connected: true,
              lastTestedAt: now,
              lastError: null,
            });
          }
          results.gitlab = { ok: true, username: user.username, scopes: user.scopes, latencyMs };
        } catch (err) {
          const msg = sanitizeLog(err, [tokenToTest]);
          if (existing && !gitlabToken?.trim()) {
            updateCredentialMeta('gitlab', { connected: false, lastTestedAt: now, lastError: msg });
          }
          results.gitlab = { ok: false, error: msg };
        }
      }
    }

    // Best-effort catalog refresh if either connection verified
    if (results.github?.ok || results.gitlab?.ok) {
      refreshCatalogAndPipelines().catch(() => {
        // Non-blocking warm-up
      });
    }

    res.json({
      results,
      github: getSafeCredentialView('github'),
      gitlab: getSafeCredentialView('gitlab'),
    });
  })
);

// GET /api/stats — Live aggregated metrics from SQLite
app.get('/api/stats', (_req: Request, res: Response) => {
  res.json(computeStatsSnapshot(getPendingZipCount()));
});

// POST /api/refresh — Fetch live repos and CI/CD runs from configured APIs without running git push
app.post(
  '/api/refresh',
  asyncHandler(async (_req, res) => {
    const summary = await refreshCatalogAndPipelines();
    appendSyncLog({
      direction: 'system',
      status: 'info',
      durationMs: summary.latencyMs,
      message: `Catalog refreshed: ${summary.githubRepos} GitHub repos, ${summary.gitlabRepos} GitLab projects, ${summary.githubRuns + summary.gitlabRuns} pipeline runs indexed.`,
    });
    res.json({ summary, stats: computeStatsSnapshot(getPendingZipCount()) });
  })
);

// GET /api/repositories — List tracked repositories
app.get('/api/repositories', (_req: Request, res: Response) => {
  const rows = db.select().from(repositories).orderBy(desc(repositories.updatedAt)).all();
  res.json({ repositories: rows });
});

// PATCH /api/repositories/:id — Update direction, autoSync, or mirrorDismissed toggle
app.patch('/api/repositories/:id', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid repository id.' });
    return;
  }
  const parsed = updateRepoSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update payload.' });
    return;
  }

  const existing = db.select().from(repositories).where(eq(repositories.id, id)).get();
  if (!existing) {
    res.status(404).json({ error: 'Repository not found.' });
    return;
  }

  db.update(repositories)
    .set({
      direction: parsed.data.direction ?? existing.direction,
      autoSync: parsed.data.autoSync !== undefined ? (parsed.data.autoSync ? 1 : 0) : existing.autoSync,
      ignored: parsed.data.ignored !== undefined ? (parsed.data.ignored ? 1 : 0) : existing.ignored,
      mirrorDismissed:
        parsed.data.mirrorDismissed !== undefined
          ? (parsed.data.mirrorDismissed ? 1 : 0)
          : existing.mirrorDismissed,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(repositories.id, id))
    .run();

  res.json({
    repository: db.select().from(repositories).where(eq(repositories.id, id)).get(),
    stats: computeStatsSnapshot(getPendingZipCount()),
  });
});

// POST /api/repositories/:id/create-mirror — Explicitly create missing repo on opposite platform
app.post(
  '/api/repositories/:id/create-mirror',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid repository id.' });
      return;
    }
    const parsed = createMirrorSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid create mirror payload.' });
      return;
    }
    const outcome = await createMirrorForRepository({
      repoId: id,
      targetPlatform: parsed.data.targetPlatform,
      visibility: parsed.data.visibility,
      initialSync: parsed.data.initialSync,
    });
    res.json({
      ...outcome,
      stats: computeStatsSnapshot(getPendingZipCount()),
    });
  })
);

// POST /api/repositories/:id/purge-excluded — Preview or untrack+delete excluded folders from Git (local & remote)
app.post(
  '/api/repositories/:id/purge-excluded',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid repository id.' });
      return;
    }
    const parsed = purgeRepoExcludedSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid purge request.' });
      return;
    }
    const result = await purgeExcludedFromRepository({
      repoId: id,
      dryRun: parsed.data.dryRun,
      targets: parsed.data.targets,
    });
    res.json({ result, stats: computeStatsSnapshot(getPendingZipCount()) });
  })
);

// POST /api/repositories/:id/delete — Permanently delete repo(s) on GitHub and/or GitLab after exact owner/repo confirmation
app.post(
  '/api/repositories/:id/delete',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid repository id.' });
      return;
    }
    const parsed = deleteRepoSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid delete request.' });
      return;
    }

    const existing = db.select().from(repositories).where(eq(repositories.id, id)).get();
    if (!existing) {
      res.status(404).json({ error: 'Repository not found.' });
      return;
    }

    if (!parsed.data.deleteGithub && !parsed.data.deleteGitlab) {
      res.status(400).json({ error: 'Pilih minimal satu platform (GitHub atau GitLab) untuk dihapus.' });
      return;
    }
    if (parsed.data.deleteGithub) {
      if (!existing.githubRepoFullName) {
        res.status(400).json({ error: 'Repository ini tidak tertaut ke GitHub.' });
        return;
      }
      if ((parsed.data.confirmGithubFullName || '').trim() !== existing.githubRepoFullName) {
        res.status(400).json({
          error: `Konfirmasi nama GitHub tidak cocok. Ketik persis "${existing.githubRepoFullName}".`,
        });
        return;
      }
    }
    if (parsed.data.deleteGitlab) {
      if (!existing.gitlabPathWithNamespace || !existing.gitlabProjectId) {
        res.status(400).json({ error: 'Repository ini tidak tertaut ke GitLab.' });
        return;
      }
      if ((parsed.data.confirmGitlabPath || '').trim() !== existing.gitlabPathWithNamespace) {
        res.status(400).json({
          error: `Konfirmasi nama GitLab tidak cocok. Ketik persis "${existing.gitlabPathWithNamespace}".`,
        });
        return;
      }
    }

    const outcome = await deleteRemoteRepositories({
      repoId: id,
      deleteGithub: parsed.data.deleteGithub,
      deleteGitlab: parsed.data.deleteGitlab,
      confirmGithubFullName: parsed.data.confirmGithubFullName,
      confirmGitlabPath: parsed.data.confirmGitlabPath,
    });

    const attempted = [outcome.results.github, outcome.results.gitlab].filter(Boolean);
    const anySuccess = attempted.some((r) => r?.ok);
    const stats = computeStatsSnapshot(getPendingZipCount());

    if (!anySuccess) {
      const firstErr =
        attempted.find((r) => !r?.ok)?.error || 'Gagal menghapus repository pada platform yang dipilih.';
      res.status(502).json({ error: firstErr, ...outcome, stats });
      return;
    }

    res.json({ ...outcome, stats });
  })
);

// POST /api/repositories/map — Manually link a GitHub repo and GitLab project
app.post('/api/repositories/map', (req: Request, res: Response) => {
  const parsed = mapRepoSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid mapping request.' });
    return;
  }
  const { githubRepoFullName, gitlabPathWithNamespace, direction } = parsed.data;
  const ghRow = db
    .select()
    .from(repositories)
    .where(eq(repositories.githubRepoFullName, githubRepoFullName))
    .get();
  const glRow = db
    .select()
    .from(repositories)
    .where(eq(repositories.gitlabPathWithNamespace, gitlabPathWithNamespace))
    .get();

  if (!ghRow || !glRow) {
    res.status(404).json({ error: 'Both repositories must be synced into the catalog first.' });
    return;
  }

  if (ghRow.id === glRow.id) {
    res.json({ repository: ghRow });
    return;
  }

  db.update(repositories)
    .set({
      direction,
      autoSync: 1,
      gitlabProjectId: glRow.gitlabProjectId,
      gitlabPathWithNamespace: glRow.gitlabPathWithNamespace,
      gitlabUrl: glRow.gitlabUrl,
      gitlabCloneUrl: glRow.gitlabCloneUrl,
      gitlabVisibility: glRow.gitlabVisibility,
      gitlabDefaultBranch: glRow.gitlabDefaultBranch,
      gitlabLastPushedAt: glRow.gitlabLastPushedAt,
      gitlabStars: glRow.gitlabStars,
      gitlabOpenIssues: glRow.gitlabOpenIssues,
      syncStatus: 'pending',
      updatedAt: new Date().toISOString(),
    })
    .where(eq(repositories.id, ghRow.id))
    .run();

  db.delete(repositories).where(eq(repositories.id, glRow.id)).run();

  appendSyncLog({
    repoPairKey: ghRow.pairKey,
    repoName: ghRow.name,
    direction,
    status: 'info',
    message: `Mapped ${githubRepoFullName} ⇄ ${gitlabPathWithNamespace}.`,
  });

  res.json({ repository: db.select().from(repositories).where(eq(repositories.id, ghRow.id)).get() });
});

// GET /api/pipelines — List real CI/CD runs
app.get('/api/pipelines', (req: Request, res: Response) => {
  const platform = typeof req.query.platform === 'string' ? req.query.platform : 'all';
  const rows =
    platform === 'github' || platform === 'gitlab'
      ? db
          .select()
          .from(pipelineRuns)
          .where(eq(pipelineRuns.platform, platform))
          .orderBy(desc(pipelineRuns.createdAt))
          .limit(200)
          .all()
      : db.select().from(pipelineRuns).orderBy(desc(pipelineRuns.createdAt)).limit(200).all();
  res.json({ runs: rows });
});

// GET /api/logs — List sanitized sync logs
app.get('/api/logs', (req: Request, res: Response) => {
  const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all';
  const rows =
    statusFilter !== 'all'
      ? db
          .select()
          .from(syncLogs)
          .where(eq(syncLogs.status, statusFilter))
          .orderBy(desc(syncLogs.createdAt))
          .limit(250)
          .all()
      : db.select().from(syncLogs).orderBy(desc(syncLogs.createdAt)).limit(250).all();
  res.json({ logs: rows });
});

// DELETE /api/logs — Clear audit log history
app.delete('/api/logs', (_req: Request, res: Response) => {
  db.delete(syncLogs).run();
  appendSyncLog({
    direction: 'system',
    status: 'info',
    message: 'Audit log history cleared by operator.',
  });
  res.json({ ok: true });
});

// GET /api/zip-imports — List detected AI Studio ZIP imports + watched folder status
app.get('/api/zip-imports', (_req: Request, res: Response) => {
  const dir = getEffectiveDownloadsDir();
  const settings = getAppSettingsRow();
  res.json({
    watchedDir: dir,
    dirExists: fs.existsSync(dir),
    excludePatterns: getZipExcludePatterns(),
    deleteZipAfterSync: settings.deleteZipAfterSync !== 0,
    imports: listZipImports(),
    patterns: listZipPatterns(),
  });
});

// POST /api/zip-imports/scan — Trigger immediate scan of Downloads/ folder
app.post('/api/zip-imports/scan', (_req: Request, res: Response) => {
  const result = scanDownloadsFolder();
  res.json({
    ...result,
    imports: listZipImports(),
    patterns: listZipPatterns(),
    stats: computeStatsSnapshot(result.totalPending),
  });
});

// POST /api/zip-imports/upload — Browser fallback upload for ZIP archives (scoped body size limit)
app.post(
  '/api/zip-imports/upload',
  express.json({ limit: '110mb' }),
  asyncHandler(async (req, res) => {
    const body = req.body as { fileName?: unknown; contentBase64?: unknown };
    if (typeof body?.fileName !== 'string' || typeof body?.contentBase64 !== 'string') {
      res.status(400).json({ error: 'Provide fileName and base64-encoded ZIP content.' });
      return;
    }
    const cleanBase64 = body.contentBase64.replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(cleanBase64, 'base64');
    try {
      const created = registerUploadedZip(buffer, body.fileName);
      res.json({
        zipImport: created,
        imports: listZipImports(),
        stats: computeStatsSnapshot(getPendingZipCount()),
      });
    } catch (err) {
      res.status(400).json({ error: sanitizeLog(err) });
    }
  })
);

// GET /api/zip-imports/patterns — List remembered filename stem patterns
app.get('/api/zip-imports/patterns', (_req: Request, res: Response) => {
  res.json({ patterns: listZipPatterns() });
});

// DELETE /api/zip-imports/patterns/:id — Forget a learned filename pattern
app.delete('/api/zip-imports/patterns/:id', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid pattern id.' });
    return;
  }
  const ok = deleteZipPattern(id);
  if (!ok) {
    res.status(404).json({ error: 'Pattern not found.' });
    return;
  }
  res.json({ ok: true, patterns: listZipPatterns() });
});

// POST /api/zip-imports/:id/confirm — Confirm target repo and optionally remember filename stem pattern
app.post('/api/zip-imports/:id/confirm', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid zip import id.' });
    return;
  }
  const parsed = zipConfirmSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid confirm payload.' });
    return;
  }
  try {
    const zipImport = confirmZipMatch(id, parsed.data.repoPairKey, parsed.data.rememberPattern);
    res.json({ zipImport, patterns: listZipPatterns() });
  } catch (err) {
    res.status(400).json({ error: sanitizeLog(err) });
  }
});

// POST /api/zip-imports/:id/inspect — Extract safely to staging and diff against target repo
app.post(
  '/api/zip-imports/:id/inspect',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid zip import id.' });
      return;
    }
    const repoPairKey = typeof req.body?.repoPairKey === 'string' ? req.body.repoPairKey.trim() : '';
    if (!repoPairKey) {
      res.status(400).json({ error: 'Target repoPairKey is required.' });
      return;
    }
    const diff = await inspectZipAgainstRepo(id, repoPairKey);
    res.json({ diff, imports: listZipImports() });
  })
);

// POST /api/zip-imports/sync-detected — Scan Downloads, rematch pending ZIPs, and pre-stage safe read-only diffs for confirmed patterns
app.post(
  '/api/zip-imports/sync-detected',
  asyncHandler(async (_req, res) => {
    const summary = await syncByDetectedZips();
    res.json({
      summary,
      imports: listZipImports(),
      patterns: listZipPatterns(),
      stats: computeStatsSnapshot(getPendingZipCount()),
    });
  })
);

// POST /api/zip-imports/:id/rematch — Re-run fuzzy matcher against latest repository catalog
app.post('/api/zip-imports/:id/rematch', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid zip import id.' });
    return;
  }
  try {
    const zipImport = rematchZipImport(id);
    res.json({ zipImport, imports: listZipImports() });
  } catch (err) {
    res.status(400).json({ error: sanitizeLog(err) });
  }
});

// POST /api/zip-imports/:id/commit-push — Explicit user-triggered commit & push (NEVER automatic)
app.post(
  '/api/zip-imports/:id/commit-push',
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid zip import id.' });
      return;
    }
    const parsed = zipCommitPushSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid commit & push payload.' });
      return;
    }
    const result = await commitAndPushZipMerge({
      zipImportId: id,
      repoPairKey: parsed.data.repoPairKey,
      commitMessage: parsed.data.commitMessage,
      commitBody: parsed.data.commitBody,
      expectedBaseSha: parsed.data.expectedBaseSha,
      targets: parsed.data.targets,
      includeDeletes: parsed.data.includeDeletes,
      purgeExcludedFromGit: parsed.data.purgeExcludedFromGit,
      deleteZipAfterSuccess: parsed.data.deleteZipAfterSuccess,
      rememberPattern: parsed.data.rememberPattern,
    });
    res.json({
      result,
      imports: listZipImports(),
      patterns: listZipPatterns(),
      stats: computeStatsSnapshot(getPendingZipCount()),
    });
  })
);

// PATCH /api/zip-imports/:id/dismiss — Dismiss detected ZIP notification/item
app.patch('/api/zip-imports/:id/dismiss', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid zip import id.' });
    return;
  }
  try {
    const zipImport = dismissZipImport(id);
    res.json({
      zipImport,
      stats: computeStatsSnapshot(getPendingZipCount()),
    });
  } catch (err) {
    res.status(400).json({ error: sanitizeLog(err) });
  }
});

// DELETE /api/zip-imports/:id — Remove record (and uploaded copy if source === 'upload')
app.delete('/api/zip-imports/:id', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid zip import id.' });
    return;
  }
  const ok = deleteZipImport(id);
  if (!ok) {
    res.status(404).json({ error: 'ZIP import entry not found.' });
    return;
  }
  res.json({
    ok: true,
    stats: computeStatsSnapshot(getPendingZipCount()),
  });
});

// POST /api/sync — Run manual sync (single pair or all paired repos)
app.post(
  '/api/sync',
  asyncHandler(async (req, res) => {
    const parsed = syncTriggerSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid sync request.' });
      return;
    }

    if (parsed.data.pairKey) {
      const result = await syncRepositoryPair(parsed.data.pairKey, parsed.data.direction);
      res.json({ result, stats: computeStatsSnapshot(getPendingZipCount()) });
      return;
    }

    const summary = await runFullSync('manual');
    res.json({ summary, stats: computeStatsSnapshot(getPendingZipCount()) });
  })
);

// POST /api/engine/restart — Restart scheduler and reset stale error state
app.post(
  '/api/engine/restart',
  asyncHandler(async (_req, res) => {
    restartScheduler();
    startDownloadsWatcher();
    const gh = getDecryptedCredential('github');
    const gl = getDecryptedCredential('gitlab');
    if (gh || gl) {
      await refreshCatalogAndPipelines();
    }
    db.update(appSettings)
      .set({ engineState: 'idle', updatedAt: new Date().toISOString() })
      .where(eq(appSettings.id, 1))
      .run();
    appendSyncLog({
      direction: 'system',
      status: 'info',
      message: 'Local sync daemon restarted, scheduler reloaded, and Downloads watcher active.',
    });
    res.json({ ok: true, stats: computeStatsSnapshot(getPendingZipCount()) });
  })
);

async function startServer() {
  restartScheduler();
  startDownloadsWatcher();

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  const PORT = Number(process.env.PORT) || 3000;
  // Bind strictly to 127.0.0.1 for local workstation use unless running inside container runtime
  const isContainerPreview = Boolean(process.env.K_SERVICE || process.env.DISABLE_HMR === 'true');
  const HOST = process.env.HOST || (isContainerPreview ? '0.0.0.0' : '127.0.0.1');

  app.listen(PORT, HOST, () => {
    console.log(`GitSync Hub listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start GitSync Hub:', sanitizeLog(err));
  process.exit(1);
});
