import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyGenerator?: (req: Request) => string[];
  onLimitReached?: (req: Request, res: Response, retryAfterSeconds: number) => void;
  logger?: Logger | undefined;
  label: string;
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

export class InMemoryRateLimiter {
  private readonly buckets = new Map<string, BucketEntry>();
  private readonly windowMs: number;
  private readonly maxRequests: number;

  constructor(windowMs: number, maxRequests: number) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
  }

  public consume(keys: string[]): { allowed: boolean; retryAfterSeconds: number } {
    const now = Date.now();
    this.pruneIfNeeded(now);

    let blockedRetrySeconds = 0;
    for (const key of keys) {
      const existing = this.buckets.get(key);
      if (!existing || now >= existing.resetAt) {
        this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      } else {
        existing.count += 1;
        if (existing.count > this.maxRequests) {
          const retry = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
          blockedRetrySeconds = Math.max(blockedRetrySeconds, retry);
        }
      }
    }

    return {
      allowed: blockedRetrySeconds === 0,
      retryAfterSeconds: blockedRetrySeconds,
    };
  }

  private pruneIfNeeded(now: number): void {
    if (this.buckets.size < 2000) {
      return;
    }
    for (const [key, entry] of this.buckets.entries()) {
      if (now >= entry.resetAt) {
        this.buckets.delete(key);
      }
    }
  }
}

export function createRateLimitMiddleware(options: RateLimitOptions) {
  const limiter = new InMemoryRateLimiter(options.windowMs, options.maxRequests);

  return (req: Request, res: Response, next: NextFunction): void => {
    const rawKeys = options.keyGenerator
      ? options.keyGenerator(req)
      : [`ip:${req.ip || req.socket.remoteAddress || 'unknown'}`];
    const keys = rawKeys.filter((k) => k.length > 0);
    const result = limiter.consume(keys);

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      options.logger?.warn(
        {
          rateLimiter: options.label,
          path: req.path,
          ip: req.ip,
          retryAfterSeconds: result.retryAfterSeconds,
        },
        'Rate limit exceeded'
      );
      if (options.onLimitReached) {
        options.onLimitReached(req, res, result.retryAfterSeconds);
      } else {
        res.status(429).json({
          error: 'too_many_requests',
          error_description: 'Too many requests. Please try again later.',
          retry_after_seconds: result.retryAfterSeconds,
        });
      }
      return;
    }

    next();
  };
}
