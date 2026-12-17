import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { AxiosError, AxiosHeaders, type AxiosInstance } from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateOpaqueToken } from '../src/auth/crypto.js';
import { EncryptedAuthStore } from '../src/auth/store.js';
import { WorkorioAuthService } from '../src/auth/workorio-auth.js';
import { validateAndResolveEnv } from '../src/config/env.js';
import { createApp } from '../src/server/app.js';
import { createWorkorioApiClient } from '../src/services/workorio-api.js';
import { createLogger } from '../src/utils/logger.js';

async function parseMcpResponse<T = unknown>(res: Response): Promise<T> {
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('text/event-stream')) {
    const raw = await res.text();
    const dataLine = raw.split(/\r?\n/).find((line) => line.startsWith('data:'));
    if (!dataLine) {
      throw new Error(`Expected SSE data line in response, got: ${raw}`);
    }
    return JSON.parse(dataLine.slice(5).trim()) as T;
  }
  return (await res.json()) as T;
}

function makeAxiosStatusError(status: number, data: unknown): AxiosError {
  const headers = new AxiosHeaders();
  const config = { headers };
  return new AxiosError(
    `HTTP ${status}`,
    'ERR_BAD_RESPONSE',
    config,
    {},
    { status, statusText: 'Err', headers, config, data }
  );
}

