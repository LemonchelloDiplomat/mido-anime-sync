import { describe, expect, it } from "vitest";
import { findAnixartOnlyDuplicateCandidates, findDuplicateCandidates, findExactIdentityDuplicatePairs, findPotentialDuplicates, getExactIdentityDuplicateConflicts, isSafeAutomaticExactTitleOrEpisodeMatch, isSafeAutomaticCatalogueMergeMatch } from "../src/core/identity-reconciliation.js";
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

  it("marks exact-ID collisions with contradictory metadata for manual review", () => {
    const first = {
      ...anime("first", { myanimelist: "123", anilist: "200" }),
      titles: { english: "Kuroko's Basketball", synonyms: [] },
      year: 2012,
      format: "TV" as const,
    };
    const second = {
      ...anime("second", { myanimelist: "123", anilist: "999" }),
      titles: { english: "Kuroko's Basketball 2", synonyms: [] },
      year: 2013,
      format: "MOVIE" as const,
    };

    expect(getExactIdentityDuplicateConflicts(first, second)).toEqual(expect.arrayContaining([
      "Названия различаются",
      "Годы выхода различаются",
      "Форматы различаются",
      "Номера сезонов различаются",
      "Внешние ID различаются: anilist",
    ]));
    expect(findDuplicateCandidates([first, second])).toEqual([
      expect.objectContaining({
        classification: "manual_review",
        confidence: 70,
        sharedServices: ["myanimelist"],
      }),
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


  it("limits Anixart-only review to candidates against non-Anixart-only records", () => {
    const anixartOnly = {
      ...anime("anixart:10", { anixart: "10" }),
      titles: { english: "Example Anime", synonyms: [] },
      year: 2020,
      format: "TV" as const,
    };
    const existing = {
      ...anime("mal:20", { myanimelist: "20" }),
      titles: { romaji: "Example Anime", synonyms: [] },
      year: 2020,
      format: "TV" as const,
    };
    const anotherAnixartOnly = {
      ...anime("anixart:11", { anixart: "11" }),
      titles: { english: "Example Anime", synonyms: [] },
      year: 2020,
      format: "TV" as const,
    };

    const candidates = findAnixartOnlyDuplicateCandidates([
      anixartOnly, existing, anotherAnixartOnly,
    ]);
    expect(candidates).toHaveLength(2);
    expect(candidates.every((candidate) =>
      [candidate.first.id, candidate.second.id].includes("anixart:10") ||
      [candidate.first.id, candidate.second.id].includes("anixart:11")
    )).toBe(true);
    expect(candidates.every((candidate) =>
      !(candidate.first.id.startsWith("anixart:") && candidate.second.id.startsWith("anixart:"))
    )).toBe(true);
  });

  it("keeps Anixart title candidates visible when year or format is missing", () => {
    const anixartOnly = {
      ...anime("anixart:unknown", { anixart: "unknown" }),
      titles: { english: "Example Anime", synonyms: [] },
      year: 2020,
      format: "TV" as const,
    };
    const missingYear = {
      ...anime("mal:missing-year", { myanimelist: "missing-year" }),
      titles: { romaji: "Example Anime", synonyms: [] },
      format: "TV" as const,
    };
    const missingFormat = {
      ...anime("mal:missing-format", { myanimelist: "missing-format" }),
      titles: { romaji: "Example Anime", synonyms: [] },
      year: 2020,
    };
    const wrongYear = {
      ...anime("mal:wrong-year", { myanimelist: "wrong-year" }),
      titles: { romaji: "Example Anime", synonyms: [] },
      year: 2010,
      format: "TV" as const,
    };
    const wrongFormat = {
      ...anime("mal:wrong-format", { myanimelist: "wrong-format" }),
      titles: { romaji: "Example Anime", synonyms: [] },
      year: 2020,
      format: "MOVIE" as const,
    };

    const candidates = findAnixartOnlyDuplicateCandidates([
      anixartOnly, missingYear, missingFormat, wrongYear, wrongFormat,
    ]);
    const candidateIds = candidates.map((candidate) =>
      candidate.first.id === anixartOnly.id ? candidate.second.id : candidate.first.id,
    );

    expect(candidateIds).toEqual(expect.arrayContaining(["mal:missing-year", "mal:missing-format"]));
    expect(candidateIds).not.toEqual(expect.arrayContaining(["mal:wrong-year", "mal:wrong-format"]));
    expect(candidates.every((candidate) => candidate.classification === "manual_review")).toBe(true);
  });

  it("filters title-only and metadata-conflicting Anixart suggestions", () => {
    const anixartOnly = {
      ...anime("anixart:fruits", { anixart: "fruits" }),
      titles: { english: "Fruits Basket", synonyms: [] },
      year: 2019,
      format: "TV" as const,
    };
    const matchingExisting = {
      ...anime("animego:fruits", { animego: "fruits" }),
      titles: { romaji: "Fruits Basket", synonyms: [] },
      year: 2019,
      format: "TV" as const,
    };
    const titleOnly = {
      ...anime("mal:title-only", { myanimelist: "title-only" }),
      titles: { english: "Fruits Basket", synonyms: [] },
    };
    const wrongYear = {
      ...anime("mal:old", { myanimelist: "old" }),
      titles: { english: "Fruits Basket", synonyms: [] },
      year: 2001,
      format: "TV" as const,
    };
    const wrongFormat = {
      ...anime("mal:movie", { myanimelist: "movie" }),
      titles: { english: "Fruits Basket", synonyms: [] },
      year: 2019,
      format: "MOVIE" as const,
    };

    const candidates = findAnixartOnlyDuplicateCandidates([
      anixartOnly, matchingExisting, titleOnly, wrongYear, wrongFormat,
    ]);

    expect(candidates).toHaveLength(2);
    expect(candidates).toContainEqual(expect.objectContaining({
      first: expect.objectContaining({ id: "anixart:fruits" }),
      second: expect.objectContaining({ id: "animego:fruits" }),
      confidence: 90,
    }));
    expect(candidates).toContainEqual(expect.objectContaining({
      first: expect.objectContaining({ id: "anixart:fruits" }),
      second: expect.objectContaining({ id: "mal:title-only" }),
      classification: "manual_review",
      confidence: 65,
    }));
  });

  it("applies conservative metadata and season filters to the full-library queue", async () => {
    const { findDuplicateCandidates } = await import("../src/core/identity-reconciliation.js");
    const base = {
      titles: { english: "Attack on Titan", synonyms: [] },
      year: 2013,
      format: "TV" as const,
    };
    const first = {
      ...anime("animego:aot-1", { animego: "aot-1" }),
      ...base,
      titles: { english: "Attack on Titan Season 1", synonyms: [] },
    };
    const sameWork = {
      ...anime("anixart:aot-1", { anixart: "aot-1" }),
      ...base,
      titles: { romaji: "Attack on Titan Season 1", synonyms: [] },
    };
    const otherSeason = {
      ...anime("anixart:aot-2", { anixart: "aot-2" }),
      ...base,
      titles: { english: "Attack on Titan Season 2", synonyms: [] },
      year: 2017,
    };
    const unknownYear = {
      ...anime("mal:aot-unknown", { myanimelist: "aot-unknown" }),
      titles: { english: "Attack on Titan Season 1", synonyms: [] },
      format: "TV" as const,
    };

    const unknownFormat = {
      ...anime("mal:aot-format-unknown", { myanimelist: "aot-format-unknown" }),
      titles: { romaji: "Attack on Titan Season 1", synonyms: [] },
      year: 2013,
    };

    const candidates = findDuplicateCandidates([
      first, sameWork, otherSeason, unknownYear, unknownFormat,
    ]);

    const candidatePairs = candidates.map(({ first, second }) =>
      [first.id, second.id].sort().join(" + "),
    ).sort();

    expect(candidatePairs).toEqual([
      "animego:aot-1 + mal:aot-format-unknown",
      "anixart:aot-1 + mal:aot-format-unknown",
      "animego:aot-1 + anixart:aot-1",
      "animego:aot-1 + mal:aot-unknown",
      "anixart:aot-1 + mal:aot-unknown",
    ].sort());
    expect(candidates).toContainEqual(expect.objectContaining({
      first: expect.objectContaining({ id: "animego:aot-1" }),
      second: expect.objectContaining({ id: "anixart:aot-1" }),
      classification: "likely",
    }));
    expect(candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({
        first: expect.objectContaining({ id: "animego:aot-1" }),
        second: expect.objectContaining({ id: "mal:aot-unknown" }),
        classification: "manual_review",
      }),
      expect.objectContaining({
        first: expect.objectContaining({ id: "animego:aot-1" }),
        second: expect.objectContaining({ id: "mal:aot-format-unknown" }),
        classification: "manual_review",
      }),
    ]));
    expect(candidates.some((candidate) =>
      candidate.first.id === "animego:aot-1" &&
      candidate.second.id === "anixart:aot-2"
    )).toBe(false);
  });

  it("detects a full Mido record and a legacy AnimeGO stub by provider ID", () => {
    const full = {
      ...anime("mido:canonical", { animego: "162", anilist: "777" }),
      titles: { english: "Example Anime", synonyms: [] },
      year: 2020,
      format: "TV" as const,
    };
    const stub = {
      ...anime("animego:162", {}),
      titles: { english: "Example Anime", synonyms: [] },
      year: null,
    };

    const pairs = findExactIdentityDuplicatePairs([full, stub]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]?.sharedServices).toEqual(["animego"]);
    expect(findPotentialDuplicates([full, stub])).toEqual([
      expect.objectContaining({
        first: full,
        second: stub,
        classification: "confirmed",
      }),
    ]);
  });

  it("uses strict 95 percent title similarity only when known years match", () => {
    const full = {
      ...anime("mido:canonical", {}),
      titles: { english: "The Apothecary Diaries", synonyms: [] },
      year: 2023,
      format: "TV" as const,
    };
    const closeTitle = {
      ...anime("animego:legacy", {}),
      titles: { english: "The Apothecary Diarie", synonyms: [] },
      year: 2023,
      format: "TV" as const,
    };
    const wrongYear = { ...closeTitle, id: "animego:wrong-year", year: 2022 };

    const candidates = findPotentialDuplicates([full, closeTitle, wrongYear]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      first: full,
      second: closeTitle,
      classification: "manual_review",
      confidence: 95,
    });
  });

  it("reports every pair in a multi-record collision for manual review", () => {
    const first = anime("one", { myanimelist: "123" });
    const second = anime("two", { myanimelist: "123" });
    const third = anime("three", { myanimelist: "123" });

    expect(findExactIdentityDuplicatePairs([first, second, third])).toHaveLength(3);
  });
});


