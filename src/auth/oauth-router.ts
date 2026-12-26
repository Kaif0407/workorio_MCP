import { Router, type Request, type Response, urlencoded } from 'express';
import type { Logger } from 'pino';
import { z } from 'zod';
import type { EnvConfig } from '../config/env.js';
import { createRateLimitMiddleware } from '../middleware/rate-limit.js';
import {
  constantTimeEqualsStrings,
  generateNonce,
  generateOpaqueToken,
  signTransactionToken,
  verifyPkceS256,
  verifyTransactionToken,
} from './crypto.js';
import { renderLoginPage, renderOAuthErrorPage } from './login-page.js';
import type { EncryptedAuthStore, OAuthSession, RegisteredOAuthClient } from './store.js';
import type { WorkorioAuthService } from './workorio-auth.js';

export const DEFAULT_CLAUDE_REDIRECT_URIS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
] as const;

export const SUPPORTED_SCOPES = ['workorio:read'] as const;

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const CSRF_COOKIE_NAME = 'workorio_oauth_tx';
const TX_TTL_SECONDS = 600; // 10 minutes to complete sign-in form

interface AuthorizeTransaction {
  nonce: string;
  clientId: string;
  clientName?: string | undefined;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scopes: string[];
  resource: string;
}

const optionalTrimmedString = (maxLen: number) =>
  z.preprocess(
    (val) => {
      if (val === null || val === undefined) return undefined;
      if (typeof val === 'string') {
        const trimmed = val.trim();
        return trimmed.length === 0 ? undefined : trimmed;
      }
      return val;
    },
    z.string().max(maxLen).optional()
  );

const clientRegistrationSchema = z.object({
  client_name: optionalTrimmedString(120),
  redirect_uris: z.array(z.string().trim().min(1)).min(1).max(10),
  token_endpoint_auth_method: z
    .enum(['none', 'client_secret_post', 'client_secret_basic'])
    .optional()
    .default('none'),
  grant_types: z.array(z.string().trim()).optional(),
  response_types: z.array(z.string().trim()).optional(),
  scope: optionalTrimmedString(256),
});

export function isRedirectUriAllowed(uri: string, env: EnvConfig): boolean {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }

  if (parsed.hash.length > 0) {
    return false;
  }

  if (DEFAULT_CLAUDE_REDIRECT_URIS.includes(uri as (typeof DEFAULT_CLAUDE_REDIRECT_URIS)[number])) {
    return true;
  }

  if (env.ALLOWED_REDIRECT_URIS.includes(uri)) {
    if (env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
      return false;
    }
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  }

  if (env.NODE_ENV !== 'production' && parsed.protocol === 'http:') {
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  }

  return false;
}

function normalizeRequestedResource(resourceParam: string | undefined, env: EnvConfig): string | null {
  if (!resourceParam || resourceParam.trim().length === 0) {
    return env.MCP_RESOURCE_URL;
  }

  try {
    const requested = new URL(resourceParam.trim());
    requested.hash = '';
    const cleaned = requested.toString().replace(/\/+$/, '');
    const expectedMcp = env.MCP_RESOURCE_URL.replace(/\/+$/, '');
    const expectedOrigin = env.PUBLIC_ORIGIN.replace(/\/+$/, '');

    if (cleaned === expectedMcp || cleaned === expectedOrigin) {
      return env.MCP_RESOURCE_URL;
    }
    return null;
  } catch {
    return null;
  }
}

function parseScopes(rawScope: string | undefined): string[] {
  if (!rawScope || rawScope.trim().length === 0) {
    return [...SUPPORTED_SCOPES];
  }
  const requested = rawScope
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (requested.length === 0) {
    return [...SUPPORTED_SCOPES];
  }
  return requested;
}

function areScopesSupported(scopes: readonly string[]): boolean {
  return scopes.every((scope) => (SUPPORTED_SCOPES as readonly string[]).includes(scope));
}

function parseCookieValue(cookieHeader: string | undefined, cookieName: string): string | undefined {
  if (!cookieHeader) return undefined;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    if (key === cookieName) {
      return decodeURIComponent(pair.slice(idx + 1).trim());
    }
  }
  return undefined;
}

