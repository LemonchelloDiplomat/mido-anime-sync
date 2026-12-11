import { describe, expect, it } from "vitest";
import {
  createLegacyMetadataProvenance,
  createProviderMetadataProvenance,
  mergeCatalogMetadataProvenance,
  type CatalogMetadataProvenanceMap,
} from "./catalog-library-model.js";
import type { AnimeIdentity } from "./types.js";

const baseIdentity: Omit<AnimeIdentity, "id"> = {
  titles: { romaji: "Example", synonyms: [] },
  externalIds: {},
  year: 2024,
  episodes: 12,
  synopsis: "A provider synopsis",
  posterUrl: "https://example.test/poster.jpg",
  genres: ["Drama"],
};

const fetchedAt = "2026-12-11T12:00:00.000Z";

describe("catalogue metadata provenance enrichment", () => {
  it("attributes only non-empty fields present in the provider payload", () => {
    const provenance = createProviderMetadataProvenance(
      { ...baseIdentity, synopsis: "   ", background: null, studios: [] },
      "anilist",
      "123",
      fetchedAt,
    );

    expect(provenance.titles?.provider).toBe("anilist");
    expect(provenance.year?.externalId).toBe("123");
    expect(provenance.episodes?.confidence).toBe("verified");
    expect(provenance.synopsis).toBeUndefined();
    expect(provenance.background).toBeUndefined();
    expect(provenance.studios).toBeUndefined();
  });

  it("upgrades legacy-unknown attribution without inventing legacy sources", () => {
    const legacy = createLegacyMetadataProvenance(baseIdentity);
    const incoming = createProviderMetadataProvenance(baseIdentity, "myanimelist", "456", fetchedAt);

    const merged = mergeCatalogMetadataProvenance(legacy, incoming);

    expect(merged.year).toEqual({
      origin: "provider",
      provider: "myanimelist",
      externalId: "456",
      fetchedAt,
      confidence: "verified",
    });
  });

  it("upgrades inferred values to verified values", () => {
    const inferred = createProviderMetadataProvenance(baseIdentity, "animego", "7", fetchedAt, "inferred");
    const verified = createProviderMetadataProvenance(baseIdentity, "anilist", "8", fetchedAt, "verified");

    const merged = mergeCatalogMetadataProvenance(inferred, verified);

    expect(merged.synopsis?.provider).toBe("anilist");
    expect(merged.synopsis?.confidence).toBe("verified");
  });

  it("does not replace verified fields merely because another provider is newer", () => {
    const trusted = createProviderMetadataProvenance(baseIdentity, "anilist", "8", fetchedAt, "verified");
    const newer = createProviderMetadataProvenance(
      { ...baseIdentity, synopsis: "Different synopsis" },
      "shikimori",
      "9",
      "2027-01-01T00:00:00.000Z",
      "verified",
    );

    const merged = mergeCatalogMetadataProvenance(trusted, newer);

    expect(merged.synopsis?.provider).toBe("anilist");
    expect(merged.synopsis?.externalId).toBe("8");
  });

  it("allows an explicit reviewed replacement for selected fields only", () => {
    const trusted = createProviderMetadataProvenance(baseIdentity, "anilist", "8", fetchedAt);
    const reviewed = createProviderMetadataProvenance(baseIdentity, "shikimori", "9", fetchedAt);

    const merged = mergeCatalogMetadataProvenance(trusted, reviewed, {
      replaceVerifiedFields: ["synopsis"],
    });

    expect(merged.synopsis?.provider).toBe("shikimori");
    expect(merged.posterUrl?.provider).toBe("anilist");
  });

  it("never lets unknown incoming provenance downgrade a known provider field", () => {
    const trusted = createProviderMetadataProvenance(baseIdentity, "anilist", "8", fetchedAt);
    const unknown: CatalogMetadataProvenanceMap = createLegacyMetadataProvenance(baseIdentity);

    const merged = mergeCatalogMetadataProvenance(trusted, unknown);

    expect(merged.year?.provider).toBe("anilist");
    expect(merged.year?.confidence).toBe("verified");
  });

  it("rejects invalid provider timestamps and blank external IDs", () => {
    expect(() => createProviderMetadataProvenance(baseIdentity, "anilist", "123", "not-a-date"))
      .toThrow(/timestamp/i);
    expect(() => createProviderMetadataProvenance(baseIdentity, "anilist", "  ", fetchedAt))
      .toThrow(/external ID/i);
  });
});
