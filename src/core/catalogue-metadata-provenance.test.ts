import { describe, expect, it } from "vitest";
import {
  applyCatalogMetadataEnrichment,
  createCatalogAnimeRecord,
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

  it("applies only fields whose provenance wins and preserves existing catalogue values", () => {
    const existingIdentity = {
      ...baseIdentity,
      synopsis: "Trusted synopsis",
      background: null,
      genres: ["Drama"],
      externalIds: { anilist: "8" },
    };
    const existingProvenance = createProviderMetadataProvenance(
      existingIdentity, "anilist", "8", fetchedAt,
    );
    const record = createCatalogAnimeRecord(existingIdentity, {
      now: fetchedAt,
      metadataProvenance: existingProvenance,
    });
    const incomingIdentity = {
      ...baseIdentity,
      synopsis: "Unreviewed replacement",
      background: "New background",
      genres: ["Drama", "Mystery"],
      externalIds: { anilist: "8", animego: "55" },
    };
    const incomingProvenance = createProviderMetadataProvenance(
      incomingIdentity, "shikimori", "9", "2027-01-01T00:00:00.000Z",
    );

    const updated = applyCatalogMetadataEnrichment(
      record, incomingIdentity, incomingProvenance, { now: "2027-01-01T00:00:00.000Z" },
    );

    expect(updated.identity.synopsis).toBe("Trusted synopsis");
    expect(updated.identity.background).toBe("New background");
    expect(updated.identity.genres).toEqual(["Drama", "Mystery"]);
    expect(updated.identity.externalIds).toEqual({ anilist: "8", animego: "55" });
    expect(updated.metadataProvenance?.synopsis?.provider).toBe("anilist");
    expect(updated.metadataProvenance?.background?.provider).toBe("shikimori");
    expect(updated.metadataSources.some(source =>
      source.provider === "shikimori" && source.suppliedFields.includes("background"),
    )).toBe(true);
  });

  it("refreshes fields from the same provider record without changing attribution", () => {
    const first = createProviderMetadataProvenance(baseIdentity, "anilist", "8", fetchedAt);
    const refreshedAt = "2026-12-12T12:00:00.000Z";
    const refreshed = createProviderMetadataProvenance(baseIdentity, "anilist", "8", refreshedAt);

    const merged = mergeCatalogMetadataProvenance(first, refreshed);

    expect(merged.synopsis?.fetchedAt).toBe(refreshedAt);
  });

  it("rejects conflicting provider IDs instead of silently reassigning a catalog identity", () => {
    const identity = { ...baseIdentity, externalIds: { anilist: "8" } };
    const provenance = createProviderMetadataProvenance(identity, "anilist", "8", fetchedAt);
    const record = createCatalogAnimeRecord(identity, { metadataProvenance: provenance });
    const conflicting = { ...baseIdentity, externalIds: { anilist: "999" } };
    const conflictingProvenance = createProviderMetadataProvenance(
      conflicting, "anilist", "999", fetchedAt,
    );

    expect(() => applyCatalogMetadataEnrichment(record, conflicting, conflictingProvenance))
      .toThrow(/Conflicting anilist ID/i);
  });

  it("rejects invalid provider timestamps and blank external IDs", () => {
    expect(() => createProviderMetadataProvenance(baseIdentity, "anilist", "123", "not-a-date"))
      .toThrow(/timestamp/i);
    expect(() => createProviderMetadataProvenance(baseIdentity, "anilist", "  ", fetchedAt))
      .toThrow(/external ID/i);
  });
});
