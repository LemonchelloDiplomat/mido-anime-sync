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
