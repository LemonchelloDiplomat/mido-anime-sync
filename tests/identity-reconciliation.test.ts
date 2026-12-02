import { describe, expect, it } from "vitest";
import { findAnixartTitleDuplicatePairs, findExactIdentityDuplicatePairs } from "../src/core/identity-reconciliation.js";
import type { AnimeIdentity } from "../src/core/types.js";

function anime(
  id: string,
  externalIds: AnimeIdentity["externalIds"],
): AnimeIdentity {
  return {
    id,
    titles: { english: "Example Anime", synonyms: [] },
    externalIds,
  };
}

describe("exact identity reconciliation", () => {
  it("finds records sharing an exact ID across imports", () => {
    const mal = anime("mal:100", { myanimelist: "100" });
    const anilist = anime("anilist:200", { myanimelist: "100", anilist: "200" });

    expect(findExactIdentityDuplicatePairs([mal, anilist])).toEqual([
      { first: mal, second: anilist, sharedServices: ["myanimelist"] },
    ]);
  });

  it("does not use similar titles as identity evidence", () => {
    const first = anime("mal:1", { myanimelist: "1" });
    const second = anime("mal:2", { myanimelist: "2" });

    expect(findExactIdentityDuplicatePairs([first, second])).toEqual([]);
  });

  it("normalizes surrounding whitespace in external IDs", () => {
    const first = anime("mal:1", { myanimelist: " 123 " });
    const second = anime("anilist:2", { myanimelist: "123" });

    expect(findExactIdentityDuplicatePairs([first, second])).toHaveLength(1);
  });

  it("reports every pair in a multi-record collision for manual review", () => {
    const first = anime("one", { myanimelist: "123" });
    const second = anime("two", { myanimelist: "123" });
    const third = anime("three", { myanimelist: "123" });

    expect(findExactIdentityDuplicatePairs([first, second, third])).toHaveLength(3);
  });
});

describe("Anixart title duplicate reconciliation", () => {
  it("finds a safe Anixart-only duplicate by exact title, year and episode count", () => {
    const anixart = anime("anixart:10", { anixart: "10" });
    anixart.titles = { english: "Naruto", synonyms: ["Наруто"] };
    anixart.year = 2002;
    anixart.episodes = 220;
    const mal = anime("mal:20", { myanimelist: "20" });
    mal.titles = { english: "Naruto", synonyms: ["Наруто"] };
    mal.year = 2002;
    mal.episodes = 220;

    expect(findAnixartTitleDuplicatePairs([anixart, mal])).toEqual([
      { first: anixart, second: mal, sharedServices: ["anixart-title"] },
    ]);
  });

  it("does not merge conflicting years, episode counts, or ambiguous provider identities", () => {
    const anixart = anime("anixart:10", { anixart: "10" });
    anixart.titles = { english: "Naruto", synonyms: [] };
    anixart.year = 2002;
    anixart.episodes = 220;
    const wrongYear = anime("mal:20", { myanimelist: "20" });
    wrongYear.titles = { english: "Naruto", synonyms: [] };
    wrongYear.year = 2010;
    wrongYear.episodes = 220;
    const wrongEpisodes = anime("mal:21", { myanimelist: "21" });
    wrongEpisodes.titles = { english: "Naruto", synonyms: [] };
    wrongEpisodes.year = 2002;
    wrongEpisodes.episodes = 12;

    expect(findAnixartTitleDuplicatePairs([anixart, wrongYear, wrongEpisodes])).toEqual([]);
  });

  it("does not treat two Anixart records or two non-Anixart records as title duplicates", () => {
    const first = anime("anixart:10", { anixart: "10" });
    const second = anime("anixart:11", { anixart: "11" });
    const mal = anime("mal:20", { myanimelist: "20" });
    expect(findAnixartTitleDuplicatePairs([first, second, mal])).toEqual([]);
  });
});
