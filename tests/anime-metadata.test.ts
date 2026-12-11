import { describe, expect, it } from "vitest";
import { createAnimeProviderScore, getAnimePosterScore, mergeAnimeMetadata } from "../src/core/anime-metadata.js";
import { validateSnapshot } from "../src/storage/snapshot-validation.js";
import type { AnimeIdentity } from "../src/core/types.js";

const base: AnimeIdentity = {
  id: "mal:1",
  titles: { english: "Cowboy Bebop", synonyms: [] },
  externalIds: { myanimelist: "1" },
};

describe("provider-aware anime metadata", () => {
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
  it("preserves Russian, romaji, English, native-script and short aliases across provider merges", () => {
    const local: AnimeIdentity = {
      ...base,
      titles: {
        english: "Сто девушек, которые очень-очень-очень-очень-очень сильно тебя любят 3",
        synonyms: [],
      },
      externalIds: { animego: "3438", anixart: "20534" },
    };
    const catalogue: AnimeIdentity = {
      ...base,
      titles: {
        romaji: "Kimi no Koto ga Daidaidaidaidaisuki na 100-nin no Kanojo 3rd Season",
        english: "The 100 Girlfriends Who Really, Really, Really, Really, Really Love You Season 3",
        native: "君のことが大大大大大好きな100人の彼女 3期",
        synonyms: ["Hyakkano 3rd Season"],
      },
      externalIds: { anilist: "300001", myanimelist: "999001" },
    };

    const merged = mergeAnimeMetadata(local, catalogue, { preferIncoming: false });
    expect(merged.titles.english).toBe(local.titles.english);
    expect(merged.titles.romaji).toBe(catalogue.titles.romaji);
    expect(merged.titles.native).toBe(catalogue.titles.native);
    expect(merged.titles.synonyms).toEqual(expect.arrayContaining([
      catalogue.titles.english,
      "Hyakkano 3rd Season",
    ]));
    expect(merged.externalIds).toMatchObject({
      animego: "3438",
      anixart: "20534",
      anilist: "300001",
      myanimelist: "999001",
    });
  });

  it("round-trips multilingual title aliases and provider metadata through library export validation", () => {
    const merged = mergeAnimeMetadata({
      ...base,
      titles: { english: "Русское название", synonyms: [] },
      externalIds: { animego: "3438", anixart: "20534" },
    }, {
      ...base,
      titles: {
        romaji: "Romaji Title",
        english: "English Title",
        native: "日本語タイトル",
        synonyms: ["Short Alias"],
      },
      externalIds: { anilist: "300001", myanimelist: "999001" },
      providerMetadata: { anilist: { popularity: 123, rawMedia: { id: 300001 } } },
    }, { preferIncoming: false });
    const restored = validateSnapshot({
      schemaVersion: 4,
      exportedAt: "2026-12-10T00:00:00.000Z",
      anime: [merged],
      entries: [],
      sourceEntries: [],
      conflictResolutions: [],
      animeRelations: [],
    });

    expect(restored.anime[0]?.titles).toEqual(merged.titles);
    expect(restored.anime[0]?.externalIds).toMatchObject({
      animego: "3438",
      anixart: "20534",
      anilist: "300001",
      myanimelist: "999001",
    });
    expect(restored.anime[0]?.providerMetadata?.anilist).toMatchObject({
      popularity: 123,
      rawMedia: { id: 300001 },
    });
  });

});
