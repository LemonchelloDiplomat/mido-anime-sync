import { describe, expect, it } from "vitest";
import type { AnimeIdentity, AnimeListEntry, AnimeSourceEntry } from "../src/core/types.js";
import { buildLegacyMigrationPlan } from "../src/storage/legacy-migration-mapper.js";

const anime: AnimeIdentity = {
  id: "legacy:1",
  titles: { english: "Example", synonyms: [] },
  externalIds: { animego: "77" },
};
const aggregate: AnimeListEntry = {
  animeId: anime.id,
  source: "animego",
  status: "WATCHING",
  progress: 4,
  score: 8,
  favorite: true,
  updatedAt: "2026-12-01T10:00:00.000Z",
};
const provider: AnimeSourceEntry = {
  ...aggregate,
  sourceMetadata: { scoreKnown: false, providerListId: "row-9" },
};
const local: AnimeSourceEntry = {
  ...aggregate,
  source: "local",
  progress: 3,
};

describe("legacy migration mapper", () => {
  it("maps aggregate entries separately from provider rows and preserves local rows", async () => {
    const plan = await buildLegacyMigrationPlan({
      anime: [anime],
      entries: [aggregate],
      sourceEntries: [local, provider],
      migratedAt: "2026-12-08T00:00:00.000Z",
    });

    expect(plan.catalog).toHaveLength(1);
    expect(plan.catalog[0]?.identity.externalIds.animego).toBe("77");
    expect(plan.libraryEntries).toHaveLength(1);
    expect(plan.libraryEntries[0]).toMatchObject({
      status: "WATCHING",
      progress: 4,
      score: 8,
      favorite: true,
    });
    expect(plan.providerEntries).toHaveLength(1);
    expect(plan.providerEntries[0]).toMatchObject({
      provider: "animego",
      externalId: "77",
      score: null,
      fieldKnowledge: { score: false },
      fetchedAt: null,
      providerMetadata: { scoreKnown: false, providerListId: "row-9" },
    });
    expect(plan.preserved.localSourceEntries).toEqual([local]);
    expect(plan.counts).toMatchObject({
      catalog: 1,
      libraryEntries: 1,
      providerEntries: 1,
      localSourceEntriesPreserved: 1,
    });
  });

  it("uses deterministic Mido-owned IDs across repeated dry-runs", async () => {
    const input = {
      anime: [anime],
      entries: [aggregate],
      sourceEntries: [provider],
      migratedAt: "2026-12-08T00:00:00.000Z",
    };
    const first = await buildLegacyMigrationPlan(input);
    const second = await buildLegacyMigrationPlan(input);
    expect(second.ownerId).toBe(first.ownerId);
    expect(second.catalog[0]?.id).toBe(first.catalog[0]?.id);
    expect(second.libraryEntries[0]?.id).toBe(first.libraryEntries[0]?.id);
    expect(second.providerEntries[0]?.id).toBe(first.providerEntries[0]?.id);
    expect(first.catalog[0]?.id).toMatch(/^mido:/);
  });

  it("backfills catalog provider IDs from provider-row metadata without inventing metadata provenance", async () => {
    const withoutAlias: AnimeIdentity = { ...anime, id: "legacy:row-id", externalIds: {} };
    const row: AnimeSourceEntry = {
      ...provider,
      animeId: withoutAlias.id,
      sourceMetadata: { externalId: "animego-991", statusKnown: true },
    };
    const plan = await buildLegacyMigrationPlan({
      anime: [withoutAlias],
      entries: [],
      sourceEntries: [row],
      migratedAt: "2026-12-08T00:00:00.000Z",
    });

    expect(plan.catalog[0]?.identity.externalIds.animego).toBe("animego-991");
    expect(plan.providerEntries[0]?.externalId).toBe("animego-991");
    expect(plan.catalog[0]?.metadataProvenance).not.toHaveProperty("year");
    expect(plan.catalog[0]?.metadataProvenance).toMatchObject({
      titles: { origin: "legacy_unknown", confidence: "unknown" },
    });
  });

  it("rejects conflicting provider IDs between aggregate identity and source row", async () => {
    const conflictingRow: AnimeSourceEntry = {
      ...provider,
      sourceMetadata: { externalId: "animego-999" },
    };
    await expect(buildLegacyMigrationPlan({
      anime: [anime],
      entries: [],
      sourceEntries: [conflictingRow],
      migratedAt: "2026-12-08T00:00:00.000Z",
    })).rejects.toThrow(/conflicting_provider_external_id/i);
  });

  it("preserves provider rows without external IDs instead of dropping them", async () => {
    const noId: AnimeIdentity = { ...anime, id: "legacy:no-id", externalIds: {} };
    const row: AnimeSourceEntry = { ...provider, animeId: noId.id, sourceMetadata: {} };
    const plan = await buildLegacyMigrationPlan({
      anime: [noId],
      entries: [],
      sourceEntries: [row],
      migratedAt: "2026-12-08T00:00:00.000Z",
    });
    expect(plan.providerEntries).toHaveLength(0);
    expect(plan.preserved.unresolvedProviderEntries).toEqual([row]);
  });


  it("marks legacy metadata provenance as unknown instead of inventing a provider or fetch time", async () => {
    const enriched: AnimeIdentity = {
      ...anime,
      year: 2020,
      posterUrl: "https://example.test/poster.jpg",
      genres: ["Drama"],
      themes: [],
      synopsis: null,
    };
    const plan = await buildLegacyMigrationPlan({
      anime: [enriched],
      entries: [],
      sourceEntries: [],
      migratedAt: "2026-12-08T00:00:00.000Z",
    });

    expect(plan.catalog[0]?.metadataProvenance).toMatchObject({
      titles: {
        origin: "legacy_unknown",
        provider: null,
        externalId: null,
        fetchedAt: null,
        confidence: "unknown",
      },
      year: { origin: "legacy_unknown", confidence: "unknown" },
      posterUrl: { origin: "legacy_unknown", confidence: "unknown" },
      genres: { origin: "legacy_unknown", confidence: "unknown" },
    });
    expect(plan.catalog[0]?.metadataProvenance).not.toHaveProperty("themes");
    expect(plan.catalog[0]?.metadataProvenance).not.toHaveProperty("synopsis");
  });

  it("refuses to map blocking preflight errors", async () => {
    await expect(buildLegacyMigrationPlan({
      anime: [anime],
      entries: [aggregate, { ...aggregate, animeId: "missing" }],
      sourceEntries: [],
      migratedAt: "2026-12-08T00:00:00.000Z",
    })).rejects.toThrow(/blocked/i);
  });
});
