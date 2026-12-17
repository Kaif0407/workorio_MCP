import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { AxiosInstance } from 'axios';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { computePkceS256Challenge, generateOpaqueToken } from '../src/auth/crypto.js';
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

function httpRequestWithCustomHost(
  port: number,
  reqPath: string,
  method: 'GET' | 'POST',
  headers: Record<string, string>,
  body?: string
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, method, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            headers: res.headers,
          });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

describe('Workorio MCP Server (Streamable HTTP + OAuth 2.1 metadata & auth integration)', () => {
  const logger = createLogger('silent');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workorio-mcp-server-'));
  const signingSecret = randomBytes(32).toString('hex');
  const encKey = randomBytes(32).toString('hex');

  const testEnv = validateAndResolveEnv({
    PORT: '3000',
    HOST: '127.0.0.1',
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    MCP_PUBLIC_URL: 'http://127.0.0.1:3000',
    ALLOWED_HOSTS: 'mcp.workorio.test',
    OAUTH_ALLOW_INSECURE_HTTP: 'true',
    ALLOW_CLOUDFLARE_QUICK_TUNNEL: 'false',
    WORKORIO_API_BASE_URL: 'https://workorio.example.com/api',
    OAUTH_SIGNING_SECRET: signingSecret,
    TOKEN_ENCRYPTION_KEY: encKey,
    AUTH_STORE_PATH: path.join(tmpDir, 'store.enc.json'),
  });

  const store = new EncryptedAuthStore({
    filePath: testEnv.AUTH_STORE_PATH,
    encryptionKey: testEnv.TOKEN_ENCRYPTION_KEY,
    signingSecret: testEnv.OAUTH_SIGNING_SECRET,
    logger,
  });

  const getAuthMock = vi.fn();
  const workorioAuth = new WorkorioAuthService(
    { baseUrl: testEnv.WORKORIO_API_BASE_URL, timeoutMs: 5000, authScheme: 'Bearer' },
    logger,
    {
      get: getAuthMock,
      post: vi.fn().mockResolvedValue({ data: { success: true } }),
    } as unknown as AxiosInstance
  );

  const validBearerToken = generateOpaqueToken('wmcp_at_', 32);
  let baseUrl = '';
  let server: ReturnType<typeof app.listen>;

  const { app, mcpHandler } = createApp({
    env: testEnv,
    logger,
    store,
    workorioAuth,
    createWorkorioApiForSession: ({ token, tenantId }) =>
      createWorkorioApiClient(
        {
          baseUrl: testEnv.WORKORIO_API_BASE_URL,
          token,
          tenantId: String(tenantId),
        },
        logger,
        {
          request: vi.fn().mockResolvedValue({ data: { ok: true } }),
          interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
        } as unknown as AxiosInstance
      ),
  });

  beforeAll(async () => {
    await store.createSession({
      id: 'sess_integration_1',
      clientId: 'client_integration_1',
      scopes: ['workorio:read'],
      resource: testEnv.MCP_RESOURCE_URL,
      workorioUserId: 1,
      workorioUserName: 'Integration Admin',
      workorioEmail: 'admin@workorio.test',
      roleName: 'admin',
      tenantId: 1,
      encryptedWorkorioToken: store.encryptUpstreamToken('sanctum-integration-token'),
      accessTokenHash: store.hashToken(validBearerToken),
      accessTokenExpiresAt: Date.now() + 600_000,
      refreshTokenHash: store.hashToken('refresh_integration_1'),
      refreshTokenExpiresAt: Date.now() + 3_600_000,
      createdAt: Date.now(),
      lastVerifiedAt: Date.now(),
    });

    getAuthMock.mockResolvedValue({
      data: {
        success: true,
        data: {
          id: 1,
          name: 'Integration Admin',
          email: 'admin@workorio.test',
          role_name: 'admin',
          is_login: 1,
          tenant_id: 1,
        },
      },
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await mcpHandler.close();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves GET /health safely without leaking secrets or user data', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({
      status: 'ok',
      service: 'workorio-mcp',
      readOnlyMode: true,
      authMode: 'oauth2.1-pkce',
      workorioConfigured: true,
      pendingToolsCount: 2,
    });
  });

  it('exposes RFC 9728 and RFC 8414 OAuth discovery metadata endpoints', async () => {
    const prmRes = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`);
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as {
      resource: string;
      authorization_servers: string[];
      scopes_supported: string[];
    };
    expect(prm.resource).toBe('http://127.0.0.1:3000/mcp');
    expect(prm.authorization_servers).toContain('http://127.0.0.1:3000');
    expect(prm.scopes_supported).toContain('workorio:read');

    const asRes = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
    expect(asRes.status).toBe(200);
    const asMeta = (await asRes.json()) as {
      issuer: string;
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint: string;
      code_challenge_methods_supported: string[];
    };
    expect(asMeta.issuer).toBe('http://127.0.0.1:3000');
    expect(asMeta.authorization_endpoint).toBe('http://127.0.0.1:3000/oauth/authorize');
    expect(asMeta.token_endpoint).toBe('http://127.0.0.1:3000/oauth/token');
    expect(asMeta.registration_endpoint).toBe('http://127.0.0.1:3000/oauth/register');
    expect(asMeta.code_challenge_methods_supported).toContain('S256');
  });

  it('rejects unauthenticated and invalid Bearer /mcp requests with 401 and WWW-Authenticate', async () => {
    const noAuthRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(noAuthRes.status).toBe(401);
    const wwwAuth = noAuthRes.headers.get('www-authenticate') ?? '';
    expect(wwwAuth).toContain('Bearer');
    expect(wwwAuth).toContain('resource_metadata=');

    const badAuthRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer invalid_token_value',
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(badAuthRes.status).toBe(401);
  });

  it('rejects unknown Host headers and Cloudflare Quick Tunnels when disabled', async () => {
    const port = (server.address() as AddressInfo).port;

    const allowedHostRes = await httpRequestWithCustomHost(port, '/health', 'GET', {
      Host: 'mcp.workorio.test',
    });
    expect(allowedHostRes.status).toBe(200);

    const tunnelRes = await httpRequestWithCustomHost(port, '/health', 'GET', {
      Host: 'random-connector-123.trycloudflare.com',
    });
    expect(tunnelRes.status).toBe(403);

    const evilHostRes = await httpRequestWithCustomHost(port, '/health', 'GET', {
      Host: 'evil-rebinding.example.com',
    });
    expect(evilHostRes.status).toBe(403);
  });

  it('supports MCP initialize, tools/list, tools/call, and Zod validation with OAuth Bearer auth', async () => {
    const mcpHeaders = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${validBearerToken}`,
    };

    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'vitest-client', version: '1.0.0' },
        },
      }),
    });
    expect(initRes.status).toBe(200);
    const initJson = await parseMcpResponse<{ result?: { serverInfo?: { name?: string } } }>(initRes);
    expect(initJson.result?.serverInfo?.name).toBe('workorio-mcp');

    const listRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(listRes.status).toBe(200);
    const listJson = await parseMcpResponse<{
      result?: { tools?: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> };
    }>(listRes);
    const tools = listJson.result?.tools ?? [];
    expect(tools.length).toBe(15);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);

    const callRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'get_connector_status', arguments: { includePendingTools: true } },
      }),
    });
    expect(callRes.status).toBe(200);
    const callJson = await parseMcpResponse<{
      result?: { content?: Array<{ type: string; text: string }> };
    }>(callRes);
    const parsedPayload = JSON.parse(callJson.result?.content?.[0]?.text ?? '{}') as {
      pendingToolsCount: number;
      readOnlyMode: boolean;
      workorioApi: { configured: boolean };
    };
    expect(parsedPayload.pendingToolsCount).toBe(2);
    expect(parsedPayload.readOnlyMode).toBe(true);
    expect(parsedPayload.workorioApi.configured).toBe(true);
    expect(callJson.result?.content?.[0]?.text).not.toContain('sanctum-integration-token');

    const invalidCallRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'get_connector_status', arguments: { includePendingTools: 'invalid-bool' } },
      }),
    });
    expect(invalidCallRes.status).toBe(200);
    const invalidJson = await parseMcpResponse<{
      error?: { code: number };
      result?: { isError?: boolean };
    }>(invalidCallRes);
    expect(Boolean(invalidJson.error) || invalidJson.result?.isError === true).toBe(true);
  });

  it('enforces Origin header allowlist, handles Origin: null safely, allows missing Origin for server clients, and enforces HTTPS in production', async () => {
    const port = (server.address() as AddressInfo).port;

    // 1. Missing Origin header: allowed when Host is valid, and OAuth Bearer is still enforced on /mcp
    const missingOriginAuthed = await httpRequestWithCustomHost(
      port,
      '/mcp',
      'POST',
      {
        Host: `127.0.0.1:${port}`,
        Authorization: `Bearer ${validBearerToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/list' })
    );
    expect(missingOriginAuthed.status).toBe(200);

    // 2. Origin: null rejected with 403 on /mcp and POST OAuth endpoints, and never echoed in CORS
    const nullOriginMcp = await httpRequestWithCustomHost(
      port,
      '/mcp',
      'POST',
      {
        Host: `127.0.0.1:${port}`,
        Origin: 'null',
        Authorization: `Bearer ${validBearerToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/list' })
    );
    expect(nullOriginMcp.status).toBe(403);
    expect(nullOriginMcp.headers['access-control-allow-origin']).toBeUndefined();

    const nullOriginRegister = await httpRequestWithCustomHost(
      port,
      '/oauth/register',
      'POST',
      {
        Host: `127.0.0.1:${port}`,
        Origin: 'null',
        'Content-Type': 'application/json',
      },
      JSON.stringify({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] })
    );
    expect(nullOriginRegister.status).toBe(403);

    // Safe OAuth browser redirect GET /oauth/authorize and discovery GET with Origin: null work without CORS
    const nullOriginAuthorizeGet = await httpRequestWithCustomHost(
      port,
      '/oauth/authorize',
      'GET',
      {
        Host: `127.0.0.1:${port}`,
        Origin: 'null',
      }
    );
    expect(nullOriginAuthorizeGet.status).toBe(400); // Reaches OAuth handler (missing client_id), not blocked as Invalid Origin
    expect(nullOriginAuthorizeGet.headers['access-control-allow-origin']).toBeUndefined();

    const nullOriginMetadataGet = await httpRequestWithCustomHost(
      port,
      '/.well-known/oauth-authorization-server',
      'GET',
      {
        Host: `127.0.0.1:${port}`,
        Origin: 'null',
      }
    );
    expect(nullOriginMetadataGet.status).toBe(200);
    expect(nullOriginMetadataGet.headers['access-control-allow-origin']).not.toBe('null');

    // 3. Allowed Claude Origin passes and receives explicit CORS header
    const claudeOriginRes = await httpRequestWithCustomHost(
      port,
      '/mcp',
      'POST',
      {
        Host: `127.0.0.1:${port}`,
        Origin: 'https://claude.ai',
        Authorization: `Bearer ${validBearerToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'tools/list' })
    );
    expect(claudeOriginRes.status).toBe(200);
    expect(claudeOriginRes.headers['access-control-allow-origin']).toBe('https://claude.ai');

    // 4. Malicious Origin rejected with 403
    const evilOriginRes = await httpRequestWithCustomHost(
      port,
      '/mcp',
      'POST',
      {
        Host: `127.0.0.1:${port}`,
        Origin: 'https://evil-attacker.example',
        Authorization: `Bearer ${validBearerToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      JSON.stringify({ jsonrpc: '2.0', id: 13, method: 'tools/list' })
    );
    expect(evilOriginRes.status).toBe(403);
    expect(evilOriginRes.headers['access-control-allow-origin']).toBeUndefined();

    // 5. Production HTTPS requirement on /mcp when Origin is missing
    const prodEnv = validateAndResolveEnv({
      NODE_ENV: 'production',
      PORT: '3000',
      HOST: '127.0.0.1',
      LOG_LEVEL: 'silent',
      MCP_PUBLIC_URL: 'https://mcp.workorio.test',
      ALLOW_CLOUDFLARE_QUICK_TUNNEL: 'false',
      OAUTH_ALLOW_INSECURE_HTTP: 'false',
      WORKORIO_API_BASE_URL: 'https://api.workorio.test/api',
      OAUTH_SIGNING_SECRET: signingSecret,
      TOKEN_ENCRYPTION_KEY: encKey,
      AUTH_STORE_PATH: path.join(tmpDir, 'prod-store.enc.json'),
    });
    const prodStore = new EncryptedAuthStore({
      filePath: path.join(tmpDir, 'prod-store.enc.json'),
      encryptionKey: prodEnv.TOKEN_ENCRYPTION_KEY,
      signingSecret: prodEnv.OAUTH_SIGNING_SECRET,
      logger,
    });
    const prodBearerToken = generateOpaqueToken('wmcp_at_', 32);
    await prodStore.createSession({
      id: 'sess_prod_1',
      clientId: 'client_prod_1',
      scopes: ['workorio:read'],
      resource: prodEnv.MCP_RESOURCE_URL,
      workorioUserId: 1,
      workorioUserName: 'Prod Admin',
      workorioEmail: 'admin@workorio.test',
      roleName: 'admin',
      tenantId: 1,
      encryptedWorkorioToken: prodStore.encryptUpstreamToken('sanctum-prod-token'),
      accessTokenHash: prodStore.hashToken(prodBearerToken),
      accessTokenExpiresAt: Date.now() + 600_000,
      refreshTokenHash: prodStore.hashToken('rt_prod_1'),
      refreshTokenExpiresAt: Date.now() + 3_600_000,
      createdAt: Date.now(),
      lastVerifiedAt: Date.now(),
    });
    const prodApp = createApp({ env: prodEnv, logger, store: prodStore, workorioAuth });
    const prodServer = await new Promise<ReturnType<typeof prodApp.app.listen>>((resolve) => {
      const s = prodApp.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const prodPort = (prodServer.address() as AddressInfo).port;
    try {
      const plainHttpMcp = await httpRequestWithCustomHost(
        prodPort,
        '/mcp',
        'POST',
        {
          Host: 'mcp.workorio.test',
          Authorization: `Bearer ${prodBearerToken}`,
          'Content-Type': 'application/json',
        },
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      );
      expect(plainHttpMcp.status).toBe(403);

      const httpsUnauthMcp = await httpRequestWithCustomHost(
        prodPort,
        '/mcp',
        'POST',
        {
          Host: 'mcp.workorio.test',
          'X-Forwarded-Proto': 'https',
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
      );
      expect(httpsUnauthMcp.status).toBe(401);

      const httpsForwardedMcp = await httpRequestWithCustomHost(
        prodPort,
        '/mcp',
        'POST',
        {
          Host: 'mcp.workorio.test',
          'X-Forwarded-Proto': 'https',
          Authorization: `Bearer ${prodBearerToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
      );
      expect(httpsForwardedMcp.status).toBe(200);
    } finally {
      await prodApp.mcpHandler.close();
      await new Promise<void>((resolve, reject) =>
        prodServer.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});

// Keep helper reference
void computePkceS256Challenge;
