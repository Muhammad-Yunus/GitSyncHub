import AdmZip from 'adm-zip';
import { execFile } from 'child_process';
import crypto from 'crypto';
import { desc, eq } from 'drizzle-orm';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { getDataDir, sanitizeLog } from './crypto.ts';
import { getDecryptedCredential } from './credentialsStore.ts';
import { db } from './db.ts';
import { fetchGitHubBranchHead, fetchGitLabBranchHead } from './gitClients.ts';
import { repositories, zipImports, zipPatterns } from './schema.ts';
import {
  acquireRepoLock,
  appendSyncLog,
  getAppSettingsRow,
  releaseRepoLock,
} from './syncEngine.ts';
import { assertSafeGitRefName, isValidZipBuffer } from './validators.ts';

const execFileAsync = promisify(execFile);

const MAX_ZIP_FILE_BYTES = 80 * 1024 * 1024; // 80 MB compressed limit
const MAX_EXTRACTED_BYTES = 120 * 1024 * 1024; // 120 MB uncompressed limit
const MAX_ZIP_ENTRIES = 5000;
const WATCH_INTERVAL_MS = 5000;
const MIN_FILE_SETTLE_MS = 1500;

export const DEFAULT_ZIP_EXCLUDE_PATTERNS = [
  '.aistudio/artifacts/',
  'public/assets/',
];

const IGNORED_TOP_OR_SEGMENT = new Set([
  '.git',
  'node_modules',
  'dist',
  'data',
  '.next',
  '.turbo',
  '.cache',
  '__pycache__',
]);

const IGNORED_BASENAMES = new Set([
  '.ds_store',
  'thumbs.db',
  'desktop.ini',
  '.master.key',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
]);

const IGNORED_FILE_EXTS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.db',
  '.sqlite',
  '.sqlite3',
]);

// Top-level directories that are legitimate project folders (must NOT be stripped as ZIP wrappers)
const NON_WRAPPER_TOP_DIRS = new Set([
  'src',
  'app',
  'server',
  'lib',
  'components',
  'pages',
  'api',
  'public',
  'assets',
  'tests',
  'test',
  'scripts',
  'docs',
  'config',
  'styles',
  'utils',
  'hooks',
  'services',
  'packages',
  'cmd',
  'pkg',
  'internal',
]);

const ROOT_MARKER_FILES = new Set([
  'package.json',
  'metadata.json',
  'readme.md',
  'index.html',
  'vite.config.ts',
  'vite.config.js',
  'tsconfig.json',
  'pyproject.toml',
  'requirements.txt',
  'cargo.toml',
  'go.mod',
  '.gitignore',
]);

const INCOMPLETE_EXTS = new Set(['.crdownload', '.part', '.tmp', '.download']);

let watcherTimer: NodeJS.Timeout | null = null;
let scanningInProgress = false;

export interface ZipMatchCandidate {
  repoId: number;
  pairKey: string;
  name: string;
  githubRepoFullName: string | null;
  gitlabPathWithNamespace: string | null;
  score: number; // 0-100
  reason: string;
  matchedByPattern: boolean;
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
  excludedCount: number;
  excludedPatterns: string[];
  trackedExcludedFiles: string[];
  trackedExcludedCount: number;
  missingGitignorePatterns: string[];
  truncated: boolean;
  autoCommitMessage: string;
  autoCommitBody: string;
  hasGithub: boolean;
  hasGitlab: boolean;
  divergedWarning: string | null;
}

export interface ZipImportView {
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

export function getDefaultDownloadsDir(): string {
  return path.join(os.homedir(), 'Downloads');
}

export function getEffectiveDownloadsDir(): string {
  const settings = getAppSettingsRow();
  const configured = settings.downloadsDir?.trim();
  return configured ? path.resolve(configured) : getDefaultDownloadsDir();
}

export function validateDownloadsDir(rawDir: string): { valid: true; normalized: string } | { valid: false; error: string } {
  const trimmed = rawDir.trim();
  if (!trimmed) {
    return { valid: true, normalized: '' };
  }
  if (trimmed.includes('\0')) {
    return { valid: false, error: 'Downloads folder path contains invalid characters.' };
  }
  const resolved = path.resolve(trimmed);
  const blockedExact = new Set(['/', '/etc', '/proc', '/sys', '/dev', '/root', '/bin', '/sbin', '/usr', '/var', '/boot']);
  if (blockedExact.has(resolved)) {
    return { valid: false, error: 'System directories cannot be watched as a Downloads folder.' };
  }
  if (
    resolved.startsWith('/etc/') ||
    resolved.startsWith('/proc/') ||
    resolved.startsWith('/sys/') ||
    resolved.startsWith('/dev/') ||
    resolved.startsWith('/usr/')
  ) {
    return { valid: false, error: 'System directories cannot be watched as a Downloads folder.' };
  }
  return { valid: true, normalized: resolved };
}

function getSafeUploadsDir(): string {
  const dir = path.resolve(getDataDir(), 'zip_uploads');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  return dir;
}

function getSafeStagingBase(): string {
  const dir = path.resolve(getDataDir(), 'zip_staging');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  return dir;
}

function getSafeWorktreesBase(): string {
  const dir = path.resolve(getDataDir(), 'worktrees');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  return dir;
}

function ensureInside(baseDir: string, targetPath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Unsafe path traversal detected.');
  }
  return resolvedTarget;
}

export function normalizeExcludePatterns(rawPatterns: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of rawPatterns) {
    if (typeof raw !== 'string') continue;
    let p = raw.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
    if (!p || p.includes('\0') || p.split('/').includes('..')) continue;
    p = p.replace(/\/{2,}/g, '/');
    if (p.length > 200) continue;
    const key = p.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(p);
    if (result.length >= 100) break;
  }
  return result;
}

export function getZipExcludePatterns(): string[] {
  const settings = getAppSettingsRow();
  const raw = settings.zipExcludePatterns;
  if (raw === null || raw === undefined) {
    return [...DEFAULT_ZIP_EXCLUDE_PATTERNS];
  }
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return normalizeExcludePatterns(parsed.filter((item): item is string => typeof item === 'string'));
    }
  } catch {
    // Fallback to safe defaults if stored JSON is corrupted
  }
  return [...DEFAULT_ZIP_EXCLUDE_PATTERNS];
}

export function matchesCustomExcludePattern(relPath: string, patterns: string[]): boolean {
  if (!patterns.length) return false;
  const normalized = relPath.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  if (!normalized) return false;
  const lowerPath = normalized.toLowerCase();
  const segments = lowerPath.split('/').filter(Boolean);
  const baseName = segments[segments.length - 1] || '';

  for (const rawPattern of patterns) {
    const isDirPattern = rawPattern.endsWith('/');
    const clean = rawPattern.replace(/\/+$/, '').toLowerCase();
    if (!clean) continue;

    if (clean.includes('/')) {
      // Path prefix match (e.g. ".aistudio/artifacts/" or "public/assets/")
      if (lowerPath === clean || lowerPath.startsWith(`${clean}/`)) {
        return true;
      }
    } else if (clean.startsWith('*.')) {
      // Simple extension match (e.g. "*.log", "*.map")
      const ext = clean.slice(1);
      if (ext.length > 1 && baseName.endsWith(ext)) {
        return true;
      }
    } else if (isDirPattern) {
      if (segments.slice(0, -1).includes(clean) || lowerPath === clean || lowerPath.startsWith(`${clean}/`)) {
        return true;
      }
    } else if (segments.includes(clean) || baseName === clean) {
      return true;
    }
  }
  return false;
}

function isIgnoredRelativePath(relPath: string, customExcludes: string[] = []): { ignored: boolean; byCustom: boolean } {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized) return { ignored: true, byCustom: false };
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return { ignored: true, byCustom: false };
    const lowerSeg = seg.toLowerCase();
    if (IGNORED_TOP_OR_SEGMENT.has(seg) || IGNORED_TOP_OR_SEGMENT.has(lowerSeg)) {
      return { ignored: true, byCustom: false };
    }
    if (lowerSeg.startsWith('.env') && lowerSeg !== '.env.example') {
      return { ignored: true, byCustom: false };
    }
  }
  const baseName = segments[segments.length - 1].toLowerCase();
  if (IGNORED_BASENAMES.has(baseName)) return { ignored: true, byCustom: false };
  const ext = path.extname(baseName);
  if (IGNORED_FILE_EXTS.has(ext)) return { ignored: true, byCustom: false };
  if (matchesCustomExcludePattern(normalized, customExcludes)) {
    return { ignored: true, byCustom: true };
  }
  return { ignored: false, byCustom: false };
}

