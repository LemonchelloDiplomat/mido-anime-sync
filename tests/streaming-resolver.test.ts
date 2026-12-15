import { describe, expect, it } from "vitest";
import type { AnimeIdentity } from "../src/core/types.js";
import { getKnownCrossServiceIds, matchStreamingSearchTitle, streamingResolverCapabilities } from "../src/services/streaming-resolver.js";

const anime: AnimeIdentity = {
  id: "anilist:1",
  year: 2023,
  titles: {
    romaji: "Sousou no Frieren",
    english: "Frieren: Beyond Journey's End",
    synonyms: ["Frieren"],
  },
  externalIds: { anilist: "1", myanimelist: "52991" },
};

describe("streaming resolver identity matching", () => {
  it("prefers an exact MAL identity over title-only candidates", () => {
    const result = matchStreamingSearchTitle(anime, [
      { provider: "animego", externalId: "wrong", url: "/", title: "Frieren", alternativeTitles: [], year: 2023 },
      { provider: "animego", externalId: "mal-match", url: "/", title: "Another title", alternativeTitles: [], year: 2020,
        identity: { ...anime, externalIds: { animego: "mal-match", myanimelist: "52991" } } },
    ]);
    expect(result?.externalId).toBe("mal-match");
  });

  it("matches normalized romaji/English titles when the year is compatible", () => {
    const result = matchStreamingSearchTitle(anime, [
      { provider: "yummyanime", externalId: "bad-year", url: "/", title: "Sousou no Frieren", alternativeTitles: [], year: 2022 },
      { provider: "yummyanime", externalId: "good", url: "/", title: "Frieren: Beyond Journey's End", alternativeTitles: [], year: 2023 },
    ]);
    expect(result?.externalId).toBe("good");
  });

  it("keeps MAL and Shikimori IDs distinct instead of assuming they are interchangeable", () => {
    expect(getKnownCrossServiceIds(anime)).toEqual({ mal: "52991", shikimori: null });
    expect(streamingResolverCapabilities).toMatchObject({ animego: true, yummyanime: true, anixart: false });
  });
});
