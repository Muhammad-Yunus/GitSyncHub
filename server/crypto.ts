import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const MASTER_KEY_PATH = path.resolve(DATA_DIR, '.master.key');
const ALGORITHM = 'aes-256-gcm';

export interface EncryptedPayload {
  iv: string;
  authTag: string;
  ciphertext: string;
}

const activeSecrets = new Set<string>();

export function registerSecretForRedaction(secret: string | null | undefined): void {
  if (secret && secret.trim().length >= 8) {
    activeSecrets.add(secret.trim());
  }
}

export function clearSecretFromRedaction(secret: string | null | undefined): void {
  if (secret) {
    activeSecrets.delete(secret.trim());
  }
}

export function getDataDir(): string {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
  return DATA_DIR;
}

let cachedMasterKey: Buffer | null = null;

function loadOrCreateMasterKey(): Buffer {
  if (cachedMasterKey) {
    return cachedMasterKey;
  }

  const envKey = process.env.ENCRYPTION_KEY?.trim();
  if (envKey) {
    if (/^[0-9a-fA-F]{64}$/.test(envKey)) {
      cachedMasterKey = Buffer.from(envKey, 'hex');
      return cachedMasterKey;
    }
    const decoded = Buffer.from(envKey, 'base64');
    if (decoded.length === 32) {
      cachedMasterKey = decoded;
      return cachedMasterKey;
    }
    // Derive a deterministic 32-byte key if user supplied a passphrase
    cachedMasterKey = crypto.createHash('sha256').update(envKey, 'utf8').digest();
    return cachedMasterKey;
  }

  getDataDir();

  if (fs.existsSync(MASTER_KEY_PATH)) {
    const raw = fs.readFileSync(MASTER_KEY_PATH, 'utf8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      cachedMasterKey = Buffer.from(raw, 'hex');
      try {
        fs.chmodSync(MASTER_KEY_PATH, 0o600);
      } catch {
        // Ignore chmod errors on non-POSIX filesystems
      }
      return cachedMasterKey;
    }
  }

  const newKey = crypto.randomBytes(32);
  fs.writeFileSync(MASTER_KEY_PATH, newKey.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(MASTER_KEY_PATH, 0o600);
  } catch {
    // Ignore chmod errors on non-POSIX filesystems
  }
  cachedMasterKey = newKey;
  return cachedMasterKey;
}

export function encryptSecret(plaintext: string): EncryptedPayload {
  const key = loadOrCreateMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    iv: iv.toString('hex'),
    authTag: authTag.toString('hex'),
    ciphertext: encrypted.toString('hex'),
  };
}

export function decryptSecret(payload: EncryptedPayload): string {
  const key = loadOrCreateMasterKey();
  const iv = Buffer.from(payload.iv, 'hex');
  const authTag = Buffer.from(payload.authTag, 'hex');
  const ciphertext = Buffer.from(payload.ciphertext, 'hex');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export function maskToken(token: string): string {
  const trimmed = token.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••••••';
  const last4 = trimmed.slice(-4);
  const prefixMatch = trimmed.match(/^(github_pat_|ghp_|gho_|ghu_|ghs_|ghr_|glpat-)/);
  if (prefixMatch) {
    return `${prefixMatch[1]}••••••••${last4}`;
  }
  return `${trimmed.slice(0, 4)}••••••••${last4}`;
}

export function sanitizeLog(input: unknown, extraSecrets: string[] = []): string {
  let text = typeof input === 'string' ? input : input instanceof Error ? input.message : String(input ?? '');

  // Scrub known active secrets and any caller-provided secrets
  const allSecrets = [...activeSecrets, ...extraSecrets].filter((s) => s && s.length >= 6);
  for (const secret of allSecrets) {
    if (text.includes(secret)) {
      text = text.split(secret).join('[REDACTED]');
    }
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret && text.includes(encoded)) {
      text = text.split(encoded).join('[REDACTED]');
    }
  }

  // Scrub common token prefixes and auth headers
  text = text
    .replace(/\b(github_pat_[A-Za-z0-9_]{12,})\b/g, '[REDACTED_GH_TOKEN]')
    .replace(/\b(gh[pousr]_[A-Za-z0-9_]{12,})\b/g, '[REDACTED_GH_TOKEN]')
    .replace(/\b(glpat-[A-Za-z0-9_\-.]{10,})\b/g, '[REDACTED_GL_TOKEN]')
    .replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]{8,}/gi, '$1[REDACTED]')
    .replace(/(PRIVATE-TOKEN:\s*)[^\s"',]+/gi, '$1[REDACTED]')
    .replace(/(Authorization:\s*[^\s]+\s+)[^\s"',]+/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1$2:[REDACTED]@');

  return text;
}
