import { eq } from 'drizzle-orm';
import {
  clearSecretFromRedaction,
  decryptSecret,
  encryptSecret,
  maskToken,
  registerSecretForRedaction,
} from './crypto.ts';
import { db } from './db.ts';
import { credentials } from './schema.ts';

export type PlatformId = 'github' | 'gitlab';

interface SecretEnvelope {
  token: string;
  baseUrl?: string;
}

export interface DecryptedCredential {
  id: PlatformId;
  token: string;
  baseUrl: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  scopes: string | null;
  connected: boolean;
  tokenHint: string;
  lastTestedAt: string | null;
  lastError: string | null;
}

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

export function saveEncryptedCredential(params: {
  id: PlatformId;
  token: string;
  baseUrl: string;
  username?: string | null;
  displayName?: string | null;
  avatarUrl?: string | null;
  scopes?: string | null;
  connected?: boolean;
  lastTestedAt?: string | null;
  lastError?: string | null;
}): void {
  const envelope: SecretEnvelope = {
    token: params.token,
    baseUrl: params.baseUrl,
  };
  const encrypted = encryptSecret(JSON.stringify(envelope));
  const now = new Date().toISOString();
  const tokenHint = maskToken(params.token);
  const hostDisplay = params.id === 'github' ? 'https://api.github.com' : params.baseUrl;

  registerSecretForRedaction(params.token);

  db.insert(credentials)
    .values({
      id: params.id,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      ciphertext: encrypted.ciphertext,
      tokenHint,
      baseUrlHost: hostDisplay,
      username: params.username ?? null,
      displayName: params.displayName ?? null,
      avatarUrl: params.avatarUrl ?? null,
      scopes: params.scopes ?? null,
      connected: params.connected ? 1 : 0,
      lastTestedAt: params.lastTestedAt ?? null,
      lastError: params.lastError ?? null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: credentials.id,
      set: {
        iv: encrypted.iv,
        authTag: encrypted.authTag,
        ciphertext: encrypted.ciphertext,
        tokenHint,
        baseUrlHost: hostDisplay,
        username: params.username ?? null,
        displayName: params.displayName ?? null,
        avatarUrl: params.avatarUrl ?? null,
        scopes: params.scopes ?? null,
        connected: params.connected ? 1 : 0,
        lastTestedAt: params.lastTestedAt ?? null,
        lastError: params.lastError ?? null,
        updatedAt: now,
      },
    })
    .run();
}

export function updateCredentialMeta(
  id: PlatformId,
  patch: Partial<{
    username: string | null;
    displayName: string | null;
    avatarUrl: string | null;
    scopes: string | null;
    connected: boolean;
    lastTestedAt: string | null;
    lastError: string | null;
  }>
): void {
  const existing = db.select().from(credentials).where(eq(credentials.id, id)).get();
  if (!existing) return;

  db.update(credentials)
    .set({
      username: patch.username !== undefined ? patch.username : existing.username,
      displayName: patch.displayName !== undefined ? patch.displayName : existing.displayName,
      avatarUrl: patch.avatarUrl !== undefined ? patch.avatarUrl : existing.avatarUrl,
      scopes: patch.scopes !== undefined ? patch.scopes : existing.scopes,
      connected: patch.connected !== undefined ? (patch.connected ? 1 : 0) : existing.connected,
      lastTestedAt: patch.lastTestedAt !== undefined ? patch.lastTestedAt : existing.lastTestedAt,
      lastError: patch.lastError !== undefined ? patch.lastError : existing.lastError,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(credentials.id, id))
    .run();
}

export function deleteCredential(id: PlatformId): void {
  const existing = getDecryptedCredential(id);
  if (existing) {
    clearSecretFromRedaction(existing.token);
  }
  db.delete(credentials).where(eq(credentials.id, id)).run();
}

export function getDecryptedCredential(id: PlatformId): DecryptedCredential | null {
  const row = db.select().from(credentials).where(eq(credentials.id, id)).get();
  if (!row) return null;

  try {
    const rawJson = decryptSecret({
      iv: row.iv,
      authTag: row.authTag,
      ciphertext: row.ciphertext,
    });
    const parsed = JSON.parse(rawJson) as SecretEnvelope;
    if (!parsed.token) return null;
    registerSecretForRedaction(parsed.token);
    return {
      id,
      token: parsed.token,
      baseUrl: parsed.baseUrl || (id === 'github' ? 'https://api.github.com' : 'https://gitlab.com'),
      username: row.username,
      displayName: row.displayName,
      avatarUrl: row.avatarUrl,
      scopes: row.scopes,
      connected: row.connected === 1,
      tokenHint: row.tokenHint,
      lastTestedAt: row.lastTestedAt,
      lastError: row.lastError,
    };
  } catch {
    return null;
  }
}

export function getSafeCredentialView(id: PlatformId): SafeCredentialView {
  const row = db.select().from(credentials).where(eq(credentials.id, id)).get();
  const defaultHost = id === 'github' ? 'https://api.github.com' : 'https://gitlab.com';
  if (!row) {
    return {
      configured: false,
      connected: false,
      tokenHint: '',
      baseUrlHost: defaultHost,
      username: null,
      displayName: null,
      avatarUrl: null,
      scopes: null,
      lastTestedAt: null,
      lastError: null,
    };
  }
  return {
    configured: true,
    connected: row.connected === 1,
    tokenHint: row.tokenHint,
    baseUrlHost: row.baseUrlHost || defaultHost,
    username: row.username,
    displayName: row.displayName,
    avatarUrl: row.avatarUrl,
    scopes: row.scopes,
    lastTestedAt: row.lastTestedAt,
    lastError: row.lastError,
  };
}
