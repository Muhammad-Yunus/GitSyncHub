import { z } from 'zod';

export const syncDirectionSchema = z.enum(['bidirectional', 'gh_to_gl', 'gl_to_gh']);

export const saveSettingsSchema = z.object({
  githubToken: z.string().trim().max(400).optional(),
  clearGithubToken: z.boolean().optional(),
  gitlabToken: z.string().trim().max(400).optional(),
  clearGitlabToken: z.boolean().optional(),
  gitlabBaseUrl: z.string().trim().max(300).optional(),
  syncIntervalMinutes: z
    .number()
    .int()
    .refine((v) => [0, 5, 15, 30, 60].includes(v), {
      message: 'Interval must be 0, 5, 15, 30, or 60 minutes',
    })
    .optional(),
  defaultDirection: syncDirectionSchema.optional(),
  autoCreateMirror: z.boolean().optional(),
  downloadsDir: z.string().trim().max(400).optional(),
  desktopNotifications: z.boolean().optional(),
  zipExcludePatterns: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
  deleteZipAfterSync: z.boolean().optional(),
});

export const testConnectionSchema = z.object({
  githubToken: z.string().trim().max(400).optional(),
  gitlabToken: z.string().trim().max(400).optional(),
  gitlabBaseUrl: z.string().trim().max(300).optional(),
  target: z.enum(['all', 'github', 'gitlab']).optional().default('all'),
});

export const updateRepoSchema = z.object({
  direction: syncDirectionSchema.optional(),
  autoSync: z.boolean().optional(),
  ignored: z.boolean().optional(),
  mirrorDismissed: z.boolean().optional(),
});

export const mapRepoSchema = z.object({
  githubRepoFullName: z.string().trim().min(1).max(200),
  gitlabPathWithNamespace: z.string().trim().min(1).max(250),
  direction: syncDirectionSchema.optional().default('bidirectional'),
});

export const createMirrorSchema = z.object({
  targetPlatform: z.enum(['github', 'gitlab']),
  visibility: z.enum(['public', 'private']).optional(),
  initialSync: z.boolean().optional().default(true),
});

export const zipConfirmSchema = z.object({
  repoPairKey: z.string().trim().min(1).max(250),
  rememberPattern: z.boolean().optional().default(true),
});

export const zipCommitPushSchema = z.object({
  repoPairKey: z.string().trim().min(1).max(250),
  commitMessage: z.string().trim().min(3).max(240),
  commitBody: z.string().trim().max(4000).optional(),
  expectedBaseSha: z.string().trim().max(64).optional(),
  targets: z.enum(['both', 'github', 'gitlab']).optional().default('both'),
  includeDeletes: z.boolean().optional().default(false),
  purgeExcludedFromGit: z.boolean().optional().default(false),
  deleteZipAfterSuccess: z.boolean().optional(),
  rememberPattern: z.boolean().optional().default(true),
});

export const purgeRepoExcludedSchema = z.object({
  dryRun: z.boolean().optional().default(true),
  targets: z.enum(['both', 'github', 'gitlab']).optional().default('both'),
});

export const deleteRepoSchema = z.object({
  deleteGithub: z.boolean().optional().default(false),
  deleteGitlab: z.boolean().optional().default(false),
  confirmGithubFullName: z.string().trim().max(300).optional(),
  confirmGitlabPath: z.string().trim().max(300).optional(),
});

export const syncTriggerSchema = z.object({
  pairKey: z.string().trim().min(1).max(250).optional(),
  direction: syncDirectionSchema.optional(),
});

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }

  // IPv4 checks
  const ipv4Match = lower.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 127) return true; // loopback
    if (a === 10) return true; // private 10/8
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // private 172.16/12
    if (a === 192 && b === 168) return true; // private 192.168/16
    if (a === 0) return true;
  }

  // IPv6 link-local / unique local
  if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
    return true;
  }

  return false;
}

export function validateGitlabBaseUrl(rawUrl?: string): { valid: true; normalized: string } | { valid: false; error: string } {
  const trimmed = (rawUrl || 'https://gitlab.com').trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'GitLab base URL must be a valid URL (e.g. https://gitlab.com).' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, error: 'GitLab base URL must use https:// for secure token transport.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Do not embed credentials inside the GitLab base URL.' };
  }

  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    return { valid: false, error: 'Private, loopback, and link-local hosts are blocked for security.' };
  }

  return { valid: true, normalized: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '') };
}

export function isSafeHttpUrl(rawUrl?: string | null): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function assertSafeGitRefName(refName: string): string {
  const trimmed = refName.trim();
  if (
    !trimmed ||
    trimmed.length > 200 ||
    trimmed.startsWith('-') ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.endsWith('.') ||
    trimmed.endsWith('.lock') ||
    trimmed.includes('..') ||
    trimmed.includes('@{') ||
    /[\s\0~^:?*[\\]/.test(trimmed)
  ) {
    throw new Error(`Unsafe or invalid git branch/ref name: "${trimmed}".`);
  }
  return trimmed;
}

export function isValidZipBuffer(buf: Buffer): boolean {
  if (!buf || buf.length < 4) return false;
  // Standard ZIP magic headers: local file header, empty archive EOCD, spanned archive
  return (
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    ((buf[2] === 0x03 && buf[3] === 0x04) ||
      (buf[2] === 0x05 && buf[3] === 0x06) ||
      (buf[2] === 0x07 && buf[3] === 0x08))
  );
}
