import { describe, expect, it } from "vitest";
import { createProviderRateLimiter } from "../server/provider-rate-limiter.mjs";

describe("provider rate limiter", () => {
  it("serializes concurrent requests and enforces spacing plus a rolling minute budget", async () => {
    let time = 0;
    const starts: number[] = [];
    const limiter = createProviderRateLimiter({
      minIntervalMs: 100,
      maxRequestsPerMinute: 2,
      now: () => time,
      sleep: async milliseconds => { time += milliseconds; },
    });
    await Promise.all([1, 2, 3, 4].map(() => limiter(async () => { starts.push(time); })));
    expect(starts).toEqual([0, 100, 60_000, 60_100]);
  });

  it("releases the serialized queue after a failed request", async () => {
    let time = 0;
    const limiter = createProviderRateLimiter({
      minIntervalMs: 50,
      maxRequestsPerMinute: 10,
      now: () => time,
      sleep: async milliseconds => { time += milliseconds; },
    });
    await expect(limiter(async () => { throw new Error("upstream failure"); })).rejects.toThrow("upstream failure");
    const result = await limiter(async () => "next request ran");
    expect(result).toBe("next request ran");
    expect(time).toBe(50);
  });
});
