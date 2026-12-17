import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from 'pino';
import { decryptString, encryptString, hmacSha256Hex, parseAes256Key } from './crypto.js';

export interface RegisteredOAuthClient {
  clientId: string;
  clientSecretHash?: string | undefined;
  clientName?: string | undefined;
  redirectUris: string[];
  tokenEndpointAuthMethod: 'none' | 'client_secret_post' | 'client_secret_basic';
  grantTypes: string[];
  responseTypes: string[];
  createdAt: number;
}

export interface StoredAuthCode {
  codeHash: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  resource?: string | undefined;
  workorioUserId: number;
  workorioUserName: string;
  workorioEmail: string;
  roleName: string;
  tenantId: number;
  encryptedWorkorioToken: string;
  expiresAt: number;
  consumed: boolean;
  issuedSessionId?: string | undefined;
}

export interface OAuthSession {
  id: string;
  clientId: string;
  scopes: string[];
  resource?: string | undefined;
  workorioUserId: number;
  workorioUserName: string;
  workorioEmail: string;
  roleName: string;
  tenantId: number;
  encryptedWorkorioToken: string;
  accessTokenHash: string;
  accessTokenExpiresAt: number;
  refreshTokenHash: string;
  refreshTokenExpiresAt: number;
  createdAt: number;
  lastVerifiedAt: number;
  revokedAt?: number | undefined;
}

interface StoreSnapshot {
  version: 1;
  clients: Record<string, RegisteredOAuthClient>;
  authCodes: Record<string, StoredAuthCode>;
  sessions: Record<string, OAuthSession>;
}

export interface StaticClientConfig {
  clientId?: string | undefined;
  clientSecret?: string | undefined;
  redirectUris: string[];
}

export interface EncryptedStoreOptions {
  filePath: string;
  encryptionKey: string;
  signingSecret: string;
  logger: Logger;
  staticClient?: StaticClientConfig | undefined;
}

function emptySnapshot(): StoreSnapshot {
  return {
    version: 1,
    clients: {},
    authCodes: {},
    sessions: {},
  };
}

export class EncryptedAuthStore {
  private readonly filePath: string;
  private readonly key: Buffer;
  private readonly signingSecret: string;
  private readonly logger: Logger;
  private readonly staticClient?: RegisteredOAuthClient | undefined;
  private snapshot: StoreSnapshot;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(options: EncryptedStoreOptions) {
    this.filePath = path.resolve(options.filePath);
    this.key = parseAes256Key(options.encryptionKey);
    this.signingSecret = options.signingSecret;
    this.logger = options.logger;

    if (options.staticClient?.clientId) {
      const hasSecret = Boolean(
        options.staticClient.clientSecret && options.staticClient.clientSecret.length > 0
      );
      this.staticClient = {
        clientId: options.staticClient.clientId,
        ...(hasSecret && options.staticClient.clientSecret
          ? { clientSecretHash: this.hashToken(options.staticClient.clientSecret) }
          : {}),
        clientName: 'Configured Static MCP Client',
        redirectUris: [...options.staticClient.redirectUris],
        tokenEndpointAuthMethod: hasSecret ? 'client_secret_post' : 'none',
        grantTypes: ['authorization_code', 'refresh_token'],
        responseTypes: ['code'],
        createdAt: Date.now(),
      };
    }

    this.snapshot = this.loadFromDisk();
    this.pruneExpiredInMemory();
  }

  public hashToken(rawToken: string): string {
    return hmacSha256Hex(rawToken, this.signingSecret);
  }

  public encryptUpstreamToken(rawToken: string): string {
    return encryptString(rawToken, this.key);
  }

  public decryptUpstreamToken(encryptedToken: string): string {
    return decryptString(encryptedToken, this.key);
  }

  public getClient(clientId: string): RegisteredOAuthClient | undefined {
    if (this.staticClient && this.staticClient.clientId === clientId) {
      return this.staticClient;
    }
    return this.snapshot.clients[clientId];
  }

  public async registerClient(client: RegisteredOAuthClient): Promise<void> {
    this.snapshot.clients[client.clientId] = client;
    await this.persist();
  }

  public async saveAuthCode(record: StoredAuthCode): Promise<void> {
    this.pruneExpiredInMemory();
    this.snapshot.authCodes[record.codeHash] = record;
    await this.persist();
  }

  public async consumeAuthCode(codeHash: string): Promise<
    | { status: 'not_found' | 'expired' }
    | { status: 'replayed'; issuedSessionId?: string | undefined }
    | { status: 'ok'; record: StoredAuthCode }
  > {
    const existing = this.snapshot.authCodes[codeHash];
    if (!existing) {
      return { status: 'not_found' };
    }
    if (existing.consumed) {
      const replayedSessionId = existing.issuedSessionId;
      delete this.snapshot.authCodes[codeHash];
      if (replayedSessionId) {
        delete this.snapshot.sessions[replayedSessionId];
      }
      await this.persist();
      return { status: 'replayed', issuedSessionId: replayedSessionId };
    }
    if (Date.now() > existing.expiresAt) {
      delete this.snapshot.authCodes[codeHash];
      await this.persist();
      return { status: 'expired' };
    }
    existing.consumed = true;
    await this.persist();
    return { status: 'ok', record: { ...existing } };
  }

