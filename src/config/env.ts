import { randomBytes } from 'node:crypto';
import 'dotenv/config';
import { z } from 'zod';

const optionalNonEmptyUrl = z
  .string()
  .trim()
  .transform((val) => val || undefined)
  .refine(
    (val) => {
      if (!val) return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Must be a valid http:// or https:// URL' }
  );

const csvList = z
  .string()
  .optional()
  .default('')
  .transform((val) =>
    val
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  );

const booleanFlag = (defaultValue: string) =>
  z
    .string()
    .optional()
    .default(defaultValue)
    .transform((val) => !['false', '0', 'no', 'off'].includes(val.trim().toLowerCase()));

export const rawEnvSchema = z.object({
  PORT: z.coerce.number().int().positive().max(65535).default(3000),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  MCP_PUBLIC_URL: optionalNonEmptyUrl.optional(),
  ALLOWED_HOSTS: csvList,
  ALLOWED_ORIGINS: csvList,
  ALLOWED_REDIRECT_URIS: csvList,
  ALLOW_CLOUDFLARE_QUICK_TUNNEL: booleanFlag('false'),
  OAUTH_ALLOW_INSECURE_HTTP: booleanFlag('false'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  // Workorio upstream Laravel REST API
  WORKORIO_API_BASE_URL: optionalNonEmptyUrl.optional(),
  WORKORIO_AUTH_SCHEME: z.string().trim().min(1).default('Bearer'),
  WORKORIO_API_TIMEOUT_MS: z.coerce.number().int().positive().max(60000).default(10000),
  WORKORIO_API_MAX_RETRIES: z.coerce.number().int().min(0).max(3).default(1),

  // OAuth 2.1 + PKCE security configuration
  OAUTH_SIGNING_SECRET: z.string().trim().optional().default(''),
  TOKEN_ENCRYPTION_KEY: z.string().trim().optional().default(''),
  OAUTH_CODE_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
  OAUTH_ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
  OAUTH_REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().min(300).max(2592000).default(604800),
  AUTH_STORE_PATH: z.string().trim().min(1).default('./data/auth-store.enc.json'),

  // Optional static OAuth client (in addition to Dynamic Client Registration)
  OAUTH_STATIC_CLIENT_ID: z.string().trim().optional().default(''),
  OAUTH_STATIC_CLIENT_SECRET: z.string().trim().optional().default(''),

  // Rate limiting
  LOGIN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(86400000).default(900000),
  LOGIN_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(10),
  MCP_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(3600000).default(60000),
  MCP_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).max(5000).default(120),
});

export type RawEnvConfig = z.infer<typeof rawEnvSchema>;

export interface EnvConfig extends RawEnvConfig {
  OAUTH_SIGNING_SECRET: string;
  TOKEN_ENCRYPTION_KEY: string;
  PUBLIC_ORIGIN: string;
  MCP_RESOURCE_URL: string;
}

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function isValidHexOrBase64Key32(key: string): boolean {
  if (/^[0-9a-fA-F]{64}$/.test(key)) {
    return true;
  }
  try {
    const buf = Buffer.from(key, 'base64');
    return buf.length === 32;
  } catch {
    return false;
  }
}

export function validateAndResolveEnv(
  source: Record<string, string | undefined> = process.env
): EnvConfig {
  const parsed = rawEnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new Error(
      `Invalid environment configuration: ${JSON.stringify(parsed.error.flatten().fieldErrors)}`
    );
  }

  const data = parsed.data;
  const isProd = data.NODE_ENV === 'production';

  if (isProd) {
    if (!data.WORKORIO_API_BASE_URL) {
      throw new Error('WORKORIO_API_BASE_URL is required in production.');
    }
    if (!data.MCP_PUBLIC_URL) {
      throw new Error('MCP_PUBLIC_URL is required in production and must use https://.');
    }
    const publicParsed = new URL(data.MCP_PUBLIC_URL);
    if (publicParsed.protocol !== 'https:') {
      throw new Error('MCP_PUBLIC_URL must use https:// in production.');
    }
    if (LOCALHOST_HOSTNAMES.has(publicParsed.hostname.toLowerCase())) {
      throw new Error('MCP_PUBLIC_URL cannot point to localhost in production.');
    }
    if (data.OAUTH_ALLOW_INSECURE_HTTP) {
      throw new Error('OAUTH_ALLOW_INSECURE_HTTP cannot be enabled in production.');
    }
    if (data.ALLOW_CLOUDFLARE_QUICK_TUNNEL) {
      throw new Error('ALLOW_CLOUDFLARE_QUICK_TUNNEL cannot be enabled in production.');
    }
    if (data.OAUTH_SIGNING_SECRET.length < 32) {
      throw new Error('OAUTH_SIGNING_SECRET must be at least 32 characters in production.');
    }
    if (!isValidHexOrBase64Key32(data.TOKEN_ENCRYPTION_KEY)) {
      throw new Error(
        'TOKEN_ENCRYPTION_KEY must be a 64-char hex or base64-encoded 32-byte key in production.'
      );
    }
  } else {
    if (data.OAUTH_SIGNING_SECRET.length > 0 && data.OAUTH_SIGNING_SECRET.length < 32) {
      throw new Error('OAUTH_SIGNING_SECRET must be at least 32 characters when provided.');
    }
    if (data.TOKEN_ENCRYPTION_KEY.length > 0 && !isValidHexOrBase64Key32(data.TOKEN_ENCRYPTION_KEY)) {
      throw new Error(
        'TOKEN_ENCRYPTION_KEY must be a 64-char hex or base64-encoded 32-byte key when provided.'
      );
    }
  }

  const signingSecret =
    data.OAUTH_SIGNING_SECRET.length >= 32
      ? data.OAUTH_SIGNING_SECRET
      : randomBytes(32).toString('hex');

  const encryptionKey = isValidHexOrBase64Key32(data.TOKEN_ENCRYPTION_KEY)
    ? data.TOKEN_ENCRYPTION_KEY
    : randomBytes(32).toString('hex');

  const defaultLocalHost =
    data.HOST === '0.0.0.0' || data.HOST === '::' ? '127.0.0.1' : data.HOST;
  const fallbackPublicUrl = `http://${defaultLocalHost}:${data.PORT}`;
  const rawPublic = (data.MCP_PUBLIC_URL ?? fallbackPublicUrl).replace(/\/+$/, '');
  const publicUrl = new URL(rawPublic);
  const publicOrigin = publicUrl.origin;
  const mcpResourceUrl = `${publicOrigin}/mcp`;

  return {
    ...data,
    OAUTH_SIGNING_SECRET: signingSecret,
    TOKEN_ENCRYPTION_KEY: encryptionKey,
    PUBLIC_ORIGIN: publicOrigin,
    MCP_RESOURCE_URL: mcpResourceUrl,
  };
}

export function loadEnv(source: Record<string, string | undefined> = process.env): EnvConfig {
  try {
    return validateAndResolveEnv(source);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

export const env: EnvConfig = loadEnv();