function hasZipMagicHeader(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(4);
    const bytesRead = fs.readSync(fd, buf, 0, 4, 0);
    fs.closeSync(fd);
    return bytesRead === 4 && isValidZipBuffer(buf);
  } catch {
    return false;
  }
}

function tokenizeName(input: string): string[] {
  return input
    .replace(/\.zip$/i, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

function compactName(input: string): string {
  return input
    .replace(/\.zip$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

export function extractStemPattern(fileName: string): string {
  let stem = path.basename(fileName).replace(/\.zip$/i, '').trim();
  stem = stem.replace(/\s*\(\d+\)\s*$/, '').trim();

  for (let i = 0; i < 4; i++) {
    const next = stem
      .replace(/[-_][0-9a-f]{6,}$/i, '')
      .replace(/[-_]\d{8}(?:[-_]\d{4,6})?$/, '')
      .replace(/[-_]\d{4,}$/, '')
      .replace(/[-_]v\d+(?:\.\d+)*$/i, '')
      .replace(/[-_](?:export|backup|copy|latest|final|main|master)$/i, '');
    if (next === stem || next.length < 3) break;
    stem = next;
  }

  return stem.toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || compactName(fileName);
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function levenshteinRatio(a: string, b: string): number {
  if (!a && !b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 0;
  return Math.max(0, 1 - levenshteinDistance(a, b) / maxLen);
}

function diceBigrams(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) || 0) + 1);
  }
  let matches = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const count = bigramsA.get(bg) || 0;
    if (count > 0) {
      matches++;
      bigramsA.set(bg, count - 1);
    }
  }
  return (2 * matches) / (a.length - 1 + (b.length - 1));
}

function tokenOverlapScore(queryTokens: string[], repoTokens: string[]): number {
  if (!queryTokens.length || !repoTokens.length) return 0;
  let matchedWeight = 0;
  for (const qt of queryTokens) {
    let best = 0;
    for (const rt of repoTokens) {
      if (qt === rt) {
        best = 1;
        break;
      }
      if (qt.length >= 3 && rt.startsWith(qt)) {
        best = Math.max(best, 0.85 * (qt.length / rt.length) + 0.15);
      } else if (rt.length >= 3 && qt.startsWith(rt)) {
        best = Math.max(best, 0.85 * (rt.length / qt.length) + 0.15);
      } else if (qt.length >= 4 && rt.length >= 4) {
        const lev = levenshteinRatio(qt, rt);
        if (lev >= 0.7) best = Math.max(best, lev);
      }
    }
    matchedWeight += best;
  }
  const recall = matchedWeight / repoTokens.length;
  const precision = matchedWeight / queryTokens.length;
  return recall * 0.55 + precision * 0.45;
}

export function sniffZipMetadataHint(zipPath: string): string | null {
  try {
    const stat = fs.statSync(zipPath);
    if (stat.size <= 0 || stat.size > MAX_ZIP_FILE_BYTES) return null;
    if (!hasZipMagicHeader(zipPath)) return null;
    const zip = new AdmZip(zipPath);
    const entries = zip.getEntries();
    if (entries.length > MAX_ZIP_ENTRIES) return null;

    const findJsonName = (targetFile: string): string | null => {
      for (const entry of entries) {
        if (entry.isDirectory) continue;
        const clean = entry.entryName.replace(/\\/g, '/').replace(/^\/+/, '');
        const parts = clean.split('/');
        if (parts.length <= 2 && parts[parts.length - 1].toLowerCase() === targetFile) {
          if (entry.header.size > 64 * 1024) continue;
          const text = entry.getData().toString('utf8');
          const parsed = JSON.parse(text) as { name?: unknown };
          if (typeof parsed.name === 'string' && parsed.name.trim().length > 1) {
            return parsed.name.trim().slice(0, 120);
          }
        }
      }
      return null;
    };

    return findJsonName('metadata.json') || findJsonName('package.json');
  } catch {
    return null;
  }
}

function scoreNameSimilarity(query: string, repoName: string): { score: number; reason: string } {
  const qCompact = compactName(query);
  const rCompact = compactName(repoName);
  if (!qCompact || !rCompact) return { score: 0, reason: '' };

  if (qCompact === rCompact) {
    return { score: 96, reason: 'Exact normalized name match' };
  }

  const qTokens = tokenizeName(query);
  const rTokens = tokenizeName(repoName);

  const tokScore = tokenOverlapScore(qTokens, rTokens);
  const lev = levenshteinRatio(qCompact, rCompact);
  const dice = diceBigrams(qCompact, rCompact);

  let prefixBonus = 0;
  let reason = 'Fuzzy name similarity';

  const shorter = qCompact.length <= rCompact.length ? qCompact : rCompact;
  const longer = qCompact.length > rCompact.length ? qCompact : rCompact;

  if (shorter.length >= 4 && longer.startsWith(shorter)) {
    const ratio = shorter.length / longer.length;
    prefixBonus = 0.22 + ratio * 0.28;
    reason = 'Prefix match (shortened export name)';
  } else if (shorter.length >= 5 && longer.includes(shorter)) {
    const ratio = shorter.length / longer.length;
    prefixBonus = 0.14 + ratio * 0.2;
    reason = 'Substring match';
  } else if (tokScore >= 0.72) {
    reason = 'Strong token match';
  } else if (lev >= 0.72) {
    reason = 'Close character similarity';
  }

  const raw = Math.min(0.95, Math.max(tokScore * 0.55 + lev * 0.25 + dice * 0.2, lev * 0.85, dice * 0.82) + prefixBonus * 0.35);
  return { score: Math.round(raw * 100), reason };
}

export function matchZipToRepositories(
  fileName: string,
  stemPattern: string,
  metadataHint: string | null
): ZipMatchCandidate[] {
  // Prefer non-ignored repositories for automatic suggestions
  const allRepos = db.select().from(repositories).all().filter((r) => r.ignored !== 1);
  if (allRepos.length === 0) return [];

  const learnedPatterns = db.select().from(zipPatterns).all();
  const exactPattern = learnedPatterns.find((p) => p.stemPattern === stemPattern);

  const candidates: ZipMatchCandidate[] = [];

  for (const repo of allRepos) {
    if (exactPattern && exactPattern.repoPairKey === repo.pairKey) {
      candidates.push({
        repoId: repo.id,
        pairKey: repo.pairKey,
        name: repo.name,
        githubRepoFullName: repo.githubRepoFullName,
        gitlabPathWithNamespace: repo.gitlabPathWithNamespace,
        score: 100,
        reason: `Learned pattern "${stemPattern}"`,
        matchedByPattern: true,
      });
      continue;
    }

    const altNames = new Set<string>([repo.name]);
    if (repo.githubRepoFullName?.includes('/')) {
      altNames.add(repo.githubRepoFullName.split('/').pop() || repo.name);
    }
    if (repo.gitlabPathWithNamespace?.includes('/')) {
      altNames.add(repo.gitlabPathWithNamespace.split('/').pop() || repo.name);
    }

    let bestScore = 0;
    let bestReason = 'Fuzzy name similarity';

    for (const candidateName of altNames) {
      const stemMatch = scoreNameSimilarity(stemPattern, candidateName);
      const rawMatch = scoreNameSimilarity(fileName, candidateName);
      const metaMatch = metadataHint ? scoreNameSimilarity(metadataHint, candidateName) : { score: 0, reason: '' };

      let localScore = Math.max(stemMatch.score, rawMatch.score);
      let localReason = stemMatch.score >= rawMatch.score ? stemMatch.reason : rawMatch.reason;

      if (metaMatch.score > 0) {
        if (metaMatch.score >= localScore) {
          localScore = Math.min(98, metaMatch.score + 4);
          localReason = `metadata/package hint "${metadataHint}"`;
        } else if (metaMatch.score >= 55) {
          localScore = Math.min(98, localScore + Math.round(metaMatch.score * 0.12));
          localReason = `${localReason} + metadata hint`;
        }
      }

      if (localScore > bestScore) {
        bestScore = localScore;
        bestReason = localReason;
      }
    }

    for (const lp of learnedPatterns) {
      if (lp.repoPairKey === repo.pairKey && lp.stemPattern !== stemPattern) {
        const pSim = scoreNameSimilarity(stemPattern, lp.stemPattern);
        if (pSim.score >= 82 && pSim.score > bestScore) {
          bestScore = Math.min(94, pSim.score);
          bestReason = `Similar to learned pattern "${lp.stemPattern}"`;
        }
      }
    }

    if (bestScore >= 38) {
      candidates.push({
        repoId: repo.id,
        pairKey: repo.pairKey,
        name: repo.name,
        githubRepoFullName: repo.githubRepoFullName,
        gitlabPathWithNamespace: repo.gitlabPathWithNamespace,
        score: Math.min(100, bestScore),
        reason: bestReason,
        matchedByPattern: false,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, 6);
}

function toZipImportView(row: typeof zipImports.$inferSelect): ZipImportView {
  let suggestedMatches: ZipMatchCandidate[] = [];
  try {
    const parsed = JSON.parse(row.suggestedMatchesJson) as ZipMatchCandidate[];
    if (Array.isArray(parsed)) suggestedMatches = parsed;
  } catch {
    suggestedMatches = [];
  }
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    fileName: row.fileName,
    source: row.source,
    stemPattern: row.stemPattern,
    fileSize: row.fileSize,
    metadataHint: row.metadataHint,
    status: row.status,
    confirmedRepoPairKey: row.confirmedRepoPairKey,
    suggestedMatches,
    lastCommitSha: row.lastCommitSha,
    lastCommitMessage: row.lastCommitMessage,
    detectedAt: row.detectedAt,
    mergedAt: row.mergedAt,
  };
}

export function listZipImports(): ZipImportView[] {
  const rows = db.select().from(zipImports).orderBy(desc(zipImports.detectedAt)).limit(100).all();
  return rows.map(toZipImportView);
}

export function listZipPatterns() {
  return db.select().from(zipPatterns).orderBy(desc(zipPatterns.lastUsedAt)).all();
}

export function deleteZipPattern(id: number): boolean {
  const existing = db.select().from(zipPatterns).where(eq(zipPatterns.id, id)).get();
  if (!existing) return false;
  db.delete(zipPatterns).where(eq(zipPatterns.id, id)).run();
  return true;
}

export function getPendingZipCount(): number {
  const rows = db.select().from(zipImports).all();
  return rows.filter((r) => r.status === 'detected' || r.status === 'inspected').length;
}

export function scanDownloadsFolder(): {
  scannedDir: string;
  dirExists: boolean;
  newlyDetected: ZipImportView[];
  totalPending: number;
} {
  const dir = getEffectiveDownloadsDir();
  if (!fs.existsSync(dir)) {
    return { scannedDir: dir, dirExists: false, newlyDetected: [], totalPending: getPendingZipCount() };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(dir);
  } catch {
    return { scannedDir: dir, dirExists: false, newlyDetected: [], totalPending: getPendingZipCount() };
  }
  if (!stat.isDirectory()) {
    return { scannedDir: dir, dirExists: false, newlyDetected: [], totalPending: getPendingZipCount() };
  }

  if (scanningInProgress) {
    return { scannedDir: dir, dirExists: true, newlyDetected: [], totalPending: getPendingZipCount() };
  }

  scanningInProgress = true;
  const newlyDetected: ZipImportView[] = [];
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const fileName = entry.name;
      const ext = path.extname(fileName.toLowerCase());
      if (INCOMPLETE_EXTS.has(ext) || ext !== '.zip') continue;

      const fullPath = ensureInside(dir, path.join(dir, fileName));
      let fileStat: fs.Stats;
      try {
        fileStat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (fileStat.size <= 0 || fileStat.size > MAX_ZIP_FILE_BYTES) continue;
      // Wait briefly for browser downloads to finish flushing to disk
      if (Date.now() - fileStat.mtimeMs < MIN_FILE_SETTLE_MS) continue;
      // Verify genuine ZIP magic bytes
      if (!hasZipMagicHeader(fullPath)) continue;

      const fingerprint = `dl:${fileName}:${fileStat.size}:${Math.floor(fileStat.mtimeMs)}`;
      const existing = db.select().from(zipImports).where(eq(zipImports.fingerprint, fingerprint)).get();
      if (existing) continue;

      const stemPattern = extractStemPattern(fileName);
      const metadataHint = sniffZipMetadataHint(fullPath);
      const matches = matchZipToRepositories(fileName, stemPattern, metadataHint);
      const now = new Date().toISOString();

      db.insert(zipImports)
        .values({
          fingerprint,
          fileName,
          filePath: fullPath,
          source: 'downloads',
          stemPattern,
          fileSize: fileStat.size,
          metadataHint,
          status: 'detected',
          confirmedRepoPairKey: matches.find((m) => m.matchedByPattern)?.pairKey ?? null,
          suggestedMatchesJson: JSON.stringify(matches),
          detectedAt: now,
        })
        .onConflictDoNothing()
        .run();

      const inserted = db.select().from(zipImports).where(eq(zipImports.fingerprint, fingerprint)).get();
      if (inserted) {
        newlyDetected.push(toZipImportView(inserted));
        appendSyncLog({
          direction: 'system',
          status: 'info',
          message: `Detected new ZIP in Downloads/: ${fileName}${matches[0] ? ` (top suggestion: ${matches[0].name} ${matches[0].score}%)` : ' (no close repo match yet)'}.`,
        });
      }
    }
  } finally {
    scanningInProgress = false;
  }

  return { scannedDir: dir, dirExists: true, newlyDetected, totalPending: getPendingZipCount() };
}

export function registerUploadedZip(buffer: Buffer, originalName: string): ZipImportView {
  if (buffer.length <= 0 || buffer.length > MAX_ZIP_FILE_BYTES) {
    throw new Error(`ZIP file must be between 1 byte and ${Math.round(MAX_ZIP_FILE_BYTES / (1024 * 1024))} MB.`);
  }
  if (!isValidZipBuffer(buffer)) {
    throw new Error('Uploaded file is not a valid ZIP archive (missing PK signature).');
  }

  const safeBase = path.basename(originalName || 'export.zip').replace(/[^a-zA-Z0-9._-]/g, '_');
  const fileName = safeBase.toLowerCase().endsWith('.zip') ? safeBase : `${safeBase}.zip`;
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 12);
  const fingerprint = `up:${fileName}:${buffer.length}:${hash}`;

  const existing = db.select().from(zipImports).where(eq(zipImports.fingerprint, fingerprint)).get();
  if (existing) {
    return toZipImportView(existing);
  }

  const uploadsDir = getSafeUploadsDir();
  const storedName = `${hash}-${fileName}`;
  const fullPath = ensureInside(uploadsDir, path.join(uploadsDir, storedName));
  fs.writeFileSync(fullPath, buffer, { mode: 0o600 });

  const stemPattern = extractStemPattern(fileName);
  const metadataHint = sniffZipMetadataHint(fullPath);
  const matches = matchZipToRepositories(fileName, stemPattern, metadataHint);
  const now = new Date().toISOString();

  db.insert(zipImports)
    .values({
      fingerprint,
      fileName,
      filePath: fullPath,
      source: 'upload',
      stemPattern,
      fileSize: buffer.length,
      metadataHint,
      status: 'detected',
      confirmedRepoPairKey: matches.find((m) => m.matchedByPattern)?.pairKey ?? null,
      suggestedMatchesJson: JSON.stringify(matches),
      detectedAt: now,
    })
    .onConflictDoNothing()
    .run();

  const inserted = db.select().from(zipImports).where(eq(zipImports.fingerprint, fingerprint)).get()!;
  appendSyncLog({
    direction: 'system',
    status: 'info',
    message: `Uploaded ZIP archive queued for review: ${fileName}${matches[0] ? ` (top suggestion: ${matches[0].name} ${matches[0].score}%)` : ''}.`,
  });
  return toZipImportView(inserted);
}

export function startDownloadsWatcher(): void {
  if (watcherTimer) {
    clearInterval(watcherTimer);
    watcherTimer = null;
  }
  try {
    scanDownloadsFolder();
  } catch {
    // Non-fatal if Downloads directory is missing/restricted
  }
  watcherTimer = setInterval(() => {
    try {
      scanDownloadsFolder();
    } catch {
      // Non-fatal background polling error
    }
  }, WATCH_INTERVAL_MS);
  watcherTimer.unref?.();
}

export function saveLearnedPattern(stemPattern: string, repoPairKey: string, repoName: string): void {
  const now = new Date().toISOString();
  db.insert(zipPatterns)
    .values({
      stemPattern,
      repoPairKey,
      repoName,
      lastUsedAt: now,
      createdAt: now,
    })
    .onConflictDoUpdate({
      target: zipPatterns.stemPattern,
      set: {
        repoPairKey,
        repoName,
        lastUsedAt: now,
      },
    })
    .run();
}

export function confirmZipMatch(zipImportId: number, repoPairKey: string, rememberPattern: boolean): ZipImportView {
  const row = db.select().from(zipImports).where(eq(zipImports.id, zipImportId)).get();
  if (!row) throw new Error('ZIP import entry not found.');
  const repo = db.select().from(repositories).where(eq(repositories.pairKey, repoPairKey)).get();
  if (!repo) throw new Error('Selected target repository not found.');

  db.update(zipImports)
    .set({ confirmedRepoPairKey: repoPairKey })
    .where(eq(zipImports.id, zipImportId))
    .run();

  if (rememberPattern) {
    saveLearnedPattern(row.stemPattern, repo.pairKey, repo.name);
  }

  return toZipImportView(db.select().from(zipImports).where(eq(zipImports.id, zipImportId)).get()!);
}

export function rematchZipImport(zipImportId: number): ZipImportView {
  const row = db.select().from(zipImports).where(eq(zipImports.id, zipImportId)).get();
  if (!row) throw new Error('ZIP import entry not found.');
  const matches = matchZipToRepositories(row.fileName, row.stemPattern, row.metadataHint);
  const autoKey = row.confirmedRepoPairKey || matches.find((m) => m.matchedByPattern)?.pairKey || null;

  db.update(zipImports)
    .set({
      suggestedMatchesJson: JSON.stringify(matches),
      confirmedRepoPairKey: autoKey,
    })
    .where(eq(zipImports.id, zipImportId))
    .run();

  return toZipImportView(db.select().from(zipImports).where(eq(zipImports.id, zipImportId)).get()!);
}

export function dismissZipImport(zipImportId: number): ZipImportView {
  const row = db.select().from(zipImports).where(eq(zipImports.id, zipImportId)).get();
  if (!row) throw new Error('ZIP import entry not found.');
  db.update(zipImports).set({ status: 'dismissed' }).where(eq(zipImports.id, zipImportId)).run();
  return toZipImportView(db.select().from(zipImports).where(eq(zipImports.id, zipImportId)).get()!);
}

export function deleteZipImport(zipImportId: number): boolean {
  const row = db.select().from(zipImports).where(eq(zipImports.id, zipImportId)).get();
  if (!row) return false;
  if (row.source === 'upload') {
    try {
      const uploadsDir = getSafeUploadsDir();
      const target = ensureInside(uploadsDir, row.filePath);
      if (fs.existsSync(target)) fs.unlinkSync(target);
    } catch {
      // ignore cleanup error
    }
  }
  const stagingDir = path.resolve(getSafeStagingBase(), String(zipImportId));
  if (fs.existsSync(stagingDir)) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
  db.delete(zipImports).where(eq(zipImports.id, zipImportId)).run();
  return true;
}

/**
 * Determines whether a single top-level directory inside a ZIP is a genuine
 * archive wrapper folder (like `my-project-export/`) rather than a real source
 * folder like `src/`.
 */
function detectWrapperPrefix(entries: AdmZip.IZipEntry[]): string {
  const topSegments = new Set<string>();
  const secondLevelNames = new Set<string>();
  let hasNestedFiles = false;

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const clean = entry.entryName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean) continue;
    const parts = clean.split('/').filter(Boolean);
    if (parts.length === 0) continue;
    topSegments.add(parts[0]);
    if (parts.length >= 2) {
      hasNestedFiles = true;
      secondLevelNames.add(parts[1].toLowerCase());
    }
  }

  if (topSegments.size !== 1 || !hasNestedFiles) return '';
  const onlyTop = Array.from(topSegments)[0];
  if (NON_WRAPPER_TOP_DIRS.has(onlyTop.toLowerCase())) return '';

  // Only strip if the folder actually contains a project root marker file or `src` directory
  const looksLikeProjectRoot =
    secondLevelNames.has('src') ||
    Array.from(secondLevelNames).some((name) => ROOT_MARKER_FILES.has(name));

  return looksLikeProjectRoot ? `${onlyTop}/` : '';
}

