import { sanitizeLog } from './crypto.ts';

export interface GitHubUser {
  login: string;
  name: string | null;
  avatar_url: string;
  scopes: string;
}

export interface GitLabUser {
  username: string;
  name: string;
  avatar_url: string;
  scopes: string;
}

export interface GitHubRepoSummary {
  fullName: string;
  name: string;
  url: string;
  cloneUrl: string;
  visibility: 'public' | 'private';
  defaultBranch: string;
  pushedAt: string | null;
  stars: number;
  openIssues: number;
  language: string | null;
  size: number;
  isEmpty: boolean;
}

export interface GitLabProjectSummary {
  id: number;
  name: string;
  pathWithNamespace: string;
  url: string;
  cloneUrl: string;
  visibility: 'public' | 'private' | 'internal';
  defaultBranch: string;
  lastActivityAt: string | null;
  stars: number;
  openIssues: number;
  isEmpty: boolean;
}

export interface NormalizedPipelineRun {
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

async function fetchJsonWithTimeout(url: string, init: RequestInit, timeoutMs = 15000): Promise<{ ok: boolean; status: number; headers: Headers; data: unknown; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, headers: res.headers, data, text };
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyGitHubToken(token: string): Promise<{ user: GitHubUser; latencyMs: number }> {
  const start = Date.now();
  const res = await fetchJsonWithTimeout('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'GitSync-Hub/1.0',
    },
  });
  const latencyMs = Date.now() - start;

  if (!res.ok) {
    const msg = (res.data as { message?: string } | null)?.message || `HTTP ${res.status}`;
    throw new Error(`GitHub authentication failed: ${sanitizeLog(msg, [token])}`);
  }

  const body = res.data as Record<string, unknown>;
  const scopes = res.headers.get('x-oauth-scopes') || 'fine-grained / unspecified';
  return {
    user: {
      login: String(body.login || ''),
      name: body.name ? String(body.name) : null,
      avatar_url: String(body.avatar_url || ''),
      scopes,
    },
    latencyMs,
  };
}

export async function verifyGitLabToken(baseUrl: string, token: string): Promise<{ user: GitLabUser; latencyMs: number }> {
  const start = Date.now();
  const res = await fetchJsonWithTimeout(`${baseUrl}/api/v4/user`, {
    headers: {
      'PRIVATE-TOKEN': token,
      Accept: 'application/json',
      'User-Agent': 'GitSync-Hub/1.0',
    },
  });
  const latencyMs = Date.now() - start;

  if (!res.ok) {
    const msg = (res.data as { message?: string; error?: string } | null)?.message ||
      (res.data as { error?: string } | null)?.error ||
      `HTTP ${res.status}`;
    throw new Error(`GitLab authentication failed: ${sanitizeLog(msg, [token])}`);
  }

  const body = res.data as Record<string, unknown>;
  // Optionally query token scopes if supported
  let scopes = 'api';
  try {
    const tokenRes = await fetchJsonWithTimeout(`${baseUrl}/api/v4/personal_access_tokens/self`, {
      headers: {
        'PRIVATE-TOKEN': token,
        Accept: 'application/json',
      },
    }, 6000);
    if (tokenRes.ok && tokenRes.data && typeof tokenRes.data === 'object') {
      const tokenScopes = (tokenRes.data as { scopes?: string[] }).scopes;
      if (Array.isArray(tokenScopes) && tokenScopes.length > 0) {
        scopes = tokenScopes.join(', ');
      }
    }
  } catch {
    // Self-token endpoint optional on older GitLab instances
  }

  return {
    user: {
      username: String(body.username || ''),
      name: String(body.name || body.username || ''),
      avatar_url: String(body.avatar_url || ''),
      scopes,
    },
    latencyMs,
  };
}

