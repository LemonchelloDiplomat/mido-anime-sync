import { describe, expect, it } from "vitest";
import type { AnimeIdentity } from "../src/core/types.js";
import { mergeAnimeMetadata } from "../src/core/anime-metadata.js";

function anime(overrides: Partial<AnimeIdentity> = {}): AnimeIdentity {
  return {
    id: "local:1",
    titles: { english: "Example", synonyms: [] },
    externalIds: { anilist: "10" },
    ...overrides,
  };
}

describe("anime metadata merge", () => {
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
