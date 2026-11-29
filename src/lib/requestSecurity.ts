import { NextRequest } from 'next/server';

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, RateLimitBucket>();
const MAX_BUCKETS = 5000;
const OVERFLOW_BUCKET = '__overflow__';

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
}

/**
 * Small in-process token window. This is a first line of defence for a
 * single-instance deployment; a multi-instance deployment should replace it
 * with a shared store (Redis/Postgres) at the edge.
 */
export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number
): RateLimitResult {
  const now = Date.now();
  if (!buckets.has(key) && buckets.size >= MAX_BUCKETS) {
    buckets.forEach((bucket, bucketKey) => {
      if (bucket.resetAt <= now) buckets.delete(bucketKey);
    });
  }
  // Never evict a live bucket: spraying unique keys must not reset an
  // attacker's own limiter or drop the admin-login bucket. Once the map is
  // full, new keys share one overflow bucket.
  const effectiveKey =
    !buckets.has(key) && buckets.size >= MAX_BUCKETS ? OVERFLOW_BUCKET : key;

  const current = buckets.get(effectiveKey);
  if (!current || current.resetAt <= now) {
    buckets.set(effectiveKey, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSeconds: 0, remaining: limit - 1 };
  }

  current.count += 1;
  if (current.count > limit) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)),
      remaining: 0,
    };
  }
  return {
    allowed: true,
    retryAfterSeconds: 0,
    remaining: Math.max(0, limit - current.count),
  };
}

export function getClientIp(req: NextRequest): string {
  const trustProxy =
    process.env.LABFLOW_TRUST_PROXY === '1' ||
    Boolean(
      process.env.VERCEL ||
        process.env.RENDER ||
        process.env.FLY_APP_NAME ||
        process.env.RAILWAY_ENVIRONMENT ||
        process.env.K_SERVICE ||
        process.env.WEBSITE_INSTANCE_ID
    );
  if (!trustProxy) return 'direct';
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim() || 'unknown';
  return req.headers.get('x-real-ip') || 'unknown';
}

export function isSecureRequest(req: NextRequest): boolean {
  return (
    req.nextUrl.protocol === 'https:' ||
    req.headers.get('x-forwarded-proto') === 'https'
  );
}

/**
 * Same-origin check for cookie-authenticated mutations. Requests without an
 * Origin/Referer are allowed for non-browser clients (curl/tests); browsers
 * always send one for JSON POST/PUT with cookies.
 */
export function isSameOriginRequest(req: NextRequest): boolean {
  const origin = req.headers.get('origin');
  const referer = req.headers.get('referer');
  const candidate = origin || referer;
  if (!candidate) return true;

  try {
    const candidateUrl = new URL(candidate);
    const requestUrl = req.nextUrl;
    if (candidateUrl.origin !== requestUrl.origin) return false;
    if (origin) return true;

    // Referer is allowed only for same-origin navigation/subresources.
    return candidateUrl.origin === requestUrl.origin;
  } catch {
    return false;
  }
}

export function rateLimitResponse(retryAfterSeconds: number): Response {
  return new Response(
    JSON.stringify({ error: 'Too many requests', code: 'RATE_LIMITED' }),
    {
      status: 429,
      headers: {
        'Content-Type': 'application/json',
        'Retry-After': String(retryAfterSeconds),
      },
    }
  );
}

export function forbiddenOriginResponse(): Response {
  return new Response(
    JSON.stringify({ error: 'Cross-origin request rejected', code: 'CSRF_ORIGIN_MISMATCH' }),
    { status: 403, headers: { 'Content-Type': 'application/json' } }
  );
}
