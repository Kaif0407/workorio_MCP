import axios, { type AxiosInstance, type AxiosRequestConfig } from 'axios';
import type { Logger } from 'pino';
import { normalizeAxiosError, WorkorioApiError } from '../utils/errors.js';

const SENSITIVE_RESPONSE_KEYS = new Set([
  'password',
  'remember_token',
  'face_embeddings',
  'fcm_token',
  'two_factor_secret',
  'two_factor_recovery_codes',
  'plainTextToken',
  'sanctum_token',
  'api_token',
]);

export function sanitizeWorkorioData<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeWorkorioData(item)) as unknown as T;
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_RESPONSE_KEYS.has(key)) {
      continue;
    }
    result[key] = sanitizeWorkorioData(entry);
  }
  return result as T;
}

export interface WorkorioApiConfig {
  baseUrl?: string | undefined;
  tenantId?: string | undefined;
  token?: string | undefined;
  authScheme?: string | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
  defaultHeaders?: Record<string, string> | undefined;
}

export interface WorkorioRequestOptions {
  params?: Record<string, string | number | boolean | undefined> | undefined;
  headers?: Record<string, string> | undefined;
  timeoutMs?: number | undefined;
}

export interface WorkorioApiStatus {
  configured: boolean;
  hasBaseUrl: boolean;
  hasTenantId: boolean;
  hasToken: boolean;
  baseUrlHost?: string | undefined;
  timeoutMs: number;
}

export class WorkorioApiClient {
  private readonly client: AxiosInstance;
  private readonly logger: Logger;
  private readonly baseUrl?: string | undefined;
  private readonly hasTenantId: boolean;
  private readonly hasToken: boolean;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(
    config: WorkorioApiConfig,
    logger: Logger,
    customAxiosInstance?: AxiosInstance
  ) {
    this.logger = logger;
    this.baseUrl = config.baseUrl?.replace(/\/+$/, '');
    const tenantId = config.tenantId?.trim() ?? '';
    this.hasTenantId = tenantId.length > 0;
    const token = config.token?.trim() ?? '';
    this.hasToken = token.length > 0;
    this.timeoutMs = config.timeoutMs ?? 10_000;
    this.maxRetries = Math.max(0, Math.min(3, config.maxRetries ?? 1));
    const authScheme = config.authScheme?.trim() || 'Bearer';

    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(config.defaultHeaders ?? {}),
    };

    if (this.hasTenantId) {
      headers['X-Tenant-ID'] = tenantId;
    }

    if (this.hasToken) {
      headers.Authorization = `${authScheme} ${token}`;
    }

    this.client =
      customAxiosInstance ??
      axios.create({
        ...(this.baseUrl ? { baseURL: this.baseUrl } : {}),
        timeout: this.timeoutMs,
        headers,
      });

    this.attachSafeLoggingInterceptors();
  }

  public isConfigured(): boolean {
    return Boolean(this.baseUrl && this.hasTenantId && this.hasToken);
  }

  public getStatus(): WorkorioApiStatus {
    let baseUrlHost: string | undefined;
    if (this.baseUrl) {
      try {
        baseUrlHost = new URL(this.baseUrl).host;
      } catch {
        baseUrlHost = undefined;
      }
    }

    return {
      configured: this.isConfigured(),
      hasBaseUrl: Boolean(this.baseUrl),
      hasTenantId: this.hasTenantId,
      hasToken: this.hasToken,
      ...(baseUrlHost ? { baseUrlHost } : {}),
      timeoutMs: this.timeoutMs,
    };
  }

  public async get<TResponse = unknown>(
    path: string,
    options?: WorkorioRequestOptions
  ): Promise<TResponse> {
    this.assertConfigured();

    const requestConfig: AxiosRequestConfig = {
      method: 'GET',
      url: path,
      ...(options?.params ? { params: this.cleanParams(options.params) } : {}),
      ...(options?.headers ? { headers: options.headers } : {}),
      ...(options?.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
    };

    let attempt = 0;
    while (true) {
      try {
        const response = await this.client.request<TResponse>(requestConfig);
        return sanitizeWorkorioData(response.data);
      } catch (error) {
        const normalized = normalizeAxiosError(error);
        const canRetry = normalized.retryable && attempt < this.maxRetries;

        if (canRetry) {
          attempt += 1;
          this.logger.warn(
            {
              method: 'GET',
              path,
              attempt,
              code: normalized.code,
              statusCode: normalized.statusCode,
            },
            'Retrying transient Workorio GET request'
          );
          await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
          continue;
        }

        this.logger.warn(
          {
            method: 'GET',
            path,
            code: normalized.code,
            statusCode: normalized.statusCode,
            retryable: normalized.retryable,
          },
          'Workorio API request failed'
        );
        throw normalized;
      }
    }
  }

  private assertConfigured(): void {
    if (!this.baseUrl) {
      throw new WorkorioApiError(
        'WORKORIO_API_BASE_URL is not configured on the MCP server.',
        {
          code: 'WORKORIO_NOT_CONFIGURED',
          statusCode: 503,
          retryable: false,
        }
      );
    }

    if (!this.hasTenantId) {
      throw new WorkorioApiError(
        'Authenticated tenant context is not configured for this session.',
        {
          code: 'WORKORIO_NOT_CONFIGURED',
          statusCode: 503,
          retryable: false,
        }
      );
    }

    if (!this.hasToken) {
      throw new WorkorioApiError(
        'Authenticated Workorio token is not configured for this session.',
        {
          code: 'WORKORIO_NOT_CONFIGURED',
          statusCode: 503,
          retryable: false,
        }
      );
    }
  }

  private cleanParams(
    params: Record<string, string | number | boolean | undefined>
  ): Record<string, string | number | boolean> {
    const cleaned: Record<string, string | number | boolean> = {};
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        cleaned[key] = value;
      }
    }
    return cleaned;
  }

  private attachSafeLoggingInterceptors(): void {
    this.client.interceptors.request.use((config) => {
      this.logger.debug(
        {
          method: (config.method ?? 'GET').toUpperCase(),
          url: config.url,
        },
        'Calling Workorio API'
      );
      return config;
    });

    this.client.interceptors.response.use((response) => {
      this.logger.debug(
        {
          method: (response.config.method ?? 'GET').toUpperCase(),
          url: response.config.url,
          status: response.status,
        },
        'Workorio API response received'
      );
      return response;
    });
  }
}

export function createWorkorioApiClient(
  config: WorkorioApiConfig,
  logger: Logger,
  customAxiosInstance?: AxiosInstance
): WorkorioApiClient {
  return new WorkorioApiClient(config, logger, customAxiosInstance);
}