export async function fetchGitHubRepos(token: string, maxPages = 3): Promise<GitHubRepoSummary[]> {
  const all: GitHubRepoSummary[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const res = await fetchJsonWithTimeout(
      `https://api.github.com/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'GitSync-Hub/1.0',
        },
      }
    );
    if (!res.ok) {
      throw new Error(`Failed to fetch GitHub repositories: HTTP ${res.status}`);
    }
    const items = Array.isArray(res.data) ? res.data : [];
    for (const item of items) {
      const r = item as Record<string, unknown>;
      const repoSize = Number(r.size ?? -1);
      all.push({
        fullName: String(r.full_name || ''),
        name: String(r.name || ''),
        url: String(r.html_url || ''),
        cloneUrl: String(r.clone_url || ''),
        visibility: r.private ? 'private' : 'public',
        defaultBranch: String(r.default_branch || 'main'),
        pushedAt: r.pushed_at ? String(r.pushed_at) : null,
        stars: Number(r.stargazers_count || 0),
        openIssues: Number(r.open_issues_count || 0),
        language: r.language ? String(r.language) : null,
        size: repoSize >= 0 ? repoSize : 0,
        isEmpty: repoSize === 0,
      });
    }
    if (items.length < 100) break;
  }
  return all;
}

export async function fetchGitLabProjects(baseUrl: string, token: string, maxPages = 3): Promise<GitLabProjectSummary[]> {
  const all: GitLabProjectSummary[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const res = await fetchJsonWithTimeout(
      `${baseUrl}/api/v4/projects?membership=true&per_page=100&page=${page}&order_by=last_activity_at&sort=desc`,
      {
        headers: {
          'PRIVATE-TOKEN': token,
          Accept: 'application/json',
          'User-Agent': 'GitSync-Hub/1.0',
        },
      }
    );
    if (!res.ok) {
      throw new Error(`Failed to fetch GitLab projects: HTTP ${res.status}`);
    }
    const items = Array.isArray(res.data) ? res.data : [];
    for (const item of items) {
      const p = item as Record<string, unknown>;
      const vis = String(p.visibility || 'private');
      all.push({
        id: Number(p.id),
        name: String(p.name || ''),
        pathWithNamespace: String(p.path_with_namespace || ''),
        url: String(p.web_url || ''),
        cloneUrl: String(p.http_url_to_repo || ''),
        visibility: vis === 'public' ? 'public' : vis === 'internal' ? 'internal' : 'private',
        defaultBranch: String(p.default_branch || 'main'),
        lastActivityAt: p.last_activity_at ? String(p.last_activity_at) : null,
        stars: Number(p.star_count || 0),
        openIssues: Number(p.open_issues_count || 0),
        isEmpty: p.empty_repo === true,
      });
    }
    if (items.length < 100) break;
  }
  return all;
}

function mapGitHubRunStatus(status: string, conclusion: string | null): NormalizedPipelineRun['status'] {
  if (status === 'in_progress') return 'running';
  if (status === 'queued' || status === 'waiting' || status === 'requested' || status === 'pending') return 'pending';
  if (conclusion === 'success') return 'success';
  if (conclusion === 'cancelled' || conclusion === 'skipped') return 'cancelled';
  if (conclusion === 'failure' || conclusion === 'timed_out' || conclusion === 'action_required') return 'failed';
  return 'pending';
}

function mapGitLabPipelineStatus(status: string): NormalizedPipelineRun['status'] {
  if (status === 'success') return 'success';
  if (status === 'failed') return 'failed';
  if (status === 'running') return 'running';
  if (status === 'canceled' || status === 'skipped') return 'cancelled';
  return 'pending';
}

export async function fetchGitHubWorkflowRuns(token: string, repoFullName: string, perPage = 10): Promise<NormalizedPipelineRun[]> {
  const res = await fetchJsonWithTimeout(
    `https://api.github.com/repos/${repoFullName.split('/').map(encodeURIComponent).join('/')}/actions/runs?per_page=${perPage}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'GitSync-Hub/1.0',
      },
    },
    10000
  );
  if (!res.ok) return [];
  const runs = ((res.data as { workflow_runs?: unknown[] } | null)?.workflow_runs) || [];
  return runs.map((raw) => {
    const r = raw as Record<string, unknown>;
    const created = String(r.created_at || new Date().toISOString());
    const updated = String(r.updated_at || created);
    const dur = Math.max(0, Math.round((new Date(updated).getTime() - new Date(created).getTime()) / 1000));
    return {
      platform: 'github',
      externalId: `gh-${r.id}`,
      repoFullName,
      workflowName: String(r.name || r.display_title || 'Workflow'),
      branch: String(r.head_branch || 'main'),
      status: mapGitHubRunStatus(String(r.status || ''), r.conclusion ? String(r.conclusion) : null),
      durationSeconds: Number.isFinite(dur) ? dur : null,
      url: r.html_url ? String(r.html_url) : null,
      commitSha: r.head_sha ? String(r.head_sha).slice(0, 7) : null,
      createdAt: created,
    };
  });
}

