import { describe, expect, it } from "vitest";
import { findExactIdentityDuplicatePairs } from "../src/core/identity-reconciliation.js";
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


  it("classifies exact provider ID collisions separately from title suggestions", async () => {
    const { findDuplicateCandidates } = await import("../src/core/identity-reconciliation.js");
    const exactA = {
      ...anime("animego:1", { animego: "1", myanimelist: "100" }),
      titles: { english: "Death Note", synonyms: [] },
      year: 2006,
      format: "TV" as const,
    };
    const exactB = {
      ...anime("anixart:2", { anixart: "2", myanimelist: "100" }),
      titles: { romaji: "Death Note", synonyms: [] },
      year: 2006,
      format: "TV" as const,
    };
    const likelyA = {
      ...anime("local:death-note", {}),
      titles: { english: "Death Note", synonyms: [] },
      year: 2006,
      format: "TV" as const,
    };
    const likelyB = {
      ...anime("catalog:death-note", {}),
      titles: { romaji: "Death Note", synonyms: [] },
      year: 2006,
      format: "TV" as const,
    };

    const candidates = findDuplicateCandidates([exactA, exactB, likelyA, likelyB]);
    expect(candidates[0]).toMatchObject({
      classification: "confirmed",
      sharedServices: ["myanimelist"],
      confidence: 100,
    });
    expect(candidates.some((candidate) =>
      candidate.first.id === "local:death-note" &&
      candidate.second.id === "catalog:death-note" &&
      candidate.classification === "likely",
    )).toBe(true);
  });

  it("does not suggest different numbered seasons as duplicate candidates", async () => {
    const { findDuplicateCandidates } = await import("../src/core/identity-reconciliation.js");
    const first = {
      ...anime("one", { animego: "1" }),
      titles: { english: "Kaguya-sama Season 1", synonyms: [] },
      year: 2019,
      format: "TV" as const,
    };
    const second = {
      ...anime("two", { anixart: "2" }),
      titles: { english: "Kaguya-sama Season 2", synonyms: [] },
      year: 2020,
      format: "TV" as const,
    };

    expect(findDuplicateCandidates([first, second])).toEqual([]);
  });

  it("reports every pair in a multi-record collision for manual review", () => {
    const first = anime("one", { myanimelist: "123" });
    const second = anime("two", { myanimelist: "123" });
    const third = anime("three", { myanimelist: "123" });

    expect(findExactIdentityDuplicatePairs([first, second, third])).toHaveLength(3);
  });
});