function safeExtractZipToStaging(
  zipPath: string,
  stagingDir: string,
  customExcludes: string[]
): { fileCount: number; skippedCount: number; excludedCount: number } {
  if (!fs.existsSync(zipPath)) {
    throw new Error('ZIP file is no longer available on disk.');
  }
  const stat = fs.statSync(zipPath);
  if (stat.size <= 0 || stat.size > MAX_ZIP_FILE_BYTES) {
    throw new Error('ZIP file exceeds allowed size limit.');
  }
  if (!hasZipMagicHeader(zipPath)) {
    throw new Error('Target file is not a valid ZIP archive.');
  }

  if (fs.existsSync(stagingDir)) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
  fs.mkdirSync(stagingDir, { recursive: true, mode: 0o700 });

  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP archive has too many entries (${entries.length} > ${MAX_ZIP_ENTRIES}).`);
  }

  const stripRootPrefix = detectWrapperPrefix(entries);

  let totalBytes = 0;
  let fileCount = 0;
  let skippedCount = 0;
  let excludedCount = 0;

  for (const entry of entries) {
    if (entry.isDirectory) continue;

    // Reject symlinks based on Unix mode bits in external file attributes
    const unixMode = (entry.header.attr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      skippedCount++;
      continue;
    }

    let rawName = entry.entryName.replace(/\\/g, '/');
    if (rawName.startsWith('/') || /^[a-zA-Z]:/.test(rawName) || rawName.includes('\0')) {
      throw new Error(`Unsafe absolute path inside ZIP entry: ${rawName}`);
    }
    if (rawName.split('/').includes('..')) {
      throw new Error(`Unsafe path traversal inside ZIP entry: ${rawName}`);
    }

    if (stripRootPrefix && rawName.startsWith(stripRootPrefix)) {
      rawName = rawName.slice(stripRootPrefix.length);
    }

    const ignoreCheck = isIgnoredRelativePath(rawName, customExcludes);
    if (ignoreCheck.ignored) {
      skippedCount++;
      if (ignoreCheck.byCustom) excludedCount++;
      continue;
    }

    const data = entry.getData();
    totalBytes += data.length;
    if (totalBytes > MAX_EXTRACTED_BYTES) {
      throw new Error('ZIP uncompressed size exceeds 120 MB safety limit.');
    }

    const destPath = ensureInside(stagingDir, path.join(stagingDir, rawName));
    fs.mkdirSync(path.dirname(destPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(destPath, data);
    fileCount++;
  }

  return { fileCount, skippedCount, excludedCount };
}

function collectFilesRecursive(rootDir: string, customExcludes: string[]): Map<string, Buffer> {
  const map = new Map<string, Buffer>();
  const walk = (current: string) => {
    if (!fs.existsSync(current)) return;
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (isIgnoredRelativePath(rel, customExcludes).ignored) continue;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        map.set(rel, fs.readFileSync(full));
      }
    }
  };
  walk(rootDir);
  return map;
}

function buildGitAuthEnv(configs: Array<{ origin: string; headerValue: string }>): NodeJS.ProcessEnv {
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

async function prepareWorktree(repo: typeof repositories.$inferSelect) {
  const gh = getDecryptedCredential('github');
  const gl = getDecryptedCredential('gitlab');

  const authConfigs: Array<{ origin: string; headerValue: string }> = [];
  const secrets: string[] = [];
  const ghOrigin = new URL('https://github.com').origin;
  const glOrigin = gl ? new URL(gl.baseUrl).origin : null;

  // Validate clone URLs strictly match configured HTTPS origins
  if (repo.githubCloneUrl) {
    if (new URL(repo.githubCloneUrl).origin !== ghOrigin) {
      throw new Error('GitHub clone URL origin mismatch detected — aborting for security.');
    }
  }
  if (repo.gitlabCloneUrl && glOrigin) {
    if (new URL(repo.gitlabCloneUrl).origin !== glOrigin) {
      throw new Error('GitLab clone URL origin mismatch detected — aborting for security.');
    }
  }

  if (gh) {
    secrets.push(gh.token);
    authConfigs.push({
      origin: ghOrigin,
      headerValue: `Basic ${Buffer.from(`x-access-token:${gh.token}`).toString('base64')}`,
    });
  }
  if (gl && glOrigin) {
    secrets.push(gl.token);
    authConfigs.push({
      origin: glOrigin,
      headerValue: `Basic ${Buffer.from(`oauth2:${gl.token}`).toString('base64')}`,
    });
  }

  const primaryUrl = repo.githubCloneUrl || repo.gitlabCloneUrl;
  const primaryRemote = repo.githubCloneUrl ? 'github' : 'gitlab';
  const branch = assertSafeGitRefName(repo.githubDefaultBranch || repo.gitlabDefaultBranch || 'main');
  if (!primaryUrl) {
    throw new Error(`Repository ${repo.name} has no clone URL configured.`);
  }
  if ((primaryRemote === 'github' && !gh) || (primaryRemote === 'gitlab' && !gl)) {
    throw new Error(`Configure your ${primaryRemote === 'github' ? 'GitHub' : 'GitLab'} PAT in Settings first.`);
  }

  const worktreesBase = getSafeWorktreesBase();
  const safeName = repo.pairKey.replace(/[^a-zA-Z0-9._-]/g, '_');
  const worktreeDir = ensureInside(worktreesBase, path.join(worktreesBase, safeName));

  if (!fs.existsSync(path.join(worktreeDir, '.git'))) {
    fs.mkdirSync(worktreeDir, { recursive: true, mode: 0o700 });
    await runGit(['init'], worktreeDir, authConfigs, secrets);
    await runGit(['config', 'user.name', 'GitSync Hub'], worktreeDir, authConfigs, secrets);
    await runGit(['config', 'user.email', 'gitsync@local.invalid'], worktreeDir, authConfigs, secrets);
    if (repo.githubCloneUrl && gh) {
      await runGit(['remote', 'add', 'github', repo.githubCloneUrl], worktreeDir, authConfigs, secrets);
    }
    if (repo.gitlabCloneUrl && gl) {
      await runGit(['remote', 'add', 'gitlab', repo.gitlabCloneUrl], worktreeDir, authConfigs, secrets);
    }
  } else {
    if (repo.githubCloneUrl && gh) {
      await runGit(['remote', 'set-url', 'github', repo.githubCloneUrl], worktreeDir, authConfigs, secrets).catch(async () => {
        await runGit(['remote', 'add', 'github', repo.githubCloneUrl!], worktreeDir, authConfigs, secrets);
      });
    }
    if (repo.gitlabCloneUrl && gl) {
      await runGit(['remote', 'set-url', 'gitlab', repo.gitlabCloneUrl], worktreeDir, authConfigs, secrets).catch(async () => {
        await runGit(['remote', 'add', 'gitlab', repo.gitlabCloneUrl!], worktreeDir, authConfigs, secrets);
      });
    }
  }

  const getRefSha = async (ref: string): Promise<string | null> => {
    try {
      const r = await runGit(['rev-parse', '--verify', ref], worktreeDir, authConfigs, secrets);
      return r.stdout.trim() || null;
    } catch {
      return null;
    }
  };

  let baseSha: string | null = null;
  let divergedWarning: string | null = null;

  try {
    await runGit(['fetch', '--depth', '30', primaryRemote, `+refs/heads/${branch}:refs/remotes/${primaryRemote}/${branch}`], worktreeDir, authConfigs, secrets);
    baseSha = await getRefSha(`refs/remotes/${primaryRemote}/${branch}`);
    if (baseSha) {
      await runGit(['checkout', '-B', branch, baseSha], worktreeDir, authConfigs, secrets);
      await runGit(['clean', '-fd'], worktreeDir, authConfigs, secrets);
    }
  } catch {
    await runGit(['checkout', '-B', branch], worktreeDir, authConfigs, secrets).catch(() => {});
  }

  // Cross-check opposite remote divergence (read-only safety check)
  if (repo.githubCloneUrl && gh && repo.gitlabCloneUrl && gl) {
    const otherRemote = primaryRemote === 'github' ? 'gitlab' : 'github';
    try {
      await runGit(['fetch', '--depth', '30', otherRemote, `+refs/heads/${branch}:refs/remotes/${otherRemote}/${branch}`], worktreeDir, authConfigs, secrets);
      const otherSha = await getRefSha(`refs/remotes/${otherRemote}/${branch}`);
      if (baseSha && otherSha && baseSha !== otherSha) {
        const aRes = await runGit(['rev-list', '--count', `${otherSha}..${baseSha}`], worktreeDir, authConfigs, secrets);
        const bRes = await runGit(['rev-list', '--count', `${baseSha}..${otherSha}`], worktreeDir, authConfigs, secrets);
        const aheadPrimary = Number(aRes.stdout.trim()) || 0;
        const aheadOther = Number(bRes.stdout.trim()) || 0;
        if (aheadPrimary > 0 && aheadOther > 0) {
          divergedWarning = `GitHub dan GitLab diverged pada branch ${branch} (${primaryRemote} +${aheadPrimary}, ${otherRemote} +${aheadOther}). Push ke kedua platform akan diblokir sampai konflik diselesaikan.`;
        } else if (aheadOther > 0) {
          divergedWarning = `Remote ${otherRemote} lebih baru (+${aheadOther} commit) dari ${primaryRemote}. Lakukan sync terlebih dahulu sebelum merge ZIP ke kedua platform.`;
        }
      }
    } catch {
      // Opposite remote may be empty or unreachable — not fatal during inspect
    }
  }

  return { worktreeDir, branch, baseSha, divergedWarning, authConfigs, secrets, gh, gl };
}

/**
 * Pure deterministic, zero-AI Conventional Commit message generator.
 * Inspects actual changed file paths, extensions, and counts.
 */
function generateConventionalCommit(
  repoName: string,
  fileName: string,
  added: string[],
  modified: string[],
  deleted: string[]
): { subject: string; body: string } {
  const allChanged = [...added, ...modified, ...deleted];
  const isDocFile = (f: string) => /\.(md|mdx|txt|rst)$/i.test(f) || /^docs?\//i.test(f);
  const isStyleFile = (f: string) => /\.(css|scss|sass|less|svg)$/i.test(f);
  const isCiFile = (f: string) => f.startsWith('.github/') || f === '.gitlab-ci.yml';
  const isConfigFile = (f: string) =>
    /^(package\.json|package-lock\.json|bun\.lock|tsconfig.*\.json|vite\.config\..*|dockerfile|docker-compose\.ya?ml|\.gitignore|\.env\.example)$/i.test(
      path.basename(f)
    );
  const isTestFile = (f: string) => /(\.test\.|\.spec\.|__tests__|\/tests?\/)/i.test(f);
  const isSourceFile = (f: string) => /\.(ts|tsx|js|jsx|py|go|rs|java|c|cpp|h|v|sv|vhd|html|json)$/i.test(f) && !isConfigFile(f);

  let type = 'chore';
  if (allChanged.length > 0 && allChanged.every(isDocFile)) {
    type = 'docs';
  } else if (allChanged.length > 0 && allChanged.every(isStyleFile)) {
    type = 'style';
  } else if (allChanged.length > 0 && allChanged.every(isCiFile)) {
    type = 'ci';
  } else if (allChanged.length > 0 && allChanged.every(isTestFile)) {
    type = 'test';
  } else if (allChanged.length > 0 && allChanged.every(isConfigFile)) {
    type = 'build';
  } else if (added.some(isSourceFile)) {
    type = 'feat';
  } else if (modified.some(isSourceFile)) {
    type = 'refactor';
  }

  // Infer scope from dominant top-level directory
  const dirCounts = new Map<string, number>();
  for (const f of allChanged) {
    const seg = f.includes('/') ? f.split('/')[0].toLowerCase() : 'root';
    dirCounts.set(seg, (dirCounts.get(seg) || 0) + 1);
  }
  const sortedDirs = Array.from(dirCounts.entries()).sort((a, b) => b[1] - a[1]);
  const topDir = sortedDirs[0]?.[0];
  const scopeRaw =
    topDir && topDir !== 'root' && /^[a-z0-9_-]{1,20}$/.test(topDir)
      ? topDir
      : repoName.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 20) || 'app';

  const statsParts: string[] = [];
  if (added.length) statsParts.push(`+${added.length}`);
  if (modified.length) statsParts.push(`~${modified.length}`);
  if (deleted.length) statsParts.push(`-${deleted.length}`);
  const statsTag = statsParts.length > 0 ? statsParts.join('/') : 'no-change';

  const focusNames = [...added, ...modified].slice(0, 2).map((p) => path.basename(p));
  const actionVerb =
    added.length > 0 && modified.length === 0
      ? 'add'
      : modified.length > 0 && added.length === 0
        ? 'update'
        : 'sync';
  const focusPhrase =
    focusNames.length > 0
      ? `${focusNames.join(', ')}${added.length + modified.length > 2 ? ` (+${added.length + modified.length - 2} more)` : ''}`
      : 'project files';

  const subject = `${type}(${scopeRaw}): ${actionVerb} ${focusPhrase} [${statsTag}]`.slice(0, 72);

  const bodyLines: string[] = [
    `Source: ${fileName} (Google AI Studio ZIP export)`,
    `Summary: ${added.length} added, ${modified.length} modified, ${deleted.length} removed from snapshot`,
  ];
  const appendList = (label: string, items: string[]) => {
    if (items.length === 0) return;
    bodyLines.push('', `${label}:`);
    items.slice(0, 10).forEach((item) => bodyLines.push(`- ${item}`));
    if (items.length > 10) bodyLines.push(`- ... and ${items.length - 10} more`);
  };
  appendList('Added', added);
  appendList('Modified', modified);
  appendList('Absent in ZIP', deleted);

  return { subject, body: bodyLines.join('\n') };
}

function safeDeleteSourceZip(row: typeof zipImports.$inferSelect): { deleted: boolean; error: string | null } {
  try {
    const allowedBase = row.source === 'upload' ? getSafeUploadsDir() : getEffectiveDownloadsDir();
    const target = ensureInside(allowedBase, path.resolve(row.filePath));
    if (!target.toLowerCase().endsWith('.zip')) {
      return { deleted: false, error: 'Refused to delete non-ZIP file.' };
    }
    if (!fs.existsSync(target)) {
      return { deleted: false, error: null };
    }
    const st = fs.lstatSync(target);
    if (st.isSymbolicLink() || !st.isFile()) {
      return { deleted: false, error: 'Refused to delete symlink or directory.' };
    }
    fs.unlinkSync(target);
    return { deleted: true, error: null };
  } catch (err) {
    return { deleted: false, error: sanitizeLog(err) };
  }
}

async function findTrackedExcludedFiles(
  worktreeDir: string,
  customExcludes: string[],
  authConfigs: Array<{ origin: string; headerValue: string }>,
  secrets: string[]
): Promise<string[]> {
  if (customExcludes.length === 0) return [];
  try {
    const res = await runGit(['ls-files', '-z'], worktreeDir, authConfigs, secrets);
    const files = res.stdout.split('\0').map((s) => s.trim()).filter(Boolean);
    return files.filter((rel) => matchesCustomExcludePattern(rel, customExcludes)).sort();
  } catch {
    return [];
  }
}

function getMissingGitignorePatterns(worktreeDir: string, patterns: string[]): string[] {
  if (patterns.length === 0) return [];
  const gitignorePath = ensureInside(worktreeDir, path.join(worktreeDir, '.gitignore'));
  let existingLines = new Set<string>();
  if (fs.existsSync(gitignorePath)) {
    const st = fs.lstatSync(gitignorePath);
    if (!st.isSymbolicLink() && st.isFile()) {
      const content = fs.readFileSync(gitignorePath, 'utf8');
      existingLines = new Set(
        content
          .split(/\r?\n/)
          .map((l) => l.trim().replace(/^\/+/, '').replace(/\/+$/, '').toLowerCase())
          .filter(Boolean)
      );
    }
  }
  return patterns.filter((p) => {
    const norm = p.trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '').toLowerCase();
    return Boolean(norm) && !existingLines.has(norm);
  });
}

function appendPatternsToGitignore(worktreeDir: string, patterns: string[]): string[] {
  const missing = getMissingGitignorePatterns(worktreeDir, patterns);
  if (missing.length === 0) return [];
  const gitignorePath = ensureInside(worktreeDir, path.join(worktreeDir, '.gitignore'));
  const current =
    fs.existsSync(gitignorePath) && !fs.lstatSync(gitignorePath).isSymbolicLink()
      ? fs.readFileSync(gitignorePath, 'utf8')
      : '';
  const separator = current.length === 0 ? '' : current.endsWith('\n') ? '\n' : '\n\n';
  const block = `# Excluded AI Studio artifacts (managed by GitSync Hub)\n${missing.join('\n')}\n`;
  fs.writeFileSync(gitignorePath, `${current}${separator}${block}`, 'utf8');
  return missing;
}

