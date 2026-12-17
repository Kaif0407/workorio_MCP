import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import axios, { AxiosError, AxiosHeaders, type AxiosInstance } from 'axios';
import pino from 'pino';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computePkceS256Challenge,
  decryptString,
  encryptString,
  parseAes256Key,
  verifyPkceS256,
} from '../src/auth/crypto.js';
import { EncryptedAuthStore } from '../src/auth/store.js';
import { WorkorioAuthService } from '../src/auth/workorio-auth.js';
import { validateAndResolveEnv } from '../src/config/env.js';
import { createApp } from '../src/server/app.js';
import { createWorkorioApiClient } from '../src/services/workorio-api.js';
import { createLogger } from '../src/utils/logger.js';

function makeEnvVars(tmpDir: string, extra: Record<string, string> = {}) {
  return {
    NODE_ENV: 'test',
    PORT: '3000',
    HOST: '127.0.0.1',
    LOG_LEVEL: 'silent',
    MCP_PUBLIC_URL: 'http://127.0.0.1:3000',
    OAUTH_ALLOW_INSECURE_HTTP: 'true',
    ALLOW_CLOUDFLARE_QUICK_TUNNEL: 'false',
    WORKORIO_API_BASE_URL: 'https://workorio.example.com/api',
    OAUTH_SIGNING_SECRET: randomBytes(32).toString('hex'),
    TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    AUTH_STORE_PATH: path.join(tmpDir, 'auth-store.enc.json'),
    LOGIN_RATE_LIMIT_MAX_ATTEMPTS: '5',
    ...extra,
  };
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

describe('OAuth 2.1 + PKCE Authentication, Encryption & Production Config', () => {
  const cleanupDirs: string[] = [];

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workorio-mcp-test-'));
    cleanupDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('enforces strict HTTPS and secret validation in production env config', () => {
    const validKey = randomBytes(32).toString('hex');
    const validSecret = randomBytes(32).toString('hex');

    expect(() =>
      validateAndResolveEnv({
        NODE_ENV: 'production',
        WORKORIO_API_BASE_URL: 'https://api.workorio.example/api',
        MCP_PUBLIC_URL: 'http://mcp.workorio.example',
        OAUTH_SIGNING_SECRET: validSecret,
        TOKEN_ENCRYPTION_KEY: validKey,
      })
    ).toThrow(/https:\/\//);

    expect(() =>
      validateAndResolveEnv({
        NODE_ENV: 'production',
        WORKORIO_API_BASE_URL: 'https://api.workorio.example/api',
        MCP_PUBLIC_URL: 'https://mcp.workorio.example',
        ALLOW_CLOUDFLARE_QUICK_TUNNEL: 'true',
        OAUTH_SIGNING_SECRET: validSecret,
        TOKEN_ENCRYPTION_KEY: validKey,
      })
    ).toThrow(/ALLOW_CLOUDFLARE_QUICK_TUNNEL/);

    expect(() =>
      validateAndResolveEnv({
        NODE_ENV: 'production',
        WORKORIO_API_BASE_URL: 'https://api.workorio.example/api',
        MCP_PUBLIC_URL: 'https://localhost:3000',
        OAUTH_SIGNING_SECRET: validSecret,
        TOKEN_ENCRYPTION_KEY: validKey,
      })
    ).toThrow(/localhost/);

    const resolved = validateAndResolveEnv({
      NODE_ENV: 'production',
      WORKORIO_API_BASE_URL: 'https://api.workorio.example/api',
      MCP_PUBLIC_URL: 'https://mcp.workorio.example',
      OAUTH_SIGNING_SECRET: validSecret,
      TOKEN_ENCRYPTION_KEY: validKey,
    });
    expect(resolved.PUBLIC_ORIGIN).toBe('https://mcp.workorio.example');
    expect(resolved.MCP_RESOURCE_URL).toBe('https://mcp.workorio.example/mcp');
  });

  it('encrypts tokens with AES-256-GCM and validates PKCE S256 strictly', () => {
    const rawKey = randomBytes(32).toString('hex');
    const key = parseAes256Key(rawKey);
    const secret = 'super-secret-sanctum-token-999';
    const encrypted = encryptString(secret, key);

    expect(encrypted).not.toContain(secret);
    expect(decryptString(encrypted, key)).toBe(secret);

    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const challenge = computePkceS256Challenge(verifier);
    expect(verifyPkceS256(verifier, challenge)).toBe(true);
    expect(verifyPkceS256('wrong-verifier-of-sufficient-length-1234567890', challenge)).toBe(false);
    expect(verifyPkceS256('too-short', challenge)).toBe(false);
  });

  it('supports complete admin OAuth 2.1 PKCE login, persistence across restart, refresh, and revoke', async () => {
    const dir = makeTempDir();
    const env = validateAndResolveEnv(makeEnvVars(dir));
    const logger = createLogger('silent');

    const postMock = vi.fn();
    const getMock = vi.fn();
    const axiosAuthMock = { post: postMock, get: getMock } as unknown as AxiosInstance;
    const workorioAuth = new WorkorioAuthService(
      { baseUrl: env.WORKORIO_API_BASE_URL, timeoutMs: 5000, authScheme: 'Bearer' },
      logger,
      axiosAuthMock
    );

    postMock.mockImplementation(async (url: string) => {
      if (url === '/login') {
        return {
          data: {
            success: true,
            data: {
              id: 42,
              name: 'Tenant Admin',
              email: 'admin@tenant7.test',
              role_id: 99, // Deliberately arbitrary role_id to prove role_name is used, not ID!
              role_name: 'admin',
              tenant_id: 7,
              token: 'laravel-sanctum-secret-xyz',
            },
          },
        };
      }
      if (url === '/logout') {
        return { data: { success: true } };
      }
      throw new Error(`Unexpected POST ${url}`);
    });

    getMock.mockImplementation(async (url: string) => {
      if (url === '/auth/me') {
        return {
          data: {
            success: true,
            data: {
              id: 42,
              name: 'Tenant Admin',
              email: 'admin@tenant7.test',
              role_id: 99,
              role_name: 'admin',
              is_login: 1,
              tenant_id: 7,
            },
          },
        };
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    const store1 = new EncryptedAuthStore({
      filePath: env.AUTH_STORE_PATH,
      encryptionKey: env.TOKEN_ENCRYPTION_KEY,
      signingSecret: env.OAUTH_SIGNING_SECRET,
      logger,
    });
    const app1 = createApp({ env, logger, store: store1, workorioAuth });
    const server1 = await new Promise<ReturnType<typeof app1.app.listen>>((resolve) => {
      const s = app1.app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port1 = (server1.address() as AddressInfo).port;
    const base1 = `http://127.0.0.1:${port1}`;

    try {
      // 1. Register dynamic OAuth client (Claude callback)
      const regRes = await fetch(`${base1}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Claude Test',
          redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
          token_endpoint_auth_method: 'none',
        }),
      });
      expect(regRes.status).toBe(201);
      const clientData = (await regRes.json()) as { client_id: string };

      // 2. GET /oauth/authorize -> renders Workorio login form and sets CSRF cookie
      const verifier = 'pkce_verifier_secret_string_at_least_43_chars_long_12345';
      const challenge = computePkceS256Challenge(verifier);
      const authUrl = new URL(`${base1}/oauth/authorize`);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('client_id', clientData.client_id);
      authUrl.searchParams.set('redirect_uri', 'https://claude.ai/api/mcp/auth_callback');
      authUrl.searchParams.set('state', 'oauth-state-12345');
      authUrl.searchParams.set('code_challenge', challenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');

      const getAuthRes = await fetch(authUrl, { redirect: 'manual' });
      expect(getAuthRes.status).toBe(200);
      const html = await getAuthRes.text();
      expect(html).toContain('Administrator Sign In');
      const txMatch = /name="tx" value="([^"]+)"/.exec(html);
      expect(txMatch?.[1]).toBeTruthy();
      const txToken = txMatch![1]!;
      const setCookie = getAuthRes.headers.get('set-cookie') ?? '';
      const cookiePair = setCookie.split(';')[0] ?? '';
      expect(cookiePair).toContain('workorio_oauth_tx=');

      // 3. POST /oauth/authorize with valid admin credentials -> redirects with code & state
      const formBody = new URLSearchParams({
        tx: txToken,
        login_id: 'admin@tenant7.test',
        password: 'admin-password',
      });
      const postAuthRes = await fetch(`${base1}/oauth/authorize`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Cookie: cookiePair,
        },
        body: formBody,
        redirect: 'manual',
      });
      expect(postAuthRes.status).toBe(302);
      const location = new URL(postAuthRes.headers.get('location') ?? '');
      expect(location.origin + location.pathname).toBe('https://claude.ai/api/mcp/auth_callback');
      expect(location.searchParams.get('state')).toBe('oauth-state-12345');
      const code = location.searchParams.get('code') ?? '';
      expect(code).toMatch(/^wmcp_code_/);

      // Verify store file on disk does NOT contain plaintext Sanctum token or password
      const diskContents = fs.readFileSync(env.AUTH_STORE_PATH, 'utf8');
      expect(diskContents).not.toContain('laravel-sanctum-secret-xyz');
      expect(diskContents).not.toContain('admin-password');
      expect(diskContents).not.toContain('admin@tenant7.test');

      // 4. Exchange auth code + PKCE verifier -> MCP access & refresh tokens
      const tokenRes = await fetch(`${base1}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientData.client_id,
          redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
          code,
          code_verifier: verifier,
        }),
      });
      expect(tokenRes.status).toBe(200);
      const tokens = (await tokenRes.json()) as {
        access_token: string;
        refresh_token: string;
        token_type: string;
      };
      expect(tokens.token_type).toBe('Bearer');
      expect(tokens.access_token).toMatch(/^wmcp_at_/);
      expect(tokens.refresh_token).toMatch(/^wmcp_rt_/);
      expect(JSON.stringify(tokens)).not.toContain('laravel-sanctum-secret-xyz');

      // 5. Simulate server restart by creating brand-new store2 + app2 pointing to same disk store
      await app1.mcpHandler.close();
      await new Promise<void>((resolve, reject) =>
        server1.close((err) => (err ? reject(err) : resolve()))
      );

      const store2 = new EncryptedAuthStore({
        filePath: env.AUTH_STORE_PATH,
        encryptionKey: env.TOKEN_ENCRYPTION_KEY,
        signingSecret: env.OAUTH_SIGNING_SECRET,
        logger,
      });
      const app2 = createApp({ env, logger, store: store2, workorioAuth });
      const server2 = await new Promise<ReturnType<typeof app2.app.listen>>((resolve) => {
        const s = app2.app.listen(0, '127.0.0.1', () => resolve(s));
      });
      const port2 = (server2.address() as AddressInfo).port;
      const base2 = `http://127.0.0.1:${port2}`;

      try {
        // Token survives restart and verifies live against /auth/me!
        const mcpRes = await fetch(`${base2}/mcp`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokens.access_token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
        });
        expect(mcpRes.status).toBe(200);

        // Refresh token rotates tokens
        const refreshRes = await fetch(`${base2}/oauth/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            client_id: clientData.client_id,
            refresh_token: tokens.refresh_token,
          }),
        });
        expect(refreshRes.status).toBe(200);
        const refreshed = (await refreshRes.json()) as {
          access_token: string;
          refresh_token: string;
        };
        expect(refreshed.access_token).not.toBe(tokens.access_token);

        // Revoke session and confirm access stops + /logout called in Laravel
        const revokeRes = await fetch(`${base2}/oauth/revoke`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: refreshed.access_token }),
        });
        expect(revokeRes.status).toBe(200);
        expect(postMock).toHaveBeenCalledWith(
          '/logout',
          {},
          expect.objectContaining({
            headers: expect.objectContaining({
              Authorization: 'Bearer laravel-sanctum-secret-xyz',
              'X-Tenant-ID': '7',
            }),
          })
        );

        const afterRevokeRes = await fetch(`${base2}/mcp`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${refreshed.access_token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        });
        expect(afterRevokeRes.status).toBe(401);
      } finally {
        await app2.mcpHandler.close();
        await new Promise<void>((resolve, reject) =>
          server2.close((err) => (err ? reject(err) : resolve()))
        );
      }
    } finally {
      if (server1.listening) {
        await app1.mcpHandler.close();
        await new Promise<void>((resolve, reject) =>
          server1.close((err) => (err ? reject(err) : resolve()))
        );
      }
    }
  });

  it('rejects non-admin roles, missing/invalid roles, bad credentials, PKCE tampering, code replay, and brute force without leaking secrets in logs', async () => {
    const dir = makeTempDir();
    const env = validateAndResolveEnv(makeEnvVars(dir, { LOGIN_RATE_LIMIT_MAX_ATTEMPTS: '4' }));
    const logLines: string[] = [];
    const logStream = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(chunk.toString('utf8'));
        cb();
      },
    });
    const capturedLogger = pino(
      {
        name: 'workorio-mcp',
        level: 'debug',
        redact: {
          paths: [
            'req.headers.authorization',
            'req.headers.cookie',
            '*.token',
            '*.access_token',
            '*.refresh_token',
            '*.sanctumToken',
            '*.workorioToken',
            '*.password',
            '*.secret',
          ],
          censor: '[REDACTED]',
        },
      },
      logStream
    );

    const postMock = vi.fn();
    const getMock = vi.fn();
    const axiosAuthMock = { post: postMock, get: getMock } as unknown as AxiosInstance;
    const workorioAuth = new WorkorioAuthService(
      { baseUrl: env.WORKORIO_API_BASE_URL, timeoutMs: 5000, authScheme: 'Bearer' },
      capturedLogger,
      axiosAuthMock
    );
    const store = new EncryptedAuthStore({
      filePath: env.AUTH_STORE_PATH,
      encryptionKey: env.TOKEN_ENCRYPTION_KEY,
      signingSecret: env.OAUTH_SIGNING_SECRET,
      logger: capturedLogger,
    });
    const { app, mcpHandler } = createApp({ env, logger: capturedLogger, store, workorioAuth });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Disallowed redirect URI during DCR is rejected
      const badDcr = await fetch(`${base}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          redirect_uris: ['https://evil.attacker.example/callback'],
        }),
      });
      expect(badDcr.status).toBe(400);

      // Valid client
      const regRes = await fetch(`${base}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        }),
      });
      const { client_id } = (await regRes.json()) as { client_id: string };

      // Empty optional metadata strings and RFC 7591 extra fields should succeed cleanly
      const emptyOptDcr = await fetch(`${base}/oauth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: '',
          redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
          token_endpoint_auth_method: 'client_secret_post',
          scope: 'workorio:read',
          client_uri: 'https://claude.ai',
        }),
      });
      expect(emptyOptDcr.status).toBe(201);
      const emptyOptBody = (await emptyOptDcr.json()) as {
        client_id: string;
        client_secret?: string;
        scope?: string;
      };
      expect(emptyOptBody.client_id).toMatch(/^wmcp_cli_/);
      expect(emptyOptBody.client_secret).toMatch(/^wmcp_sec_/);
      expect(emptyOptBody.scope).toBe('workorio:read');

      const verifier = 'valid_pkce_code_verifier_over_43_chars_abcdefg';
      const challenge = computePkceS256Challenge(verifier);

      // Invalid state or method -> redirects with OAuth error
      const noStateUrl = new URL(`${base}/oauth/authorize`);
      noStateUrl.searchParams.set('response_type', 'code');
      noStateUrl.searchParams.set('client_id', client_id);
      noStateUrl.searchParams.set('redirect_uri', 'https://claude.ai/api/mcp/auth_callback');
      noStateUrl.searchParams.set('code_challenge', challenge);
      noStateUrl.searchParams.set('code_challenge_method', 'plain');
      noStateUrl.searchParams.set('state', 'validstate123');
      const plainRes = await fetch(noStateUrl, { redirect: 'manual' });
      expect(plainRes.status).toBe(302);
      expect(plainRes.headers.get('location')).toContain('error=invalid_request');

      // Start valid authorize session
      const validUrl = new URL(`${base}/oauth/authorize`);
      validUrl.searchParams.set('response_type', 'code');
      validUrl.searchParams.set('client_id', client_id);
      validUrl.searchParams.set('redirect_uri', 'https://claude.ai/api/mcp/auth_callback');
      validUrl.searchParams.set('state', 'state_value_abc');
      validUrl.searchParams.set('code_challenge', challenge);
      validUrl.searchParams.set('code_challenge_method', 'S256');
      const formRes = await fetch(validUrl);
      const html = await formRes.text();
      const txToken = /name="tx" value="([^"]+)"/.exec(html)![1]!;
      const cookiePair = (formRes.headers.get('set-cookie') ?? '').split(';')[0]!;

      // Attempt 1: Non-admin user (`sales_user`, even with role_id: 1 to verify no role_id hardcoding)
      postMock.mockResolvedValueOnce({
        data: {
          success: true,
          data: {
            id: 5,
            name: 'Sales Rep',
            email: 'sales@tenant1.test',
            role_id: 1,
            role_name: 'sales_user',
            tenant_id: 1,
            token: 'non-admin-sanctum-token-must-revoke',
          },
        },
      });
      postMock.mockResolvedValueOnce({ data: { success: true } }); // logout cleanup

      const nonAdminRes = await fetch(`${base}/oauth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookiePair },
        body: new URLSearchParams({
          tx: txToken,
          login_id: 'sales@tenant1.test',
          password: 'password123',
        }),
        redirect: 'manual',
      });
      expect(nonAdminRes.status).toBe(403);
      expect(await nonAdminRes.text()).toContain(
        'Access denied. Only Workorio administrators can use this connector.'
      );
      expect(postMock).toHaveBeenCalledWith(
        '/logout',
        {},
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: 'Bearer non-admin-sanctum-token-must-revoke',
          }),
        })
      );

      // Attempt 2: Missing/unknown role (`not found`)
      postMock.mockResolvedValueOnce({
        data: {
          success: true,
          data: {
            id: 6,
            name: 'Broken Role User',
            email: 'norole@tenant1.test',
            role_id: 1,
            role_name: 'not found',
            tenant_id: 1,
            token: 'no-role-sanctum-token',
          },
        },
      });
      postMock.mockResolvedValueOnce({ data: { success: true } });

      const missingRoleRes = await fetch(`${base}/oauth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookiePair },
        body: new URLSearchParams({
          tx: txToken,
          login_id: 'norole@tenant1.test',
          password: 'password123',
        }),
        redirect: 'manual',
      });
      expect(missingRoleRes.status).toBe(403);
      expect(await missingRoleRes.text()).toContain(
        'Access denied. Only Workorio administrators can use this connector.'
      );

      // Attempt 3: Invalid Workorio credentials (401)
      postMock.mockRejectedValueOnce(makeAxiosStatusError(401, { success: false }));
      const badCredsRes = await fetch(`${base}/oauth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookiePair },
        body: new URLSearchParams({
          tx: txToken,
          login_id: 'wrong@tenant1.test',
          password: 'wrong-password-secret',
        }),
        redirect: 'manual',
      });
      expect(badCredsRes.status).toBe(401);
      expect(await badCredsRes.text()).toContain('Invalid Workorio login ID or password.');

      // Attempt 4: Valid admin for PKCE mismatch & replay tests (4th attempt stays within maxAttempts=4)
      postMock.mockResolvedValueOnce({
        data: {
          success: true,
          data: {
            id: 10,
            name: 'Admin Ten',
            email: 'admin10@tenant1.test',
            role_id: 2,
            role_name: 'admin',
            tenant_id: 1,
            token: 'admin-sanctum-secret-10',
          },
        },
      });
      const okAuthRes = await fetch(`${base}/oauth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookiePair },
        body: new URLSearchParams({
          tx: txToken,
          login_id: 'admin10@tenant1.test',
          password: 'super-secret-password-value',
        }),
        redirect: 'manual',
      });
      expect(okAuthRes.status).toBe(302);
      const code = new URL(okAuthRes.headers.get('location')!).searchParams.get('code')!;

      // Attempt 5 from same IP triggers login rate limit (429)
      const rateLimitedRes = await fetch(`${base}/oauth/authorize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookiePair },
        body: new URLSearchParams({
          tx: txToken,
          login_id: 'admin10@tenant1.test',
          password: 'super-secret-password-value',
        }),
      });
      expect(rateLimitedRes.status).toBe(429);

      // Wrong PKCE verifier consumes/rejects code
      const wrongPkceRes = await fetch(`${base}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id,
          redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
          code,
          code_verifier: 'wrong_verifier_that_is_at_least_43_chars_long_999',
        }),
      });
      expect(wrongPkceRes.status).toBe(400);

      // Replaying the same code fails too
      const replayRes = await fetch(`${base}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id,
          redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
          code,
          code_verifier: verifier,
        }),
      });
      expect(replayRes.status).toBe(400);

      // Also verify Sanitization in WorkorioApiClient
      const sanitizedClient = createWorkorioApiClient(
        { baseUrl: 'https://workorio.example.com/api', tenantId: '1', token: 'top-secret' },
        capturedLogger,
        {
          request: vi.fn().mockResolvedValue({
            data: { id: 1, name: 'Bob', password: 'hashed-pw', fcm_token: 'fcm123', face_embeddings: [1, 2] },
          }),
          interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
        } as unknown as AxiosInstance
      );
      const userData = await sanitizedClient.get<Record<string, unknown>>('/user');
      expect(userData).toEqual({ id: 1, name: 'Bob' });

      // Ensure NO passwords or Sanctum tokens ever appeared in logs!
      const combinedLogs = logLines.join('\n');
      expect(combinedLogs).not.toContain('non-admin-sanctum-token-must-revoke');
      expect(combinedLogs).not.toContain('no-role-sanctum-token');
      expect(combinedLogs).not.toContain('admin-sanctum-secret-10');
      expect(combinedLogs).not.toContain('super-secret-password-value');
      expect(combinedLogs).not.toContain('wrong-password-secret');
      expect(combinedLogs).not.toContain(env.OAUTH_SIGNING_SECRET);
      expect(combinedLogs).not.toContain(env.TOKEN_ENCRYPTION_KEY);
    } finally {
      await mcpHandler.close();
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});

// Keep unused import check happy if axios is referenced dynamically
void axios;