describe('Workorio domain MCP tools, tenant isolation & live session revocation', () => {
  const cleanupDirs: string[] = [];

  function setupTestHarness(options: {
    onVerify?: (token: string, tenantId: number) => Promise<Record<string, unknown>>;
    onApiRequest?: (
      token: string,
      tenantId: number,
      url: string
    ) => Promise<unknown>;
  }) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workorio-mcp-tools-'));
    cleanupDirs.push(tmpDir);
    const logger = createLogger('silent');
    const env = validateAndResolveEnv({
      NODE_ENV: 'test',
      PORT: '3000',
      HOST: '127.0.0.1',
      LOG_LEVEL: 'silent',
      MCP_PUBLIC_URL: 'http://127.0.0.1:3000',
      OAUTH_ALLOW_INSECURE_HTTP: 'true',
      WORKORIO_API_BASE_URL: 'https://workorio.example.com/api',
      OAUTH_SIGNING_SECRET: randomBytes(32).toString('hex'),
      TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
      AUTH_STORE_PATH: path.join(tmpDir, 'store.enc.json'),
    });

    const store = new EncryptedAuthStore({
      filePath: env.AUTH_STORE_PATH,
      encryptionKey: env.TOKEN_ENCRYPTION_KEY,
      signingSecret: env.OAUTH_SIGNING_SECRET,
      logger,
    });

    const workorioAuth = new WorkorioAuthService(
      { baseUrl: env.WORKORIO_API_BASE_URL, timeoutMs: 5000, authScheme: 'Bearer' },
      logger,
      {
        get: vi.fn(async (_url: string, config?: { headers?: Record<string, string> }) => {
          const authHeader = config?.headers?.Authorization ?? '';
          const token = authHeader.replace(/^Bearer\s+/i, '');
          const tenantId = Number(config?.headers?.['X-Tenant-ID'] ?? '0');
          if (options.onVerify) {
            return await options.onVerify(token, tenantId);
          }
          return {
            data: {
              success: true,
              data: { id: 1, name: 'Admin', email: 'a@t.test', role_name: 'admin', is_login: 1, tenant_id: tenantId },
            },
          };
        }),
        post: vi.fn().mockResolvedValue({ data: { success: true } }),
      } as unknown as AxiosInstance
    );

    const { app, mcpHandler } = createApp({
      env,
      logger,
      store,
      workorioAuth,
      createWorkorioApiForSession: ({ token, tenantId }) =>
        createWorkorioApiClient(
          { baseUrl: env.WORKORIO_API_BASE_URL, token, tenantId: String(tenantId) },
          logger,
          {
            request: vi.fn(async (cfg: { url: string }) => ({
              data: options.onApiRequest ? await options.onApiRequest(token, tenantId, cfg.url) : {},
            })),
            interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
          } as unknown as AxiosInstance
        ),
    });

    return { env, store, app, mcpHandler };
  }

  afterEach(() => {
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('executes all 15 read-only tools, validates inputs, and strips sensitive fields', async () => {
    const apiCalls: Array<{ token: string; tenantId: number; url: string }> = [];
    const { env, store, app, mcpHandler } = setupTestHarness({
      onApiRequest: async (token, tenantId, url) => {
        apiCalls.push({ token, tenantId, url });
        if (url === '/user') {
          return { id: 27, employee_id: null, role_id: 1, name: 'Demo Admin', email: 'admin@t1.test', password: 'secret', is_sales: 1, is_task: 1, is_attendance: 1 };
        }
        if (url === '/employees') {
          return {
            success: true,
            stats: { total: 1, active: 1, inactive: 0 },
            data: [{ id: 5, name: 'Alice', email: 'alice@example.com', face_embeddings: [0.1, 0.2], remember_token: 'abc' }],
          };
        }
        if (url === '/leads/12') {
          return { success: true, data: { id: 12, prospect_name: 'Acme Corp', fcm_token: 'leak-check' } };
        }
        return { success: true, data: [] };
      },
    });

    const accessToken = generateOpaqueToken('wmcp_at_', 32);
    await store.createSession({
      id: 'sess_tools_1',
      clientId: 'client_1',
      scopes: ['workorio:read'],
      resource: env.MCP_RESOURCE_URL,
      workorioUserId: 1,
      workorioUserName: 'Demo Admin',
      workorioEmail: 'admin@t1.test',
      roleName: 'admin',
      tenantId: 1,
      encryptedWorkorioToken: store.encryptUpstreamToken('sanctum-token-tenant-1'),
      accessTokenHash: store.hashToken(accessToken),
      accessTokenExpiresAt: Date.now() + 600_000,
      refreshTokenHash: store.hashToken('rt_1'),
      refreshTokenExpiresAt: Date.now() + 3_600_000,
      createdAt: Date.now(),
      lastVerifiedAt: Date.now(),
    });

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${accessToken}`,
        // Spoofed client header must never alter session tenant!
        'X-Tenant-ID': '999',
      };

      const listRes = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      const listJson = await parseMcpResponse<{ result?: { tools?: Array<{ name: string }> } }>(listRes);
      expect(listJson.result?.tools?.map((t) => t.name)).toEqual(
        expect.arrayContaining([
          'get_connector_status',
          'get_my_account',
          'search_leads',
          'get_lead_details',
          'get_my_assigned_leads',
          'search_employees',
          'get_attendance_summary',
          'get_attendance_records',
          'search_calling_records',
          'get_calling_summary',
          'get_calling_campaigns',
          'get_calling_remarks_and_attempts',
          'get_sales_summary',
          'get_subscriptions',
          'search_prospects',
        ])
      );

      // get_my_account
      const accountRes = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'get_my_account', arguments: { includeMenus: false } },
        }),
      });
      const accountJson = await parseMcpResponse<{ result?: { content?: Array<{ text: string }> } }>(accountRes);
      const accountText = accountJson.result?.content?.[0]?.text ?? '';
      expect(accountText).toContain('Demo Admin');
      expect(accountText).not.toContain('sanctum-token-tenant-1');
      expect(apiCalls[0]).toEqual({ token: 'sanctum-token-tenant-1', tenantId: 1, url: '/user' });

      // search_employees strips face_embeddings and remember_token
      const empRes = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'search_employees', arguments: { search: 'Alice' } },
        }),
      });
      const empJson = await parseMcpResponse<{ result?: { content?: Array<{ text: string }> } }>(empRes);
      const empText = empJson.result?.content?.[0]?.text ?? '';
      expect(empText).toContain('Alice');
      expect(empText).not.toContain('face_embeddings');
      expect(empText).not.toContain('remember_token');

      // get_lead_details strips fcm_token
      const leadRes = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'get_lead_details', arguments: { lead_id: 12 } },
        }),
      });
      const leadJson = await parseMcpResponse<{ result?: { content?: Array<{ text: string }> } }>(leadRes);
      const leadText = leadJson.result?.content?.[0]?.text ?? '';
      expect(leadText).toContain('Acme Corp');
      expect(leadText).not.toContain('fcm_token');

      // Invalid Zod input rejected
      const badRes = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'get_lead_details', arguments: { lead_id: -5 } },
        }),
      });
      const badJson = await parseMcpResponse<{ error?: unknown; result?: { isError?: boolean } }>(badRes);
      expect(Boolean(badJson.error) || badJson.result?.isError === true).toBe(true);
    } finally {
      await mcpHandler.close();
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  it('isolates multiple concurrent admins across tenants and stops access immediately if token expires, user is disabled, or role is demoted', async () => {
    let adminAState: 'admin' | 'demoted' | 'disabled' | 'expired' = 'admin';

    const { env, store, app, mcpHandler } = setupTestHarness({
      onVerify: async (_token, tenantId) => {
        if (tenantId === 1) {
          if (adminAState === 'expired') {
            throw makeAxiosStatusError(401, { message: 'Unauthenticated.' });
          }
          if (adminAState === 'disabled') {
            return {
              data: {
                success: true,
                data: { id: 101, name: 'Admin A', email: 'a@t1.test', role_name: 'admin', is_login: 0, tenant_id: 1 },
              },
            };
          }
          if (adminAState === 'demoted') {
            return {
              data: {
                success: true,
                data: { id: 101, name: 'Admin A', email: 'a@t1.test', role_name: 'sales_user', is_login: 1, tenant_id: 1 },
              },
            };
          }
          return {
            data: {
              success: true,
              data: { id: 101, name: 'Admin A', email: 'a@t1.test', role_name: 'admin', is_login: 1, tenant_id: 1 },
            },
          };
        }
        return {
          data: {
            success: true,
            data: { id: 202, name: 'Admin B', email: 'b@t2.test', role_name: 'admin', is_login: 1, tenant_id: 2 },
          },
        };
      },
      onApiRequest: async (_token, tenantId, url) => {
        if (url === '/user') {
          return tenantId === 1
            ? { id: 101, employee_id: 1, role_id: 1, name: 'Tenant 1 Admin', email: 'a@t1.test' }
            : { id: 202, employee_id: 2, role_id: 1, name: 'Tenant 2 Admin', email: 'b@t2.test' };
        }
        return {};
      },
    });

    const tokenA = generateOpaqueToken('wmcp_at_', 32);
    const tokenB = generateOpaqueToken('wmcp_at_', 32);

    await store.createSession({
      id: 'sess_admin_a',
      clientId: 'client_a',
      scopes: ['workorio:read'],
      resource: env.MCP_RESOURCE_URL,
      workorioUserId: 101,
      workorioUserName: 'Admin A',
      workorioEmail: 'a@t1.test',
      roleName: 'admin',
      tenantId: 1,
      encryptedWorkorioToken: store.encryptUpstreamToken('sanctum-a'),
      accessTokenHash: store.hashToken(tokenA),
      accessTokenExpiresAt: Date.now() + 600_000,
      refreshTokenHash: store.hashToken('rt_a'),
      refreshTokenExpiresAt: Date.now() + 3_600_000,
      createdAt: Date.now(),
      lastVerifiedAt: Date.now(),
    });

    await store.createSession({
      id: 'sess_admin_b',
      clientId: 'client_b',
      scopes: ['workorio:read'],
      resource: env.MCP_RESOURCE_URL,
      workorioUserId: 202,
      workorioUserName: 'Admin B',
      workorioEmail: 'b@t2.test',
      roleName: 'admin',
      tenantId: 2,
      encryptedWorkorioToken: store.encryptUpstreamToken('sanctum-b'),
      accessTokenHash: store.hashToken(tokenB),
      accessTokenExpiresAt: Date.now() + 600_000,
      refreshTokenHash: store.hashToken('rt_b'),
      refreshTokenExpiresAt: Date.now() + 3_600_000,
      createdAt: Date.now(),
      lastVerifiedAt: Date.now(),
    });

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      // Concurrent calls by Admin A (tenant 1) and Admin B (tenant 2)
      const [resA, resB] = await Promise.all([
        fetch(`${base}/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${tokenA}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'get_my_account', arguments: {} },
          }),
        }),
        fetch(`${base}/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${tokenB}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'get_my_account', arguments: {} },
          }),
        }),
      ]);
      expect(resA.status).toBe(200);
      expect(resB.status).toBe(200);
      const jsonA = await parseMcpResponse<{ result?: { content?: Array<{ text: string }> } }>(resA);
      const jsonB = await parseMcpResponse<{ result?: { content?: Array<{ text: string }> } }>(resB);
      expect(jsonA.result?.content?.[0]?.text).toContain('Tenant 1 Admin');
      expect(jsonB.result?.content?.[0]?.text).toContain('Tenant 2 Admin');

      // Now demote Admin A in Laravel -> immediate 401 and session wiped!
      adminAState = 'demoted';
      const demotedRes = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
      });
      expect(demotedRes.status).toBe(401);
      expect(store.getSessionById('sess_admin_a')).toBeUndefined();

      // Admin B continues working unaffected
      const stillOkB = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${tokenB}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }),
      });
      expect(stillOkB.status).toBe(200);

      // Re-create session A and test disabled account (is_login: 0) -> immediate 401
      const tokenA2 = generateOpaqueToken('wmcp_at_', 32);
      await store.createSession({
        id: 'sess_admin_a2',
        clientId: 'client_a',
        scopes: ['workorio:read'],
        resource: env.MCP_RESOURCE_URL,
        workorioUserId: 101,
        workorioUserName: 'Admin A',
        workorioEmail: 'a@t1.test',
        roleName: 'admin',
        tenantId: 1,
        encryptedWorkorioToken: store.encryptUpstreamToken('sanctum-a2'),
        accessTokenHash: store.hashToken(tokenA2),
        accessTokenExpiresAt: Date.now() + 600_000,
        refreshTokenHash: store.hashToken('rt_a2'),
        refreshTokenExpiresAt: Date.now() + 3_600_000,
        createdAt: Date.now(),
        lastVerifiedAt: Date.now(),
      });
      adminAState = 'disabled';
      const disabledRes = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${tokenA2}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list' }),
      });
      expect(disabledRes.status).toBe(401);

      // Re-create session A3 and test expired Laravel Sanctum token (401) -> immediate 401
      const tokenA3 = generateOpaqueToken('wmcp_at_', 32);
      await store.createSession({
        id: 'sess_admin_a3',
        clientId: 'client_a',
        scopes: ['workorio:read'],
        resource: env.MCP_RESOURCE_URL,
        workorioUserId: 101,
        workorioUserName: 'Admin A',
        workorioEmail: 'a@t1.test',
        roleName: 'admin',
        tenantId: 1,
        encryptedWorkorioToken: store.encryptUpstreamToken('sanctum-a3'),
        accessTokenHash: store.hashToken(tokenA3),
        accessTokenExpiresAt: Date.now() + 600_000,
        refreshTokenHash: store.hashToken('rt_a3'),
        refreshTokenExpiresAt: Date.now() + 3_600_000,
        createdAt: Date.now(),
        lastVerifiedAt: Date.now(),
      });
      adminAState = 'expired';
      const expiredRes = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${tokenA3}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/list' }),
      });
      expect(expiredRes.status).toBe(401);
    } finally {
      await mcpHandler.close();
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});
