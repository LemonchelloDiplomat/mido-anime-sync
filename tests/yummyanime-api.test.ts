import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchAllYummyAnimeHistory,
  removeYummyAnimeProgress,
  syncYummyAnimeProgress,
  updateYummyAnimeRating,
} from "../src/services/yummyanime-api.js";

afterEach(() => vi.unstubAllGlobals());

describe("YummyAnime API client ID validation", () => {
  it("accepts numeric anime and video IDs", async () => {
    const fetcher = vi.fn(async () => ({
      ok: true,
      status: 200,
      async json() { return { ok: true }; },
    }));
    vi.stubGlobal("fetch", fetcher);

    await updateYummyAnimeRating("42", 8);
    await syncYummyAnimeProgress("42", 3);
    await removeYummyAnimeProgress("50002");

    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("continues pagination when raw history rows are skipped by the parser", async () => {
    const firstPage = Array.from({ length: 500 }, (_, index) => index === 499
      ? { malformed: true }
      : { anime_id: 700, anime_title: "Page One", ep_title: String(index + 1), video_id: 10000 + index });
    const secondPage = [
      { anime_id: 701, anime_title: "Page Two", ep_title: "1", video_id: 20001 },
    ];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const rows = url.includes("offset=500") ? secondPage : firstPage;
      return {
        ok: true,
        status: 200,
        async json() { return { entries: rows, count: rows.length }; },
      };
    });
    vi.stubGlobal("fetch", fetcher);

    const snapshot = await fetchAllYummyAnimeHistory();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(snapshot.entries.map((entry) => entry.animeId)).toEqual(["yummyanime:700", "yummyanime:701"]);
  });

  it("rejects non-numeric IDs before making a network request", () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    expect(() => updateYummyAnimeRating("anime-42", 8)).toThrow("Некорректный YummyAnime ID");
    expect(() => syncYummyAnimeProgress("42x", 3)).toThrow("Некорректный YummyAnime ID");
    expect(() => removeYummyAnimeProgress("video-50002")).toThrow("Некорректный YummyAnime video ID");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
