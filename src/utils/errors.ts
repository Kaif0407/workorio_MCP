import axios from 'axios';

export type WorkorioErrorCode =
  | 'WORKORIO_NOT_CONFIGURED'
  | 'WORKORIO_AUTH_ERROR'
  | 'WORKORIO_FORBIDDEN'
  | 'WORKORIO_NOT_FOUND'
  | 'WORKORIO_VALIDATION_ERROR'
  | 'WORKORIO_RATE_LIMITED'
  | 'WORKORIO_TIMEOUT'
  | 'WORKORIO_NETWORK_ERROR'
  | 'WORKORIO_SERVER_ERROR'
  | 'WORKORIO_API_ERROR';

export interface WorkorioApiErrorOptions {
  code: WorkorioErrorCode;
  statusCode?: number | undefined;
  retryable?: boolean | undefined;
  details?: unknown;
  cause?: unknown;
}

export class WorkorioApiError extends Error {
  public readonly code: WorkorioErrorCode;
  public readonly statusCode?: number | undefined;
  public readonly retryable: boolean;
  public readonly details?: unknown;

  constructor(message: string, options: WorkorioApiErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'WorkorioApiError';
    this.code = options.code;
    this.statusCode = options.statusCode;
    this.retryable = options.retryable ?? false;
    this.details = options.details;
  }
}

function extractLaravelErrorMessage(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const record = data as Record<string, unknown>;
  if (typeof record.message === 'string' && record.message.trim().length > 0) {
    return record.message.trim();
  }
  if (typeof record.error === 'string' && record.error.trim().length > 0) {
    return record.error.trim();
  }
  return undefined;
}

export function normalizeAxiosError(error: unknown): WorkorioApiError {
  if (error instanceof WorkorioApiError) {
    return error;
  }

  if (axios.isAxiosError(error)) {
    const status = error.response?.status;
    const responseData = error.response?.data;
    const serverMessage = extractLaravelErrorMessage(responseData);

    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
      return new WorkorioApiError('Workorio API request timed out.', {
        code: 'WORKORIO_TIMEOUT',
        statusCode: 504,
        retryable: true,
      });
    }

    if (!error.response) {
      return new WorkorioApiError('Unable to reach the Workorio API service.', {
        code: 'WORKORIO_NETWORK_ERROR',
        statusCode: 502,
        retryable: true,
      });
    }

    if (status === 401) {
      return new WorkorioApiError(
        serverMessage ?? 'Workorio API authentication failed. Check server credentials.',
        {
          code: 'WORKORIO_AUTH_ERROR',
          statusCode: 401,
          retryable: false,
        }
      );
    }

    if (status === 403) {
      return new WorkorioApiError(
        serverMessage ?? 'Access denied by Workorio permissions.',
        {
          code: 'WORKORIO_FORBIDDEN',
          statusCode: 403,
          retryable: false,
        }
      );
    }

    if (status === 404) {
      return new WorkorioApiError(serverMessage ?? 'Requested Workorio resource was not found.', {
        code: 'WORKORIO_NOT_FOUND',
        statusCode: 404,
        retryable: false,
      });
    }

    if (status === 422) {
      const details =
        responseData && typeof responseData === 'object' && 'errors' in responseData
          ? (responseData as Record<string, unknown>).errors
          : undefined;
      return new WorkorioApiError(
        serverMessage ?? 'Workorio API rejected the request parameters.',
        {
          code: 'WORKORIO_VALIDATION_ERROR',
          statusCode: 422,
          retryable: false,
          details,
        }
      );
    }

    if (status === 429) {
      return new WorkorioApiError('Workorio API rate limit exceeded. Please retry shortly.', {
        code: 'WORKORIO_RATE_LIMITED',
        statusCode: 429,
        retryable: true,
      });
    }

    if (status !== undefined && status >= 500) {
      return new WorkorioApiError(
        serverMessage ?? 'Workorio API encountered an internal server error.',
        {
          code: 'WORKORIO_SERVER_ERROR',
          statusCode: status,
          retryable: true,
        }
      );
    }

    return new WorkorioApiError(serverMessage ?? 'Workorio API request failed.', {
      code: 'WORKORIO_API_ERROR',
      statusCode: status,
      retryable: false,
    });
  }

  if (error instanceof Error) {
    return new WorkorioApiError(error.message, {
      code: 'WORKORIO_API_ERROR',
      retryable: false,
    });
  }

  return new WorkorioApiError('Unknown error communicating with Workorio API.', {
    code: 'WORKORIO_API_ERROR',
    retryable: false,
  });
}

export function formatToolError(error: unknown) {
  const normalized = normalizeAxiosError(error);
  return {
    isError: true as const,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(
          {
            error: normalized.code,
            message: normalized.message,
            ...(normalized.statusCode !== undefined ? { statusCode: normalized.statusCode } : {}),
            retryable: normalized.retryable,
            ...(normalized.details !== undefined ? { details: normalized.details } : {}),
          },
          null,
          2
        ),
      },
    ],
  };
}
