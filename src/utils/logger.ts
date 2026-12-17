import pino, { type Logger } from 'pino';
import { env } from '../config/env.js';

export function createLogger(level: string = env.LOG_LEVEL): Logger {
  return pino({
    name: 'workorio-mcp',
    level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-api-key"]',
        'req.headers["x-mcp-api-key"]',
        'req.headers["x-tenant-id"]',
        'headers.authorization',
        'headers.cookie',
        'headers["x-api-key"]',
        'headers["x-mcp-api-key"]',
        'config.headers.Authorization',
        'config.headers.authorization',
        '*.token',
        '*.access_token',
        '*.refresh_token',
        '*.sanctumToken',
        '*.workorioToken',
        '*.encryptedWorkorioToken',
        '*.apiKey',
        '*.api_key',
        '*.password',
        '*.secret',
        '*.client_secret',
        '*.code_verifier',
        '*.OAUTH_SIGNING_SECRET',
        '*.TOKEN_ENCRYPTION_KEY',
      ],
      censor: '[REDACTED]',
    },
  });
}

export const logger: Logger = createLogger();
