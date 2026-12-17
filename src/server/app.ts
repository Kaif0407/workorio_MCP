import {
  mcpAuthMetadataRouter,
  requireBearerAuth,
} from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import {
  buildOAuthProtectedResourceMetadata,
  createMcpHandler,
  getOAuthProtectedResourceMetadataUrl,
  type McpHttpHandler,
  type OAuthMetadata,
} from '@modelcontextprotocol/server';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Logger } from 'pino';
import { createOAuthRouter, SUPPORTED_SCOPES } from '../auth/oauth-router.js';
import type { EncryptedAuthStore } from '../auth/store.js';
import {
  type VerifiedWorkorioSessionExtra,
  WorkorioOAuthTokenVerifier,
} from '../auth/verifier.js';
import type { WorkorioAuthService } from '../auth/workorio-auth.js';
import type { EnvConfig } from '../config/env.js';
import { createErrorHandler, notFoundHandler } from '../middleware/error-handler.js';
import { createRateLimitMiddleware } from '../middleware/rate-limit.js';
import { createWorkorioApiClient, type WorkorioApiClient } from '../services/workorio-api.js';
import { PENDING_WORKORIO_TOOLS } from '../tools/index.js';
import { createWorkorioMcpServer } from './mcp-server.js';

export type SessionWorkorioApiFactory = (session: {
  token: string;
  tenantId: number;
}) => WorkorioApiClient;

export interface AppDependencies {
  env: EnvConfig;
  logger: Logger;
  store: EncryptedAuthStore;
  workorioAuth: WorkorioAuthService;
  createWorkorioApiForSession?: SessionWorkorioApiFactory | undefined;
}

export interface CreatedApp {
  app: Express;
  mcpHandler: McpHttpHandler;
  verifier: WorkorioOAuthTokenVerifier;
}

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

function parseOrigin(
  originHeader: string
): { hostname: string; protocol: string } | undefined {
  try {
    const parsed = new URL(originHeader);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return undefined;
    }
    return {
      hostname: parsed.hostname.toLowerCase(),
      protocol: parsed.protocol,
    };
  } catch {
    return undefined;
  }
}

function parseHostname(hostOrOrigin: string, isOrigin: boolean): string | undefined {
  if (isOrigin) {
    return parseOrigin(hostOrOrigin)?.hostname;
  }
  try {
    const parsed = new URL(`http://${hostOrOrigin}`);
    return parsed.hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

function isAllowedHostname(
  hostname: string,
  explicitAllowList: readonly string[],
  allowQuickTunnel: boolean,
  extraSuffixes: readonly string[] = []
): boolean {
  if (LOCALHOST_HOSTNAMES.has(hostname)) {
    return true;
  }
  if (explicitAllowList.some((allowed) => allowed.toLowerCase() === hostname)) {
    return true;
  }
  if (allowQuickTunnel && hostname.endsWith('.trycloudflare.com')) {
    return true;
  }
  return extraSuffixes.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
}

function isSafeNullOriginRedirectGet(req: Request): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return false;
  }
  return (
    req.path === '/oauth/authorize' ||
    req.path.startsWith('/.well-known/') ||
    req.path === '/health'
  );
}

