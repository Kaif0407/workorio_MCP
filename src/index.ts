import { env } from './config/env.js';
import { createApp } from './server/app.js';
import { createWorkorioApiClient } from './services/workorio-api.js';
import { logger } from './utils/logger.js';

const workorioApi = createWorkorioApiClient(
  {
    baseUrl: env.WORKORIO_API_BASE_URL,
    tenantId: env.WORKORIO_TENANT_ID,
    token: env.WORKORIO_API_TOKEN,
    authScheme: env.WORKORIO_AUTH_SCHEME,
    timeoutMs: env.WORKORIO_API_TIMEOUT_MS,
  },
  logger
);

const { app, mcpHandler } = createApp({
  env,
  logger,
  workorioApi,
});

const httpServer = app.listen(env.PORT, env.HOST, () => {
  logger.info(
    {
      host: env.HOST,
      port: env.PORT,
      nodeEnv: env.NODE_ENV,
      mcpAuthConfigured: env.MCP_API_KEY.length > 0,
      workorioConfigured: workorioApi.isConfigured(),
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
