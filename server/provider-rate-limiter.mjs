export interface ProviderRateLimitOptions {
  minIntervalMs: number;
  maxRequestsPerMinute: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

/**
 * Serializes provider requests and enforces both a minimum spacing and a
 * rolling per-minute budget. The queue is released even when a request fails.
 */
export function createProviderRateLimiter(options: ProviderRateLimitOptions) {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((milliseconds: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const minIntervalMs = Math.max(0, options.minIntervalMs);
  const maxRequestsPerMinute = Math.max(1, Math.floor(options.maxRequestsPerMinute));
  let tail: Promise<void> = Promise.resolve();
  let lastStartedAt = 0;
  let requestStarts: number[] = [];

  return async function run<T>(request: () => Promise<T>): Promise<T> {
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => { release = resolve; });
    await previous;

    try {
      let currentTime = now();
      requestStarts = requestStarts.filter((startedAt) => currentTime - startedAt < 60_000);
      const spacingDelay = Math.max(0, lastStartedAt + minIntervalMs - currentTime);
      const minuteDelay = requestStarts.length >= maxRequestsPerMinute
        ? Math.max(0, requestStarts[0]! + 60_000 - currentTime)
        : 0;
      const delay = Math.max(spacingDelay, minuteDelay);
      if (delay > 0) await sleep(delay);
      currentTime = now();
      lastStartedAt = currentTime;
      requestStarts.push(currentTime);
      return await request();
    } finally {
      release();
    }
  };
}
