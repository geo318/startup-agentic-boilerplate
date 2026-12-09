// Reference solution, used only by the benchmark's own tests.

export function createLimiter({ capacity, refillPerSecond, now = Date.now }) {
  const buckets = new Map();
  return {
    take(key, cost = 1) {
      if (!Number.isInteger(cost) || cost < 1) throw new TypeError("cost must be a positive integer");
      if (cost > capacity) throw new RangeError("cost is above capacity");
      const time = now();
      const bucket = buckets.get(key) ?? { tokens: capacity, at: time };
      const elapsed = Math.max(0, time - bucket.at);
      bucket.tokens = Math.min(capacity, bucket.tokens + (elapsed * refillPerSecond) / 1000);
      bucket.at = time;
      buckets.set(key, bucket);
      if (bucket.tokens >= cost) {
        bucket.tokens -= cost;
        return { allowed: true, remaining: Math.floor(bucket.tokens), retryAfterMs: 0 };
      }
      const retryAfterMs = Math.ceil(((cost - bucket.tokens) * 1000) / refillPerSecond);
      return { allowed: false, remaining: Math.floor(bucket.tokens), retryAfterMs };
    },
  };
}
