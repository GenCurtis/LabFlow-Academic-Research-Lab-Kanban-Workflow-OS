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

function trustedProxyHops(): number {
  const raw = Number(process.env.LABFLOW_TRUSTED_PROXY_HOPS);
  return Number.isInteger(raw) && raw >= 1 && raw <= 10 ? raw : 1;
}

/**
 * Client address for rate limiting. Behind a trusted proxy, X-Forwarded-For is
 * "<whatever the client sent>, ..., <address each proxy saw>": proxies append,
 * so only the right-most `LABFLOW_TRUSTED_PROXY_HOPS` entries are trustworthy.
 * The left-most entry is attacker-controlled and must never key a limiter.
 */
function isProxyTrusted(): boolean {
  return (
    process.env.LABFLOW_TRUST_PROXY === '1' ||
    Boolean(
      process.env.VERCEL ||
        process.env.RENDER ||
        process.env.FLY_APP_NAME ||
        process.env.RAILWAY_ENVIRONMENT ||
        process.env.K_SERVICE ||
        process.env.WEBSITE_INSTANCE_ID
    )
  );
}

export function getClientIp(req: NextRequest): string {
  if (!isProxyTrusted()) return 'direct';
  const forwarded = (req.headers.get('x-forwarded-for') || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (forwarded.length > 0) {
    const index = Math.max(0, forwarded.length - trustedProxyHops());
    return forwarded[index] || 'unknown';
  }
  return req.headers.get('x-real-ip')?.trim() || 'unknown';
}

function firstHeaderValue(req: NextRequest, name: string): string {
  return (req.headers.get(name) || '').split(',')[0].trim();
}

function configuredAppHost(): string {
  try {
    return process.env.LABFLOW_APP_URL ? new URL(process.env.LABFLOW_APP_URL).host.toLowerCase() : '';
  } catch {
    return '';
  }
}

/**
 * The origin the browser actually used to reach this server.
 *
 * `req.nextUrl` is built from the address the server was started on
 * (`localhost` under `next start`, `0.0.0.0` in the standalone Docker image),
 * not from the host the user typed, so it must not be used for links or for
 * Origin comparisons. The Host header is what the browser targeted; behind a
 * trusted proxy, X-Forwarded-Host/-Proto carry the public values.
 */
export function getRequestOrigin(req: NextRequest): string {
  const trusted = isProxyTrusted();
  const host =
    (trusted && firstHeaderValue(req, 'x-forwarded-host')) ||
    req.headers.get('host') ||
    req.nextUrl.host;
  const proto =
    (trusted && firstHeaderValue(req, 'x-forwarded-proto')) ||
    req.nextUrl.protocol.replace(/:$/, '');
  return `${proto}://${host}`;
}

export function isSecureRequest(req: NextRequest): boolean {
  return (
    req.nextUrl.protocol === 'https:' ||
    req.headers.get('x-forwarded-proto') === 'https'
  );
}

/**
 * Same-origin check for cookie-authenticated requests. Browsers always send
 * Sec-Fetch-Site, so a cross-site request is rejected even when Origin and
 * Referer are stripped (e.g. a top-level navigation with no-referrer). Requests
 * without any of these headers come from non-browser clients (curl, cron,
 * tests), which cannot ride a victim's cookies, and are allowed.
 */
export function isSameOriginRequest(req: NextRequest): boolean {
  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;

  const origin = req.headers.get('origin');
  const referer = req.headers.get('referer');
  const candidate = origin || referer;
  if (!candidate) return true;

  try {
    // Compare hosts (name and port): a cross-site page cannot make the
    // victim's browser send our Host header with its own Origin. The scheme is
    // not compared so TLS terminated at an untrusted-by-config proxy still works.
    const allowedHosts = new Set(
      [
        req.headers.get('host'),
        req.nextUrl.host,
        isProxyTrusted() ? firstHeaderValue(req, 'x-forwarded-host') : '',
        configuredAppHost(),
      ]
        .filter((value): value is string => Boolean(value))
        .map((value) => value.toLowerCase())
    );
    return allowedHosts.has(new URL(candidate).host.toLowerCase());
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
