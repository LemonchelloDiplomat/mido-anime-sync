import { describe, expect, it } from "vitest";
import { findAnimeMatches, normalizeAnimeTitle } from "../src/core/matching.js";
import type { AnimeIdentity } from "../src/core/types.js";

function createAnime(overrides: Partial<AnimeIdentity> = {}): AnimeIdentity {
  return {
    id: crypto.randomUUID(),
    titles: {
      english: "Death Note",
      romaji: "Death Note",
      synonyms: [],
    },
    externalIds: {},
    year: 2006,
    format: "TV",
    episodes: 37,
    ...overrides,
  };
}

describe("anime matching", () => {
  it("normalizes titles", () => {
    expect(normalizeAnimeTitle("Death Note!")).toBe("death note");
    expect(normalizeAnimeTitle("  DEATH   NOTE ")).toBe("death note");
  });

  it("finds a high-confidence match", () => {
    const source = createAnime({ id: "source" });
    const candidate = createAnime({ id: "candidate" });

    const matches = findAnimeMatches(source, [candidate]);

    expect(matches).toHaveLength(1);
    expect(matches[0]?.confidence).toBe("high");
    expect(matches[0]?.score).toBe(90);
  });

  it("does not automatically trust a different release year", () => {
    const source = createAnime({ id: "source" });
    const candidate = createAnime({
      id: "candidate",
      year: 2015,
    });

    const matches = findAnimeMatches(source, [candidate]);

    expect(matches).toHaveLength(1);
    expect(matches[0]?.confidence).toBe("review");
  });

  it("reduces confidence when formats differ", () => {
    const source = createAnime({ id: "source" });
    const candidate = createAnime({
      id: "candidate",
      format: "MOVIE",
    });

    const matches = findAnimeMatches(source, [candidate]);

    expect(matches[0]?.confidence).toBe("review");
  });

  it("matches identical external IDs from the same service", () => {
    const source = createAnime({
      id: "source",
      externalIds: { myanimelist: "123" },
    });

    const candidate = createAnime({
      id: "candidate",
      externalIds: { myanimelist: "123" },
    });

    const matches = findAnimeMatches(source, [candidate]);

    expect(matches[0]?.confidence).toBe("high");
    expect(matches[0]?.score).toBe(100);
  });

  it("requires review when shared external IDs have conflicting titles", () => {
    const source = createAnime({
      id: "source",
      externalIds: { myanimelist: "123" },
    });

    const candidate = createAnime({
      id: "candidate",
      externalIds: { myanimelist: "123" },
      titles: {
        english: "Naruto",
        synonyms: [],
      },
    });

    const matches = findAnimeMatches(source, [candidate]);

    expect(matches).toHaveLength(1);
    expect(matches[0]?.confidence).toBe("review");
    expect(matches[0]?.reasons).toContain("Названия различаются");
  });

  it("requires review when shared external IDs have conflicting years", () => {
    const source = createAnime({
      id: "source",
      externalIds: { myanimelist: "123" },
    });

    const candidate = createAnime({
      id: "candidate",
      externalIds: { myanimelist: "123" },
      year: 2015,
    });

    const matches = findAnimeMatches(source, [candidate]);

    expect(matches).toHaveLength(1);
    expect(matches[0]?.confidence).toBe("review");
    expect(matches[0]?.reasons).toContain("Годы выхода различаются");
  });

  it("requires review when shared external IDs have conflicting formats", () => {
    const source = createAnime({
      id: "source",
      externalIds: { myanimelist: "123" },
    });

    const candidate = createAnime({
      id: "candidate",
      externalIds: { myanimelist: "123" },
      format: "MOVIE",
    });

    const matches = findAnimeMatches(source, [candidate]);

    expect(matches).toHaveLength(1);
    expect(matches[0]?.confidence).toBe("review");
    expect(matches[0]?.reasons).toContain("Форматы различаются");
  });

  it("does not treat provider-specific episode counts as an identity conflict", () => {
    const source = createAnime({
      id: "source",
      titles: {
        english: "Kuroko's Basketball 2",
        romaji: "Kuroko no Basuke TV-2",
        synonyms: [],
      },
      externalIds: { animego: "214" },
      episodes: 120,
    });

    const candidate = createAnime({
      id: "candidate",
      titles: {
        english: "Kuroko's Basketball 2",
        romaji: "Kuroko no Basuke TV-2",
        synonyms: [],
      },
      externalIds: { anixart: "1952" },
      episodes: 24,
    });

    const matches = findAnimeMatches(source, [candidate]);

    expect(matches).toHaveLength(1);
    expect(matches[0]?.confidence).toBe("high");
    expect(matches[0]?.score).toBe(90);
    expect(matches[0]?.reasons).not.toContain("Количество эпизодов различается");
  });

  it("raises a valid same-season sequel match when year and format metadata are missing", () => {
    const source = createAnime({
      id: "tokyo-ghoul-re-two-local",
      year: null,
      format: "UNKNOWN",
      episodes: null,
      titles: { english: "Tokyo Ghoul:re 2", romaji: "Tokyo Ghoul:re 2", synonyms: ["Токийский гуль: Перерождение 2"] },
    });
    const candidate = createAnime({
      id: "tokyo-ghoul-re-two-catalogue",
      year: null,
      format: "UNKNOWN",
      episodes: null,
      titles: { english: "Tokyo Ghoul:re 2", romaji: "Tokyo Ghoul:re 2", synonyms: ["Токийский гуль: Перерождение 2"] },
    });
    const [match] = findAnimeMatches(source, [candidate]);
    expect(match?.score).toBeGreaterThanOrEqual(75);
    expect(match?.reasons).toContain("Совпадает номер сезона (+15)");
  });

  it("rejects title-only matches when explicit sequel numbers differ", () => {
    const source = createAnime({
      id: "season-two",
      titles: { english: "Kuroko's Basketball 2", romaji: "Kuroko no Basuke TV-2", synonyms: [] },
    });
    const firstSeason = createAnime({
      id: "season-one",
      titles: { english: "Kuroko's Basketball", romaji: "Kuroko no Basuke", synonyms: [] },
    });
    expect(findAnimeMatches(source, [firstSeason])).toHaveLength(0);
  });

  it("rejects an unnumbered first-season title as a match for an explicit second season", () => {
    const source = createAnime({
      id: "season-two",
      titles: { english: "Kuroko's Basketball 2", romaji: "Kuroko no Basuke TV-2", synonyms: [] },
    });
    const firstSeason = createAnime({
      id: "season-one",
      titles: { english: "Kuroko's Basketball", romaji: "Kuroko no Basuke", synonyms: [] },
    });
    expect(findAnimeMatches(source, [firstSeason])).toHaveLength(0);
  });

  it("matches equivalent second-season titles across providers", () => {
    const source = createAnime({
      id: "animego-season-two",
      titles: { english: "Kuroko's Basketball 2", synonyms: [] },
      externalIds: { animego: "214" },
      episodes: 120,
    });
    const candidate = createAnime({
      id: "anixart-season-two",
      titles: { english: "Kuroko no Basuke TV-2", romaji: "Kuroko's Basketball 2", synonyms: [] },
      externalIds: { anixart: "1952" },
      episodes: 24,
    });
    const matches = findAnimeMatches(source, [candidate]);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.confidence).toBe("high");
    expect(matches[0]?.reasons).toContain("Совпадает название");
  });

  it("rejects different numbered parts in Russian titles", () => {
    const partTwo = createAnime({
      id: "part-two",
      titles: {
        english: "That Time I Got Reincarnated as a Slime Season 2 Part 2",
        romaji: "О моём перерождении в слизь 2. Часть 2",
        synonyms: [],
      },
    });
    const partOne = createAnime({
      id: "part-one",
      titles: {
        english: "That Time I Got Reincarnated as a Slime Season 2 Part 1",
        romaji: "О моём перерождении в слизь 2. Часть 1",
        synonyms: [],
      },
    });

    expect(findAnimeMatches(partTwo, [partOne])).toHaveLength(0);
  });

  it("keeps exact catalogue-ID collisions visible as manual review when parts differ", () => {
    const partTwo = createAnime({
      id: "part-two",
      titles: {
        english: "That Time I Got Reincarnated as a Slime Season 2 Part 2",
        romaji: "О моём перерождении в слизь 2. Часть 2",
        synonyms: [],
      },
      externalIds: { shikimori: "41487" },
    });
    const partOne = createAnime({
      id: "part-one",
      titles: {
        english: "That Time I Got Reincarnated as a Slime Season 2 Part 1",
        romaji: "О моём перерождении в слизь 2. Часть 1",
        synonyms: [],
      },
      externalIds: { shikimori: "41487" },
    });

    const matches = findAnimeMatches(partTwo, [partOne]);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.confidence).toBe("review");
    expect(matches[0]?.reasons).toContain("Номера частей различаются");
  });

  it("recognizes ordinal part markers without confusing them with season numbers", () => {
    const source = createAnime({
      id: "source-ordinal-part",
      titles: { english: "Example Anime 2nd Season 2nd Part", synonyms: [] },
    });
    const candidate = createAnime({
      id: "candidate-ordinal-part",
      titles: { english: "Example Anime 2nd Season 1st Part", synonyms: [] },
    });
    expect(findAnimeMatches(source, [candidate])).toHaveLength(0);
  });

  it("matches the same numbered part across Russian and English titles", () => {
    const russian = createAnime({
      id: "russian-part-two",
      titles: {
        english: "That Time I Got Reincarnated as a Slime Season 2 Part 2",
        romaji: "О моём перерождении в слизь 2. Часть 2",
        synonyms: [],
      },
    });
    const english = createAnime({
      id: "english-part-two",
      titles: {
        english: "Tensei shitara Slime Datta Ken 2nd Season Part 2",
        romaji: "That Time I Got Reincarnated as a Slime Season 2 Part 2",
        synonyms: [],
      },
    });

    const matches = findAnimeMatches(russian, [english]);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.reasons).not.toContain("Номера частей различаются");
  });

  it("does not compare IDs from different services directly", () => {
    const source = createAnime({
      id: "source",
      externalIds: { myanimelist: "123" },
    });

    const candidate = createAnime({
      id: "candidate",
      externalIds: { anilist: "123" },
      titles: {
        english: "Completely Different Anime",
        synonyms: [],
      },
    });

    const matches = findAnimeMatches(source, [candidate]);

    expect(matches).toHaveLength(0);
  });

  it("does not match an anime with itself", () => {
    const anime = createAnime({ id: "same" });

    expect(findAnimeMatches(anime, [anime])).toHaveLength(0);
  });


  it("finds a close spelling variant using fuzzy title evidence", () => {
    const source = createAnime({
      id: "source",
      titles: { english: "Fullmetal Alchemist Brotherhood", synonyms: [] },
    });
    const candidate = createAnime({
      id: "candidate",
      titles: { english: "Fullmetal Alchemist Broterhood", synonyms: [] },
    });

    const matches = findAnimeMatches(source, [candidate]);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.reasons).toContain("Похожие названия");
    expect(matches[0]?.confidence).toBe("high");
  });

  it("uses synopsis, genres and studios only as supporting duplicate evidence", () => {
    const synopsis = "A young student discovers a mysterious notebook that allows its owner to kill anyone by writing their name. A detective begins investigating the unexplained deaths.";
    const source = createAnime({
      id: "source",
      synopsis,
      genres: ["Mystery", "Supernatural"],
      studios: [{ name: "Madhouse" }],
    });
    const candidate = createAnime({
      id: "candidate",
      titles: { english: "Death Ntoe", synonyms: [] },
      synopsis: synopsis + " The investigation becomes a battle of intelligence.",
      genres: ["Mystery"],
      studios: [{ name: "Madhouse" }],
    });

    const matches = findAnimeMatches(source, [candidate]);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.reasons).toContain("Похожие описания сюжета");
    expect(matches[0]?.reasons).toContain("Совпадают жанры");
    expect(matches[0]?.reasons).toContain("Совпадает студия");
  });

  it("does not create a duplicate from synopsis similarity without title similarity", () => {
    const synopsis = "A young student discovers a mysterious notebook that allows its owner to kill anyone by writing their name.";
    const source = createAnime({ id: "source", synopsis });
    const unrelated = createAnime({
      id: "unrelated",
      titles: { english: "Naruto", synonyms: [] },
      synopsis,
    });

    expect(findAnimeMatches(source, [unrelated])).toHaveLength(0);
  });

  it("returns matches ordered by score", () => {
    const source = createAnime({ id: "source" });

    const weaker = createAnime({
      id: "weaker",
      year: null,
    });

    const stronger = createAnime({
      id: "stronger",
    });

    const matches = findAnimeMatches(source, [weaker, stronger]);

    expect(matches[0]?.anime.id).toBe("stronger");
  });

  it("requires review when the same service has conflicting external IDs", () => {
    const source = createAnime({
      id: "source",
      externalIds: { myanimelist: "123" },
    });

    const candidate = createAnime({
      id: "candidate",
      externalIds: { myanimelist: "456" },
    });

    const matches = findAnimeMatches(source, [candidate]);

    expect(matches).toHaveLength(1);
    expect(matches[0]?.confidence).toBe("review");
    expect(matches[0]?.reasons).toContain(
      "Внешние ID различаются: myanimelist",
    );
  });

  it("requires review when one external ID matches but another conflicts", () => {
    const source = createAnime({
      id: "source",
      externalIds: {
        myanimelist: "123",
        anilist: "456",
      },
    });

    const candidate = createAnime({
      id: "candidate",
      externalIds: {
        myanimelist: "123",
        anilist: "789",
      },
    });

    const matches = findAnimeMatches(source, [candidate]);

    expect(matches).toHaveLength(1);
    expect(matches[0]?.confidence).toBe("review");
    expect(matches[0]?.reasons).toContain("Внешние ID различаются: anilist");
  });

  it("ignores UNKNOWN format when checking identity conflicts", () => {
    const source = createAnime({
      id: "source",
      format: "UNKNOWN",
    });

    const candidate = createAnime({
      id: "candidate",
      format: "TV",
    });

    const matches = findAnimeMatches(source, [candidate]);

    expect(matches).toHaveLength(1);
    expect(matches[0]?.reasons).not.toContain("Форматы различаются");
  });

  it("matches external IDs with surrounding whitespace", () => {
    const source = createAnime({
      id: "source",
      externalIds: { myanimelist: " 123 " },
    });

    const candidate = createAnime({
      id: "candidate",
      externalIds: { myanimelist: "123" },
    });

    const matches = findAnimeMatches(source, [candidate]);

    expect(matches).toHaveLength(1);
    expect(matches[0]?.confidence).toBe("high");
    expect(matches[0]?.score).toBe(100);
  });
});