async function removeTrackedExcludedFromGit(
  worktreeDir: string,
  trackedFiles: string[],
  authConfigs: Array<{ origin: string; headerValue: string }>,
  secrets: string[]
): Promise<number> {
  if (trackedFiles.length === 0) return 0;
  const safeFiles = trackedFiles.filter((rel) => {
    try {
      ensureInside(worktreeDir, path.join(worktreeDir, rel));
      return true;
    } catch {
      return false;
    }
  });
  const BATCH_SIZE = 50;
  for (let i = 0; i < safeFiles.length; i += BATCH_SIZE) {
    const batch = safeFiles.slice(i, i + BATCH_SIZE);
    await runGit(['rm', '-f', '--ignore-unmatch', '--', ...batch], worktreeDir, authConfigs, secrets);
  }
  return safeFiles.length;
}

export async function inspectZipAgainstRepo(zipImportId: number, repoPairKey: string): Promise<ZipDiffPreview> {
  const row = db.select().from(zipImports).where(eq(zipImports.id, zipImportId)).get();
  if (!row) throw new Error('ZIP import entry not found.');
  const repo = db.select().from(repositories).where(eq(repositories.pairKey, repoPairKey)).get();
  if (!repo) throw new Error('Target repository not found.');

  acquireRepoLock(repoPairKey);
  try {
    const customExcludes = getZipExcludePatterns();
    const stagingDir = ensureInside(getSafeStagingBase(), path.join(getSafeStagingBase(), String(zipImportId)));
    const { skippedCount, excludedCount } = safeExtractZipToStaging(row.filePath, stagingDir, customExcludes);
    const { worktreeDir, branch, baseSha, divergedWarning, authConfigs, secrets } = await prepareWorktree(repo);

    const trackedExcluded = await findTrackedExcludedFiles(worktreeDir, customExcludes, authConfigs, secrets);
    const missingGitignorePatterns = getMissingGitignorePatterns(worktreeDir, customExcludes);

    const zipFiles = collectFilesRecursive(stagingDir, customExcludes);
    const repoFiles = collectFilesRecursive(worktreeDir, customExcludes);

    const added: string[] = [];
    const modified: string[] = [];
    const deleted: string[] = [];
    let unchangedCount = 0;

    for (const [rel, zipBuf] of zipFiles.entries()) {
      const repoBuf = repoFiles.get(rel);
      if (!repoBuf) {
        added.push(rel);
      } else if (!zipBuf.equals(repoBuf)) {
        modified.push(rel);
      } else {
        unchangedCount++;
      }
    }

    for (const rel of repoFiles.keys()) {
      if (!zipFiles.has(rel)) {
        deleted.push(rel);
      }
    }

    added.sort();
    modified.sort();
    deleted.sort();

    const { subject, body } = generateConventionalCommit(repo.name, row.fileName, added, modified, deleted);

    db.update(zipImports)
      .set({
        confirmedRepoPairKey: repoPairKey,
        status: row.status === 'merged' ? 'merged' : 'inspected',
      })
      .where(eq(zipImports.id, zipImportId))
      .run();

    const MAX_LIST = 150;
    return {
      zipImportId,
      fileName: row.fileName,
      stemPattern: row.stemPattern,
      repoPairKey: repo.pairKey,
      repoName: repo.name,
      branch,
      baseSha,
      added: added.slice(0, MAX_LIST),
      modified: modified.slice(0, MAX_LIST),
      deleted: deleted.slice(0, MAX_LIST),
      addedCount: added.length,
      modifiedCount: modified.length,
      deletedCount: deleted.length,
      unchangedCount,
      skippedCount,
      excludedCount,
      excludedPatterns: customExcludes,
      trackedExcludedFiles: trackedExcluded.slice(0, MAX_LIST),
      trackedExcludedCount: trackedExcluded.length,
      missingGitignorePatterns,
      truncated:
        added.length > MAX_LIST ||
        modified.length > MAX_LIST ||
        deleted.length > MAX_LIST ||
        trackedExcluded.length > MAX_LIST,
      autoCommitMessage: subject,
      autoCommitBody: body,
      hasGithub: Boolean(repo.githubCloneUrl),
      hasGitlab: Boolean(repo.gitlabCloneUrl),
      divergedWarning,
    };
  } finally {
    releaseRepoLock(repoPairKey);
  }
}

