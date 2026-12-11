import { describe, expect, it } from "vitest";
import type { AnimeIdentity, AnimeListEntry, AnimeSourceEntry } from "../src/core/types.js";
import { createProviderEntryId } from "../src/core/catalog-library-model.js";
import { buildLegacyMigrationPlan } from "../src/storage/legacy-migration-mapper.js";
import { validateLegacyMigrationPlan } from "../src/storage/legacy-migration-validator.js";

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
  sourceMetadata: {
    statusKnown: true,
    progressKnown: true,
    scoreKnown: false,
    favoriteKnown: true,
    providerEntryId: "remote-row-9",
    providerListId: "list-3",
  },
};

describe("legacy migration plan validator", () => {
  it("accepts a consistent mapping plan", async () => {
    const plan = await buildLegacyMigrationPlan({
      anime: [anime],
      entries: [aggregate],
      sourceEntries: [provider],
      migratedAt: "2026-12-08T00:00:00.000Z",
      preservedStores: { syncSessions: [{ sessionId: "session-1" }] },
    });
    const report = validateLegacyMigrationPlan(plan);
    expect(report.valid).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.checked).toMatchObject({
      catalog: 1,
      libraryEntries: 1,
      providerEntries: 1,
      preservedStores: 1,
      preservedStoreRecords: 1,
    });
  });

  it("blocks dangling catalog references, duplicate provider IDs and unknown values", async () => {
    const plan = await buildLegacyMigrationPlan({
      anime: [anime],
      entries: [aggregate],
      sourceEntries: [provider],
      migratedAt: "2026-12-08T00:00:00.000Z",
    });
    plan.providerEntries.push({
      ...plan.providerEntries[0]!,
      id: createProviderEntryId(),
      externalId: "77",
      progress: 0,
      fieldKnowledge: { ...plan.providerEntries[0]!.fieldKnowledge, progress: false },
      catalogAnimeId: "mido:missing" as typeof plan.providerEntries[number]["catalogAnimeId"],
    });
    const report = validateLegacyMigrationPlan(plan);
    expect(report.valid).toBe(false);
    expect(report.issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
      "orphan_provider_catalog_ref",
      "duplicate_provider_identity",
      "unknown_field_has_value",
      "count_mismatch",
      "provider_source_count_mismatch",
    ]));
  });

  it("requires every mapped provider row to match its catalog external-ID alias", async () => {
    const missingAliasPlan = await buildLegacyMigrationPlan({
      anime: [anime],
      entries: [aggregate],
      sourceEntries: [provider],
      migratedAt: "2026-12-08T00:00:00.000Z",
    });
    delete missingAliasPlan.catalog[0]!.identity.externalIds.animego;
    const missingAliasReport = validateLegacyMigrationPlan(missingAliasPlan);
    expect(missingAliasReport.issues.map(issue => issue.code)).toContain("missing_catalog_provider_alias");

    const mismatchedAliasPlan = await buildLegacyMigrationPlan({
      anime: [anime],
      entries: [aggregate],
      sourceEntries: [provider],
      migratedAt: "2026-12-08T00:00:00.000Z",
    });
    mismatchedAliasPlan.catalog[0]!.identity.externalIds.animego = "88";
    const mismatchReport = validateLegacyMigrationPlan(mismatchedAliasPlan);
    expect(mismatchReport.issues.map(issue => issue.code)).toContain("catalog_provider_identity_mismatch");
  });

  it("rejects duplicate relation IDs and multiple conflict resolutions for one title", async () => {
    const plan = await buildLegacyMigrationPlan({
      anime: [anime],
      entries: [aggregate],
      sourceEntries: [provider],
      migratedAt: "2026-12-08T00:00:00.000Z",
    });
    const relation = {
      id: "relation:duplicate",
      sourceCatalogAnimeId: plan.catalog[0]!.id,
      targetCatalogAnimeId: plan.catalog[0]!.id,
      type: "SEQUEL" as const,
    };
    plan.relations.push(relation, { ...relation });
    const resolution = {
      catalogAnimeId: plan.catalog[0]!.id,
      status: "WATCHING" as const,
      fingerprint: "legacy",
      resolvedAt: "2026-12-08T00:00:00.000Z",
    };
    plan.conflictResolutions.push(resolution, { ...resolution });

    const report = validateLegacyMigrationPlan(plan);
    expect(report.valid).toBe(false);
    expect(report.issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
      "duplicate_target_id",
      "duplicate_conflict_resolution",
    ]));
  });

  it("rejects missing knowledge flags instead of assuming fields are known", async () => {
    const row: AnimeSourceEntry = {
      ...provider,
      sourceMetadata: { providerEntryId: 12 },
    };
    const plan = await buildLegacyMigrationPlan({
      anime: [anime],
      entries: [aggregate],
      sourceEntries: [row],
      migratedAt: "2026-12-08T00:00:00.000Z",
    });
    expect(plan.providerEntries[0]).toMatchObject({
      status: null,
      progress: null,
      score: null,
      favorite: null,
      providerEntryId: 12,
      fieldKnowledge: { status: false, progress: false, score: false, favorite: false },
    });
    expect(validateLegacyMigrationPlan(plan).valid).toBe(true);
  });
});
