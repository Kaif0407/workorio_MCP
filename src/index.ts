import { EncryptedAuthStore } from './auth/store.js';
import { WorkorioAuthService } from './auth/workorio-auth.js';
import { env } from './config/env.js';
import { createApp } from './server/app.js';
import { logger } from './utils/logger.js';

const store = new EncryptedAuthStore({
  filePath: env.AUTH_STORE_PATH,
  encryptionKey: env.TOKEN_ENCRYPTION_KEY,
  signingSecret: env.OAUTH_SIGNING_SECRET,
  logger,
  staticClient: env.OAUTH_STATIC_CLIENT_ID
    ? {
        clientId: env.OAUTH_STATIC_CLIENT_ID,
        clientSecret: env.OAUTH_STATIC_CLIENT_SECRET || undefined,
        redirectUris: [
          'https://claude.ai/api/mcp/auth_callback',
          'https://claude.com/api/mcp/auth_callback',
          ...env.ALLOWED_REDIRECT_URIS,
        ],
      }
    : undefined,
});

const workorioAuth = new WorkorioAuthService(
  {
    baseUrl: env.WORKORIO_API_BASE_URL,
    timeoutMs: env.WORKORIO_API_TIMEOUT_MS,
    authScheme: env.WORKORIO_AUTH_SCHEME,
  },
  logger
);

const { app, mcpHandler } = createApp({
  env,
  logger,
  store,
  workorioAuth,
});

const httpServer = app.listen(env.PORT, env.HOST, () => {
  logger.info(
    {
      host: env.HOST,
      port: env.PORT,
      nodeEnv: env.NODE_ENV,
      publicOrigin: env.PUBLIC_ORIGIN,
      workorioConfigured: workorioAuth.isConfigured(),
      authMode: 'oauth2.1-pkce',
    },
    'Workorio MCP server listening'
  );
});

let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info({ signal }, 'Shutting down Workorio MCP server');

  const forceExitTimer = setTimeout(() => {
    logger.error('Forced shutdown after timeout');
    process.exit(1);
  }, 10_000);
  forceExitTimer.unref();

  try {
    store.flushSync();
    await mcpHandler.close();
    await new Promise<void>((resolve, reject) => {
      httpServer.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
    logger.info('Graceful shutdown complete');
    process.exit(0);
  } catch (error) {
    logger.error(
      { errorMessage: error instanceof Error ? error.message : String(error) },
      'Error during graceful shutdown'
    );
    process.exit(1);
  }
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
