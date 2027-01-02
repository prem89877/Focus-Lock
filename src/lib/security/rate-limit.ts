import { AppError } from "../errors/app-error.ts";

/**
 * Baseline fixed-window limiter held in process memory. It is per instance and resets on restart,
 * so it does NOT give a reliable limit across serverless instances. Production needs a shared
 * store or an edge/WAF rule.
 */
const buckets = new Map<string, { count: number; resetAt: number }>();
const MAX_BUCKETS = 10_000;

export function rateLimit(key: string, limit: number, windowMs: number, now = Date.now()): void {
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (buckets.size >= MAX_BUCKETS) {
      for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
      // Still full: drop the oldest entry so memory stays bounded.
      if (buckets.size >= MAX_BUCKETS) buckets.delete(buckets.keys().next().value as string);
    }
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    throw new AppError("RATE_LIMITED", "Too many requests, please try again later");
  }
}

/** Forwarding headers are trustworthy only behind a platform that overwrites them (e.g. Vercel). */
export function clientIp(request: Request): string {
  return (
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown"
  );
}

export function resetRateLimits(): void {
  buckets.clear();
}
