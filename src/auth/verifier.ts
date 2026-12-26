import { OAuthError, OAuthErrorCode, type AuthInfo, type OAuthTokenVerifier } from '@modelcontextprotocol/server';
import type { Logger } from 'pino';
import type { EnvConfig } from '../config/env.js';
import type { EncryptedAuthStore } from './store.js';
import type { WorkorioAuthService } from './workorio-auth.js';

export interface VerifiedWorkorioSessionExtra extends Record<string, unknown> {
  sessionId: string;
  workorioUserId: number;
  workorioUserName: string;
  tenantId: number;
  roleName: string;
  workorioToken: string;
}

export class WorkorioOAuthTokenVerifier implements OAuthTokenVerifier {
  private readonly store: EncryptedAuthStore;
  private readonly workorioAuth: WorkorioAuthService;
  private readonly env: EnvConfig;
  private readonly logger: Logger;

  constructor(options: {
    store: EncryptedAuthStore;
    workorioAuth: WorkorioAuthService;
    env: EnvConfig;
    logger: Logger;
  }) {
    this.store = options.store;
    this.workorioAuth = options.workorioAuth;
    this.env = options.env;
    this.logger = options.logger;
  }

  public async verifyAccessToken(token: string): Promise<AuthInfo> {
    const tokenHash = this.store.hashToken(token);
    const session = this.store.getSessionByAccessTokenHash(tokenHash);

    if (!session) {
      throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid or revoked access token.');
    }

    if (Date.now() > session.accessTokenExpiresAt) {
      throw new OAuthError(OAuthErrorCode.InvalidToken, 'Access token has expired.');
    }

    let sanctumToken: string;
    try {
      sanctumToken = this.store.decryptUpstreamToken(session.encryptedWorkorioToken);
    } catch {
      await this.store.revokeSession(session.id);
      throw new OAuthError(
        OAuthErrorCode.InvalidToken,
        'Stored credentials are no longer valid. Please reconnect.'
      );
    }

    // Verify admin status, active account, and token validity against Laravel on EVERY request
    const check = await this.workorioAuth.verifyAdminSession(
      sanctumToken,
      session.tenantId,
      session.workorioUserId
    );

    if (check.status === 'upstream_unavailable') {
      throw new OAuthError(
        OAuthErrorCode.ServerError,
        'Unable to verify Workorio authorization status.'
      );
    }

    if (check.status !== 'active_admin' || check.userId !== session.workorioUserId) {
      if (check.status !== 'invalid_token') {
        await this.workorioAuth.revokeToken(sanctumToken, session.tenantId);
      }
      await this.store.revokeSession(session.id);
      this.logger.warn(
        {
          event: 'auth.request_rejected_revoked',
          sessionId: session.id,
          workorioUserId: session.workorioUserId,
          tenantId: session.tenantId,
          reason: check.status === 'active_admin' ? 'user_mismatch' : check.reason,
        },
        'Revoked MCP access because live Workorio admin check failed'
      );
      throw new OAuthError(
        OAuthErrorCode.InvalidToken,
        'Workorio administrator access expired or revoked. Please sign in again.'
      );
    }

    await this.store.touchSessionVerified(session.id);

    const extra: VerifiedWorkorioSessionExtra = {
      sessionId: session.id,
      workorioUserId: session.workorioUserId,
      workorioUserName: session.workorioUserName || check.name,
      tenantId: session.tenantId,
      roleName: check.roleName,
      workorioToken: sanctumToken,
    };

    const resourceStr = session.resource ?? this.env.MCP_RESOURCE_URL;
    return {
      token,
      clientId: session.clientId,
      scopes: session.scopes,
      expiresAt: Math.floor(session.accessTokenExpiresAt / 1000),
      resource: new URL(resourceStr),
      extra,
    };
  }
}
