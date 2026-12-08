import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { deleteDB } from "idb";
import type { AnimeIdentity, AnimeListEntry, AnimeSourceEntry } from "../src/core/types.js";
import {
  createLegacyMigrationTestDatabase,
  createLegacyMigrationTestDatabaseName,
} from "../src/storage/legacy-migration-test-store.js";
import { inspectLegacyMigrationTestDatabase } from "../src/storage/legacy-migration-compatibility.js";
import { buildLegacyMigrationPlan } from "../src/storage/legacy-migration-mapper.js";

const createdNames: string[] = [];
const anime: AnimeIdentity = {
  id: "legacy:compatibility",
  titles: { english: "Compatibility Test", synonyms: [] },
  externalIds: { animego: "777" },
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
    providerEntryId: "remote-row-777",
  },
};

async function createTestDatabase() {
  const plan = await buildLegacyMigrationPlan({
    anime: [anime],
    entries: [aggregate],
    sourceEntries: [provider],
    migratedAt: "2026-12-08T00:00:00.000Z",
    preservedStores: { syncSessions: [{ sessionId: "session-1" }] },
  });
  const name = createLegacyMigrationTestDatabaseName();
  createdNames.push(name);
  const applied = await createLegacyMigrationTestDatabase(plan, name);
  return { name, digest: applied.planDigest };
}

afterEach(async () => {
  await Promise.all(createdNames.splice(0).map((name) => deleteDB(name)));
});

describe("legacy migration compatibility inspector", () => {
  it("validates an isolated test database without changing its contents", async () => {
    const { name, digest } = await createTestDatabase();
    const first = await inspectLegacyMigrationTestDatabase(name, digest);
    const second = await inspectLegacyMigrationTestDatabase(name, digest);
    expect(first.valid).toBe(true);
    expect(first.counts).toMatchObject({
      catalog: 1,
      libraryEntries: 1,
      providerEntries: 1,
      relations: 0,
      conflictResolutions: 0,
      migrationSidecar: 4,
      migrationMetadata: 1,
    });
    expect(first.checked).toMatchObject({
      catalogReferences: 1,
      providerReferences: 1,
      sidecarCollections: 4,
    });
    expect(second).toEqual(first);
  });

  it("rejects a mismatched plan digest", async () => {
    const { name } = await createTestDatabase();
    const report = await inspectLegacyMigrationTestDatabase(name, "0".repeat(64));
    expect(report.valid).toBe(false);
    expect(report.issues).toContain("SHA-256 в тестовой базе не совпадает с ожидаемой контрольной суммой.");
  });

  it("refuses non-test database names before opening IndexedDB", async () => {
    await expect(inspectLegacyMigrationTestDatabase("midahoshi-anime-sync")).rejects.toThrow(/только базу/i);
  });
});
