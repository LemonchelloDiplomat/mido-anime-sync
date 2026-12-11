import { describe, expect, it } from "vitest";
import type { AnimeIdentity, AnimeListEntry, AnimeRelation, AnimeSourceEntry } from "../src/core/types.js";
import { analyzeLegacyMigration } from "../src/storage/legacy-migration-preflight.js";

const anime: AnimeIdentity = {
  id: "animego:1",
  titles: { english: "Example", synonyms: [] },
  externalIds: { animego: "1", anilist: "100" },
};

const localEntry: AnimeSourceEntry = {
  animeId: anime.id,
  source: "local",
  status: "WATCHING",
  progress: 2,
  score: null,
  favorite: false,
  updatedAt: "2026-12-01T00:00:00.000Z",
};

const providerEntry: AnimeSourceEntry = {
  ...localEntry,
  source: "animego",
  status: "COMPLETED",
  progress: 12,
};

const aggregateEntry: AnimeListEntry = { ...localEntry };

describe("legacy migration preflight", () => {
  it("reports source counts and is ready when references and provider IDs are consistent", () => {
    const report = analyzeLegacyMigration({
      anime: [anime],
      entries: [aggregateEntry],
      sourceEntries: [localEntry, providerEntry],
      conflictResolutions: [],
      animeRelations: [],
      deletionIntents: [],
    });

    expect(report.status).toBe("ready_for_mapping");
    expect(report.sourceCounts).toEqual({
      anime: 1,
      aggregateEntries: 1,
      sourceEntries: 2,
      localEntries: 1,
      providerEntries: 1,
      conflictResolutions: 0,
      animeRelations: 0,
      deletionIntents: 0,
    });
    expect(report.issues).toEqual([]);
  });

  it("blocks orphan source rows, aggregate rows and duplicate provider identities", () => {
    const conflictingAnime: AnimeIdentity = {
      ...anime,
      id: "anixart:9",
      externalIds: { anixart: "9", animego: "1" },
    };
    const orphanEntry: AnimeSourceEntry = { ...localEntry, animeId: "missing:anime" };
    const duplicateProviderEntry: AnimeSourceEntry = {
      ...providerEntry,
      animeId: conflictingAnime.id,
      source: "animego",
    };
    const report = analyzeLegacyMigration({
      anime: [anime, conflictingAnime],
      entries: [aggregateEntry, { ...aggregateEntry, animeId: "missing:aggregate" }],
      sourceEntries: [localEntry, providerEntry, orphanEntry, duplicateProviderEntry],
    });

    expect(report.status).toBe("blocked");
    expect(report.blockingIssueCount).toBeGreaterThanOrEqual(3);
    expect(report.issues.map((issue) => issue.code)).toContain("orphan_source_entry");
    expect(report.issues.map((issue) => issue.code)).toContain("orphan_aggregate_entry");
    expect(report.issues.map((issue) => issue.code)).toContain("duplicate_provider_external_id");
  });

  it("blocks a provider row whose external ID conflicts with the aggregate identity", () => {
    const row: AnimeSourceEntry = {
      ...providerEntry,
      sourceMetadata: { externalId: "animego:wrong-id" },
    };
    const report = analyzeLegacyMigration({
      anime: [anime],
      entries: [],
      sourceEntries: [row],
    });

    expect(report.status).toBe("blocked");
    expect(report.blockingIssueCount).toBe(1);
    expect(report.issues[0]).toMatchObject({
      code: "conflicting_provider_external_id",
      severity: "blocking",
    });
  });

  it("warns about provider rows without external IDs and preserves them for manual mapping", () => {
    const noExternalIdAnime: AnimeIdentity = {
      id: "anixart:without-id",
      titles: { english: "No external alias", synonyms: [] },
      externalIds: {},
    };
    const row: AnimeSourceEntry = {
      ...providerEntry,
      animeId: noExternalIdAnime.id,
      source: "anixart",
    };
    const report = analyzeLegacyMigration({
      anime: [noExternalIdAnime],
      entries: [],
      sourceEntries: [row],
    });

    expect(report.status).toBe("ready_for_mapping");
    expect(report.warningCount).toBe(1);
    expect(report.issues[0]?.code).toBe("missing_provider_external_id");
    expect(report.issues[0]?.severity).toBe("warning");
  });

  it("reports broken relations and orphan conflict/deletion records", () => {
    const relation: AnimeRelation = {
      id: "relation:1",
      sourceAnimeId: anime.id,
      targetAnimeId: "missing:related",
      type: "SEQUEL",
    };
    const report = analyzeLegacyMigration({
      anime: [anime],
      entries: [],
      sourceEntries: [],
      conflictResolutions: [{
        animeId: "missing:resolution",
        status: "WATCHING",
        fingerprint: "legacy",
        resolvedAt: "2026-12-01T00:00:00.000Z",
      }],
      animeRelations: [relation],
      deletionIntents: [{
        id: "delete:1",
        provider: "mal",
        animeId: "missing:delete",
        externalId: "55",
        anime,
        entry: aggregateEntry,
        createdAt: "2026-12-01T00:00:00.000Z",
      }],
    });

    expect(report.status).toBe("blocked");
    expect(report.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["orphan_relation", "orphan_conflict_resolution", "orphan_deletion_intent"]),
    );
  });

  it("does not mutate the legacy input", () => {
    const input = {
      anime: [anime],
      entries: [aggregateEntry],
      sourceEntries: [localEntry, providerEntry],
    };
    const before = structuredClone(input);
    analyzeLegacyMigration(input);
    expect(input).toEqual(before);
  });
});
