export interface ProviderRateLimiterOptions {
  minIntervalMs: number;
  maxRequestsPerMinute: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

/** Serializes provider requests and enforces spacing and a rolling per-minute limit. */
export function createProviderRateLimiter(
  options: ProviderRateLimiterOptions,
): <T>(request: () => Promise<T>) => Promise<T>;
