import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function constantTimeEquals(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

function extractPresentedApiKey(req: Request): string | undefined {
  const apiKeyHeader = req.header('x-api-key') ?? req.header('x-mcp-api-key');
  if (apiKeyHeader && apiKeyHeader.trim().length > 0) {
    return apiKeyHeader.trim();
  }

  const authHeader = req.header('authorization');
  if (authHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match?.[1]) {
      return match[1].trim();
    }
  }

  return undefined;
}

export function createMcpApiKeyAuth(expectedApiKey: string, logger: Logger) {
  const configuredKey = expectedApiKey.trim();

  return (req: Request, res: Response, next: NextFunction): void => {
    if (configuredKey.length === 0) {
      logger.error({ path: req.path }, 'MCP_API_KEY is not configured; rejecting MCP request');
      res.status(503).json({
        jsonrpc: '2.0',
        error: {
          code: -32001,
          message: 'MCP server authentication is not configured.',
        },
        id: null,
      });
      return;
    }

    const presentedKey = extractPresentedApiKey(req);
    if (!presentedKey || !constantTimeEquals(presentedKey, configuredKey)) {
      logger.warn({ path: req.path, method: req.method }, 'Unauthorized MCP request rejected');
      res.status(401).json({
        jsonrpc: '2.0',
        error: {
          code: -32001,
          message: 'Unauthorized: valid MCP API key required.',
        },
        id: null,
      });
      return;
    }

    next();
  };
}