function buildCookieHeader(name: string, value: string, maxAgeSeconds: number, isSecure: boolean): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/oauth/authorize',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function setNoStoreHeaders(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
}

function setLoginPageSecurityHeaders(
  res: Response,
  publicUrl: string,
  redirectUri?: string
): void {
  setNoStoreHeaders(res);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const publicOrigin = new URL(publicUrl).origin;
  const formActionSources = ["'self'", publicOrigin];

  if (redirectUri) {
    try {
      const parsedRedirect = new URL(redirectUri);
      if (parsedRedirect.origin && parsedRedirect.origin !== 'null') {
        if (!formActionSources.includes(parsedRedirect.origin)) {
          formActionSources.push(parsedRedirect.origin);
        }
      } else if (parsedRedirect.protocol) {
        formActionSources.push(parsedRedirect.protocol);
      }
    } catch {
      // Ignore malformed redirectUri; validation handles it separately
    }
  }

  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'none'",
      "style-src 'unsafe-inline'",
      `form-action ${formActionSources.join(' ')}`,
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ].join('; ')
  );
}

function buildRedirectWithParams(
  redirectUri: string,
  params: Record<string, string>
): string {
  const target = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    target.searchParams.set(key, value);
  }
  return target.toString();
}

function extractClientCredentials(
  req: Request,
  body: Record<string, unknown>
): { clientId?: string | undefined; clientSecret?: string | undefined } {
  const authHeader = req.header('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('basic ')) {
    const encoded = authHeader.slice(6).trim();
    try {
      const decoded = Buffer.from(encoded, 'base64').toString('utf8');
      const sep = decoded.indexOf(':');
      if (sep >= 0) {
        return {
          clientId: decodeURIComponent(decoded.slice(0, sep)),
          clientSecret: decodeURIComponent(decoded.slice(sep + 1)),
        };
      }
    } catch {
      return {};
    }
  }

  return {
    clientId: typeof body.client_id === 'string' ? body.client_id.trim() : undefined,
    clientSecret: typeof body.client_secret === 'string' ? body.client_secret : undefined,
  };
}

function verifyClientCredentials(
  client: RegisteredOAuthClient | undefined,
  clientSecret: string | undefined,
  store: EncryptedAuthStore
): client is RegisteredOAuthClient {
  if (!client) {
    return false;
  }
  if (!client.clientSecretHash) {
    return true;
  }
  if (!clientSecret) {
    return false;
  }
  const presentedHash = store.hashToken(clientSecret);
  return constantTimeEqualsStrings(presentedHash, client.clientSecretHash);
}

export interface OAuthRouterDependencies {
  env: EnvConfig;
  store: EncryptedAuthStore;
  workorioAuth: WorkorioAuthService;
  logger: Logger;
}