/**
 * "Sync by Detected ZIP": scans Downloads/, re-matches pending ZIPs against the latest
 * repository catalog, and safely prepares read-only diffs for pattern-confirmed ZIPs.
 * NEVER auto-commits or auto-pushes.
 */
export async function syncByDetectedZips(): Promise<{
  scannedDir: string;
  dirExists: boolean;
  newlyDetectedCount: number;
  rematchedCount: number;
  inspectedCount: number;
  errors: string[];
}> {
  const scan = scanDownloadsFolder();
  const allRows = db.select().from(zipImports).all();
  const pendingRows = allRows.filter((r) => r.status === 'detected' || r.status === 'inspected');

  let rematchedCount = 0;
  let inspectedCount = 0;
  const errors: string[] = [];

  for (const row of pendingRows) {
    try {
      const updated = rematchZipImport(row.id);
      rematchedCount++;
      // Only auto-inspect (read-only!) when a learned pattern or user confirmation exists
      if (updated.confirmedRepoPairKey && updated.status === 'detected') {
        await inspectZipAgainstRepo(row.id, updated.confirmedRepoPairKey);
        inspectedCount++;
      }
    } catch (err) {
      errors.push(`${row.fileName}: ${sanitizeLog(err)}`);
    }
  }

  appendSyncLog({
    direction: 'system',
    status: errors.length > 0 ? 'error' : 'info',
    message: `Sync by detected ZIP: ${scan.newlyDetected.length} new ZIPs, ${rematchedCount} re-matched, ${inspectedCount} diffs pre-staged (awaiting manual push).`,
    details: errors.length > 0 ? errors.join(' | ') : null,
  });

  return {
    scannedDir: scan.scannedDir,
    dirExists: scan.dirExists,
    newlyDetectedCount: scan.newlyDetected.length,
    rematchedCount,
    inspectedCount,
    errors,
  };
}

