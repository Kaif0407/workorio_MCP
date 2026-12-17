import { createMcpExpressApp, type CreateMcpExpressAppOptions } from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, type McpHttpHandler } from '@modelcontextprotocol/server';
import type { Express } from 'express';
import type { Logger } from 'pino';
import type { EnvConfig } from '../config/env.js';
import { createMcpApiKeyAuth } from '../middleware/auth.js';
import { createErrorHandler, notFoundHandler } from '../middleware/error-handler.js';
import type { WorkorioApiClient } from '../services/workorio-api.js';
import { PENDING_WORKORIO_TOOLS } from '../tools/index.js';
import { createWorkorioMcpServer } from './mcp-server.js';

export interface AppDependencies {
  env: EnvConfig;
  logger: Logger;
  workorioApi: WorkorioApiClient;
}

export interface CreatedApp {
  app: Express;
  mcpHandler: McpHttpHandler;
}

export function createApp({ env, logger, workorioApi }: AppDependencies): CreatedApp {
  const expressOptions: CreateMcpExpressAppOptions = {
    host: env.HOST,
    ...(env.ALLOWED_HOSTS.length > 0 ? { allowedHosts: env.ALLOWED_HOSTS } : {}),
    ...(env.ALLOWED_ORIGINS.length > 0 ? { allowedOrigins: env.ALLOWED_ORIGINS } : {}),
  };

  const app = createMcpExpressApp(expressOptions);

  const mcpHandler = createMcpHandler(
    () => createWorkorioMcpServer({ workorioApi, logger }),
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

  const requireApiKey = createMcpApiKeyAuth(env.MCP_API_KEY, logger);

  app.get('/health', (_req, res) => {
    const apiStatus = workorioApi.getStatus();
    res.status(200).json({
      status: 'ok',
      service: 'workorio-mcp',
      workorioConfigured: apiStatus.configured,
      pendingToolsCount: PENDING_WORKORIO_TOOLS.length,
    });
  });

  app.all('/mcp', requireApiKey, async (req, res, next) => {
    try {
      await nodeMcpHandler(req, res, req.body);
    } catch (error) {
      next(error);
    }
  });

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return { app, mcpHandler };
}
