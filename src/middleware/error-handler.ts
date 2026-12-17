import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: 'NOT_FOUND',
    message: `Route ${req.method} ${req.path} not found`,
  });
}

export function createErrorHandler(logger: Logger) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    const status =
      typeof err === 'object' &&
      err !== null &&
      'status' in err &&
      typeof (err as { status?: unknown }).status === 'number'
        ? (err as { status: number }).status
        : 500;

    const message =
      status < 500 && err instanceof Error ? err.message : 'Internal Server Error';

    logger.error(
      {
        path: req.path,
        method: req.method,
        status,
        errorMessage: err instanceof Error ? err.message : String(err),
      },
      'Unhandled HTTP error'
    );

    if (res.headersSent) {
      return;
    }

    res.status(status).json({
      error: status >= 500 ? 'INTERNAL_SERVER_ERROR' : 'BAD_REQUEST',
      message,
    });
  };
}