function createHostAndOriginGuard(env: EnvConfig, logger: Logger) {
  const publicHost = parseHostname(env.PUBLIC_ORIGIN, true);
  const allowedHosts = [
    ...env.ALLOWED_HOSTS,
    ...(publicHost ? [publicHost] : []),
  ];
  const allowedOrigins = [
    ...env.ALLOWED_ORIGINS,
    ...(publicHost ? [publicHost] : []),
  ];

  return (req: Request, res: Response, next: NextFunction): void => {
    const hostHeader = req.headers.host;
    const hostname = hostHeader ? parseHostname(hostHeader, false) : undefined;

    if (
      !hostname ||
      !isAllowedHostname(hostname, allowedHosts, env.ALLOW_CLOUDFLARE_QUICK_TUNNEL)
    ) {
      logger.warn(
        {
          event: 'security.host_rejected',
          method: req.method,
          path: req.path,
          host: hostname ?? (hostHeader || 'missing'),
        },
        'Rejected request due to invalid Host header'
      );
      res.status(403).json({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: hostHeader ? `Invalid Host: ${hostname ?? hostHeader}` : 'Missing Host header',
        },
        id: null,
      });
      return;
    }

    // Require HTTPS in production (allowing local loopback /health probes behind TLS proxies)
    if (
      env.NODE_ENV === 'production' &&
      !req.secure &&
      !(req.path === '/health' && LOCALHOST_HOSTNAMES.has(hostname))
    ) {
      logger.warn(
        {
          event: 'security.https_required',
          method: req.method,
          path: req.path,
          host: hostname,
        },
        'Rejected non-HTTPS request in production'
      );
      res.status(403).json({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'HTTPS is required in production.',
        },
        id: null,
      });
      return;
    }

    const rawOrigin = req.headers.origin;
    const trimmedOrigin = typeof rawOrigin === 'string' ? rawOrigin.trim() : '';
    
    if (trimmedOrigin.length > 0) {
      if (trimmedOrigin.toLowerCase() === 'null') {
        const isOAuthAuthorizePost =
          req.method === 'POST' &&
          req.path === '/oauth/authorize';
    
        if (isSafeNullOriginRedirectGet(req) || isOAuthAuthorizePost) {
          next();
          return;
        }
    
        logger.warn(
          {
            event: 'security.origin_rejected',
            method: req.method,
            path: req.path,
            origin: 'null',
            host: hostname,
          },
          'Rejected opaque Origin: null request'
        );
    
        res.status(403).json({
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: 'Invalid Origin: null',
          },
          id: null,
        });
        return;
      }
    
      const originHost = parseHostname(trimmedOrigin, true);
    
      if (
        !originHost ||
        !isAllowedHostname(
          originHost,
          allowedOrigins,
          env.ALLOW_CLOUDFLARE_QUICK_TUNNEL,
          ['claude.ai', 'claude.com']
        )
      ) {
        logger.warn(
          {
            event: 'security.origin_rejected',
            method: req.method,
            path: req.path,
            originHost: originHost ?? trimmedOrigin,
            host: hostname,
          },
          'Rejected request due to untrusted Origin header'
        );
    
        res.status(403).json({
          jsonrpc: '2.0',
          error: {
            code: -32000,
            message: `Invalid Origin: ${originHost ?? trimmedOrigin}`,
          },
          id: null,
        });
        return;
      }
    }
    
    next();
  };
}

function createCorsMiddleware(env: EnvConfig) {
  const publicHost = parseHostname(env.PUBLIC_ORIGIN, true);
  const allowedOrigins = [
    ...env.ALLOWED_ORIGINS,
    ...(publicHost ? [publicHost] : []),
  ];

  return (req: Request, res: Response, next: NextFunction): void => {
    const rawOrigin = req.headers.origin;
    const trimmedOrigin = typeof rawOrigin === 'string' ? rawOrigin.trim() : '';

    if (trimmedOrigin.length > 0 && trimmedOrigin.toLowerCase() !== 'null') {
      const originHost = parseHostname(trimmedOrigin, true);
      const allowed =
        originHost !== undefined &&
        isAllowedHostname(originHost, allowedOrigins, env.ALLOW_CLOUDFLARE_QUICK_TUNNEL, [
          'claude.ai',
          'claude.com',
        ]);
      if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', trimmedOrigin);
        res.setHeader('Vary', 'Origin');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version'
        );
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      }
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  };
}

export function buildOAuthMetadata(env: EnvConfig): OAuthMetadata {
  const origin = env.PUBLIC_ORIGIN;
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    scopes_supported: [...SUPPORTED_SCOPES],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    authorization_response_iss_parameter_supported: true,
  };
}

function defaultSessionApiFactory(env: EnvConfig, logger: Logger): SessionWorkorioApiFactory {
  return ({ token, tenantId }) =>
    createWorkorioApiClient(
      {
        baseUrl: env.WORKORIO_API_BASE_URL,
        tenantId: String(tenantId),
        token,
        authScheme: env.WORKORIO_AUTH_SCHEME,
        timeoutMs: env.WORKORIO_API_TIMEOUT_MS,
        maxRetries: env.WORKORIO_API_MAX_RETRIES,
      },
      logger
    );
}

