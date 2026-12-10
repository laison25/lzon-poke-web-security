export const loginLimit = 10;
export const rateWindow = 15 * 60 * 1000;

export function createRateLimiter(clock = Date.now) {
  const buckets = new Map();
  return {
    take(key, maximum) {
      const now = clock();
      let bucket = buckets.get(key);
      if (!bucket || bucket.until <= now) {
        if (!bucket && buckets.size >= 10_000) return null;
        bucket = { count: 0, until: now + rateWindow };
        buckets.set(key, bucket);
      }
      if (bucket.count >= maximum) return null;
      bucket.count++;
      return () => { bucket.count = Math.max(0, bucket.count - 1); };
    },
    prune() {
      const now = clock();
      for (const [key, bucket] of buckets) if (bucket.until <= now) buckets.delete(key);
    },
  };
}
