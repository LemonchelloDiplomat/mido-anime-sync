import { describe, expect, it } from "vitest";
import type { AnimeIdentity, AnimeListEntry, AnimeSourceEntry } from "../src/core/types.js";
import { buildLegacyMigrationPlan } from "../src/storage/legacy-migration-mapper.js";
import { reconcileLegacyMigrationSource } from "../src/storage/legacy-migration-reconciliation.js";

const anime: AnimeIdentity = {
  id: "legacy:1",
  titles: { english: "Example", synonyms: ["Example title"] },
  externalIds: { animego: "77" },
  providerMetadata: { animego: { category: "TV", sourceOnly: true } },
};
const aggregate: AnimeListEntry = {
  animeId: anime.id,
  source: "animego",
  status: "WATCHING",
  progress: 4,
  score: 8,
  favorite: true,
  updatedAt: "2026-12-01T10:00:00.000Z",
  sourceMetadata: {
    statusKnown: true,
    progressKnown: true,
    scoreKnown: false,
    favoriteKnown: true,
    providerEntryId: "remote-row-9",
    providerListId: "list-3",
    scoreScale: 10,
  },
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
    scoreScale: 10,
  },
};
const local: AnimeSourceEntry = {
  ...aggregate,
  source: "local",
  progress: 3,
  sourceMetadata: { localOnly: true },
};

describe("legacy migration source reconciliation", () => {
  it("confirms semantic values, provider metadata, unknown fields and sidecar rows are preserved", async () => {
    const preservedStores = {
      appMetadata: [{ key: "profile", value: { theme: "dark" } }],
      syncSessions: [{ sessionId: "session-1", status: "succeeded" }],
    };
    const source = {
      anime: [anime],
      entries: [aggregate],
      sourceEntries: [local, provider],
      preservedStores,
    };
    const plan = await buildLegacyMigrationPlan({
      ...source,
      migratedAt: "2026-12-08T00:00:00.000Z",
    });
    const report = reconcileLegacyMigrationSource({ source, plan, preservedStores });
    expect(report.valid).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.checked).toMatchObject({
      catalogIdentities: 1,
      libraryValues: 1,
      providerValues: 1,
      preservedLocalRows: 1,
      preservedOtherStores: 2,
      preservedOtherStoreRecords: 2,
    });
  });

  it("detects changed library values and provider metadata", async () => {
    const source = {
      anime: [anime],
      entries: [aggregate],
      sourceEntries: [provider],
    };
    const plan = await buildLegacyMigrationPlan({
      ...source,
      migratedAt: "2026-12-08T00:00:00.000Z",
    });
    plan.libraryEntries[0]!.progress = 99;
    plan.providerEntries[0]!.providerMetadata.providerListId = "changed";
    const report = reconcileLegacyMigrationSource({ source, plan });
    expect(report.valid).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining([
      "library_value_mismatch",
      "provider_value_mismatch",
    ]));
  });

  it("detects loss or mutation of local and unresolved provider rows", async () => {
    const noIdAnime: AnimeIdentity = { ...anime, id: "legacy:no-id", externalIds: {} };
    const unresolved: AnimeSourceEntry = {
      ...provider,
      animeId: noIdAnime.id,
      sourceMetadata: { statusKnown: true },
    };
    const source = {
      anime: [anime, noIdAnime],
      entries: [aggregate],
      sourceEntries: [local, unresolved],
    };
    const plan = await buildLegacyMigrationPlan({
      ...source,
      migratedAt: "2026-12-08T00:00:00.000Z",
    });
    plan.preserved.localSourceEntries[0]!.progress = 100;
    plan.preserved.unresolvedProviderEntries[0]!.sourceMetadata = { statusKnown: false };
    const report = reconcileLegacyMigrationSource({ source, plan });
    expect(report.valid).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining([
      "local_source_rows_mismatch",
      "unresolved_provider_rows_mismatch",
    ]));
  });
});