export function createApp({
  env,
  logger,
  store,
  workorioAuth,
  createWorkorioApiForSession,
}: AppDependencies): CreatedApp {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (env.NODE_ENV === 'production' || env.PUBLIC_ORIGIN.startsWith('https://')) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  app.use(createHostAndOriginGuard(env, logger));
  app.use(createCorsMiddleware(env));
  app.use(express.json({ limit: '256kb' }));

  const resourceServerUrl = new URL(env.MCP_RESOURCE_URL);
  const oauthMetadata = buildOAuthMetadata(env);
  const dangerouslyAllowInsecureIssuerUrl =
    env.NODE_ENV !== 'production' && env.OAUTH_ALLOW_INSECURE_HTTP;

  const metadataOptions = {
    oauthMetadata,
    resourceServerUrl,
    resourceName: 'Workorio MCP Server',
    scopesSupported: [...SUPPORTED_SCOPES],
    dangerouslyAllowInsecureIssuerUrl,
  };

  app.use(mcpAuthMetadataRouter(metadataOptions));

  // Fallback RFC 9728 root metadata path in addition to path-scoped /.well-known/oauth-protected-resource/mcp
  const prmDocument = buildOAuthProtectedResourceMetadata(metadataOptions);
  app.get('/.well-known/oauth-protected-resource', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.status(200).json(prmDocument);
  });

  app.use(createOAuthRouter({ env, store, workorioAuth, logger }));

  const verifier = new WorkorioOAuthTokenVerifier({
    store,
    workorioAuth,
    env,
    logger,
  });

  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(resourceServerUrl);
  const requireOAuthBearer = requireBearerAuth({
    verifier,
    requiredScopes: [...SUPPORTED_SCOPES],
    resourceMetadataUrl,
    expectedResource: resourceServerUrl,
  });

  const mcpRateLimiter = createRateLimitMiddleware({
    windowMs: env.MCP_RATE_LIMIT_WINDOW_MS,
    maxRequests: env.MCP_RATE_LIMIT_MAX_REQUESTS,
    logger,
    label: 'mcp_requests',
    keyGenerator: (req) => {
      const extra = req.auth?.extra as VerifiedWorkorioSessionExtra | undefined;
      if (extra?.workorioUserId) {
        return [`user:${extra.tenantId}:${extra.workorioUserId}`, `ip:${req.ip || 'unknown'}`];
      }
      return [`ip:${req.ip || 'unknown'}`];
    },
  });

  const apiFactory = createWorkorioApiForSession ?? defaultSessionApiFactory(env, logger);

  const mcpHandler = createMcpHandler(
    (ctx) => {
      const extra = ctx.authInfo?.extra as VerifiedWorkorioSessionExtra | undefined;
      const scopedWorkorioApi = extra
        ? apiFactory({ token: extra.workorioToken, tenantId: extra.tenantId })
        : createWorkorioApiClient({}, logger);

      return createWorkorioMcpServer({
        workorioApi: scopedWorkorioApi,
        logger,
      });
    },
    {
      onerror: (error) => {
        logger.error({ errorMessage: error.message }, 'MCP protocol handler error');
      },
    }
  );

  const nodeMcpHandler = toNodeHandler(mcpHandler, {
    onerror: (error) => {
      logger.error({ errorMessage: error.message }, 'Node MCP adapter error');
    },
  });

  // Public health check — never exposes secrets, tokens, or private user/session details
  app.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'workorio-mcp',
      readOnlyMode: true,
      authMode: 'oauth2.1-pkce',
      workorioConfigured: workorioAuth.isConfigured(),
      pendingToolsCount: PENDING_WORKORIO_TOOLS.length,
    });
  });

  app.all('/mcp', requireOAuthBearer, mcpRateLimiter, async (req, res, next) => {
    const extra = req.auth?.extra as VerifiedWorkorioSessionExtra | undefined;
    const rpcBody = req.body as
      | { method?: unknown; params?: { name?: unknown } }
      | undefined;
    const rpcMethod = typeof rpcBody?.method === 'string' ? rpcBody.method : undefined;
    const toolName =
      rpcMethod === 'tools/call' && typeof rpcBody?.params?.name === 'string'
        ? rpcBody.params.name
        : undefined;

    if (extra) {
      logger.info(
        {
          event: toolName ? 'mcp.tool_access' : 'mcp.request',
          httpMethod: req.method,
          rpcMethod,
          ...(toolName ? { toolName } : {}),
          sessionId: extra.sessionId,
          workorioUserId: extra.workorioUserId,
          tenantId: extra.tenantId,
          roleName: extra.roleName,
          clientId: req.auth?.clientId,
        },
        'Authenticated Workorio MCP request'
      );
    }

    try {
      await nodeMcpHandler(req, res, req.body);
    } catch (error) {
      next(error);
    }
  });

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return { app, mcpHandler, verifier };
}
