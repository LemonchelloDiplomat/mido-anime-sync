import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { deleteDB, openDB } from "idb";
import type { AnimeIdentity, AnimeListEntry, AnimeSourceEntry } from "../src/core/types.js";
import {
  createLegacyMigrationTestDatabase,
  createLegacyMigrationTestDatabaseName,
} from "../src/storage/legacy-migration-test-store.js";
import {
  createLegacyMigrationSnapshot,
  restoreLegacyMigrationSnapshot,
} from "../src/storage/legacy-migration-snapshot.js";
import { buildLegacyMigrationPlan } from "../src/storage/legacy-migration-mapper.js";

const createdNames: string[] = [];
const anime: AnimeIdentity = {
  id: "legacy:snapshot",
  titles: { english: "Snapshot Test", synonyms: [] },
  externalIds: { animego: "888" },
};
const aggregate: AnimeListEntry = {
  animeId: anime.id,
  source: "animego",
  status: "WATCHING",
  progress: 6,
  score: 9,
  favorite: true,
  updatedAt: "2026-12-08T00:00:00.000Z",
};
const provider: AnimeSourceEntry = {
  ...aggregate,
  sourceMetadata: {
    statusKnown: true,
    progressKnown: true,
    scoreKnown: true,
    favoriteKnown: true,
    providerEntryId: "remote-row-888",
  },
};

async function createSourceDatabase() {
  const plan = await buildLegacyMigrationPlan({
    anime: [anime],
    entries: [aggregate],
    sourceEntries: [provider],
    migratedAt: "2026-12-08T00:00:00.000Z",
    preservedStores: { syncSessions: [{ sessionId: "snapshot-session" }] },
  });
  const name = createLegacyMigrationTestDatabaseName();
  createdNames.push(name);
  const applied = await createLegacyMigrationTestDatabase(plan, name);
  return { name, planDigest: applied.planDigest };
}

afterEach(async () => {
  await Promise.all(createdNames.splice(0).map((name) => deleteDB(name)));
});

describe("isolated migration snapshot export and restore", () => {
  it("exports a readonly snapshot and restores it into a new isolated database", async () => {
    const source = await createSourceDatabase();
    const snapshot = await createLegacyMigrationSnapshot(source.name);
    expect(snapshot.format).toBe("mido-legacy-migration-snapshot");
    expect(snapshot.planDigest).toBe(source.planDigest);
    expect(snapshot.dataDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(snapshot.counts).toMatchObject({
      catalog: 1,
      libraryEntries: 1,
      providerEntries: 1,
      migrationSidecar: 4,
      migrationMetadata: 1,
    });

    const restored = await restoreLegacyMigrationSnapshot(snapshot);
    createdNames.push(restored.databaseName);
    expect(restored.databaseName).not.toBe(source.name);
    expect(restored.compatibilityValid).toBe(true);
    expect(restored.dataDigest).toBe(snapshot.dataDigest);
    expect(restored.planDigest).toBe(snapshot.planDigest);
    expect(restored.verifiedStores).toHaveLength(7);

    const original = await openDB(source.name, 1);
    const copy = await openDB(restored.databaseName, 1);
    try {
      expect(await original.getAll("catalog")).toEqual(await copy.getAll("catalog"));
      expect(await original.getAll("providerEntries")).toEqual(await copy.getAll("providerEntries"));
      expect(await copy.get("migrationSidecar", "otherStore:syncSessions")).toMatchObject({
        records: [{ sessionId: "snapshot-session" }],
      });
    } finally {
      original.close();
      copy.close();
    }
  });

  it("rejects a modified snapshot before creating a restore database", async () => {
    const source = await createSourceDatabase();
    const snapshot = await createLegacyMigrationSnapshot(source.name);
    snapshot.stores.catalog[0] = { ...(snapshot.stores.catalog[0] as object), id: "tampered" };
    await expect(restoreLegacyMigrationSnapshot(snapshot)).rejects.toThrow(/integrity verification failed/i);
    expect((await indexedDB.databases()).filter((database) =>
      database.name?.startsWith("midahoshi-anime-sync-test-migration-"),
    )).toHaveLength(1);
  });

  it("refuses to snapshot the primary application database", async () => {
    await expect(createLegacyMigrationSnapshot("midahoshi-anime-sync")).rejects.toThrow(/isolated migration test/i);
  });
});