  public async linkCodeToSession(codeHash: string, sessionId: string): Promise<void> {
    const existing = this.snapshot.authCodes[codeHash];
    if (existing) {
      existing.issuedSessionId = sessionId;
      await this.persist();
    }
  }

  public async createSession(session: OAuthSession): Promise<void> {
    this.pruneExpiredInMemory();
    this.snapshot.sessions[session.id] = session;
    await this.persist();
  }

  public getSessionById(sessionId: string): OAuthSession | undefined {
    const session = this.snapshot.sessions[sessionId];
    if (!session || session.revokedAt !== undefined) {
      return undefined;
    }
    return session;
  }

  public getSessionByAccessTokenHash(accessTokenHash: string): OAuthSession | undefined {
    for (const session of Object.values(this.snapshot.sessions)) {
      if (session.revokedAt !== undefined) continue;
      if (session.accessTokenHash === accessTokenHash) {
        return session;
      }
    }
    return undefined;
  }

  public getSessionByRefreshTokenHash(refreshTokenHash: string): OAuthSession | undefined {
    for (const session of Object.values(this.snapshot.sessions)) {
      if (session.revokedAt !== undefined) continue;
      if (session.refreshTokenHash === refreshTokenHash) {
        return session;
      }
    }
    return undefined;
  }

  public getSessionByAnyTokenHash(tokenHash: string): OAuthSession | undefined {
    for (const session of Object.values(this.snapshot.sessions)) {
      if (session.revokedAt !== undefined) continue;
      if (session.accessTokenHash === tokenHash || session.refreshTokenHash === tokenHash) {
        return session;
      }
    }
    return undefined;
  }

  public async rotateSessionTokens(
    sessionId: string,
    newAccessTokenHash: string,
    newAccessTokenExpiresAt: number,
    newRefreshTokenHash: string,
    newRefreshTokenExpiresAt: number
  ): Promise<OAuthSession | undefined> {
    const session = this.snapshot.sessions[sessionId];
    if (!session || session.revokedAt !== undefined) {
      return undefined;
    }
    session.accessTokenHash = newAccessTokenHash;
    session.accessTokenExpiresAt = newAccessTokenExpiresAt;
    session.refreshTokenHash = newRefreshTokenHash;
    session.refreshTokenExpiresAt = newRefreshTokenExpiresAt;
    session.lastVerifiedAt = Date.now();
    await this.persist();
    return { ...session };
  }

  public async touchSessionVerified(sessionId: string): Promise<void> {
    const session = this.snapshot.sessions[sessionId];
    if (session && session.revokedAt === undefined) {
      session.lastVerifiedAt = Date.now();
      await this.persist();
    }
  }

  public async revokeSession(sessionId: string): Promise<OAuthSession | undefined> {
    const session = this.snapshot.sessions[sessionId];
    if (!session) {
      return undefined;
    }
    const copy = { ...session };
    delete this.snapshot.sessions[sessionId];
    await this.persist();
    return copy;
  }

  public activeSessionCount(): number {
    this.pruneExpiredInMemory();
    return Object.values(this.snapshot.sessions).filter(
      (s) => s.revokedAt === undefined && Date.now() <= s.refreshTokenExpiresAt
    ).length;
  }

  public flushSync(): void {
    this.writeSnapshotSync();
  }

  private pruneExpiredInMemory(): void {
    const now = Date.now();
    // Retain consumed auth codes for 15 minutes past expiry solely for replay detection, then purge
    for (const [hash, code] of Object.entries(this.snapshot.authCodes)) {
      if (now > code.expiresAt + 15 * 60 * 1000) {
        delete this.snapshot.authCodes[hash];
      }
    }
    for (const [id, session] of Object.entries(this.snapshot.sessions)) {
      if (session.revokedAt !== undefined || now > session.refreshTokenExpiresAt) {
        delete this.snapshot.sessions[id];
      }
    }
  }

  private loadFromDisk(): StoreSnapshot {
    if (!fs.existsSync(this.filePath)) {
      return emptySnapshot();
    }
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8').trim();
      if (!raw) {
        return emptySnapshot();
      }
      const envelope = JSON.parse(raw) as { encrypted?: string };
      if (!envelope.encrypted || typeof envelope.encrypted !== 'string') {
        throw new Error('Missing encrypted envelope.');
      }
      const decryptedJson = decryptString(envelope.encrypted, this.key);
      const parsed = JSON.parse(decryptedJson) as Partial<StoreSnapshot>;
      return {
        version: 1,
        clients: parsed.clients ?? {},
        authCodes: parsed.authCodes ?? {},
        sessions: parsed.sessions ?? {},
      };
    } catch (error) {
      this.logger.warn(
        {
          filePath: this.filePath,
          errorMessage: error instanceof Error ? error.message : String(error),
        },
        'Failed to load encrypted OAuth store; starting with empty store'
      );
      return emptySnapshot();
    }
  }

  private async persist(): Promise<void> {
    this.writeChain = this.writeChain.then(() => {
      this.writeSnapshotSync();
    });
    await this.writeChain;
  }

  private writeSnapshotSync(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const serialized = JSON.stringify(this.snapshot);
    const encrypted = encryptString(serialized, this.key);
    const payload = JSON.stringify({ version: 1, encrypted });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, this.filePath);
  }
}
