import { afterEach, describe, expect, it, vi } from "vitest";
import { updateYummyAnimePersonalState } from "../src/services/yummyanime-api.js";

afterEach(() => vi.restoreAllMocks());

describe("YummyAnime personal-state writes", () => {
  it("writes supported status and favorite fields, then verifies them from a fresh list read", async () => {
    const calls: Array<{ path: string; method: string; body: unknown }> = [];
    const accountRow = {
      anime_id: 10001,
      title: "Sample Chronicle",
      user: {
        rate: 9,
        list: {
          is_fav: false,
          list: { id: 2, title: "Completed" },
          progress: 5,
        },
      },
    };
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      calls.push({ path: url.pathname, method, body });
      const payload = url.pathname === "/api/yummyanime/lists"
        ? { entries: [accountRow] }
        : { ok: true };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(fetcher);

    await expect(updateYummyAnimePersonalState("10001", {
      status: "COMPLETED",
      favorite: false,
    })).resolves.toEqual({ verified: true });

    expect(calls).toEqual([
      { path: "/api/yummyanime/list", method: "POST", body: { animeId: "10001", listId: 2 } },
      { path: "/api/yummyanime/favorite", method: "POST", body: { animeId: "10001", favorite: false } },
      { path: "/api/yummyanime/lists", method: "GET", body: null },
    ]);
  });

  it("refuses to guess a YummyAnime list mapping for rewatching", async () => {
    const fetcher = vi.fn();
    vi.spyOn(globalThis, "fetch").mockImplementation(fetcher);

    await expect(updateYummyAnimePersonalState("10001", { status: "REWATCHING" }))
      .rejects.toThrow("does not expose a matching list");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does not report success when the provider read-back differs from the requested state", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      entries: [{
        anime_id: 10001,
        title: "Sample Chronicle",
        user: { rate: 9, list: { is_fav: true, list: { id: 0 }, progress: 5 } },
      }],
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.spyOn(globalThis, "fetch").mockImplementation(fetcher);

    await expect(updateYummyAnimePersonalState("10001", { favorite: false }))
      .rejects.toThrow("did not confirm the updated favorite");
  });
});
