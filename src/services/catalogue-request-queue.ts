type CatalogueProvider = "anilist" | "shikimori" | "myanimelist" | "kitsu";

type QueueState = {
  tail: Promise<void>;
  nextRequestAt: number;
  blockedUntil: number;
};

const IS_TEST = import.meta.env.MODE === "test";

const MIN_INTERVAL_MS: Record<CatalogueProvider, number> = {
  // Conservative pacing avoids bursts against public APIs and leaves room for
  // other applications using the same public IP. Vitest uses zero pacing.
  anilist: IS_TEST ? 0 : 1_200,
  shikimori: IS_TEST ? 0 : 1_500,
  myanimelist: IS_TEST ? 0 : 500,
  kitsu: IS_TEST ? 0 : 1_500,
};

const queues = new Map<CatalogueProvider, QueueState>();

function getQueue(provider: CatalogueProvider): QueueState {
  let state = queues.get(provider);
  if (!state) {
    state = { tail: Promise.resolve(), nextRequestAt: 0, blockedUntil: 0 };
    queues.set(provider, state);
  }
  return state;
}

function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted) return Promise.reject(abortError());
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timeout = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timeout);
      reject(abortError());
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function parseRetryAfter(value: string | null | undefined, now: number): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1_000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

/**
 * Serializes every request to a catalogue across all callers in this runtime.
 * A 429 pauses the whole provider queue, not only the request that received it.
 * The last 429 response is returned to the caller so its normal HTTP diagnostic
 * can retain the response body, status and final URL.
 */
export async function withCatalogueRateLimit<T>(
  provider: CatalogueProvider,
  request: () => Promise<T>,
  getStatus: (response: T) => number,
  getRetryAfter: (response: T) => string | null | undefined,
  signal?: AbortSignal,
): Promise<T> {
  const state = getQueue(provider);
  const previous = state.tail;
  let release!: () => void;
  state.tail = new Promise<void>((resolve) => { release = resolve; });

  await previous;
  try {
    for (let attempt = 0; attempt <= 2; attempt += 1) {
      if (signal?.aborted) throw abortError();
      const now = Date.now();
      const delay = Math.max(
        state.nextRequestAt - now,
        state.blockedUntil - now,
        0,
      );
      if (delay > 0) await wait(delay, signal);

      const startedAt = Date.now();
      state.nextRequestAt = startedAt + MIN_INTERVAL_MS[provider];
      const response = await request();
      if (getStatus(response) !== 429) return response;

      const serverDelay = parseRetryAfter(getRetryAfter(response), Date.now());
      const fallbackDelay = IS_TEST ? 1 : Math.min(300_000, 60_000 * (2 ** attempt));
      // A valid Retry-After is authoritative. Use the conservative fallback
      // only when the provider omitted or malformed the header.
      const retryDelay = serverDelay === null
        ? fallbackDelay
        : Math.max(serverDelay, IS_TEST ? 1 : 250);
      state.blockedUntil = Date.now() + retryDelay;

      if (attempt === 2) return response;
    }
    throw new Error(`Не удалось выполнить запрос к каталогу ${provider}.`);
  } finally {
    release();
  }
}

/** Clears only in-memory pacing state; persistent title cache is independent. */
export function resetCatalogueRequestQueuesForTests(): void {
  queues.clear();
}