describe("safe automatic Anixart merge evidence", () => {
  it("accepts one exact canonical catalogue ID when metadata has no contradictions", async () => {
    const { isSafeAutomaticAnixartMergeMatch } = await import("../src/core/identity-reconciliation.js");
    const source = {
      ...anime("anixart:1", { anixart: "1" }),
      year: 2020,
      format: "TV" as const,
    };
    const target = {
      ...anime("animego:2", { animego: "2" }),
      year: 2020,
      format: "TV" as const,
    };
    expect(isSafeAutomaticAnixartMergeMatch(source, target, {
      score: 95,
      providers: ["shikimori"],
      sharedExternalIds: [{ service: "shikimori", id: "777" }],
      strongEvidenceProviders: ["shikimori"],
    })).toBe(true);
  });

  it("rejects even a one-year mismatch instead of treating it as a safe merge", async () => {
    const { isSafeAutomaticAnixartMergeMatch } = await import("../src/core/identity-reconciliation.js");
    const source = {
      ...anime("anixart:1", { anixart: "1" }),
      year: 2020,
      format: "TV" as const,
    };
    const target = {
      ...anime("animego:2", { animego: "2" }),
      year: 2021,
      format: "TV" as const,
    };
    expect(isSafeAutomaticAnixartMergeMatch(source, target, {
      score: 95,
      providers: ["shikimori"],
      sharedExternalIds: [{ service: "shikimori", id: "777" }],
      strongEvidenceProviders: ["shikimori"],
    })).toBe(false);
  });

  it("rejects a catalogue ID that is not included in the verified provider evidence", async () => {
    const { isSafeAutomaticAnixartMergeMatch } = await import("../src/core/identity-reconciliation.js");
    const source = anime("anixart:1", { anixart: "1" });
    const target = anime("animego:2", { animego: "2" });
    expect(isSafeAutomaticAnixartMergeMatch(source, target, {
      score: 95,
      providers: ["anilist"],
      sharedExternalIds: [{ service: "shikimori", id: "777" }],
      strongEvidenceProviders: [],
    })).toBe(false);
  });
});