/**
 * Applies the staged AI Studio ZIP snapshot onto the target repository worktree,
 * commits with the user-reviewed message (and optional structured non-AI body),
 * and pushes to the chosen remotes.
 * MUST ONLY be called from an explicit user action button click.
 */
export async function commitAndPushZipMerge(params: {
  zipImportId: number;
  repoPairKey: string;
  commitMessage: string;
  commitBody?: string;
  expectedBaseSha?: string;
  targets: 'both' | 'github' | 'gitlab';
  includeDeletes: boolean;
  purgeExcludedFromGit?: boolean;
  deleteZipAfterSuccess?: boolean;
  rememberPattern: boolean;
}): Promise<{
  commitSha: string;
  pushedTo: string[];
  commitMessage: string;
  durationMs: number;
  purgedExcludedCount: number;
  gitignoreUpdated: boolean;
  deletedSourceZip: boolean;
  deleteZipError: string | null;
}> {
  const start = Date.now();
  const row = db.select().from(zipImports).where(eq(zipImports.id, params.zipImportId)).get();
  if (!row) throw new Error('ZIP import entry not found.');
  const repo = db.select().from(repositories).where(eq(repositories.pairKey, params.repoPairKey)).get();
  if (!repo) throw new Error('Target repository not found.');

  const settings = getAppSettingsRow();
  const shouldDeleteZip =
    params.deleteZipAfterSuccess !== undefined
      ? params.deleteZipAfterSuccess
      : settings.deleteZipAfterSync !== 0;

  acquireRepoLock(params.repoPairKey);
  try {
    const customExcludes = getZipExcludePatterns();
    const stagingDir = ensureInside(getSafeStagingBase(), path.join(getSafeStagingBase(), String(params.zipImportId)));
    safeExtractZipToStaging(row.filePath, stagingDir, customExcludes);

    const { worktreeDir, branch, baseSha, divergedWarning, authConfigs, secrets, gh, gl } = await prepareWorktree(repo);

    // Pre-flight check: prevent overwriting newer remote commits since user inspected diff
    if (params.expectedBaseSha && baseSha && params.expectedBaseSha !== baseSha) {
      throw new Error(
        `Remote branch "${branch}" changed since you inspected the diff (${params.expectedBaseSha.slice(0, 7)} → ${baseSha.slice(0, 7)}). Re-inspect changes first to prevent overwriting commits.`
      );
    }

    const pushGithub = (params.targets === 'both' || params.targets === 'github') && Boolean(repo.githubCloneUrl) && Boolean(gh);
    const pushGitlab = (params.targets === 'both' || params.targets === 'gitlab') && Boolean(repo.gitlabCloneUrl) && Boolean(gl);

    if (!pushGithub && !pushGitlab) {
      throw new Error('No connected target remote matches the selected push destination.');
    }

    // Pre-flight check: refuse dual push when GitHub & GitLab are diverged
    if (pushGithub && pushGitlab && divergedWarning) {
      throw new Error(divergedWarning);
    }

    if (params.rememberPattern) {
      saveLearnedPattern(row.stemPattern, repo.pairKey, repo.name);
    }

    const zipFiles = collectFilesRecursive(stagingDir, customExcludes);
    const repoFiles = collectFilesRecursive(worktreeDir, customExcludes);

    for (const [rel, data] of zipFiles.entries()) {
      const dest = ensureInside(worktreeDir, path.join(worktreeDir, rel));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
    }

    if (params.includeDeletes) {
      for (const rel of repoFiles.keys()) {
        if (!zipFiles.has(rel)) {
          const dest = ensureInside(worktreeDir, path.join(worktreeDir, rel));
          if (fs.existsSync(dest)) {
            const st = fs.lstatSync(dest);
            if (!st.isSymbolicLink() && st.isFile()) {
              fs.unlinkSync(dest);
            }
          }
        }
      }
    }

    let purgedExcludedCount = 0;
    let gitignoreUpdated = false;
    if (params.purgeExcludedFromGit && customExcludes.length > 0) {
      const trackedExcluded = await findTrackedExcludedFiles(worktreeDir, customExcludes, authConfigs, secrets);
      if (trackedExcluded.length > 0) {
        purgedExcludedCount = await removeTrackedExcludedFromGit(worktreeDir, trackedExcluded, authConfigs, secrets);
      }
      const addedIgnore = appendPatternsToGitignore(worktreeDir, customExcludes);
      gitignoreUpdated = addedIgnore.length > 0;
    }

    await runGit(['add', '-A'], worktreeDir, authConfigs, secrets);
    const statusRes = await runGit(['status', '--porcelain'], worktreeDir, authConfigs, secrets);
    if (!statusRes.stdout.trim()) {
      throw new Error('No file differences found to commit.');
    }

    const cleanSubject = params.commitMessage.trim().slice(0, 240);
    const cleanBody = (params.commitBody || '').trim().slice(0, 4000);
    const commitArgs = cleanBody
      ? ['commit', '-m', cleanSubject, '-m', cleanBody]
      : ['commit', '-m', cleanSubject];
    await runGit(commitArgs, worktreeDir, authConfigs, secrets);

    const shaRes = await runGit(['rev-parse', '--short', 'HEAD'], worktreeDir, authConfigs, secrets);
    const commitSha = shaRes.stdout.trim();

    const pushedTo: string[] = [];
    if (pushGithub) {
      await runGit(['push', 'github', `HEAD:refs/heads/${branch}`], worktreeDir, authConfigs, secrets);
      pushedTo.push('GitHub');
    }
    if (pushGitlab) {
      await runGit(['push', 'gitlab', `HEAD:refs/heads/${branch}`], worktreeDir, authConfigs, secrets);
      pushedTo.push('GitLab');
    }

    // Only delete source ZIP AFTER commit AND all requested remote pushes succeed
    let deletedSourceZip = false;
    let deleteZipError: string | null = null;
    if (shouldDeleteZip) {
      const delRes = safeDeleteSourceZip(row);
      deletedSourceZip = delRes.deleted;
      deleteZipError = delRes.error;
    }

    const [freshGhSha, freshGlSha] = await Promise.all([
      gh && repo.githubRepoFullName ? fetchGitHubBranchHead(gh.token, repo.githubRepoFullName, branch) : Promise.resolve(null),
      gl && repo.gitlabProjectId ? fetchGitLabBranchHead(gl.baseUrl, gl.token, repo.gitlabProjectId, branch) : Promise.resolve(null),
    ]);

    const now = new Date().toISOString();
    const durationMs = Date.now() - start;

    db.update(zipImports)
      .set({
        confirmedRepoPairKey: repo.pairKey,
        status: 'merged',
        lastCommitSha: commitSha,
        lastCommitMessage: cleanSubject,
        mergedAt: now,
      })
      .where(eq(zipImports.id, row.id))
      .run();

    db.update(repositories)
      .set({
        githubLastCommitSha: freshGhSha?.slice(0, 7) || (pushGithub ? commitSha : repo.githubLastCommitSha),
        gitlabLastCommitSha: freshGlSha?.slice(0, 7) || (pushGitlab ? commitSha : repo.gitlabLastCommitSha),
        syncStatus: repo.githubCloneUrl && repo.gitlabCloneUrl && pushGithub && pushGitlab ? 'synced' : 'pending',
        lastSyncAt: now,
        lastSyncDurationMs: durationMs,
        lastError: null,
        updatedAt: now,
      })
      .where(eq(repositories.id, repo.id))
      .run();

    const extras: string[] = [];
    if (purgedExcludedCount > 0) extras.push(`purged ${purgedExcludedCount} excluded tracked files`);
    if (gitignoreUpdated) extras.push('updated .gitignore');
    if (deletedSourceZip) extras.push('deleted source ZIP');
    appendSyncLog({
      repoPairKey: repo.pairKey,
      repoName: repo.name,
      direction: pushGithub && pushGitlab ? 'bidirectional' : pushGithub ? 'gl_to_gh' : 'gh_to_gl',
      status: 'success',
      commitsSynced: 1,
      durationMs,
      message: `Merged AI Studio ZIP ${row.fileName} into ${repo.name} (${commitSha}) and pushed to ${pushedTo.join(' & ')}${extras.length ? ` (${extras.join(', ')})` : ''}.`,
      details: cleanSubject,
    });

    fs.rmSync(stagingDir, { recursive: true, force: true });

    return {
      commitSha,
      pushedTo,
      commitMessage: cleanSubject,
      durationMs,
      purgedExcludedCount,
      gitignoreUpdated,
      deletedSourceZip,
      deleteZipError,
    };
  } finally {
    releaseRepoLock(params.repoPairKey);
  }
}

