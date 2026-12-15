import { describe, expect, it } from "vitest";
import type { AnimeIdentity } from "../src/core/types.js";
import { mergeAnimeMetadata, mergeDuplicateAnime } from "../src/core/anime-metadata.js";

function anime(overrides: Partial<AnimeIdentity> = {}): AnimeIdentity {
  return {
    id: "local:1",
    titles: { english: "Example", synonyms: [] },
    externalIds: { anilist: "10" },
    ...overrides,
  };
}

describe("anime metadata merge", () => {
  it("merges a provider stub into a canonical Mido record without losing known data", () => {
    const primary = anime({
      id: "mido:canonical",
      titles: { english: "Example Anime", synonyms: [] },
      externalIds: { anilist: "777" },
      year: 2020,
      posterUrl: "https://images.example/full.jpg",
      posterSource: "AniList",
      providerMetadata: { anilist: { catalogId: "777", genres: ["Drama"] } },
    });
    const secondary = anime({
      id: "animego:162",
      titles: { russian: "Пример аниме", synonyms: ["Example"] },
      externalIds: {},
      posterUrl: null,
      providerMetadata: { animego: { animeId: 162, sourceUrl: "/anime/162" } },
    });

    const merged = mergeDuplicateAnime(primary, secondary);
    expect(merged.id).toBe("mido:canonical");
    expect(merged.externalIds).toEqual({ anilist: "777", animego: "162" });
    expect(merged.posterUrl).toBe("https://images.example/full.jpg");
    expect(merged.posterSource).toBe("AniList");
    expect(merged.titles.russian).toBe("Пример аниме");
    expect(merged.providerMetadata?.animego).toEqual({ animeId: 162, sourceUrl: "/anime/162" });
    expect(merged.providerMetadata?.anilist).toEqual({ catalogId: "777", genres: ["Drama"] });
  });

  it("copies a poster from the stub only when the canonical record has none", () => {
    const primary = anime({
      id: "mido:canonical",
      posterUrl: null,
      posterSource: null,
    });
    const secondary = anime({
      id: "animego:162",
      externalIds: {},
      posterUrl: "https://images.example/stub.jpg",
      posterSource: "AnimeGO",
    });

    const merged = mergeDuplicateAnime(primary, secondary);
    expect(merged.id).toBe("mido:canonical");
    expect(merged.posterUrl).toBe("https://images.example/stub.jpg");
    expect(merged.posterSource).toBe("AnimeGO");
  });

  it("rejects duplicate merges when provider IDs conflict", () => {
    expect(() => mergeDuplicateAnime(
      anime({ id: "mido:canonical", externalIds: { animego: "162" } }),
      anime({ id: "animego:163", externalIds: {} }),
    )).toThrow(/External ID conflict for animego/);
  });

  it("preserves known provider metrics when an incoming response contains nulls", () => {
    const existing = anime({
      providerScores: {
        anilist: {
          averageScore: { value: 82, scale: 100, normalizedValue: 82, kind: "average" },
          popularity: 1200,
        },
      },
    });
    const incoming = anime({
      providerScores: {
        anilist: { averageScore: null, popularity: null },
      },
    });

    const merged = mergeAnimeMetadata(existing, incoming);

    expect(merged.providerScores?.anilist).toEqual({
      averageScore: { value: 82, scale: 100, normalizedValue: 82, kind: "average" },
      popularity: 1200,
    });
  });

  it("preserves explicit null metrics instead of converting them to zero", () => {
    const existing = anime();
    const incoming = anime({
      providerScores: { anilist: { averageScore: null, meanScore: null } },
    });

    const merged = mergeAnimeMetadata(existing, incoming);

    expect(merged.providerScores?.anilist).toEqual({ averageScore: null, meanScore: null });
  });

  it("keeps the source attached to the poster URL selected by merge priority", () => {
    const existing = anime({ posterUrl: "https://images.example/old.jpg", posterSource: "AnimeGO" });
    const incoming = anime({ posterUrl: "https://images.example/new.jpg", posterSource: "AniList" });

    const merged = mergeAnimeMetadata(existing, incoming);

    expect(merged.posterUrl).toBe("https://images.example/new.jpg");
    expect(merged.posterSource).toBe("AniList");
  });

  it("retains provenance for an unchanged poster URL when the preferred record omits its source", () => {
    const existing = anime({ posterUrl: "https://images.example/shared.jpg", posterSource: "Shikimori" });
    const incoming = anime({ posterUrl: "https://images.example/shared.jpg" });

    const merged = mergeAnimeMetadata(existing, incoming);

    expect(merged.posterUrl).toBe("https://images.example/shared.jpg");
    expect(merged.posterSource).toBe("Shikimori");
  });

  it("preserves nested provider metadata when a refresh returns only part of the payload", () => {
    const existing = anime({
      providerMetadata: {
        anixart: {
          category: "TV",
          statusId: 2,
          details: { ageRating: "16+", country: "JP", originalTitle: "Example" },
          genres: ["Drama", "Mystery"],
        },
      },
    });
    const incoming = anime({
      providerMetadata: {
        anixart: {
          statusId: 3,
          details: { ageRating: null, country: "JP" },
          genres: ["Action"],
        },
      },
    });

    const merged = mergeAnimeMetadata(existing, incoming);

    expect(merged.providerMetadata?.anixart).toEqual({
      category: "TV",
      statusId: 3,
      details: { ageRating: "16+", country: "JP", originalTitle: "Example" },
      genres: ["Action"],
    });
  });

  it("merges character records and voice actors by stable IDs", () => {
    const existing = anime({
      characters: [{
        name: "Eren Yeager",
        externalId: "character-1",
        role: "MAIN",
        voiceActors: [{
          name: "Japanese Actor",
          externalId: "actor-jp",
          language: "Japanese",
          role: "Voice Actor",
        }],
      }],
    });
    const incoming = anime({
      characters: [{
        name: "Eren Yeager",
        nativeName: "エレン・イェーガー",
        externalId: "character-1",
        role: "MAIN",
        voiceActors: [{
          name: "English Actor",
          externalId: "actor-en",
          language: "English",
          role: "Voice Actor",
        }],
      }],
    });

    const merged = mergeAnimeMetadata(existing, incoming);
    expect(merged.characters).toHaveLength(1);
    expect(merged.characters?.[0]).toMatchObject({
      name: "Eren Yeager",
      nativeName: "エレン・イェーガー",
      externalId: "character-1",
      role: "MAIN",
    });
    expect(merged.characters?.[0]?.voiceActors).toEqual(expect.arrayContaining([
      expect.objectContaining({ externalId: "actor-jp", language: "Japanese" }),
      expect.objectContaining({ externalId: "actor-en", language: "English" }),
    ]));
  });

  it("retains non-score provider metrics when score values are unavailable", () => {
    const existing = anime({
      providerScores: { myanimelist: { rank: 42, members: 9000 } },
    });
    const incoming = anime({
      providerScores: { myanimelist: { averageScore: null, rank: null } },
    });

    const merged = mergeAnimeMetadata(existing, incoming);

    expect(merged.providerScores?.myanimelist).toEqual({ averageScore: null, rank: 42, members: 9000 });
  });
});
