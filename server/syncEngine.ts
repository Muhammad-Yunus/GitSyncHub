import { execFile } from 'child_process';
import { desc, eq } from 'drizzle-orm';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { getDataDir, sanitizeLog } from './crypto.ts';
import { getDecryptedCredential } from './credentialsStore.ts';
import { db } from './db.ts';
import {
  createGitHubMirrorRepo,
  createGitLabMirrorProject,
  deleteGitHubRepo,
  deleteGitLabProject,
  fetchGitHubBranchHead,
  fetchGitHubRepos,
  fetchGitHubWorkflowRuns,
  fetchGitLabBranchHead,
  fetchGitLabPipelines,
  fetchGitLabProjects,
} from './gitClients.ts';
import { appSettings, pipelineRuns, repositories, syncLogs, zipPatterns } from './schema.ts';
import { assertSafeGitRefName } from './validators.ts';

const execFileAsync = promisify(execFile);

export class RepoBusyError extends Error {
  constructor(pairKey: string) {
    super(`Repository "${pairKey}" is currently busy with another Git operation. Try again in a moment.`);
    this.name = 'RepoBusyError';
  }
}

const busyRepoKeys = new Set<string>();

export function acquireRepoLock(pairKey: string): void {
  if (busyRepoKeys.has(pairKey)) {
    throw new RepoBusyError(pairKey);
  }
  busyRepoKeys.add(pairKey);
}

export function releaseRepoLock(pairKey: string): void {
  busyRepoKeys.delete(pairKey);
}

export type SyncDirection = 'bidirectional' | 'gh_to_gl' | 'gl_to_gh';

export interface ActiveSyncTelemetry {
  state: 'idle' | 'syncing' | 'error';
  activeDirection: SyncDirection | null;
  activeRepo: string | null;
  lastError: string | null;
}

const runtimeTelemetry: ActiveSyncTelemetry = {
  state: 'idle',
  activeDirection: null,
  activeRepo: null,
  lastError: null,
};

let syncInProgress = false;
let schedulerTimer: NodeJS.Timeout | null = null;
let nextScheduledRunAt: string | null = null;

export function getRuntimeTelemetry(): ActiveSyncTelemetry {
  return { ...runtimeTelemetry };
}

export function getAppSettingsRow() {
  const row = db.select().from(appSettings).where(eq(appSettings.id, 1)).get();
  if (row) return row;
  const now = new Date().toISOString();
  db.insert(appSettings)
    .values({
      id: 1,
      syncIntervalMinutes: 0,
      defaultDirection: 'bidirectional',
      autoCreateMirror: 0,
      engineState: 'idle',
      updatedAt: now,
    })
    .run();
  return db.select().from(appSettings).where(eq(appSettings.id, 1)).get()!;
}

export function appendSyncLog(entry: {
  repoPairKey?: string | null;
  repoName?: string | null;
  direction: 'gh_to_gl' | 'gl_to_gh' | 'bidirectional' | 'system';
  status: 'success' | 'conflict' | 'error' | 'info';
  commitsSynced?: number;
  durationMs?: number;
  message: string;
  details?: string | null;
}): void {
  db.insert(syncLogs)
    .values({
      repoPairKey: entry.repoPairKey ?? null,
      repoName: entry.repoName ?? null,
      direction: entry.direction,
      status: entry.status,
      commitsSynced: entry.commitsSynced ?? 0,
      durationMs: entry.durationMs ?? 0,
      message: sanitizeLog(entry.message),
      details: entry.details ? sanitizeLog(entry.details) : null,
      createdAt: new Date().toISOString(),
    })
    .run();
}

function normalizePairKey(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '-');
}

function getSafeMirrorDir(pairKey: string): string {
  const baseDir = path.resolve(getDataDir(), 'mirrors');
  if (!fs.existsSync(baseDir)) {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  }
  const safeName = pairKey.replace(/[^a-zA-Z0-9._-]/g, '_') + '.git';
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid repository mirror path.');
  }
  return resolved;
}

function buildGitAuthEnv(
  configs: Array<{ origin: string; headerValue: string }>
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: String(configs.length),
  };
  configs.forEach((cfg, idx) => {
    env[`GIT_CONFIG_KEY_${idx}`] = `http.${cfg.origin}.extraHeader`;
    env[`GIT_CONFIG_VALUE_${idx}`] = `Authorization: ${cfg.headerValue}`;
  });
  return env;
}

async function runGit(
  args: string[],
  cwd: string,
  authConfigs: Array<{ origin: string; headerValue: string }>,
  secrets: string[]
): Promise<{ stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync('git', args, {
      cwd,
      env: buildGitAuthEnv(authConfigs),
      timeout: 120000,
      maxBuffer: 4 * 1024 * 1024,
      shell: false,
    });
    return {
      stdout: sanitizeLog(result.stdout, secrets),
      stderr: sanitizeLog(result.stderr, secrets),
    };
  } catch (err) {
    const errorObj = err as { message?: string; stderr?: string; stdout?: string };
    const combined = [errorObj.stderr, errorObj.stdout, errorObj.message].filter(Boolean).join('\n');
    throw new Error(sanitizeLog(combined, secrets));
  }
}

