import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { envSchema } from '../src/config/env.js';
import { createApp } from '../src/server/app.js';
import { createWorkorioApiClient } from '../src/services/workorio-api.js';
import { createLogger } from '../src/utils/logger.js';

async function parseMcpResponse<T = unknown>(res: Response): Promise<T> {
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('text/event-stream')) {
    const raw = await res.text();
    const dataLine = raw
      .split(/\r?\n/)
      .find((line) => line.startsWith('data:'));
    if (!dataLine) {
      throw new Error(`Expected SSE data line in response, got: ${raw}`);
    }
    return JSON.parse(dataLine.slice(5).trim()) as T;
  }
  return (await res.json()) as T;
}

describe('Workorio MCP Server (Streamable HTTP integration)', () => {
  const testApiKey = 'test-mcp-api-key-12345';
  const logger = createLogger('silent');

  const testEnv = envSchema.parse({
    PORT: '3000',
    HOST: '127.0.0.1',
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    MCP_API_KEY: testApiKey,
    WORKORIO_API_BASE_URL: '',
    WORKORIO_TENANT_ID: '',
    WORKORIO_API_TOKEN: '',
  });

  const workorioApi = createWorkorioApiClient(
    {
      baseUrl: testEnv.WORKORIO_API_BASE_URL,
      tenantId: testEnv.WORKORIO_TENANT_ID,
      token: testEnv.WORKORIO_API_TOKEN,
    },
    logger
  );

  const { app, mcpHandler } = createApp({ env: testEnv, logger, workorioApi });
  let baseUrl = '';
  let server: ReturnType<typeof app.listen>;

  beforeAll(async () => {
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
  });

  it('serves GET /health without auth and reports pending tool count', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({
      status: 'ok',
      service: 'workorio-mcp',
      workorioConfigured: false,
      pendingToolsCount: 14,
    });
  });

  it('rejects unauthenticated POST /mcp requests with 401', async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
      }),
    });

    expect(res.status).toBe(401);
  });

  it('supports MCP initialize, tools/list, tools/call, and Zod validation over Streamable HTTP', async () => {
    const mcpHeaders = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'X-API-Key': testApiKey,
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
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
      }),
    });
    expect(listRes.status).toBe(200);
    const listJson = await parseMcpResponse<{
      result?: { tools?: Array<{ name: string }> };
    }>(listRes);
    const toolNames = listJson.result?.tools?.map((t) => t.name) ?? [];
    expect(toolNames).toEqual(['get_connector_status']);

    const callRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'get_connector_status',
          arguments: { includePendingTools: true },
        },
      }),
    });
    expect(callRes.status).toBe(200);
    const callJson = await parseMcpResponse<{
      result?: { content?: Array<{ type: string; text: string }> };
    }>(callRes);
    const textContent = callJson.result?.content?.[0]?.text ?? '';
    const parsedPayload = JSON.parse(textContent) as {
      pendingToolsCount: number;
      workorioApi: { configured: boolean };
    };
    expect(parsedPayload.pendingToolsCount).toBe(14);
    expect(parsedPayload.workorioApi.configured).toBe(false);

    const invalidCallRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'get_connector_status',
          arguments: { includePendingTools: 'invalid-boolean' },
        },
      }),
    });
    expect(invalidCallRes.status).toBe(200);
    const invalidJson = await parseMcpResponse<{
      error?: { code: number };
      result?: { isError?: boolean };
    }>(invalidCallRes);
    expect(Boolean(invalidJson.error) || invalidJson.result?.isError === true).toBe(true);
  });
});