export async function purgeExcludedFromRepository(params: {
  repoId: number;
  dryRun: boolean;
  targets: 'both' | 'github' | 'gitlab';
}): Promise<{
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
}> {
  const repo = db.select().from(repositories).where(eq(repositories.id, params.repoId)).get();
  if (!repo) throw new Error('Repository not found.');
  const customExcludes = getZipExcludePatterns();
  if (customExcludes.length === 0) {
    throw new Error('No exclude patterns configured in Settings.');
  }

  acquireRepoLock(repo.pairKey);
  try {
    const { worktreeDir, branch, divergedWarning, authConfigs, secrets, gh, gl } = await prepareWorktree(repo);
    const tracked = await findTrackedExcludedFiles(worktreeDir, customExcludes, authConfigs, secrets);
    const missingIgnore = getMissingGitignorePatterns(worktreeDir, customExcludes);

    if (params.dryRun) {
      return {
        repoName: repo.name,
        branch,
        excludePatterns: customExcludes,
        trackedExcludedFiles: tracked.slice(0, 150),
        trackedExcludedCount: tracked.length,
        missingGitignorePatterns: missingIgnore,
        purgedCount: 0,
        gitignoreUpdated: false,
        commitSha: null,
        pushedTo: [],
      };
    }

    const pushGithub = (params.targets === 'both' || params.targets === 'github') && Boolean(repo.githubCloneUrl) && Boolean(gh);
    const pushGitlab = (params.targets === 'both' || params.targets === 'gitlab') && Boolean(repo.gitlabCloneUrl) && Boolean(gl);
    if (!pushGithub && !pushGitlab) {
      throw new Error('No connected target remote matches the selected push destination.');
    }
    if (pushGithub && pushGitlab && divergedWarning) {
      throw new Error(divergedWarning);
    }

    const purgedCount = await removeTrackedExcludedFromGit(worktreeDir, tracked, authConfigs, secrets);
    const addedIgnore = appendPatternsToGitignore(worktreeDir, customExcludes);

    await runGit(['add', '-A'], worktreeDir, authConfigs, secrets);
    const statusRes = await runGit(['status', '--porcelain'], worktreeDir, authConfigs, secrets);
    if (!statusRes.stdout.trim()) {
      return {
        repoName: repo.name,
        branch,
        excludePatterns: customExcludes,
        trackedExcludedFiles: [],
        trackedExcludedCount: 0,
        missingGitignorePatterns: [],
        purgedCount: 0,
        gitignoreUpdated: false,
        commitSha: null,
        pushedTo: [],
      };
    }

    const commitSubject = `chore(git): untrack excluded AI Studio artifacts [${purgedCount} removed]`.slice(0, 72);
    const commitBody = `Removed ${purgedCount} tracked file(s) matching exclude patterns (${customExcludes.join(', ')}) and updated .gitignore.`;
    await runGit(['commit', '-m', commitSubject, '-m', commitBody], worktreeDir, authConfigs, secrets);
    const shaRes = await runGit(['rev-parse', '--short', 'HEAD'], worktreeDir, authConfigs, secrets);
    const commitSha = shaRes.stdout.trim();

    const pushedTo: string[] = [];
    if (pushGithub) {
      await runGit(['push', 'github', `HEAD:refs/heads/${branch}`], worktreeDir, authConfigs, secrets);
      pushedTo.push('GitHub');
    }
    if (pushGitlab) {
      await runGit(['push', 'gitlab', `HEAD:refs/heads/${branch}`], worktreeDir, authConfigs, secrets);
      pushedTo.push('GitLab');
    }

    const now = new Date().toISOString();
    db.update(repositories)
      .set({
        githubLastCommitSha: pushGithub ? commitSha : repo.githubLastCommitSha,
        gitlabLastCommitSha: pushGitlab ? commitSha : repo.gitlabLastCommitSha,
        syncStatus: repo.githubCloneUrl && repo.gitlabCloneUrl && pushGithub && pushGitlab ? 'synced' : repo.syncStatus,
        lastSyncAt: now,
        updatedAt: now,
      })
      .where(eq(repositories.id, repo.id))
      .run();

    appendSyncLog({
      repoPairKey: repo.pairKey,
      repoName: repo.name,
      direction: pushGithub && pushGitlab ? 'bidirectional' : pushGithub ? 'gl_to_gh' : 'gh_to_gl',
      status: 'success',
      commitsSynced: 1,
      message: `Untracked and removed ${purgedCount} excluded file(s) from ${repo.name} (${commitSha}) and pushed to ${pushedTo.join(' & ')}.`,
      details: commitSubject,
    });

    return {
      repoName: repo.name,
      branch,
      excludePatterns: customExcludes,
      trackedExcludedFiles: tracked.slice(0, 150),
      trackedExcludedCount: tracked.length,
      missingGitignorePatterns: missingIgnore,
      purgedCount,
      gitignoreUpdated: addedIgnore.length > 0,
      commitSha,
      pushedTo,
    };
  } finally {
    releaseRepoLock(repo.pairKey);
  }
}
