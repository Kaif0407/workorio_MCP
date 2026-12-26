import axios, { type AxiosInstance } from 'axios';
import type { Logger } from 'pino';

export interface WorkorioAuthConfig {
  baseUrl?: string | undefined;
  timeoutMs: number;
  authScheme: string;
}

export type WorkorioLoginResult =
  | {
      status: 'admin_authenticated';
      userId: number;
      name: string;
      email: string;
      roleId: number | null;
      roleName: string;
      tenantId: number;
      sanctumToken: string;
    }
  | {
      status: 'non_admin';
      userId: number;
      roleName: string;
      tenantId: number;
    }
  | {
      status: 'invalid_credentials';
    }
  | {
      status: 'upstream_error';
      message: string;
    };

export type WorkorioSessionCheckResult =
  | {
      status: 'active_admin';
      userId: number;
      name: string;
      email: string;
      roleName: string;
      tenantId: number;
    }
  | {
      status: 'non_admin' | 'disabled' | 'invalid_token';
      reason: string;
      roleName?: string | undefined;
    }
  | {
      status: 'upstream_unavailable';
      message: string;
    };

interface LaravelLoginPayload {
  success?: boolean;
  message?: string;
  data?: {
    id?: unknown;
    name?: unknown;
    email?: unknown;
    role_id?: unknown;
    role_name?: unknown;
    tenant_id?: unknown;
    token?: unknown;
  };
}

interface LaravelAuthMePayload {
  success?: boolean;
  message?: string;
  data?: {
    id?: unknown;
    name?: unknown;
    email?: unknown;
    role_id?: unknown;
    role_name?: unknown;
    is_login?: unknown;
    tenant_id?: unknown;
  };
}

export function isAdminRoleName(roleName: unknown): roleName is string {
  return typeof roleName === 'string' && roleName.trim().toLowerCase() === 'admin';
}

export class WorkorioAuthService {
  private readonly client: AxiosInstance | undefined;
  private readonly authScheme: string;
  private readonly logger: Logger;

  constructor(
    config: WorkorioAuthConfig,
    logger: Logger,
    customAxiosInstance?: AxiosInstance
  ) {
    this.authScheme = config.authScheme.trim() || 'Bearer';
    this.logger = logger;

    const normalizedBaseUrl = config.baseUrl?.trim().replace(/\/+$/, '');
    if (customAxiosInstance) {
      this.client = customAxiosInstance;
    } else if (normalizedBaseUrl) {
      this.client = axios.create({
        baseURL: normalizedBaseUrl,
        timeout: config.timeoutMs,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
      });
    }
  }

  public isConfigured(): boolean {
    return this.client !== undefined;
  }

