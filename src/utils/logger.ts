import pino, { type Logger } from 'pino';
import { env } from '../config/env.js';

export function createLogger(level: string = env.LOG_LEVEL): Logger {
  return pino({
    name: 'workorio-mcp',
    level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers["x-api-key"]',
        'req.headers["x-mcp-api-key"]',
        'req.headers["x-tenant-id"]',
        'headers.authorization',
        'headers["x-api-key"]',
        'headers["x-mcp-api-key"]',
        'config.headers.Authorization',
        'config.headers.authorization',
        '*.token',
        '*.apiKey',
        '*.api_key',
        '*.password',
        '*.secret',
      ],
      censor: '[REDACTED]',
    },
  });
}

export const logger: Logger = createLogger();
