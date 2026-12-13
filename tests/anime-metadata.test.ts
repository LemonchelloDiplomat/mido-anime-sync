import { describe, expect, it } from "vitest";
import { createAnimeProviderScore, getAnimePosterScore, getAnimeTitleForLocale, mergeAnimeMetadata } from "../src/core/anime-metadata.js";
import { validateSnapshot } from "../src/storage/snapshot-validation.js";
import type { AnimeIdentity } from "../src/core/types.js";

const base: AnimeIdentity = {
  id: "mal:1",
  titles: { english: "Cowboy Bebop", synonyms: [] },
  externalIds: { myanimelist: "1" },
};

describe("provider-aware anime metadata", () => {
  it("prefers human localized titles and falls back to catalogue synonyms", () => {
    const anime: AnimeIdentity = {
      ...base,
      titles: {
        russian: "Ковбой Бибоп",
        english: "Cowboy Bebop",
        native: "カウボーイビバップ",
        romaji: "Kaubōi Bibappu",
        synonyms: ["Cowboy Bebop: The Movie"],
      },
    };
    expect(getAnimeTitleForLocale(anime, "ru")).toBe("Ковбой Бибоп");
    expect(getAnimeTitleForLocale(anime, "en")).toBe("Cowboy Bebop");
    expect(getAnimeTitleForLocale(anime, "ja")).toBe("カウボーイビバップ");
    expect(getAnimeTitleForLocale({ ...base, titles: { synonyms: ["Cowboy Bebop Alt"] } }, "en")).toBe("Cowboy Bebop Alt");
    expect(getAnimeTitleForLocale({ ...base, titles: { synonyms: [] } }, "ja")).toBe("タイトルなし");
  });

  it("keeps native score scales and derives a comparable 0-100 value", () => {
    expect(createAnimeProviderScore(8.42, 10, { kind: "mean", voteCount: 1000 })).toEqual({
      value: 8.42,
      scale: 10,
      normalizedValue: 84.2,
      kind: "mean",
      voteCount: 1000,
    });
    expect(createAnimeProviderScore(86, 100).normalizedValue).toBe(86);
  });

  it("uses an Anixart average score on the poster when no shared score exists", () => {
    const anime: AnimeIdentity = {
      ...base,
      providerScores: {
        anixart: {
          averageScore: createAnimeProviderScore(4.448872574, 5, {
            kind: "average",
            voteCount: 30512,
          }),
        },
      },
    };
    expect(getAnimePosterScore(anime)).toBe(8.898);
  });

  it("prefers the shared score and safely clamps provider scores to 0-10", () => {
    expect(getAnimePosterScore({
      ...base,
      averageScore: 7.6,
      providerScores: {
        anixart: { averageScore: createAnimeProviderScore(4.5, 5) },
      },
    })).toBe(7.6);
    expect(getAnimePosterScore({
      ...base,
      providerScores: {
        anixart: { averageScore: createAnimeProviderScore(5, 5) },
      },
    })).toBe(10);
    expect(getAnimePosterScore(base)).toBeNull();
  });

  it("does not let empty metadata or UNKNOWN format erase known values", () => {
    const existing = {
      ...base,
      format: "UNKNOWN" as const,
      episodes: 0,
      synopsis: "",
      posterUrl: "",
    };
    const incoming = {
      ...base,
      format: "TV" as const,
      episodes: 12,
      synopsis: "Known synopsis",
      posterUrl: "https://example.com/poster.jpg",
    };
    const merged = mergeAnimeMetadata(existing, incoming, { preferIncoming: false });
    expect(merged.format).toBe("TV");
    expect(merged.episodes).toBe(12);
    expect(merged.synopsis).toBe("Known synopsis");
    expect(merged.posterUrl).toBe("https://example.com/poster.jpg");
  });

  it("fills blank preferred titles and external IDs while preserving synonyms", () => {
    const existing = {
      ...base,
      titles: { ...base.titles, english: "", romaji: "Existing romaji", synonyms: ["Existing alias"] },
      externalIds: { myanimelist: "" },
    };
    const incoming = {
      ...base,
      titles: { ...base.titles, english: "Incoming English", native: "Native title", synonyms: ["Incoming alias"] },
      externalIds: { myanimelist: "123", anilist: "456" },
    };
    const merged = mergeAnimeMetadata(existing, incoming, { preferIncoming: false });
    expect(merged.titles.english).toBe("Incoming English");
    expect(merged.titles.romaji).toBe("Existing romaji");
    expect(merged.titles.native).toBe("Native title");
    expect(merged.titles.synonyms).toEqual(["Incoming alias", "Existing alias"]);
    expect(merged.externalIds).toMatchObject({ myanimelist: "123", anilist: "456" });
  });

  it("treats zero catalogue averages as missing and recovers a positive fallback score", () => {
    expect(getAnimePosterScore({ ...base, averageScore: 0 })).toBeNull();
    expect(getAnimePosterScore({
      ...base,
      providerScores: { myanimelist: { averageScore: createAnimeProviderScore(0, 10) } },
    })).toBeNull();

    const merged = mergeAnimeMetadata(
      { ...base, averageScore: 0, providerScores: { myanimelist: { averageScore: createAnimeProviderScore(0, 10) } } },
      { ...base, averageScore: 8.6, providerScores: { myanimelist: { averageScore: createAnimeProviderScore(8.6, 10) } } },
      { preferIncoming: false },
    );
    expect(merged.averageScore).toBe(8.6);
    expect(merged.providerScores?.myanimelist?.averageScore?.value).toBe(8.6);
    expect(getAnimePosterScore(merged)).toBe(8.6);
  });

  it("merges metadata from different providers without overwriting their scores", () => {
    const merged = mergeAnimeMetadata(
      {
        ...base,
        genres: ["Action"],
        providerScores: {
          myanimelist: { meanScore: createAnimeProviderScore(8.4, 10, { kind: "mean" }) },
        },
        providerMetadata: { myanimelist: { rank: 42 } },
      },
      {
        ...base,
        externalIds: { myanimelist: "1", anilist: "1" },
        genres: ["Drama"],
        providerScores: {
          anilist: { averageScore: createAnimeProviderScore(85, 100, { kind: "average" }) },
        },
        providerMetadata: { anilist: { tags: [{ name: "Space" }] } },
      },
    );

    expect(merged.genres).toEqual(["Action", "Drama"]);
    expect(merged.providerScores?.myanimelist?.meanScore?.value).toBe(8.4);
    expect(merged.providerScores?.anilist?.averageScore?.value).toBe(85);
    expect(merged.providerMetadata).toEqual({
      myanimelist: { rank: 42 },
      anilist: { tags: [{ name: "Space" }] },
    });
  });

  it("preserves existing named metadata when preferIncoming is false while retaining new values", () => {
    const existing: AnimeIdentity = {
      ...base,
      tags: [{ name: "Space", category: "Setting", rank: 90 }],
      studios: [{ name: "Sunrise", externalId: "14", role: "animation" }],
      staff: [{ name: "Director A", externalId: "5", role: "Director", language: "Japanese" }],
    };
    const incoming: AnimeIdentity = {
      ...base,
      tags: [
        { name: "Space", category: "Setting", rank: 40 },
        { name: "Found Family", category: "Theme", rank: 80 },
      ],
      studios: [
        { name: "Sunrise", externalId: "14", role: "animation" },
        { name: "New Studio", externalId: "15", role: "production" },
      ],
      staff: [
        { name: "Director A", externalId: "5", role: "Director", language: "Japanese" },
        { name: "Director B", externalId: "6", role: "Director", language: "Japanese" },
      ],
    };

    const merged = mergeAnimeMetadata(existing, incoming, { preferIncoming: false });

    expect(merged.tags).toEqual([
      { name: "Space", category: "Setting", rank: 90 },
      { name: "Found Family", category: "Theme", rank: 80 },
    ]);
    expect(merged.studios).toEqual([
      { name: "Sunrise", externalId: "14", role: "animation" },
      { name: "New Studio", externalId: "15", role: "production" },
    ]);
    expect(merged.staff).toEqual([
      { name: "Director A", externalId: "5", role: "Director", language: "Japanese" },
      { name: "Director B", externalId: "6", role: "Director", language: "Japanese" },
    ]);
  });

  it("does not erase known metadata when an incoming provider returns null", () => {
    const existing: AnimeIdentity = {
      ...base,
      synopsis: "Known synopsis",
      background: "Known production background",
      bannerUrl: "https://example.com/banner.jpg",
      providerScores: {
        myanimelist: {
          averageScore: createAnimeProviderScore(8.5, 10, { kind: "average", voteCount: 1200 }),
        },
      },
      providerMetadata: {
        myanimelist: { rank: 42, rating: "pg_13", synopsis: "Provider synopsis" },
      },
    };
    const incoming: AnimeIdentity = {
      ...base,
      synopsis: null,
      background: null,
      bannerUrl: null,
      providerScores: {
        myanimelist: { averageScore: null },
      },
      providerMetadata: {
        myanimelist: { rank: null, rating: null, synopsis: null },
      },
    };

    const merged = mergeAnimeMetadata(existing, incoming);

    expect(merged.synopsis).toBe("Known synopsis");
    expect(merged.background).toBe("Known production background");
    expect(merged.bannerUrl).toBe("https://example.com/banner.jpg");
    expect(merged.providerScores?.myanimelist?.averageScore?.value).toBe(8.5);
    expect(merged.providerMetadata?.myanimelist).toEqual({
      rank: 42,
      rating: "pg_13",
      synopsis: "Provider synopsis",
    });
  });

  it("accepts expanded provider metadata in a legacy V4 snapshot without migration loss", () => {
    const snapshot = validateSnapshot({
      schemaVersion: 4,
      exportedAt: "2026-11-25T00:00:00.000Z",
      anime: [{
        ...base,
        year: 1998,
        format: "TV",
        episodes: 26,
        episodesAired: 26,
        durationMinutes: 24,
        season: "SPRING",
        seasonYear: 1998,
        endDate: "1999-04-24",
        sourceMaterial: "Original",
        countryOfOrigin: "JP",
        synopsis: "A bounty hunter crew travels through space.",
        genres: ["Action", "Sci-Fi"],
        themes: ["Space"],
        demographics: ["Seinen"],
        tags: [{ name: "Space", category: "Setting", rank: 85 }],
        studios: [{ name: "Sunrise", externalId: "14" }],
        providerScores: {
          myanimelist: {
            averageScore: createAnimeProviderScore(8.75, 10, { kind: "average", voteCount: 100000 }),
          },
          anilist: {
            averageScore: createAnimeProviderScore(86, 100, { kind: "average" }),
          },
        },
        providerMetadata: {
          myanimelist: { rank: 46, popularity: 43, members: 1980000, favorites: 82000 },
          anilist: { meanScore: 85, favourites: 5000 },
        },
      }],
      entries: [],
      sourceEntries: [],
      conflictResolutions: [],
      animeRelations: [],
    });

    expect(snapshot.anime[0]?.providerScores?.myanimelist?.averageScore?.scale).toBe(10);
    expect(snapshot.anime[0]?.providerScores?.anilist?.averageScore?.normalizedValue).toBe(86);
    expect(snapshot.anime[0]?.studios?.[0]?.name).toBe("Sunrise");
  });

  it("rejects invalid provider score scales", () => {
    expect(() => validateSnapshot({
      schemaVersion: 4,
      anime: [{
        ...base,
        providerScores: {
          myanimelist: { averageScore: { value: 8, scale: 0, normalizedValue: 80 } },
        },
      }],
      entries: [],
    })).toThrow(/provider score/i);
  });

  it("bounds raw provider metadata to prevent unbounded library growth", () => {
    expect(() => validateSnapshot({
      schemaVersion: 4,
      anime: [{
        ...base,
        providerMetadata: { myanimelist: { raw: "x".repeat(140000) } },
      }],
      entries: [],
    })).toThrow(/too large|storage limit/i);
  });
});


describe("localized anime title selection", () => {
  it("prefers Russian, English and Japanese titles according to interface locale", () => {
    const identity = {
      id: "test:localized-title",
      titles: {
        russian: "Санка Рэа",
        english: "Sankarea: Undying Love",
        romaji: "Sankarea",
        native: "さんかれあ",
        synonyms: [],
      },
      externalIds: {},
    };
    expect(getAnimeTitleForLocale(identity, "ru")).toBe("Санка Рэа");
    expect(getAnimeTitleForLocale(identity, "en")).toBe("Sankarea: Undying Love");
    expect(getAnimeTitleForLocale(identity, "ja")).toBe("さんかれあ");
  });

  it("falls back to the next available title without inventing a translation", () => {
    const identity = {
      id: "test:localized-fallback",
      titles: { romaji: "Sankarea", native: "さんかれあ", synonyms: [] },
      externalIds: {},
    };
    expect(getAnimeTitleForLocale(identity, "ru")).toBe("Sankarea");
    expect(getAnimeTitleForLocale(identity, "ja")).toBe("さんかれあ");
  });
});