describe("automatic Anixart evidence strength", () => {
  it("does not promote high scores from fuzzy matches across multiple catalogues", async () => {
    const { isSafeAutomaticAnixartMergeMatch } = await import("../src/core/identity-reconciliation.js");
    const source = { ...anime("anixart:1", { anixart: "1" }), year: 2020, format: "TV" as const };
    const target = { ...anime("animego:2", { animego: "2" }), year: 2020, format: "TV" as const };
    expect(isSafeAutomaticAnixartMergeMatch(source, target, {
      score: 95,
      providers: ["anilist", "shikimori"],
      sharedExternalIds: [
        { service: "anilist", id: "100" },
        { service: "shikimori", id: "200" },
      ],
      strongEvidenceProviders: [],
    })).toBe(false);
  });
});


describe("safe automatic exact-title reconciliation", () => {
  it("accepts an exact title with matching known year and format", () => {
    const first = { ...anime("mido:full", {}), year: 2022, format: "TV" as const };
    const second = { ...anime("animego:stub", {}), year: 2022, format: "TV" as const };
    expect(isSafeAutomaticExactTitleOrEpisodeMatch(first, second)).toBe(true);
  });

  it("accepts an exact title with the same positive episode total when year or format is unknown", () => {
    const first = { ...anime("mido:full", {}), episodes: 12 };
    const second = { ...anime("animego:stub", {}), episodes: 12 };
    expect(isSafeAutomaticExactTitleOrEpisodeMatch(first, second)).toBe(true);
  });

  it("rejects title-only matches without corroborating metadata", () => {
    const first = anime("mido:full", {});
    const second = anime("animego:stub", {});
    expect(isSafeAutomaticExactTitleOrEpisodeMatch(first, second)).toBe(false);
  });

  it("rejects known year contradictions even when episode totals match", () => {
    const first = { ...anime("mido:full", {}), year: 2020, episodes: 12 };
    const second = { ...anime("animego:stub", {}), year: 2021, episodes: 12 };
    expect(isSafeAutomaticExactTitleOrEpisodeMatch(first, second)).toBe(false);
  });
});


