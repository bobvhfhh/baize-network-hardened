function nowMs() {
  return Date.now();
}

function normalizePositiveInteger(value, fallback) {
  const parsed = Number(value);

  if (!Number.isSafeInteger(Math.floor(parsed)) || parsed < 1) {
    return fallback;
  }

  return Math.floor(parsed);
}

export class RateLimiterService {
  constructor({ limit = 8, maxBuckets = 10_000, now = nowMs, windowMs = 15 * 60 * 1000 } = {}) {
    this.limit = normalizePositiveInteger(limit, 8);
    this.maxBuckets = normalizePositiveInteger(maxBuckets, 10_000);
    this.now = now;
    this.windowMs = normalizePositiveInteger(windowMs, 15 * 60 * 1000);
    this.buckets = new Map();
    this.nextExpiryAt = Infinity;
  }

  check(key = "") {
    const normalizedKey = String(key || "global");
    const current = this.now();
    this.pruneExpired(current);
    const bucket = this.buckets.get(normalizedKey);

    if (!bucket) {
      if (this.buckets.size >= this.maxBuckets) {
        return this.denied(current, this.nextExpiryAt);
      }

      const next = { count: 1, resetAt: current + this.windowMs };
      this.buckets.set(normalizedKey, next);
      this.nextExpiryAt = Math.min(this.nextExpiryAt, next.resetAt);
      return { allowed: true, remaining: this.limit - 1, retryAfterSeconds: 0 };
    }

    bucket.count = Math.min(bucket.count + 1, this.limit + 1);

    if (bucket.count > this.limit) {
      return this.denied(current, bucket.resetAt);
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.limit - bucket.count),
      retryAfterSeconds: 0,
    };
  }

  reset(key = "") {
    this.buckets.delete(String(key || "global"));
  }

  denied(current, resetAt) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(1, Math.ceil((resetAt - current) / 1000)),
    };
  }

  pruneExpired(current = this.now()) {
    if (current < this.nextExpiryAt) {
      return;
    }

    this.nextExpiryAt = Infinity;

    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= current) {
        this.buckets.delete(key);
      } else {
        this.nextExpiryAt = Math.min(this.nextExpiryAt, bucket.resetAt);
      }
    }
  }
}