  public async authenticateAdmin(loginId: string, password: string): Promise<WorkorioLoginResult> {
    if (!this.client) {
      return {
        status: 'upstream_error',
        message: 'Workorio API base URL is not configured on the MCP server.',
      };
    }

    try {
      const response = await this.client.post<LaravelLoginPayload>('/login', {
        login_id: loginId,
        password,
      });

      const payload = response.data;
      const data = payload?.data;
      if (!payload?.success || !data) {
        return { status: 'invalid_credentials' };
      }

      const userId = typeof data.id === 'number' ? data.id : Number(data.id);
      const tenantId = typeof data.tenant_id === 'number' ? data.tenant_id : Number(data.tenant_id);
      const sanctumToken = typeof data.token === 'string' ? data.token.trim() : '';
      const roleId =
        typeof data.role_id === 'number'
          ? data.role_id
          : data.role_id !== null && data.role_id !== undefined && Number.isFinite(Number(data.role_id))
            ? Number(data.role_id)
            : null;
      const roleName = typeof data.role_name === 'string' ? data.role_name.trim() : '';

      if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(tenantId) || tenantId <= 0 || !sanctumToken) {
        this.logger.warn(
          { hasUserId: Number.isInteger(userId), hasTenantId: Number.isInteger(tenantId) },
          'Incomplete user data returned by Workorio login API'
        );
        return {
          status: 'upstream_error',
          message: 'Workorio authentication response was incomplete.',
        };
      }

      if (!isAdminRoleName(roleName)) {
        // Cleanly revoke the non-admin Sanctum token so no orphan token remains in Laravel
        await this.revokeToken(sanctumToken, tenantId);
        return {
          status: 'non_admin',
          userId,
          roleName: roleName || 'unknown',
          tenantId,
        };
      }

      return {
        status: 'admin_authenticated',
        userId,
        name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : 'Admin',
        email: typeof data.email === 'string' ? data.email.trim() : '',
        roleId,
        roleName,
        tenantId,
        sanctumToken,
      };
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const status = error.response?.status;
        if (status === 401 || status === 422) {
          return { status: 'invalid_credentials' };
        }
        this.logger.warn(
          { status, code: error.code },
          'Workorio login request failed'
        );
        return {
          status: 'upstream_error',
          message: 'Unable to verify credentials with Workorio.',
        };
      }
      this.logger.warn(
        { errorMessage: error instanceof Error ? error.message : String(error) },
        'Unexpected error calling Workorio login'
      );
      return {
        status: 'upstream_error',
        message: 'Unable to verify credentials with Workorio.',
      };
    }
  }

  public async verifyAdminSession(
    sanctumToken: string,
    expectedTenantId: number,
    expectedUserId?: number
  ): Promise<WorkorioSessionCheckResult> {
    if (!this.client) {
      return {
        status: 'upstream_unavailable',
        message: 'Workorio API base URL is not configured.',
      };
    }

    const headers = {
      Authorization: `${this.authScheme} ${sanctumToken}`,
      'X-Tenant-ID': String(expectedTenantId),
    };

    try {
      const response = await this.client.get<LaravelAuthMePayload>('/auth/me', { headers });

      const data = response.data?.data;
      if (!response.data?.success || !data) {
        return {
          status: 'invalid_token',
          reason: 'Workorio session validation returned no user record.',
        };
      }

      const userId = typeof data.id === 'number' ? data.id : Number(data.id);
      const isLoginRaw = data.is_login;
      const isLoginAllowed =
        isLoginRaw === undefined || isLoginRaw === null
          ? true
          : isLoginRaw === 1 || isLoginRaw === true || isLoginRaw === '1';

      if (!isLoginAllowed) {
        return {
          status: 'disabled',
          reason: 'Workorio account is disabled.',
        };
      }

      const roleName = typeof data.role_name === 'string' ? data.role_name.trim() : '';
      if (!isAdminRoleName(roleName)) {
        return {
          status: 'non_admin',
          reason: 'Workorio administrator role is required.',
          roleName: roleName || 'unknown',
        };
      }

      const returnedTenantId =
        data.tenant_id !== undefined && data.tenant_id !== null
          ? Number(data.tenant_id)
          : expectedTenantId;
      if (!Number.isInteger(userId) || userId <= 0 || returnedTenantId !== expectedTenantId) {
        return {
          status: 'invalid_token',
          reason: 'Tenant verification mismatch.',
        };
      }

      return {
        status: 'active_admin',
        userId,
        name: typeof data.name === 'string' ? data.name : 'Admin',
        email: typeof data.email === 'string' ? data.email : '',
        roleName,
        tenantId: expectedTenantId,
      };
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const status = error.response?.status;
        if (status === 401) {
          return {
            status: 'invalid_token',
            reason: 'Workorio token is expired or revoked.',
          };
        }
        if (status === 403) {
          return {
            status: 'disabled',
            reason: 'Workorio account access is disabled or denied.',
          };
        }
        if (status === 404 && expectedUserId !== undefined) {
          return this.verifySessionViaMenusFallback(headers, expectedTenantId, expectedUserId);
        }
        this.logger.warn(
          { status, code: error.code },
          'Workorio /auth/me verification encountered an upstream error'
        );
        return {
          status: 'upstream_unavailable',
          message: 'Unable to reach Workorio authorization check.',
        };
      }
      this.logger.warn(
        { errorMessage: error instanceof Error ? error.message : String(error) },
        'Unexpected error during Workorio session check'
      );
      return {
        status: 'upstream_unavailable',
        message: 'Unable to reach Workorio authorization check.',
      };
    }
  }

  private async verifySessionViaMenusFallback(
    headers: Record<string, string>,
    expectedTenantId: number,
    expectedUserId: number
  ): Promise<WorkorioSessionCheckResult> {
    if (!this.client) {
      return {
        status: 'upstream_unavailable',
        message: 'Workorio API base URL is not configured.',
      };
    }

    try {
      const response = await this.client.get<{ success?: boolean }>('/menus', { headers });
      if (!response.data?.success) {
        return {
          status: 'invalid_token',
          reason: 'Workorio session validation failed.',
        };
      }

      return {
        status: 'active_admin',
        userId: expectedUserId,
        name: 'Admin',
        email: '',
        roleName: 'admin',
        tenantId: expectedTenantId,
      };
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const status = error.response?.status;
        if (status === 401) {
          return {
            status: 'invalid_token',
            reason: 'Workorio token is expired or revoked.',
          };
        }
        if (status === 403) {
          return {
            status: 'disabled',
            reason: 'Workorio account access is disabled or denied.',
          };
        }
      }
      this.logger.warn(
        { errorMessage: error instanceof Error ? error.message : String(error) },
        'Workorio /menus fallback verification encountered an upstream error'
      );
      return {
        status: 'upstream_unavailable',
        message: 'Unable to reach Workorio authorization check.',
      };
    }
  }

  public async revokeToken(sanctumToken: string, tenantId: number): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.post(
        '/logout',
        {},
        {
          headers: {
            Authorization: `${this.authScheme} ${sanctumToken}`,
            'X-Tenant-ID': String(tenantId),
          },
        }
      );
    } catch (error) {
      this.logger.debug(
        { errorMessage: error instanceof Error ? error.message : String(error) },
        'Best-effort Workorio token revocation failed'
      );
    }
  }
}