export async function fetchGitLabPipelines(baseUrl: string, token: string, projectId: number, pathWithNamespace: string, perPage = 10): Promise<NormalizedPipelineRun[]> {
  const res = await fetchJsonWithTimeout(
    `${baseUrl}/api/v4/projects/${encodeURIComponent(String(projectId))}/pipelines?per_page=${perPage}`,
    {
      headers: {
        'PRIVATE-TOKEN': token,
        Accept: 'application/json',
        'User-Agent': 'GitSync-Hub/1.0',
      },
    },
    10000
  );
  if (!res.ok || !Array.isArray(res.data)) return [];
  return res.data.map((raw) => {
    const p = raw as Record<string, unknown>;
    return {
      platform: 'gitlab',
      externalId: `gl-${p.id}`,
      repoFullName: pathWithNamespace,
      workflowName: `Pipeline #${p.id}`,
      branch: String(p.ref || 'main'),
      status: mapGitLabPipelineStatus(String(p.status || 'pending')),
      durationSeconds: p.duration != null ? Number(p.duration) : null,
      url: p.web_url ? String(p.web_url) : null,
      commitSha: p.sha ? String(p.sha).slice(0, 7) : null,
      createdAt: String(p.created_at || new Date().toISOString()),
    };
  });
}

export async function fetchGitHubBranchHead(token: string, repoFullName: string, branch: string): Promise<string | null> {
  const res = await fetchJsonWithTimeout(
    `https://api.github.com/repos/${repoFullName.split('/').map(encodeURIComponent).join('/')}/commits/${encodeURIComponent(branch)}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'GitSync-Hub/1.0',
      },
    },
    8000
  );
  if (!res.ok) return null;
  const sha = (res.data as { sha?: string } | null)?.sha;
  return sha ? String(sha) : null;
}

export async function fetchGitLabBranchHead(baseUrl: string, token: string, projectId: number, branch: string): Promise<string | null> {
  const res = await fetchJsonWithTimeout(
    `${baseUrl}/api/v4/projects/${encodeURIComponent(String(projectId))}/repository/branches/${encodeURIComponent(branch)}`,
    {
      headers: {
        'PRIVATE-TOKEN': token,
        Accept: 'application/json',
        'User-Agent': 'GitSync-Hub/1.0',
      },
    },
    8000
  );
  if (!res.ok) return null;
  const commit = (res.data as { commit?: { id?: string } } | null)?.commit;
  return commit?.id ? String(commit.id) : null;
}

export async function createGitLabMirrorProject(
  baseUrl: string,
  token: string,
  name: string,
  visibility: 'public' | 'private'
): Promise<GitLabProjectSummary> {
  const res = await fetchJsonWithTimeout(
    `${baseUrl}/api/v4/projects`,
    {
      method: 'POST',
      headers: {
        'PRIVATE-TOKEN': token,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        name,
        visibility,
        initialize_with_readme: false,
      }),
    },
    15000
  );
  if (!res.ok) {
    const msg = (res.data as { message?: unknown } | null)?.message || `HTTP ${res.status}`;
    throw new Error(`Failed to create GitLab mirror project: ${sanitizeLog(JSON.stringify(msg), [token])}`);
  }
  const p = res.data as Record<string, unknown>;
  return {
    id: Number(p.id),
    name: String(p.name || name),
    pathWithNamespace: String(p.path_with_namespace || name),
    url: String(p.web_url || ''),
    cloneUrl: String(p.http_url_to_repo || ''),
    visibility: p.visibility === 'public' ? 'public' : 'private',
    defaultBranch: String(p.default_branch || 'main'),
    lastActivityAt: p.last_activity_at ? String(p.last_activity_at) : null,
    stars: 0,
    openIssues: 0,
    isEmpty: true,
  };
}

export async function createGitHubMirrorRepo(
  token: string,
  name: string,
  visibility: 'public' | 'private'
): Promise<GitHubRepoSummary> {
  const res = await fetchJsonWithTimeout(
    'https://api.github.com/user/repos',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'GitSync-Hub/1.0',
      },
      body: JSON.stringify({
        name,
        private: visibility === 'private',
        auto_init: false,
      }),
    },
    15000
  );
  if (!res.ok) {
    const msg = (res.data as { message?: string } | null)?.message || `HTTP ${res.status}`;
    throw new Error(`Failed to create GitHub mirror repository: ${sanitizeLog(msg, [token])}`);
  }
  const r = res.data as Record<string, unknown>;
  return {
    fullName: String(r.full_name || name),
    name: String(r.name || name),
    url: String(r.html_url || ''),
    cloneUrl: String(r.clone_url || ''),
    visibility: r.private ? 'private' : 'public',
    defaultBranch: String(r.default_branch || 'main'),
    pushedAt: r.pushed_at ? String(r.pushed_at) : null,
    stars: 0,
    openIssues: 0,
    language: null,
    size: 0,
    isEmpty: true,
  };
}

export async function deleteGitHubRepo(token: string, repoFullName: string): Promise<void> {
  const parts = repoFullName.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1] || parts.some((p) => p === '.' || p === '..')) {
    throw new Error('Invalid GitHub repository full name.');
  }
  const encodedPath = parts.map(encodeURIComponent).join('/');
  const res = await fetchJsonWithTimeout(
    `https://api.github.com/repos/${encodedPath}`,
    {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'GitSync-Hub/1.0',
      },
    },
    15000
  );
  if (res.status === 204 || res.ok) {
    return;
  }
  if (res.status === 403) {
    throw new Error('GitHub menolak penghapusan (HTTP 403). Pastikan PAT memiliki scope "delete_repo" dan akun punya akses admin.');
  }
  if (res.status === 404) {
    throw new Error(`Repository GitHub "${repoFullName}" tidak ditemukan atau PAT tidak punya akses hapus (HTTP 404).`);
  }
  const msg = (res.data as { message?: string } | null)?.message || `HTTP ${res.status}`;
  throw new Error(`Gagal menghapus repository GitHub: ${sanitizeLog(msg, [token])}`);
}