export async function refreshCatalogAndPipelines(): Promise<{
  githubRepos: number;
  gitlabRepos: number;
  githubRuns: number;
  gitlabRuns: number;
  latencyMs: number;
}> {
  const start = Date.now();
  const gh = getDecryptedCredential('github');
  const gl = getDecryptedCredential('gitlab');
  const settings = getAppSettingsRow();

  if (!gh && !gl) {
    return { githubRepos: 0, gitlabRepos: 0, githubRuns: 0, gitlabRuns: 0, latencyMs: 0 };
  }

  const [ghResult, glResult] = await Promise.allSettled([
    gh ? fetchGitHubRepos(gh.token, 3) : Promise.resolve([]),
    gl ? fetchGitLabProjects(gl.baseUrl, gl.token, 3) : Promise.resolve([]),
  ]);

  if (ghResult.status === 'rejected') {
    appendSyncLog({
      direction: 'system',
      status: 'error',
      message: `GitHub catalog refresh failed: ${sanitizeLog(ghResult.reason, gh ? [gh.token] : [])}`,
    });
  }
  if (glResult.status === 'rejected') {
    appendSyncLog({
      direction: 'system',
      status: 'error',
      message: `GitLab catalog refresh failed: ${sanitizeLog(glResult.reason, gl ? [gl.token] : [])}`,
    });
  }

  const ghRepos = ghResult.status === 'fulfilled' ? ghResult.value : [];
  const glProjects = glResult.status === 'fulfilled' ? glResult.value : [];

  if (ghResult.status === 'rejected' && glResult.status === 'rejected') {
    throw new Error('Both GitHub and GitLab catalog refreshes failed. Check Sync Logs and verify your PATs.');
  }

  const now = new Date().toISOString();
  const existingRows = db.select().from(repositories).all();
  const byGhFullName = new Map(existingRows.filter((r) => r.githubRepoFullName).map((r) => [r.githubRepoFullName!.toLowerCase(), r]));
  const byGlPath = new Map(existingRows.filter((r) => r.gitlabPathWithNamespace).map((r) => [r.gitlabPathWithNamespace!.toLowerCase(), r]));
  const byPairKey = new Map(existingRows.map((r) => [r.pairKey, r]));

  const matchedKeys = new Set<string>();

  // Verify GitHub repos with size === 0 via branch HEAD so tiny non-empty repos are not falsely marked empty
  const ghHeadChecks = new Map<string, string | null>();
  if (gh) {
    const emptyCandidates = ghRepos.filter((r) => r.isEmpty).slice(0, 30);
    if (emptyCandidates.length > 0) {
      const checked = await Promise.allSettled(
        emptyCandidates.map((r) => fetchGitHubBranchHead(gh.token, r.fullName, r.defaultBranch))
      );
      emptyCandidates.forEach((r, idx) => {
        const res = checked[idx];
        ghHeadChecks.set(r.fullName.toLowerCase(), res.status === 'fulfilled' ? res.value : null);
      });
    }
  }

  for (const r of ghRepos) {
    const key = normalizePairKey(r.name);
    const existing = byGhFullName.get(r.fullName.toLowerCase()) || byPairKey.get(key);
    const glMatch = glProjects.find((p) => normalizePairKey(p.name) === key || p.name.toLowerCase() === r.name.toLowerCase());
    const pairKey = existing?.pairKey || key;
    matchedKeys.add(pairKey);

    const verifiedHead = ghHeadChecks.get(r.fullName.toLowerCase());
    const ghIsEmpty = r.isEmpty && !verifiedHead ? 1 : 0;
    const ghHeadSha = verifiedHead ? verifiedHead.slice(0, 7) : undefined;

    if (existing) {
      db.update(repositories)
        .set({
          name: r.name,
          githubRepoFullName: r.fullName,
          githubUrl: r.url,
          githubCloneUrl: r.cloneUrl,
          githubVisibility: r.visibility,
          githubDefaultBranch: r.defaultBranch,
          githubLastPushedAt: r.pushedAt,
          githubStars: r.stars,
          githubOpenIssues: r.openIssues,
          githubLanguage: r.language,
          githubIsEmpty: ghIsEmpty,
          ...(ghHeadSha ? { githubLastCommitSha: ghHeadSha } : {}),
          ...(glMatch && !existing.gitlabProjectId
            ? {
                gitlabProjectId: glMatch.id,
                gitlabPathWithNamespace: glMatch.pathWithNamespace,
                gitlabUrl: glMatch.url,
                gitlabCloneUrl: glMatch.cloneUrl,
                gitlabVisibility: glMatch.visibility,
                gitlabDefaultBranch: glMatch.defaultBranch,
                gitlabLastPushedAt: glMatch.lastActivityAt,
                gitlabStars: glMatch.stars,
                gitlabOpenIssues: glMatch.openIssues,
                gitlabIsEmpty: glMatch.isEmpty ? 1 : 0,
                syncStatus: existing.syncStatus === 'unpaired' ? 'pending' : existing.syncStatus,
              }
            : {}),
          updatedAt: now,
        })
        .where(eq(repositories.id, existing.id))
        .run();
    } else {
      db.insert(repositories)
        .values({
          pairKey,
          name: r.name,
          direction: settings.defaultDirection,
          autoSync: glMatch ? 1 : 0,
          githubRepoFullName: r.fullName,
          githubUrl: r.url,
          githubCloneUrl: r.cloneUrl,
          githubVisibility: r.visibility,
          githubDefaultBranch: r.defaultBranch,
          githubLastCommitSha: ghHeadSha ?? null,
          githubLastPushedAt: r.pushedAt,
          githubStars: r.stars,
          githubOpenIssues: r.openIssues,
          githubLanguage: r.language,
          githubIsEmpty: ghIsEmpty,
          gitlabProjectId: glMatch?.id ?? null,
          gitlabPathWithNamespace: glMatch?.pathWithNamespace ?? null,
          gitlabUrl: glMatch?.url ?? null,
          gitlabCloneUrl: glMatch?.cloneUrl ?? null,
          gitlabVisibility: glMatch?.visibility ?? null,
          gitlabDefaultBranch: glMatch?.defaultBranch ?? null,
          gitlabLastPushedAt: glMatch?.lastActivityAt ?? null,
          gitlabStars: glMatch?.stars ?? 0,
          gitlabOpenIssues: glMatch?.openIssues ?? 0,
          gitlabIsEmpty: glMatch ? (glMatch.isEmpty ? 1 : 0) : 0,
          syncStatus: glMatch ? 'pending' : 'unpaired',
          updatedAt: now,
        })
        .onConflictDoNothing()
        .run();
    }
  }

  for (const p of glProjects) {
    const key = normalizePairKey(p.name);
    const existing = byGlPath.get(p.pathWithNamespace.toLowerCase()) || byPairKey.get(key);
    if (existing) {
      db.update(repositories)
        .set({
          gitlabProjectId: p.id,
          gitlabPathWithNamespace: p.pathWithNamespace,
          gitlabUrl: p.url,
          gitlabCloneUrl: p.cloneUrl,
          gitlabVisibility: p.visibility,
          gitlabDefaultBranch: p.defaultBranch,
          gitlabLastPushedAt: p.lastActivityAt,
          gitlabStars: p.stars,
          gitlabOpenIssues: p.openIssues,
          gitlabIsEmpty: p.isEmpty ? 1 : 0,
          syncStatus:
            existing.githubRepoFullName && existing.syncStatus === 'unpaired'
              ? 'pending'
              : existing.syncStatus,
          updatedAt: now,
        })
        .where(eq(repositories.id, existing.id))
        .run();
    } else if (!matchedKeys.has(key)) {
      db.insert(repositories)
        .values({
          pairKey: key,
          name: p.name,
          direction: settings.defaultDirection,
          autoSync: 0,
          gitlabProjectId: p.id,
          gitlabPathWithNamespace: p.pathWithNamespace,
          gitlabUrl: p.url,
          gitlabCloneUrl: p.cloneUrl,
          gitlabVisibility: p.visibility,
          gitlabDefaultBranch: p.defaultBranch,
          gitlabLastPushedAt: p.lastActivityAt,
          gitlabStars: p.stars,
          gitlabOpenIssues: p.openIssues,
          gitlabIsEmpty: p.isEmpty ? 1 : 0,
          syncStatus: 'unpaired',
          updatedAt: now,
        })
        .onConflictDoNothing()
        .run();
    }
  }

  // Fetch recent CI/CD pipeline runs across top 15 most recently active repos per platform
  let ghRunsCount = 0;
  let glRunsCount = 0;

  if (gh) {
    const topGh = ghRepos.slice(0, 15);
    const batches = await Promise.allSettled(
      topGh.map((repo) => fetchGitHubWorkflowRuns(gh.token, repo.fullName, 8))
    );
    for (const batch of batches) {
      if (batch.status !== 'fulfilled') continue;
      for (const run of batch.value) {
        ghRunsCount++;
        db.insert(pipelineRuns)
          .values({
            platform: run.platform,
            externalId: run.externalId,
            repoFullName: run.repoFullName,
            workflowName: run.workflowName,
            branch: run.branch,
            status: run.status,
            durationSeconds: run.durationSeconds,
            url: run.url,
            commitSha: run.commitSha,
            createdAt: run.createdAt,
          })
          .onConflictDoUpdate({
            target: pipelineRuns.externalId,
            set: {
              status: run.status,
              durationSeconds: run.durationSeconds,
              workflowName: run.workflowName,
            },
          })
          .run();
      }
    }
  }

  if (gl) {
    const topGl = glProjects.slice(0, 15);
    const batches = await Promise.allSettled(
      topGl.map((proj) => fetchGitLabPipelines(gl.baseUrl, gl.token, proj.id, proj.pathWithNamespace, 8))
    );
    for (const batch of batches) {
      if (batch.status !== 'fulfilled') continue;
      for (const run of batch.value) {
        glRunsCount++;
        db.insert(pipelineRuns)
          .values({
            platform: run.platform,
            externalId: run.externalId,
            repoFullName: run.repoFullName,
            workflowName: run.workflowName,
            branch: run.branch,
            status: run.status,
            durationSeconds: run.durationSeconds,
            url: run.url,
            commitSha: run.commitSha,
            createdAt: run.createdAt,
          })
          .onConflictDoUpdate({
            target: pipelineRuns.externalId,
            set: {
              status: run.status,
              durationSeconds: run.durationSeconds,
            },
          })
          .run();
      }
    }
  }

  const latencyMs = Date.now() - start;
  db.update(appSettings)
    .set({ lastLatencyMs: latencyMs, updatedAt: new Date().toISOString() })
    .where(eq(appSettings.id, 1))
    .run();

  return {
    githubRepos: ghRepos.length,
    gitlabRepos: glProjects.length,
    githubRuns: ghRunsCount,
    gitlabRuns: glRunsCount,
    latencyMs,
  };
}

