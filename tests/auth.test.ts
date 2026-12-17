import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { createMcpApiKeyAuth } from '../src/middleware/auth.js';
import { createLogger } from '../src/utils/logger.js';

function createMockRes() {
  const statusMock = vi.fn();
  const jsonMock = vi.fn();
  const res = {
    status: statusMock,
    json: jsonMock,
  } as unknown as Response;
  statusMock.mockReturnValue(res);
  jsonMock.mockReturnValue(res);
  return { res, statusMock, jsonMock };
}

function createMockReq(headers: Record<string, string> = {}): Request {
  const normalized: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    normalized[k.toLowerCase()] = v;
  }
  return {
    path: '/mcp',
    method: 'POST',
    header: (name: string) => normalized[name.toLowerCase()],
  } as unknown as Request;
}

describe('createMcpApiKeyAuth', () => {
  const logger = createLogger('silent');

  it('fails closed with 503 when MCP_API_KEY is not configured', () => {
    const middleware = createMcpApiKeyAuth('', logger);
    const req = createMockReq({ authorization: 'Bearer anything' });
    const { res, statusMock } = createMockRes();
    const next = vi.fn() as unknown as NextFunction;

    middleware(req, res, next);

    expect(statusMock).toHaveBeenCalledWith(503);
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects requests without an API key with 401', () => {
    const middleware = createMcpApiKeyAuth('super-secret-mcp-key', logger);
    const req = createMockReq();
    const { res, statusMock } = createMockRes();
    const next = vi.fn() as unknown as NextFunction;

    middleware(req, res, next);

    expect(statusMock).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects requests with an invalid API key with 401', () => {
    const middleware = createMcpApiKeyAuth('super-secret-mcp-key', logger);
    const req = createMockReq({ 'x-api-key': 'wrong-key' });
    const { res, statusMock } = createMockRes();
    const next = vi.fn() as unknown as NextFunction;

    middleware(req, res, next);

    expect(statusMock).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('allows requests with valid Authorization Bearer key', () => {
    const middleware = createMcpApiKeyAuth('super-secret-mcp-key', logger);
    const req = createMockReq({ authorization: 'Bearer super-secret-mcp-key' });
    const { res } = createMockRes();
    const next = vi.fn() as unknown as NextFunction;

    middleware(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
  });

  it('allows requests with valid X-API-Key header', () => {
    const middleware = createMcpApiKeyAuth('super-secret-mcp-key', logger);
    const req = createMockReq({ 'x-api-key': 'super-secret-mcp-key' });
    const { res } = createMockRes();
    const next = vi.fn() as unknown as NextFunction;

    middleware(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
  });
});
