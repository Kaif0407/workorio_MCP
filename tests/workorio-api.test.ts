import { AxiosError, AxiosHeaders, type AxiosInstance } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { createWorkorioApiClient } from '../src/services/workorio-api.js';
import { WorkorioApiError } from '../src/utils/errors.js';
import { createLogger } from '../src/utils/logger.js';

function createMockAxios(): {
  instance: AxiosInstance;
  requestMock: ReturnType<typeof vi.fn>;
} {
  const requestMock = vi.fn();
  const instance = {
    request: requestMock,
    interceptors: {
      request: { use: vi.fn() },
      response: { use: vi.fn() },
    },
  } as unknown as AxiosInstance;
  return { instance, requestMock };
}

function makeAxiosHttpError(status: number, data: unknown): AxiosError {
  const headers = new AxiosHeaders();
  const config = { headers };
  return new AxiosError(
    `Request failed with status code ${status}`,
    'ERR_BAD_RESPONSE',
    config,
    {},
    {
      status,
      statusText: 'Error',
      headers,
      config,
      data,
    }
  );
}

describe('WorkorioApiClient (mocked unit tests)', () => {
  const logger = createLogger('silent');

  it('reports unconfigured status safely without leaking tokens', () => {
    const client = createWorkorioApiClient(
      {
        baseUrl: 'https://workorio.example.com/api',
        tenantId: '1',
        token: 'secret-token-value',
        timeoutMs: 5000,
      },
      logger
    );

    const status = client.getStatus();
    expect(status).toEqual({
      configured: true,
      hasBaseUrl: true,
      hasTenantId: true,
      hasToken: true,
      baseUrlHost: 'workorio.example.com',
      timeoutMs: 5000,
    });
    expect(JSON.stringify(status)).not.toContain('secret-token-value');
  });

  it('throws WORKORIO_NOT_CONFIGURED when baseUrl, tenantId, or token is missing', async () => {
    const client = createWorkorioApiClient({ baseUrl: undefined, tenantId: '', token: '' }, logger);

    await expect(client.get('/me')).rejects.toMatchObject({
      name: 'WorkorioApiError',
      code: 'WORKORIO_NOT_CONFIGURED',
      statusCode: 503,
    });
  });

  it('performs GET with cleaned query params and returns typed data', async () => {
    const { instance, requestMock } = createMockAxios();
    requestMock.mockResolvedValueOnce({ data: { ok: true, items: [1, 2] } });

    const client = createWorkorioApiClient(
      { baseUrl: 'https://workorio.example.com/api', tenantId: '1', token: 'tok-123' },
      logger,
      instance
    );

    const result = await client.get<{ ok: boolean; items: number[] }>('/test-endpoint', {
      params: { q: 'acme', unused: undefined, page: 1 },
    });

    expect(result).toEqual({ ok: true, items: [1, 2] });
    expect(requestMock).toHaveBeenCalledWith({
      method: 'GET',
      url: '/test-endpoint',
      params: { q: 'acme', page: 1 },
    });
  });

  it('normalizes 401, 422, timeout, and network errors safely', async () => {
    const { instance, requestMock } = createMockAxios();
    const client = createWorkorioApiClient(
      {
        baseUrl: 'https://workorio.example.com/api',
        tenantId: '1',
        token: 'tok-secret',
        maxRetries: 0,
      },
      logger,
      instance
    );

    requestMock.mockRejectedValueOnce(makeAxiosHttpError(401, { message: 'Unauthenticated.' }));
    await expect(client.get('/protected')).rejects.toMatchObject({
      code: 'WORKORIO_AUTH_ERROR',
      statusCode: 401,
      retryable: false,
    });

    requestMock.mockRejectedValueOnce(
      makeAxiosHttpError(422, {
        message: 'Validation failed',
        errors: { search: ['The search field is required.'] },
      })
    );
    await expect(client.get('/search')).rejects.toMatchObject({
      code: 'WORKORIO_VALIDATION_ERROR',
      statusCode: 422,
      details: { search: ['The search field is required.'] },
    });

    const timeoutErr = new AxiosError('timeout of 10000ms exceeded', 'ECONNABORTED');
    requestMock.mockRejectedValueOnce(timeoutErr);
    await expect(client.get('/slow')).rejects.toBeInstanceOf(WorkorioApiError);

    requestMock.mockRejectedValueOnce(timeoutErr);
    await expect(client.get('/slow')).rejects.toMatchObject({
      code: 'WORKORIO_TIMEOUT',
      statusCode: 504,
      retryable: true,
    });
  });

  it('retries transient retryable GET failures once before succeeding and never retries 401/403', async () => {
    const { instance, requestMock } = createMockAxios();
    const client = createWorkorioApiClient(
      {
        baseUrl: 'https://workorio.example.com/api',
        tenantId: '1',
        token: 'tok-secret',
        maxRetries: 1,
      },
      logger,
      instance
    );

    requestMock
      .mockRejectedValueOnce(makeAxiosHttpError(503, { message: 'Temporary outage' }))
      .mockResolvedValueOnce({ data: { recovered: true } });

    await expect(client.get<{ recovered: boolean }>('/flaky')).resolves.toEqual({
      recovered: true,
    });
    expect(requestMock).toHaveBeenCalledTimes(2);

    requestMock.mockClear();
    requestMock.mockRejectedValueOnce(makeAxiosHttpError(403, { message: 'Forbidden' }));
    await expect(client.get('/denied')).rejects.toMatchObject({
      code: 'WORKORIO_FORBIDDEN',
      statusCode: 403,
    });
    expect(requestMock).toHaveBeenCalledTimes(1);
  });
});