export async function syncRepositoryPair(
  pairKey: string,
  overrideDirection?: SyncDirection
): Promise<{ status: 'success' | 'conflict' | 'error'; commitsSynced: number; message: string; durationMs: number }> {
  const start = Date.now();
  const repo = db.select().from(repositories).where(eq(repositories.pairKey, pairKey)).get();
  if (!repo) {
    throw new Error(`Repository pair "${pairKey}" not found.`);
  }

  if (repo.ignored === 1) {
    throw new Error(`Repository "${repo.name}" is marked as Ignored. Enable sync for it in Repositories first.`);
  }

  const gh = getDecryptedCredential('github');
  const gl = getDecryptedCredential('gitlab');
  const settings = getAppSettingsRow();
  const direction = (overrideDirection || repo.direction || settings.defaultDirection) as SyncDirection;

  if (!gh || !gl) {
    throw new Error('Both GitHub and GitLab PATs must be configured before syncing.');
  }

  const secrets = [gh.token, gl.token];

  // Auto-create missing mirror if enabled
  let ghCloneUrl = repo.githubCloneUrl;
  let glCloneUrl = repo.gitlabCloneUrl;
  let ghFullName = repo.githubRepoFullName;
  let glProjectId = repo.gitlabProjectId;
  let glPath = repo.gitlabPathWithNamespace;

  if (!glCloneUrl && ghCloneUrl && settings.autoCreateMirror === 1) {
    const created = await createGitLabMirrorProject(
      gl.baseUrl,
      gl.token,
      repo.name,
      repo.githubVisibility === 'public' ? 'public' : 'private'
    );
    glCloneUrl = created.cloneUrl;
    glProjectId = created.id;
    glPath = created.pathWithNamespace;
    db.update(repositories)
      .set({
        gitlabProjectId: created.id,
        gitlabPathWithNamespace: created.pathWithNamespace,
        gitlabUrl: created.url,
        gitlabCloneUrl: created.cloneUrl,
        gitlabVisibility: created.visibility,
        gitlabDefaultBranch: created.defaultBranch,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(repositories.id, repo.id))
      .run();
    appendSyncLog({
      repoPairKey: pairKey,
      repoName: repo.name,
      direction: 'gh_to_gl',
      status: 'info',
      message: `Created missing GitLab mirror project ${created.pathWithNamespace}.`,
    });
  } else if (!ghCloneUrl && glCloneUrl && settings.autoCreateMirror === 1) {
    const created = await createGitHubMirrorRepo(
      gh.token,
      repo.name,
      repo.gitlabVisibility === 'public' ? 'public' : 'private'
    );
    ghCloneUrl = created.cloneUrl;
    ghFullName = created.fullName;
    db.update(repositories)
      .set({
        githubRepoFullName: created.fullName,
        githubUrl: created.url,
        githubCloneUrl: created.cloneUrl,
        githubVisibility: created.visibility,
        githubDefaultBranch: created.defaultBranch,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(repositories.id, repo.id))
      .run();
    appendSyncLog({
      repoPairKey: pairKey,
      repoName: repo.name,
      direction: 'gl_to_gh',
      status: 'info',
      message: `Created missing GitHub mirror repository ${created.fullName}.`,
    });
  }

  if (!ghCloneUrl || !glCloneUrl || !ghFullName || !glProjectId || !glPath) {
    const msg = 'Repository is not paired across both GitHub and GitLab.';
    appendSyncLog({ repoPairKey: pairKey, repoName: repo.name, direction, status: 'error', message: msg });
    return { status: 'error', commitsSynced: 0, message: msg, durationMs: Date.now() - start };
  }

  // Validate clone URLs strictly match configured https origins
  const ghOrigin = new URL('https://github.com').origin;
  const glOrigin = new URL(gl.baseUrl).origin;
  const ghParsed = new URL(ghCloneUrl);
  const glParsed = new URL(glCloneUrl);
  if (ghParsed.origin !== ghOrigin || glParsed.origin !== glOrigin) {
    throw new Error('Clone URL origin mismatch detected — aborting sync for security.');
  }

  const ghHeader = `Basic ${Buffer.from(`x-access-token:${gh.token}`).toString('base64')}`;
  const glHeader = `Basic ${Buffer.from(`oauth2:${gl.token}`).toString('base64')}`;
  const authConfigs = [
    { origin: ghOrigin, headerValue: ghHeader },
    { origin: glOrigin, headerValue: glHeader },
  ];

  acquireRepoLock(pairKey);
  runtimeTelemetry.activeRepo = repo.name;
  runtimeTelemetry.activeDirection = direction;
  db.update(repositories).set({ syncStatus: 'syncing', updatedAt: new Date().toISOString() }).where(eq(repositories.id, repo.id)).run();

  try {
    const mirrorDir = getSafeMirrorDir(pairKey);
    if (!fs.existsSync(path.join(mirrorDir, 'HEAD'))) {
      fs.mkdirSync(mirrorDir, { recursive: true, mode: 0o700 });
      await runGit(['init', '--bare'], mirrorDir, authConfigs, secrets);
      await runGit(['remote', 'add', 'github', ghCloneUrl], mirrorDir, authConfigs, secrets);
      await runGit(['remote', 'add', 'gitlab', glCloneUrl], mirrorDir, authConfigs, secrets);
    } else {
      await runGit(['remote', 'set-url', 'github', ghCloneUrl], mirrorDir, authConfigs, secrets);
      await runGit(['remote', 'set-url', 'gitlab', glCloneUrl], mirrorDir, authConfigs, secrets);
    }

    // Fetch latest refs from both remotes
    await runGit(['fetch', '--prune', 'github', '+refs/heads/*:refs/remotes/github/*'], mirrorDir, authConfigs, secrets);
    await runGit(['fetch', '--prune', 'gitlab', '+refs/heads/*:refs/remotes/gitlab/*'], mirrorDir, authConfigs, secrets);

    const ghDefaultBranch = assertSafeGitRefName(repo.githubDefaultBranch || 'main');
    const glDefaultBranch = assertSafeGitRefName(repo.gitlabDefaultBranch || ghDefaultBranch);
    const targetBranch = ghDefaultBranch;

    const getRefSha = async (ref: string): Promise<string | null> => {
      try {
        const res = await runGit(['rev-parse', '--verify', ref], mirrorDir, authConfigs, secrets);
        return res.stdout.trim() || null;
      } catch {
        return null;
      }
    };

    const ghSha = await getRefSha(`refs/remotes/github/${ghDefaultBranch}`);
    const glSha = await getRefSha(`refs/remotes/gitlab/${glDefaultBranch}`);

    let commitsSynced = 0;
    let outcome: 'success' | 'conflict' = 'success';
    let message = `Verified ${repo.name} is already synchronized.`;
    let chosenDirection: 'gh_to_gl' | 'gl_to_gh' | 'bidirectional' = direction;
    let aheadGh = 0;
    let aheadGl = 0;

    if (ghSha && !glSha) {
      if (direction === 'gl_to_gh') {
        message = `GitLab branch ${glDefaultBranch} is empty; skipped due to GitLab → GitHub policy.`;
      } else {
        await runGit(['push', 'gitlab', `refs/remotes/github/${ghDefaultBranch}:refs/heads/${targetBranch}`], mirrorDir, authConfigs, secrets);
        const countRes = await runGit(['rev-list', '--count', `refs/remotes/github/${ghDefaultBranch}`], mirrorDir, authConfigs, secrets);
        commitsSynced = Number(countRes.stdout.trim()) || 1;
        chosenDirection = 'gh_to_gl';
        message = `Initial push of ${commitsSynced} commits in ${repo.name} (GitHub → GitLab).`;
      }
    } else if (!ghSha && glSha) {
      if (direction === 'gh_to_gl') {
        message = `GitHub branch ${ghDefaultBranch} is empty; skipped due to GitHub → GitLab policy.`;
      } else {
        await runGit(['push', 'github', `refs/remotes/gitlab/${glDefaultBranch}:refs/heads/${targetBranch}`], mirrorDir, authConfigs, secrets);
        const countRes = await runGit(['rev-list', '--count', `refs/remotes/gitlab/${glDefaultBranch}`], mirrorDir, authConfigs, secrets);
        commitsSynced = Number(countRes.stdout.trim()) || 1;
        chosenDirection = 'gl_to_gh';
        message = `Initial push of ${commitsSynced} commits in ${repo.name} (GitLab → GitHub).`;
      }
    } else if (ghSha && glSha && ghSha !== glSha) {
      const ghAheadRes = await runGit(['rev-list', '--count', `${glSha}..${ghSha}`], mirrorDir, authConfigs, secrets);
      const glAheadRes = await runGit(['rev-list', '--count', `${ghSha}..${glSha}`], mirrorDir, authConfigs, secrets);
      aheadGh = Number(ghAheadRes.stdout.trim()) || 0;
      aheadGl = Number(glAheadRes.stdout.trim()) || 0;

      if (aheadGh > 0 && aheadGl > 0) {
        outcome = 'conflict';
        message = `Diverged history on ${repo.name} (${aheadGh} ahead on GitHub, ${aheadGl} ahead on GitLab). Manual review required.`;
      } else if (aheadGh > 0 && direction !== 'gl_to_gh') {
        await runGit(['push', 'gitlab', `${ghSha}:refs/heads/${targetBranch}`], mirrorDir, authConfigs, secrets);
        commitsSynced = aheadGh;
        aheadGh = 0;
        chosenDirection = 'gh_to_gl';
        message = `Synced ${commitsSynced} commit${commitsSynced === 1 ? '' : 's'} in ${repo.name} (GitHub → GitLab).`;
      } else if (aheadGl > 0 && direction !== 'gh_to_gl') {
        await runGit(['push', 'github', `${glSha}:refs/heads/${targetBranch}`], mirrorDir, authConfigs, secrets);
        commitsSynced = aheadGl;
        aheadGl = 0;
        chosenDirection = 'gl_to_gh';
        message = `Synced ${commitsSynced} commit${commitsSynced === 1 ? '' : 's'} in ${repo.name} (GitLab → GitHub).`;
      } else {
        message = `Skipped ${repo.name} (${aheadGh} GH ahead, ${aheadGl} GL ahead) due to directional rule.`;
      }
    }

    // Fetch updated commit SHAs via API for accurate state display
    const [freshGhSha, freshGlSha] = await Promise.all([
      fetchGitHubBranchHead(gh.token, ghFullName, ghDefaultBranch),
      fetchGitLabBranchHead(gl.baseUrl, gl.token, glProjectId, glDefaultBranch),
    ]);

    const durationMs = Date.now() - start;
    db.update(repositories)
      .set({
        githubLastCommitSha: freshGhSha?.slice(0, 7) || ghSha?.slice(0, 7) || repo.githubLastCommitSha,
        gitlabLastCommitSha: freshGlSha?.slice(0, 7) || glSha?.slice(0, 7) || repo.gitlabLastCommitSha,
        githubIsEmpty: freshGhSha || ghSha ? 0 : 1,
        gitlabIsEmpty: freshGlSha || glSha ? 0 : 1,
        syncStatus: outcome === 'conflict' ? 'conflict' : 'synced',
        commitsAheadGh: aheadGh,
        commitsAheadGl: aheadGl,
        lastSyncAt: new Date().toISOString(),
        lastSyncDurationMs: durationMs,
        lastError: outcome === 'conflict' ? message : null,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(repositories.id, repo.id))
      .run();

    appendSyncLog({
      repoPairKey: pairKey,
      repoName: repo.name,
      direction: chosenDirection,
      status: outcome,
      commitsSynced,
      durationMs,
      message,
    });

    return { status: outcome, commitsSynced, message, durationMs };
  } catch (err) {
    const durationMs = Date.now() - start;
    const errMsg = sanitizeLog(err, secrets);
    db.update(repositories)
      .set({
        syncStatus: 'error',
        lastError: errMsg,
        lastSyncAt: new Date().toISOString(),
        lastSyncDurationMs: durationMs,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(repositories.id, repo.id))
      .run();
    appendSyncLog({
      repoPairKey: pairKey,
      repoName: repo.name,
      direction,
      status: 'error',
      durationMs,
      message: `Sync failed for ${repo.name}: ${errMsg}`,
    });
    return { status: 'error', commitsSynced: 0, message: errMsg, durationMs };
  } finally {
    releaseRepoLock(pairKey);
  }
}

export async function runFullSync(trigger: 'manual' | 'schedule' = 'manual'): Promise<{
  totalProcessed: number;
  succeeded: number;
  conflicts: number;
  errors: number;
  durationMs: number;
}> {
  if (syncInProgress) {
    throw new Error('A sync job is already running.');
  }

  const gh = getDecryptedCredential('github');
  const gl = getDecryptedCredential('gitlab');
  if (!gh || !gl) {
    throw new Error('Configure both GitHub and GitLab Personal Access Tokens in Settings before running sync.');
  }

  syncInProgress = true;
  runtimeTelemetry.state = 'syncing';
  runtimeTelemetry.lastError = null;
  const start = Date.now();

  db.update(appSettings)
    .set({ engineState: 'syncing', updatedAt: new Date().toISOString() })
    .where(eq(appSettings.id, 1))
    .run();

  try {
    await refreshCatalogAndPipelines();
    const settings = getAppSettingsRow();
    const allRepos = db.select().from(repositories).all();
    const targets = allRepos.filter(
      (r) =>
        r.ignored !== 1 &&
        r.autoSync === 1 &&
        ((r.githubCloneUrl && r.gitlabCloneUrl) ||
          (settings.autoCreateMirror === 1 && (r.githubCloneUrl || r.gitlabCloneUrl)))
    );

    let succeeded = 0;
    let conflicts = 0;
    let errors = 0;

    for (const repo of targets) {
      const result = await syncRepositoryPair(repo.pairKey);
      if (result.status === 'success') succeeded++;
      else if (result.status === 'conflict') conflicts++;
      else errors++;
    }

    const durationMs = Date.now() - start;
    runtimeTelemetry.state = errors > 0 && succeeded === 0 ? 'error' : 'idle';
    runtimeTelemetry.activeRepo = null;
    runtimeTelemetry.activeDirection = null;

    db.update(appSettings)
      .set({
        engineState: runtimeTelemetry.state,
        lastLatencyMs: durationMs,
        ...(trigger === 'schedule' ? { lastScheduledRunAt: new Date().toISOString() } : {}),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(appSettings.id, 1))
      .run();

    appendSyncLog({
      direction: 'bidirectional',
      status: errors > 0 ? 'error' : conflicts > 0 ? 'conflict' : 'success',
      durationMs,
      message: `${trigger === 'schedule' ? 'Scheduled' : 'Manual'} sync completed: ${succeeded} synced, ${conflicts} conflicts, ${errors} errors across ${targets.length} paired repos.`,
    });

    return {
      totalProcessed: targets.length,
      succeeded,
      conflicts,
      errors,
      durationMs,
    };
  } catch (err) {
    const durationMs = Date.now() - start;
    const msg = sanitizeLog(err);
    runtimeTelemetry.state = 'error';
    runtimeTelemetry.lastError = msg;
    runtimeTelemetry.activeRepo = null;
    runtimeTelemetry.activeDirection = null;
    db.update(appSettings)
      .set({ engineState: 'error', updatedAt: new Date().toISOString() })
      .where(eq(appSettings.id, 1))
      .run();
    appendSyncLog({
      direction: 'system',
      status: 'error',
      durationMs,
      message: `Sync engine error: ${msg}`,
    });
    throw new Error(msg);
  } finally {
    syncInProgress = false;
  }
}

export function restartScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
  nextScheduledRunAt = null;
  const settings = getAppSettingsRow();
  if (settings.syncIntervalMinutes > 0) {
    const ms = settings.syncIntervalMinutes * 60 * 1000;
    nextScheduledRunAt = new Date(Date.now() + ms).toISOString();
    schedulerTimer = setInterval(() => {
      nextScheduledRunAt = new Date(Date.now() + ms).toISOString();
      if (!syncInProgress) {
        runFullSync('schedule').catch(() => {
          // Error already recorded in sync_logs
        });
      }
    }, ms);
    schedulerTimer.unref?.();
  }
}

export async function createMirrorForRepository(params: {
  repoId: number;
  targetPlatform: 'github' | 'gitlab';
  visibility?: 'public' | 'private';
  initialSync?: boolean;
}) {
  const repo = db.select().from(repositories).where(eq(repositories.id, params.repoId)).get();
  if (!repo) {
    throw new Error('Repository not found.');
  }

  const gh = getDecryptedCredential('github');
  const gl = getDecryptedCredential('gitlab');

  if (params.targetPlatform === 'gitlab') {
    if (repo.gitlabProjectId) {
      throw new Error('GitLab mirror already exists for this repository.');
    }
    if (!gl) {
      throw new Error('GitLab PAT must be configured in Settings before creating a mirror.');
    }
    const vis = params.visibility || (repo.githubVisibility === 'public' ? 'public' : 'private');
    const created = await createGitLabMirrorProject(gl.baseUrl, gl.token, repo.name, vis);
    db.update(repositories)
      .set({
        gitlabProjectId: created.id,
        gitlabPathWithNamespace: created.pathWithNamespace,
        gitlabUrl: created.url,
        gitlabCloneUrl: created.cloneUrl,
        gitlabVisibility: created.visibility,
        gitlabDefaultBranch: created.defaultBranch,
        gitlabIsEmpty: 1,
        autoSync: 1,
        mirrorDismissed: 0,
        syncStatus: 'pending',
        updatedAt: new Date().toISOString(),
      })
      .where(eq(repositories.id, repo.id))
      .run();

    appendSyncLog({
      repoPairKey: repo.pairKey,
      repoName: repo.name,
      direction: 'gh_to_gl',
      status: 'info',
      message: `Created GitLab mirror project ${created.pathWithNamespace} (${vis}).`,
    });
  } else {
    if (repo.githubRepoFullName) {
      throw new Error('GitHub mirror already exists for this repository.');
    }
    if (!gh) {
      throw new Error('GitHub PAT must be configured in Settings before creating a mirror.');
    }
    const vis = params.visibility || (repo.gitlabVisibility === 'public' ? 'public' : 'private');
    const created = await createGitHubMirrorRepo(gh.token, repo.name, vis);
    db.update(repositories)
      .set({
        githubRepoFullName: created.fullName,
        githubUrl: created.url,
        githubCloneUrl: created.cloneUrl,
        githubVisibility: created.visibility,
        githubDefaultBranch: created.defaultBranch,
        githubIsEmpty: 1,
        autoSync: 1,
        mirrorDismissed: 0,
        syncStatus: 'pending',
        updatedAt: new Date().toISOString(),
      })
      .where(eq(repositories.id, repo.id))
      .run();

    appendSyncLog({
      repoPairKey: repo.pairKey,
      repoName: repo.name,
      direction: 'gl_to_gh',
      status: 'info',
      message: `Created GitHub mirror repository ${created.fullName} (${vis}).`,
    });
  }

  let syncResult: { status: 'success' | 'conflict' | 'error'; commitsSynced: number; message: string; durationMs: number } | null = null;
  if (params.initialSync !== false && gh && gl) {
    syncResult = await syncRepositoryPair(
      repo.pairKey,
      params.targetPlatform === 'gitlab' ? 'gh_to_gl' : 'gl_to_gh'
    );
  }

  const updated = db.select().from(repositories).where(eq(repositories.id, repo.id)).get()!;
  return { repository: updated, syncResult };
}

export async function deleteRemoteRepositories(params: {
  repoId: number;
  deleteGithub: boolean;
  deleteGitlab: boolean;
  confirmGithubFullName?: string;
  confirmGitlabPath?: string;
}): Promise<{
  results: {
    github?: { ok: boolean; target: string; error?: string };
    gitlab?: { ok: boolean; target: string; error?: string };
  };
  removedRow: boolean;
  remainingRepository: typeof repositories.$inferSelect | null;
}> {
  const repo = db.select().from(repositories).where(eq(repositories.id, params.repoId)).get();
  if (!repo) {
    throw new Error('Repository not found.');
  }

  if (!params.deleteGithub && !params.deleteGitlab) {
    throw new Error('Pilih minimal satu platform (GitHub atau GitLab) untuk dihapus.');
  }

  if (params.deleteGithub) {
    if (!repo.githubRepoFullName) {
      throw new Error('Repository ini tidak tertaut ke GitHub.');
    }
    if ((params.confirmGithubFullName || '').trim() !== repo.githubRepoFullName) {
      throw new Error(`Konfirmasi nama GitHub tidak cocok. Ketik persis "${repo.githubRepoFullName}".`);
    }
  }

  if (params.deleteGitlab) {
    if (!repo.gitlabPathWithNamespace || !repo.gitlabProjectId) {
      throw new Error('Repository ini tidak tertaut ke GitLab.');
    }
    if ((params.confirmGitlabPath || '').trim() !== repo.gitlabPathWithNamespace) {
      throw new Error(`Konfirmasi nama GitLab tidak cocok. Ketik persis "${repo.gitlabPathWithNamespace}".`);
    }
  }

  const gh = params.deleteGithub ? getDecryptedCredential('github') : null;
  const gl = params.deleteGitlab ? getDecryptedCredential('gitlab') : null;

  if (params.deleteGithub && !gh) {
    throw new Error('GitHub PAT belum dikonfigurasi di Settings.');
  }
  if (params.deleteGitlab && !gl) {
    throw new Error('GitLab PAT belum dikonfigurasi di Settings.');
  }

  acquireRepoLock(repo.pairKey);
  try {
    const results: {
      github?: { ok: boolean; target: string; error?: string };
      gitlab?: { ok: boolean; target: string; error?: string };
    } = {};

    let ghDeleted = false;
    let glDeleted = false;

    if (params.deleteGithub && gh && repo.githubRepoFullName) {
      try {
        await deleteGitHubRepo(gh.token, repo.githubRepoFullName);
        ghDeleted = true;
        results.github = { ok: true, target: repo.githubRepoFullName };
        appendSyncLog({
          repoPairKey: repo.pairKey,
          repoName: repo.name,
          direction: 'system',
          status: 'info',
          message: `Permanently deleted GitHub repository ${repo.githubRepoFullName}.`,
        });
      } catch (err) {
        const msg = sanitizeLog(err, [gh.token]);
        results.github = { ok: false, target: repo.githubRepoFullName, error: msg };
        appendSyncLog({
          repoPairKey: repo.pairKey,
          repoName: repo.name,
          direction: 'system',
          status: 'error',
          message: `Failed to delete GitHub repository ${repo.githubRepoFullName}: ${msg}`,
        });
      }
    }

    if (params.deleteGitlab && gl && repo.gitlabProjectId && repo.gitlabPathWithNamespace) {
      try {
        await deleteGitLabProject(gl.baseUrl, gl.token, repo.gitlabProjectId);
        glDeleted = true;
        results.gitlab = { ok: true, target: repo.gitlabPathWithNamespace };
        appendSyncLog({
          repoPairKey: repo.pairKey,
          repoName: repo.name,
          direction: 'system',
          status: 'info',
          message: `Permanently deleted GitLab project ${repo.gitlabPathWithNamespace}.`,
        });
      } catch (err) {
        const msg = sanitizeLog(err, [gl.token]);
        results.gitlab = { ok: false, target: repo.gitlabPathWithNamespace, error: msg };
        appendSyncLog({
          repoPairKey: repo.pairKey,
          repoName: repo.name,
          direction: 'system',
          status: 'error',
          message: `Failed to delete GitLab project ${repo.gitlabPathWithNamespace}: ${msg}`,
        });
      }
    }

    const willHaveGithub = Boolean(repo.githubRepoFullName) && !ghDeleted;
    const willHaveGitlab = Boolean(repo.gitlabProjectId) && !glDeleted;

    let removedRow = false;
    let remainingRepository: typeof repositories.$inferSelect | null = null;

    if (!willHaveGithub && !willHaveGitlab) {
      db.delete(repositories).where(eq(repositories.id, repo.id)).run();
      db.delete(zipPatterns).where(eq(zipPatterns.repoPairKey, repo.pairKey)).run();
      try {
        const mirrorDir = getSafeMirrorDir(repo.pairKey);
        if (fs.existsSync(mirrorDir)) {
          fs.rmSync(mirrorDir, { recursive: true, force: true });
        }
      } catch {
        // Best-effort local mirror cache cleanup
      }
      removedRow = true;
    } else if (ghDeleted || glDeleted) {
      const now = new Date().toISOString();
      db.update(repositories)
        .set({
          ...(ghDeleted
            ? {
                githubRepoFullName: null,
                githubUrl: null,
                githubCloneUrl: null,
                githubVisibility: null,
                githubDefaultBranch: null,
                githubLastCommitSha: null,
                githubLastPushedAt: null,
                githubStars: 0,
                githubOpenIssues: 0,
                githubLanguage: null,
                githubIsEmpty: 0,
              }
            : {}),
          ...(glDeleted
            ? {
                gitlabProjectId: null,
                gitlabPathWithNamespace: null,
                gitlabUrl: null,
                gitlabCloneUrl: null,
                gitlabVisibility: null,
                gitlabDefaultBranch: null,
                gitlabLastCommitSha: null,
                gitlabLastPushedAt: null,
                gitlabStars: 0,
                gitlabOpenIssues: 0,
                gitlabIsEmpty: 0,
              }
            : {}),
          autoSync: 0,
          syncStatus: 'unpaired',
          commitsAheadGh: 0,
          commitsAheadGl: 0,
          lastError: null,
          updatedAt: now,
        })
        .where(eq(repositories.id, repo.id))
        .run();
      remainingRepository = db.select().from(repositories).where(eq(repositories.id, repo.id)).get() ?? null;
    } else {
      remainingRepository = repo;
    }

    return { results, removedRow, remainingRepository };
  } finally {
    releaseRepoLock(repo.pairKey);
  }
}

export function computeStatsSnapshot(pendingZipCount = 0) {
  const allRepos = db.select().from(repositories).all();
  const allRuns = db.select().from(pipelineRuns).orderBy(desc(pipelineRuns.createdAt)).limit(400).all();
  const recentLogs = db.select().from(syncLogs).orderBy(desc(syncLogs.createdAt)).limit(10).all();
  const settings = getAppSettingsRow();

  const ghRepos = allRepos.filter((r) => Boolean(r.githubRepoFullName));
  const glRepos = allRepos.filter((r) => Boolean(r.gitlabProjectId));

  const ghPublic = ghRepos.filter((r) => r.githubVisibility === 'public').length;
  const ghPrivate = ghRepos.filter((r) => r.githubVisibility !== 'public').length;
  const glPublic = glRepos.filter((r) => r.gitlabVisibility === 'public').length;
  const glPrivate = glRepos.filter((r) => r.gitlabVisibility !== 'public').length;

  const pairedCount = allRepos.filter((r) => Boolean(r.githubRepoFullName) && Boolean(r.gitlabProjectId)).length;
  const syncedCount = allRepos.filter((r) => r.syncStatus === 'synced').length;
  const conflictCount = allRepos.filter((r) => r.syncStatus === 'conflict').length;
  const errorCount = allRepos.filter((r) => r.syncStatus === 'error').length;
  const ignoredCount = allRepos.filter((r) => r.ignored === 1).length;

  const unpairedActive = allRepos
    .filter((r) => r.ignored !== 1 && (!r.githubRepoFullName || !r.gitlabProjectId) && r.mirrorDismissed !== 1)
    .map((r) => ({
      id: r.id,
      pairKey: r.pairKey,
      name: r.name,
      sourcePlatform: (r.githubRepoFullName ? 'github' : 'gitlab') as 'github' | 'gitlab',
      targetPlatform: (r.githubRepoFullName ? 'gitlab' : 'github') as 'github' | 'gitlab',
      visibility: (r.githubVisibility || r.gitlabVisibility || 'private') as string,
    }));

  const ghRuns = allRuns.filter((r) => r.platform === 'github');
  const glRuns = allRuns.filter((r) => r.platform === 'gitlab');

  const calcRate = (items: typeof allRuns) => {
    const finished = items.filter((r) => r.status === 'success' || r.status === 'failed');
    if (finished.length === 0) return null;
    const ok = finished.filter((r) => r.status === 'success').length;
    return Number(((ok / finished.length) * 100).toFixed(1));
  };

  const ghSuccessRate = calcRate(ghRuns);
  const glSuccessRate = calcRate(glRuns);
  const combinedSuccessRate = calcRate(allRuns);

  // Build 12-day distribution chart for CI/CD runs
  const days: Array<{ date: string; label: string; github: number; gitlab: number }> = [];
  const today = new Date();
  for (let i = 11; i >= 0; i--) {
    const d = new Date(today);
    d.setUTCDate(today.getUTCDate() - i);
    const iso = d.toISOString().slice(0, 10);
    const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    days.push({ date: iso, label, github: 0, gitlab: 0 });
  }
  const dayMap = new Map(days.map((d) => [d.date, d]));
  for (const r of allRuns) {
    const bucket = dayMap.get((r.createdAt || '').slice(0, 10));
    if (bucket) {
      if (r.platform === 'github') bucket.github++;
      else bucket.gitlab++;
    }
  }

  const syncFidelity =
    pairedCount === 0
      ? null
      : Number(((syncedCount / pairedCount) * 100).toFixed(1));

  const lastSyncLog = recentLogs.find((l) => l.status === 'success' || l.status === 'conflict' || l.status === 'error') || recentLogs[0] || null;

  return {
    engine: {
      state: runtimeTelemetry.state,
      activeDirection: runtimeTelemetry.activeDirection,
      activeRepo: runtimeTelemetry.activeRepo,
      lastError: runtimeTelemetry.lastError,
      lastLatencyMs: settings.lastLatencyMs,
      syncIntervalMinutes: settings.syncIntervalMinutes,
      lastScheduledRunAt: settings.lastScheduledRunAt,
      nextScheduledRunAt,
      defaultDirection: settings.defaultDirection as SyncDirection,
      autoCreateMirror: settings.autoCreateMirror === 1,
    },
    counts: {
      totalTracked: allRepos.length,
      paired: pairedCount,
      synced: syncedCount,
      conflicts: conflictCount,
      errors: errorCount,
      ignored: ignoredCount,
      unpairedActive: unpairedActive.length,
      pendingZipImports: pendingZipCount,
      github: { total: ghRepos.length, public: ghPublic, private: ghPrivate },
      gitlab: { total: glRepos.length, public: glPublic, private: glPrivate },
    },
    alerts: {
      unpairedRepos: unpairedActive.slice(0, 50),
    },
    pipelines: {
      combinedSuccessRate,
      github: { totalRuns: ghRuns.length, successRate: ghSuccessRate },
      gitlab: { totalRuns: glRuns.length, successRate: glSuccessRate },
      dailySeries: days,
    },
    syncFidelity,
    lastSyncLog,
    serverTimeUtc: new Date().toISOString(),
  };
}
