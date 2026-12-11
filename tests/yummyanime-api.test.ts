import { afterEach, describe, expect, it, vi } from "vitest";
import {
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

  it("rejects non-numeric IDs before making a network request", () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    expect(() => updateYummyAnimeRating("anime-42", 8)).toThrow("Некорректный YummyAnime ID");
    expect(() => syncYummyAnimeProgress("42x", 3)).toThrow("Некорректный YummyAnime ID");
    expect(() => removeYummyAnimeProgress("video-50002")).toThrow("Некорректный YummyAnime video ID");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