export function createOAuthRouter({
  env,
  store,
  workorioAuth,
  logger,
}: OAuthRouterDependencies): Router {
  const router = Router();
  const isSecureCookie = env.PUBLIC_ORIGIN.startsWith('https://');

  const formBodyParser = urlencoded({ extended: false, limit: '16kb' });

  const loginRateLimiter = createRateLimitMiddleware({
    windowMs: env.LOGIN_RATE_LIMIT_WINDOW_MS,
    maxRequests: env.LOGIN_RATE_LIMIT_MAX_ATTEMPTS,
    logger,
    label: 'oauth_login',
    keyGenerator: (req) => {
      const ip = req.ip || req.socket.remoteAddress || 'unknown';
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawLoginId =
        typeof body.login_id === 'string' ? body.login_id.trim().toLowerCase() : '';
      return rawLoginId ? [`ip:${ip}`, `login:${rawLoginId}`] : [`ip:${ip}`];
    },
    onLimitReached: (req, res, retryAfterSeconds) => {
        setLoginPageSecurityHeaders(res, env.PUBLIC_ORIGIN);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const txToken = typeof body.tx === 'string' ? body.tx : '';
      const tx = txToken
        ? verifyTransactionToken<AuthorizeTransaction>(txToken, env.OAUTH_SIGNING_SECRET)
        : undefined;
      if (tx) {
        res
          .status(429)
          .type('html')
          .send(
            renderLoginPage({
              txToken,
              clientName: tx.clientName,
              errorMessage: `Too many sign-in attempts. Please wait ${retryAfterSeconds} seconds and try again.`,
            })
          );
        return;
      }
      res
        .status(429)
        .type('html')
        .send(
          renderOAuthErrorPage(
            'Too Many Attempts',
            `Too many sign-in attempts. Please wait ${retryAfterSeconds} seconds and try again.`
          )
        );
    },
  });

  const oauthApiRateLimiter = createRateLimitMiddleware({
    windowMs: env.MCP_RATE_LIMIT_WINDOW_MS,
    maxRequests: env.MCP_RATE_LIMIT_MAX_REQUESTS,
    logger,
    label: 'oauth_endpoints',
  });

  // RFC 7591 Dynamic Client Registration
  router.post('/oauth/register', oauthApiRateLimiter, async (req, res) => {
    const parsed = clientRegistrationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'invalid_client_metadata',
        error_description: 'Invalid client registration payload.',
      });
      return;
    }

    const metadata = parsed.data;
    for (const redirectUri of metadata.redirect_uris) {
      if (!isRedirectUriAllowed(redirectUri, env)) {
        logger.warn({ redirectUri }, 'Rejected OAuth client registration with disallowed redirect_uri');
        res.status(400).json({
          error: 'invalid_redirect_uri',
          error_description: 'One or more redirect_uris are not permitted by this server.',
        });
        return;
      }
    }

    const clientId = generateOpaqueToken('wmcp_cli_', 18);
    const usesSecret = metadata.token_endpoint_auth_method !== 'none';
    const plainSecret = usesSecret ? generateOpaqueToken('wmcp_sec_', 24) : undefined;
    const now = Date.now();

    const record: RegisteredOAuthClient = {
      clientId,
      ...(plainSecret ? { clientSecretHash: store.hashToken(plainSecret) } : {}),
      ...(metadata.client_name ? { clientName: metadata.client_name } : {}),
      redirectUris: [...metadata.redirect_uris],
      tokenEndpointAuthMethod: metadata.token_endpoint_auth_method,
      grantTypes: metadata.grant_types?.length
        ? metadata.grant_types
        : ['authorization_code', 'refresh_token'],
      responseTypes: metadata.response_types?.length ? metadata.response_types : ['code'],
      createdAt: now,
    };

    await store.registerClient(record);

    logger.info(
      {
        event: 'auth.client_registered',
        clientId,
        clientName: record.clientName,
        authMethod: record.tokenEndpointAuthMethod,
      },
      'Registered OAuth client'
    );

    setNoStoreHeaders(res);
    res.status(201).json({
      client_id: record.clientId,
      ...(plainSecret ? { client_secret: plainSecret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: Math.floor(now / 1000),
      ...(record.clientName ? { client_name: record.clientName } : {}),
      redirect_uris: record.redirectUris,
      token_endpoint_auth_method: record.tokenEndpointAuthMethod,
      grant_types: record.grantTypes,
      response_types: record.responseTypes,
      scope: SUPPORTED_SCOPES.join(' '),
    });
  });

  // Authorization Endpoint (GET) - renders Workorio Admin Sign-In form
  router.get('/oauth/authorize', (req, res) => {
    setLoginPageSecurityHeaders(res, env.PUBLIC_ORIGIN);

    const clientId = typeof req.query.client_id === 'string' ? req.query.client_id.trim() : '';
    const redirectUri = typeof req.query.redirect_uri === 'string' ? req.query.redirect_uri.trim() : '';
    const responseType =
      typeof req.query.response_type === 'string' ? req.query.response_type.trim() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    const codeChallenge =
      typeof req.query.code_challenge === 'string' ? req.query.code_challenge.trim() : '';
    const codeChallengeMethod =
      typeof req.query.code_challenge_method === 'string'
        ? req.query.code_challenge_method.trim()
        : '';
    const rawScope = typeof req.query.scope === 'string' ? req.query.scope : undefined;
    const rawResource = typeof req.query.resource === 'string' ? req.query.resource : undefined;

    const client = clientId ? store.getClient(clientId) : undefined;
    if (
      !client ||
      !redirectUri ||
      !client.redirectUris.includes(redirectUri) ||
      !isRedirectUriAllowed(redirectUri, env)
    ) {
      logger.warn(
        { event: 'auth.authorize_invalid_client_or_redirect', clientId: clientId || 'missing' },
        'Rejected authorize request with invalid client_id or redirect_uri'
      );
      res
        .status(400)
        .type('html')
        .send(
          renderOAuthErrorPage(
            'Invalid Authorization Request',
            'Unknown client_id or disallowed redirect_uri.'
          )
        );
      return;
    }

    setLoginPageSecurityHeaders(res, env.PUBLIC_ORIGIN, redirectUri);

    const redirectWithError = (errorCode: string, description: string) => {
      const target = buildRedirectWithParams(redirectUri, {
        error: errorCode,
        error_description: description,
        ...(state ? { state } : {}),
      });
      res.redirect(302, target);
    };

    if (responseType !== 'code') {
      redirectWithError('unsupported_response_type', 'Only response_type=code is supported.');
      return;
    }
    if (!state || state.length < 8) {
      redirectWithError('invalid_request', 'A non-empty OAuth state parameter is required.');
      return;
    }
    if (!codeChallenge || codeChallengeMethod !== 'S256') {
      redirectWithError('invalid_request', 'PKCE with code_challenge_method=S256 is required.');
      return;
    }

    const scopes = parseScopes(rawScope);
    if (!areScopesSupported(scopes)) {
      redirectWithError('invalid_scope', 'Requested scope is not supported.');
      return;
    }

    const resource = normalizeRequestedResource(rawResource, env);
    if (!resource) {
      redirectWithError('invalid_target', 'Requested resource identifier does not match this server.');
      return;
    }

    const nonce = generateNonce();
    const txToken = signTransactionToken<AuthorizeTransaction>(
      {
        nonce,
        clientId: client.clientId,
        clientName: client.clientName,
        redirectUri,
        state,
        codeChallenge,
        scopes,
        resource,
      },
      env.OAUTH_SIGNING_SECRET,
      TX_TTL_SECONDS
    );

    res.setHeader(
      'Set-Cookie',
      buildCookieHeader(CSRF_COOKIE_NAME, nonce, TX_TTL_SECONDS, isSecureCookie)
    );
    res
      .status(200)
      .type('html')
      .send(renderLoginPage({ txToken, clientName: client.clientName }));
  });

  // Authorization Endpoint (POST) - verifies Workorio admin via Laravel POST /api/login + Role Master
  router.post('/oauth/authorize', formBodyParser, loginRateLimiter, async (req, res) => {
    setLoginPageSecurityHeaders(res, env.PUBLIC_ORIGIN);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const txToken = typeof body.tx === 'string' ? body.tx.trim() : '';
    const loginId = typeof body.login_id === 'string' ? body.login_id.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    const tx = txToken
      ? verifyTransactionToken<AuthorizeTransaction>(txToken, env.OAUTH_SIGNING_SECRET)
      : undefined;
    const cookieNonce = parseCookieValue(req.headers.cookie, CSRF_COOKIE_NAME);

    if (!tx || !cookieNonce || !constantTimeEqualsStrings(cookieNonce, tx.nonce)) {
      logger.warn(
        { event: 'auth.authorize_csrf_or_tx_invalid', ip: req.ip },
        'Rejected authorize form submission due to expired or invalid transaction/CSRF token'
      );
      res
        .status(400)
        .type('html')
        .send(
          renderOAuthErrorPage(
            'Authorization Session Expired',
            'Your sign-in session expired or could not be verified. Please restart connecting from Claude.'
          )
        );
      return;
    }

    if (!loginId || password.length < 6) {
      res
        .status(400)
        .type('html')
        .send(
          renderLoginPage({
            txToken,
            clientName: tx.clientName,
            loginIdValue: loginId,
            errorMessage: 'Please enter a valid Workorio login ID and password (minimum 6 characters).',
          })
        );
      return;
    }

    const client = store.getClient(tx.clientId);
    if (!client || !client.redirectUris.includes(tx.redirectUri)) {
      res
        .status(400)
        .type('html')
        .send(renderOAuthErrorPage('Invalid Client', 'OAuth client is no longer valid.'));
      return;
    }

    setLoginPageSecurityHeaders(res, env.PUBLIC_ORIGIN, tx.redirectUri);

    const authResult = await workorioAuth.authenticateAdmin(loginId, password);

    if (authResult.status === 'invalid_credentials') {
      logger.warn(
        {
          event: 'auth.login_failed_credentials',
          loginId,
          clientId: tx.clientId,
          ip: req.ip,
        },
        'Workorio admin sign-in failed due to invalid credentials'
      );
      res
        .status(401)
        .type('html')
        .send(
          renderLoginPage({
            txToken,
            clientName: tx.clientName,
            loginIdValue: loginId,
            errorMessage: 'Invalid Workorio login ID or password.',
          })
        );
      return;
    }

    if (authResult.status === 'non_admin') {
      logger.warn(
        {
          event: 'auth.login_denied_non_admin',
          workorioUserId: authResult.userId,
          tenantId: authResult.tenantId,
          roleName: authResult.roleName,
          clientId: tx.clientId,
          ip: req.ip,
        },
        'Denied MCP authorization for non-admin Workorio user'
      );
      res
        .status(403)
        .type('html')
        .send(
          renderLoginPage({
            txToken,
            clientName: tx.clientName,
            loginIdValue: loginId,
            errorMessage: 'Access denied. Only Workorio administrators can use this connector.',
          })
        );
      return;
    }

    if (authResult.status === 'upstream_error') {
      res
        .status(503)
        .type('html')
        .send(
          renderLoginPage({
            txToken,
            clientName: tx.clientName,
            loginIdValue: loginId,
            errorMessage: 'Authentication service is temporarily unavailable. Please try again.',
          })
        );
      return;
    }

    const rawCode = generateOpaqueToken('wmcp_code_', 32);
    const codeHash = store.hashToken(rawCode);
    const encryptedWorkorioToken = store.encryptUpstreamToken(authResult.sanctumToken);

    await store.saveAuthCode({
      codeHash,
      clientId: tx.clientId,
      redirectUri: tx.redirectUri,
      codeChallenge: tx.codeChallenge,
      scopes: tx.scopes,
      resource: tx.resource,
      workorioUserId: authResult.userId,
      workorioUserName: authResult.name,
      workorioEmail: authResult.email,
      roleName: authResult.roleName,
      tenantId: authResult.tenantId,
      encryptedWorkorioToken,
      expiresAt: Date.now() + env.OAUTH_CODE_TTL_SECONDS * 1000,
      consumed: false,
    });

    logger.info(
      {
        event: 'auth.login_success',
        workorioUserId: authResult.userId,
        tenantId: authResult.tenantId,
        roleName: authResult.roleName,
        clientId: tx.clientId,
        ip: req.ip,
      },
      'Workorio administrator authenticated; issuing OAuth authorization code'
    );

    res.setHeader('Set-Cookie', buildCookieHeader(CSRF_COOKIE_NAME, '', 0, isSecureCookie));
    const callbackUrl = buildRedirectWithParams(tx.redirectUri, {
      code: rawCode,
      state: tx.state,
      iss: env.PUBLIC_ORIGIN,
    });
    res.redirect(302, callbackUrl);
  });

  // Token Endpoint (POST) - authorization_code + PKCE S256 & refresh_token rotation
  router.post('/oauth/token', oauthApiRateLimiter, formBodyParser, async (req, res) => {
    setNoStoreHeaders(res);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const grantType = typeof body.grant_type === 'string' ? body.grant_type.trim() : '';
    const { clientId, clientSecret } = extractClientCredentials(req, body);

    const client = clientId ? store.getClient(clientId) : undefined;
    if (!verifyClientCredentials(client, clientSecret, store)) {
      res.status(401).json({
        error: 'invalid_client',
        error_description: 'Client authentication failed.',
      });
      return;
    }

    if (grantType === 'authorization_code') {
      const code = typeof body.code === 'string' ? body.code.trim() : '';
      const redirectUri = typeof body.redirect_uri === 'string' ? body.redirect_uri.trim() : '';
      const codeVerifier = typeof body.code_verifier === 'string' ? body.code_verifier.trim() : '';

      if (!code || !redirectUri || !codeVerifier) {
        res.status(400).json({
          error: 'invalid_request',
          error_description: 'code, redirect_uri, and code_verifier are required.',
        });
        return;
      }

      const codeHash = store.hashToken(code);
      const consumed = await store.consumeAuthCode(codeHash);

      if (consumed.status === 'replayed') {
        logger.warn(
          {
            event: 'auth.code_replay_detected',
            clientId: client.clientId,
            issuedSessionId: consumed.issuedSessionId,
            ip: req.ip,
          },
          'Authorization code replay detected; revoked associated session'
        );
        res.status(400).json({
          error: 'invalid_grant',
          error_description: 'Authorization code has already been used.',
        });
        return;
      }

      if (consumed.status !== 'ok') {
        res.status(400).json({
          error: 'invalid_grant',
          error_description: 'Invalid or expired authorization code.',
        });
        return;
      }

      const record = consumed.record;
      if (record.clientId !== client.clientId || record.redirectUri !== redirectUri) {
        res.status(400).json({
          error: 'invalid_grant',
          error_description: 'Authorization code does not match client or redirect_uri.',
        });
        return;
      }

      if (!verifyPkceS256(codeVerifier, record.codeChallenge)) {
        logger.warn(
          {
            event: 'auth.pkce_failed',
            clientId: client.clientId,
            workorioUserId: record.workorioUserId,
            ip: req.ip,
          },
          'PKCE code_verifier validation failed'
        );
        res.status(400).json({
          error: 'invalid_grant',
          error_description: 'Invalid PKCE code_verifier.',
        });
        return;
      }

      const rawResource = typeof body.resource === 'string' ? body.resource : undefined;
      if (rawResource && normalizeRequestedResource(rawResource, env) !== record.resource) {
        res.status(400).json({
          error: 'invalid_target',
          error_description: 'Requested resource does not match authorization grant.',
        });
        return;
      }

      const accessToken = generateOpaqueToken('wmcp_at_', 32);
      const refreshToken = generateOpaqueToken('wmcp_rt_', 32);
      const now = Date.now();
      const accessExpiresAt = now + env.OAUTH_ACCESS_TOKEN_TTL_SECONDS * 1000;
      const refreshExpiresAt = now + env.OAUTH_REFRESH_TOKEN_TTL_SECONDS * 1000;

      const session: OAuthSession = {
        id: generateOpaqueToken('sess_', 16),
        clientId: client.clientId,
        scopes: record.scopes,
        resource: record.resource ?? env.MCP_RESOURCE_URL,
        workorioUserId: record.workorioUserId,
        workorioUserName: record.workorioUserName,
        workorioEmail: record.workorioEmail,
        roleName: record.roleName,
        tenantId: record.tenantId,
        encryptedWorkorioToken: record.encryptedWorkorioToken,
        accessTokenHash: store.hashToken(accessToken),
        accessTokenExpiresAt: accessExpiresAt,
        refreshTokenHash: store.hashToken(refreshToken),
        refreshTokenExpiresAt: refreshExpiresAt,
        createdAt: now,
        lastVerifiedAt: now,
      };

      await store.createSession(session);
      await store.linkCodeToSession(codeHash, session.id);

      logger.info(
        {
          event: 'auth.token_issued',
          sessionId: session.id,
          workorioUserId: session.workorioUserId,
          tenantId: session.tenantId,
          clientId: session.clientId,
        },
        'Issued OAuth access and refresh tokens for Workorio admin'
      );

      res.status(200).json({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: env.OAUTH_ACCESS_TOKEN_TTL_SECONDS,
        refresh_token: refreshToken,
        scope: session.scopes.join(' '),
      });
      return;
    }

    if (grantType === 'refresh_token') {
      const refreshToken =
        typeof body.refresh_token === 'string' ? body.refresh_token.trim() : '';
      if (!refreshToken) {
        res.status(400).json({
          error: 'invalid_request',
          error_description: 'refresh_token is required.',
        });
        return;
      }

      const refreshHash = store.hashToken(refreshToken);
      const session = store.getSessionByRefreshTokenHash(refreshHash);
      if (!session || session.clientId !== client.clientId || Date.now() > session.refreshTokenExpiresAt) {
        res.status(400).json({
          error: 'invalid_grant',
          error_description: 'Invalid or expired refresh token.',
        });
        return;
      }

      // Live re-verification of Workorio admin role, enabled status, and token validity
      let sanctumToken: string;
      try {
        sanctumToken = store.decryptUpstreamToken(session.encryptedWorkorioToken);
      } catch {
        await store.revokeSession(session.id);
        res.status(400).json({
          error: 'invalid_grant',
          error_description: 'Session credentials are invalid; please reconnect.',
        });
        return;
      }

      const check = await workorioAuth.verifyAdminSession(
        sanctumToken,
        session.tenantId,
        session.workorioUserId
      );
      if (check.status === 'upstream_unavailable') {
        res.status(503).json({
          error: 'temporarily_unavailable',
          error_description: 'Unable to verify Workorio administrator status right now.',
        });
        return;
      }

      if (check.status !== 'active_admin' || check.userId !== session.workorioUserId) {
        await workorioAuth.revokeToken(sanctumToken, session.tenantId);
        await store.revokeSession(session.id);
        logger.warn(
          {
            event: 'auth.refresh_denied_revoked',
            sessionId: session.id,
            workorioUserId: session.workorioUserId,
            tenantId: session.tenantId,
            reason: check.status === 'active_admin' ? 'user_mismatch' : check.reason,
          },
          'Revoked OAuth session during refresh because Workorio admin verification failed'
        );
        res.status(400).json({
          error: 'invalid_grant',
          error_description: 'Workorio administrator session is no longer valid.',
        });
        return;
      }

      const nextAccess = generateOpaqueToken('wmcp_at_', 32);
      const nextRefresh = generateOpaqueToken('wmcp_rt_', 32);
      const now = Date.now();
      const rotated = await store.rotateSessionTokens(
        session.id,
        store.hashToken(nextAccess),
        now + env.OAUTH_ACCESS_TOKEN_TTL_SECONDS * 1000,
        store.hashToken(nextRefresh),
        now + env.OAUTH_REFRESH_TOKEN_TTL_SECONDS * 1000
      );

      if (!rotated) {
        res.status(400).json({
          error: 'invalid_grant',
          error_description: 'Session has been revoked.',
        });
        return;
      }

      logger.info(
        {
          event: 'auth.token_refreshed',
          sessionId: session.id,
          workorioUserId: session.workorioUserId,
          tenantId: session.tenantId,
          clientId: session.clientId,
        },
        'Rotated OAuth access and refresh tokens'
      );

      res.status(200).json({
        access_token: nextAccess,
        token_type: 'Bearer',
        expires_in: env.OAUTH_ACCESS_TOKEN_TTL_SECONDS,
        refresh_token: nextRefresh,
        scope: rotated.scopes.join(' '),
      });
      return;
    }

    res.status(400).json({
      error: 'unsupported_grant_type',
      error_description: 'Supported grant_type values are authorization_code and refresh_token.',
    });
  });

  // RFC 7009 Token Revocation Endpoint
  router.post('/oauth/revoke', oauthApiRateLimiter, formBodyParser, async (req, res) => {
    setNoStoreHeaders(res);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const token = typeof body.token === 'string' ? body.token.trim() : '';

    if (token) {
      const tokenHash = store.hashToken(token);
      const session = store.getSessionByAnyTokenHash(tokenHash);
      if (session) {
        try {
          const sanctumToken = store.decryptUpstreamToken(session.encryptedWorkorioToken);
          await workorioAuth.revokeToken(sanctumToken, session.tenantId);
        } catch {
          // Best-effort upstream cleanup
        }
        await store.revokeSession(session.id);
        logger.info(
          {
            event: 'auth.session_revoked',
            sessionId: session.id,
            workorioUserId: session.workorioUserId,
            tenantId: session.tenantId,
          },
          'OAuth session revoked via /oauth/revoke'
        );
      }
    }

    // RFC 7009 §2.2: Always respond HTTP 200 OK
    res.status(200).json({ revoked: true });
  });

  return router;
}