export async function deleteGitLabProject(baseUrl: string, token: string, projectId: number): Promise<void> {
  if (!Number.isInteger(projectId) || projectId <= 0) {
    throw new Error('Invalid GitLab project ID.');
  }
  const res = await fetchJsonWithTimeout(
    `${baseUrl}/api/v4/projects/${encodeURIComponent(String(projectId))}`,
    {
      method: 'DELETE',
      headers: {
        'PRIVATE-TOKEN': token,
        Accept: 'application/json',
        'User-Agent': 'GitSync-Hub/1.0',
      },
    },
    15000
  );
  if (res.status === 202 || res.status === 204 || res.ok) {
    return;
  }
  if (res.status === 403) {
    throw new Error('GitLab menolak penghapusan (HTTP 403). Pastikan PAT memiliki scope "api" dan peran Owner pada project.');
  }
  if (res.status === 404) {
    throw new Error(`Project GitLab ID ${projectId} tidak ditemukan (HTTP 404).`);
  }
  const msg = (res.data as { message?: unknown; error?: string } | null)?.message ||
    (res.data as { error?: string } | null)?.error ||
    `HTTP ${res.status}`;
  throw new Error(`Gagal menghapus project GitLab: ${sanitizeLog(typeof msg === 'string' ? msg : JSON.stringify(msg), [token])}`);
}
