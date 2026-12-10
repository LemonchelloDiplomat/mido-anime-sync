import { describe, expect, it } from "vitest";
import { findAnixartOnlyDuplicateCandidates, findAnixartOnlyDuplicateCandidatesAsync, findDuplicateCandidates, findDuplicateCandidatesAsync, groupDuplicateCandidates, findExactIdentityDuplicatePairs, getExactIdentityDuplicateConflicts } from "../src/core/identity-reconciliation.js";
import { getAnimeIdentityHardConflicts, findAnimeMatches } from "../src/core/matching.js";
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

  it("reports every pair in a multi-record collision for manual review", () => {
    const first = anime("one", { myanimelist: "123" });
    const second = anime("two", { myanimelist: "123" });
    const third = anime("three", { myanimelist: "123" });

    expect(findExactIdentityDuplicatePairs([first, second, third])).toHaveLength(3);
  });
});


describe("responsive duplicate scanning", () => {
  it("returns the same candidates as the synchronous matcher and reports both progress phases", async () => {
    const records = [
      { ...anime("one", { myanimelist: "same-id" }), titles: { english: "Death Note", synonyms: [] }, year: 2006, format: "TV" as const },
      { ...anime("two", { myanimelist: "same-id" }), titles: { romaji: "Death Note", synonyms: [] }, year: 2006, format: "TV" as const },
      { ...anime("three", {}), titles: { english: "Fullmetal Alchemist", synonyms: [] }, year: 2003, format: "TV" as const },
      { ...anime("four", {}), titles: { romaji: "Fullmetal Alchemist", synonyms: [] }, year: 2003, format: "TV" as const },
      anime("five", {}),
      anime("six", {}),
    ];
    const progress: Array<{ completed: number; total: number }> = [];
    const asyncResults = await findDuplicateCandidatesAsync(records, (value) => progress.push(value));

    expect(asyncResults).toEqual(findDuplicateCandidates(records));
    expect(progress[0]).toEqual({ completed: 1, total: records.length * 2 });
    expect(progress.at(-1)).toEqual({ completed: records.length * 2, total: records.length * 2 });
    expect(progress.some((value) => value.completed === records.length)).toBe(true);
  });

  it("yields to the UI event loop during a full-library scan", async () => {
    const records = Array.from({ length: 12 }, (_, index) => anime(`record-${index}`, {}));
    let timerRan = false;
    globalThis.setTimeout(() => { timerRan = true; }, 0);
    await findDuplicateCandidatesAsync(records);
    expect(timerRan).toBe(true);
  });

  it("keeps the Anixart-only async queue equivalent to the synchronous queue", async () => {
    const anixartOnly = {
      ...anime("anixart:1", { anixart: "1" }),
      titles: { english: "Example Anime", synonyms: [] },
      year: 2020,
      format: "TV" as const,
    };
    const canonical = {
      ...anime("mal:1", { myanimelist: "1" }),
      titles: { romaji: "Example Anime", synonyms: [] },
      year: 2020,
      format: "TV" as const,
    };
    const records = [anixartOnly, canonical, anime("other", {})];
    const asyncResults = await findAnixartOnlyDuplicateCandidatesAsync(records);
    expect(asyncResults).toEqual(findAnixartOnlyDuplicateCandidates(records));
  });
});

describe("work identity boundaries", () => {
  const record = (id: string, title: string, format?: AnimeIdentity["format"], year = 2020): AnimeIdentity => ({
    ...anime(id, {}),
    titles: { english: title, synonyms: [] },
    year,
    ...(format ? { format } : {}),
  });

  it("rejects a franchise spin-off subtitle such as Explosion as a duplicate", () => {
    const main = record("main", "По велению адской сестры", "TV");
    const explosion = record("explosion", "По велению адской сестры Взрыв", "TV");
    expect(getAnimeIdentityHardConflicts(main, explosion)).toContain("Различаются подзаголовки произведений");
    expect(findAnimeMatches(main, [explosion])).toEqual([]);
  });

  it("separates a TV season from its OVA", () => {
    const series = record("oregairu-tv2", "Розовая пора моей школьной жизни сплошной обман 2", "TV");
    const ova = record("oregairu-ova", "Розовая пора моей школьной жизни сплошной обман 2 OVA", "OVA");
    expect(getAnimeIdentityHardConflicts(series, ova)).toContain("Тип произведения различается");
    expect(findAnimeMatches(series, [ova])).toEqual([]);
  });

  it("keeps alternate names of the same OVA compatible", () => {
    const secondTitle = "Розовая пора моей школьной жизни сплошной обман ТВ-2 OVA";
    const first = {
      ...record("ova-a", "Как и ожидалось, моя школьная романтическая жизнь не удалась 2 OVA", "OVA"),
      titles: { english: "Как и ожидалось, моя школьная романтическая жизнь не удалась 2 OVA", synonyms: [secondTitle] },
    };
    const second = {
      ...record("ova-b", secondTitle, "OVA"),
      titles: { english: secondTitle, synonyms: ["Как и ожидалось, моя школьная романтическая жизнь не удалась 2 OVA"] },
    };
    expect(getAnimeIdentityHardConflicts(first, second)).toEqual([]);
    expect(findAnimeMatches(first, [second])).toHaveLength(1);
  });

  it("keeps High School DxD episode 13 separate from New OVA", () => {
    const episode = record("dxd-episode", "Старшая школа DxD: Рождение — Эпизод 13", "SPECIAL");
    const ova = record("dxd-ova", "Старшая школа DxD New OVA", "OVA");
    expect(getAnimeIdentityHardConflicts(episode, ova)).toContain("Тип произведения различается");
    expect(findAnimeMatches(episode, [ova])).toEqual([]);
  });

  it("separates a movie from an OVA in the same franchise", () => {
    const movie = record("konosuba-movie", "Богиня благословляет этот прекрасный мир: Багровая легенда", "MOVIE");
    const ova = record("konosuba-ova", "Этот замечательный мир! OVA", "OVA");
    expect(getAnimeIdentityHardConflicts(movie, ova)).toContain("Тип произведения различается");
    expect(findAnimeMatches(movie, [ova])).toEqual([]);
  });

  it("does not merge a connected chain when the endpoints conflict", () => {
    const a = record("a", "По велению адской сестры", "TV");
    const b = record("b", "По велению адской сестры", "TV");
    const c = record("c", "По велению адской сестры Взрыв", "TV");
    const candidate = (first: AnimeIdentity, second: AnimeIdentity) => ({
      first, second, classification: "manual_review" as const, confidence: 80,
      evidence: [], sharedServices: [],
    });
    const groups = groupDuplicateCandidates([candidate(a, b), candidate(b, c)]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.members.map((item) => item.id)).toEqual(["a", "b"]);
    expect(groups[0]?.candidates).toHaveLength(1);
  });
});

describe("duplicate candidate grouping", () => {
  it("groups connected pair matches into one title group and keeps disconnected matches separate", () => {
    const a = anime("a", { animego: "a" });
    const b = anime("b", { myanimelist: "b" });
    const c = anime("c", { anixart: "c" });
    const d = anime("d", { anilist: "d" });
    const e = anime("e", { shikimori: "e" });
    const candidate = (first: AnimeIdentity, second: AnimeIdentity) => ({
      first, second, classification: "manual_review" as const, confidence: 80,
      evidence: [], sharedServices: [],
    });
    const groups = groupDuplicateCandidates([
      candidate(a, b), candidate(b, c), candidate(d, e),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.members.map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(groups[0]?.candidates).toHaveLength(2);
    expect(groups[1]?.members.map((item) => item.id)).toEqual(["d", "e"]);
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
