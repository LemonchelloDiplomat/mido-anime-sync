import { afterEach, describe, expect, it, vi } from "vitest";
import { resetCatalogueRequestQueuesForTests, withCatalogueRateLimit } from "../src/services/catalogue-request-queue.js";

afterEach(() => {
  resetCatalogueRequestQueuesForTests();
  vi.useRealTimers();
});

describe("shared catalogue request queue", () => {
  it("serializes requests to the same provider", async () => {
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });

    const first = withCatalogueRateLimit(
      "anilist",
      async () => {
        events.push("first-start");
        await firstGate;
        events.push("first-end");
        return { status: 200 };
      },
      (response) => response.status,
      () => null,
    );
    const second = withCatalogueRateLimit(
      "anilist",
      async () => {
        events.push("second");
        return { status: 200 };
      },
      (response) => response.status,
      () => null,
    );

    await Promise.resolve();
    expect(events).toEqual(["first-start"]);
    releaseFirst();
    await Promise.all([first, second]);
    expect(events).toEqual(["first-start", "first-end", "second"]);
  });

  it("retries a 429 and honors the provider response before releasing the queue", async () => {
    vi.useFakeTimers();
    const request = vi.fn<() => Promise<{ status: number; retryAfter: string | null }>>()
      .mockResolvedValueOnce({ status: 429, retryAfter: "0" })
      .mockResolvedValueOnce({ status: 200, retryAfter: null });

    const resultPromise = withCatalogueRateLimit(
      "shikimori",
      request,
      (response) => response.status,
      (response) => response.retryAfter,
    );

    await vi.advanceTimersByTimeAsync(1);
    await expect(resultPromise).resolves.toEqual({ status: 200, retryAfter: null });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("keeps the last 429 response available to the caller after bounded retries", async () => {
    vi.useFakeTimers();
    const request = vi.fn<() => Promise<{ status: number; retryAfter: string | null }>>()
      .mockResolvedValue({ status: 429, retryAfter: null });
    const resultPromise = withCatalogueRateLimit(
      "anilist",
      request,
      (response) => response.status,
      (response) => response.retryAfter,
    );

    await vi.advanceTimersByTimeAsync(3);
    await expect(resultPromise).resolves.toEqual({ status: 429, retryAfter: null });
    expect(request).toHaveBeenCalledTimes(3);
  });
});
