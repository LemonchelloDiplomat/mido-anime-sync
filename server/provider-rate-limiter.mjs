/**
 * @param {{minIntervalMs:number,maxRequestsPerMinute:number,now?:()=>number,sleep?:(milliseconds:number)=>Promise<void>}} options
 */
export function createProviderRateLimiter(options) {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((milliseconds) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const minIntervalMs = Math.max(0, options.minIntervalMs);
  const maxRequestsPerMinute = Math.max(1, Math.floor(options.maxRequestsPerMinute));
  let tail = Promise.resolve();
  let lastStartedAt = 0;
  let hasStarted = false;
  let requestStarts = [];

  return async function run(request) {
    const previous = tail;
    let release;
    tail = new Promise((resolve) => { release = resolve; });
    await previous;

    try {
      let currentTime = now();
      requestStarts = requestStarts.filter((startedAt) => currentTime - startedAt < 60_000);
      const spacingDelay = hasStarted ? Math.max(0, lastStartedAt + minIntervalMs - currentTime) : 0;
      const minuteDelay = requestStarts.length >= maxRequestsPerMinute
        ? Math.max(0, requestStarts[0] + 60_000 - currentTime)
        : 0;
      const delay = Math.max(spacingDelay, minuteDelay);
      if (delay > 0) await sleep(delay);
      currentTime = now();
      lastStartedAt = currentTime;
      hasStarted = true;
      requestStarts.push(currentTime);
      return await request();
    } finally {
      release();
    }
  };
}