describe("safe automatic catalogue reconciliation", () => {
  it("accepts an exact AnimeGO ID corroborated by a strong title match", () => {
    const source = anime("animego:162", { animego: "162" });
    const target = anime("mido:canonical", { animego: "162" });
    expect(isSafeAutomaticCatalogueMergeMatch(source, target, {
      score: 95,
      providers: ["animego"],
      sharedExternalIds: [{ service: "animego", id: "162" }],
      strongEvidenceProviders: ["animego"],
    })).toBe(true);
  });

  it("rejects catalogue matches without strong evidence from the shared-ID provider", () => {
    const source = anime("animego:162", { animego: "162" });
    const target = anime("mido:canonical", { animego: "162" });
    expect(isSafeAutomaticCatalogueMergeMatch(source, target, {
      score: 95,
      providers: ["animego"],
      sharedExternalIds: [{ service: "animego", id: "162" }],
      strongEvidenceProviders: [],
    })).toBe(false);
  });

  it("rejects conflicting known external IDs despite a shared catalogue ID", () => {
    const source = anime("animego:162", { animego: "162", myanimelist: "10" });
    const target = anime("mido:canonical", { animego: "162", myanimelist: "11" });
    expect(isSafeAutomaticCatalogueMergeMatch(source, target, {
      score: 95,
      providers: ["animego"],
      sharedExternalIds: [{ service: "animego", id: "162" }],
      strongEvidenceProviders: ["animego"],
    })).toBe(false);
  });
});
