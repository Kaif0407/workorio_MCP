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

export const envSchema = z.object({
  PORT: z.coerce.number().int().positive().max(65535).default(3000),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  ALLOWED_HOSTS: csvList,
  ALLOWED_ORIGINS: csvList,
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  MCP_API_KEY: z.string().trim().optional().default(''),
  WORKORIO_API_BASE_URL: optionalNonEmptyUrl.optional(),
  WORKORIO_TENANT_ID: z.string().trim().optional().default(''),
  WORKORIO_API_TOKEN: z.string().trim().optional().default(''),
  WORKORIO_AUTH_SCHEME: z.string().trim().min(1).default('Bearer'),
  WORKORIO_API_TIMEOUT_MS: z.coerce.number().int().positive().max(60000).default(10000),
});

export type EnvConfig = z.infer<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): EnvConfig {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
    process.exit(1);
  }
  return parsed.data;
}

export const env: EnvConfig = loadEnv();
