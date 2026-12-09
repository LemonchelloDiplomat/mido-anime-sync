import { describe, expect, it } from "vitest";
import { auditLocalDuplicates } from "../src/core/duplicate-audit.js";
import type { AnimeIdentity } from "../src/core/types.js";

function anime(id: string, overrides: Partial<AnimeIdentity> = {}): AnimeIdentity {
  return {
    id,
    titles: { english: "Death Note", romaji: "Death Note", synonyms: [] },
    externalIds: {},
    year: 2006,
    format: "TV",
    episodes: 37,
    ...overrides,
  };
}

function run(items: AnimeIdentity[]) {
  return auditLocalDuplicates({
    anime: items,
    sourceEntries: [],
    legacyEntries: [],
    databaseName: "midahoshi-anime-sync",
    databaseVersion: 10,
  });
}

describe("read-only local duplicate audit", () => {
  it("groups exact normalized title variants across title fields", () => {
    const first = anime("a", {
      titles: { english: "Death Note!", romaji: "デスノート", synonyms: ["DN"] },
    });
    const second = anime("b", {
      titles: { english: "death   note", romaji: "Death Note", synonyms: [] },
    });

    const result = run([first, second]);

    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.classification).toBe("exact-title");
    expect(result.groups[0]?.sharedTitles).toContain("death note");
    expect(result.exactTitlePairs).toBeGreaterThan(0);
  });

  it("keeps known year and season conflicts visible instead of hiding the candidate", () => {
    const first = anime("a", {
      titles: { english: "Example Anime", synonyms: [] },
    });
    const second = anime("b", {
      titles: { english: "Example Anime", synonyms: [] },
      year: 2020,
    });

    const result = run([first, second]);

    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.pairs[0]?.conflicts).toContain("Разные годы: 2006 / 2020");
  });

  it("finds exact shared provider IDs even when titles differ", () => {
    const first = anime("a", {
      titles: { english: "Death Note", synonyms: [] },
      externalIds: { myanimelist: "1535" },
    });
    const second = anime("b", {
      titles: { english: "Desu Noto", synonyms: [] },
      externalIds: { myanimelist: "1535" },
    });

    const result = run([first, second]);

    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.classification).toBe("external-id");
    expect(result.groups[0]?.sharedExternalIds).toContainEqual({
      service: "myanimelist",
      id: "1535",
    });
  });

  it("reports conflicting provider IDs on title-matched cards", () => {
    const first = anime("a", { externalIds: { myanimelist: "100" } });
    const second = anime("b", { externalIds: { myanimelist: "200" } });

    const result = run([first, second]);

    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.pairs[0]?.conflicts).toContain(
      "Разные внешние ID myanimelist: 100 / 200",
    );
  });

  it("does not treat distinct season titles as an exact title match", () => {
    const first = anime("a", {
      titles: { english: "Example Anime", synonyms: [] },
    });
    const second = anime("b", {
      titles: { english: "Example Anime Season 2", synonyms: [] },
      year: 2021,
    });

    const result = run([first, second]);

    expect(result.groups).toHaveLength(0);
  });
});
