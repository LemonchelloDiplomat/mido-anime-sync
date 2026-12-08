import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { deleteDB, openDB } from "idb";
import type { AnimeIdentity, AnimeListEntry, AnimeSourceEntry } from "../src/core/types.js";
import { createProviderEntryId } from "../src/core/catalog-library-model.js";
import {
  createLegacyMigrationTestDatabase,
  createLegacyMigrationTestDatabaseName,
} from "../src/storage/legacy-migration-test-store.js";
import { buildLegacyMigrationPlan } from "../src/storage/legacy-migration-mapper.js";

const createdNames: string[] = [];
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
  },
};

async function makePlan() {
  return buildLegacyMigrationPlan({
    anime: [anime],
    entries: [aggregate],
    sourceEntries: [provider],
    migratedAt: "2026-12-08T00:00:00.000Z",
    preservedStores: {
      syncSessions: [{ sessionId: "session-1", provider: "animego" }],
    },
  });
}

afterEach(async () => {
  await Promise.all(createdNames.splice(0).map((name) => deleteDB(name)));
});

describe("isolated legacy migration test store", () => {
  it("writes the valid plan to a new database and verifies every store", async () => {
    const plan = await makePlan();
    const name = createLegacyMigrationTestDatabaseName();
    createdNames.push(name);

    const result = await createLegacyMigrationTestDatabase(plan, name);

    expect(result).toMatchObject({
      databaseName: name,
      schemaVersion: 1,
      counts: {
        catalog: 1,
        libraryEntries: 1,
        providerEntries: 1,
        relations: 0,
        conflictResolutions: 0,
        // Three reserved legacy collections plus the preserved syncSessions store.
        migrationSidecar: 4,
        migrationMetadata: 1,
      },
    });
    expect(result.verifiedStores).toHaveLength(7);
    expect(result.planDigest).toMatch(/^[a-f0-9]{64}$/);

    const database = await openDB(name, 1);
    try {
      expect(Array.from(database.objectStoreNames)).toContain("catalog");
      expect(Array.from(database.objectStoreNames)).toContain("providerEntries");
      expect(await database.count("catalog")).toBe(1);
      expect(await database.count("providerEntries")).toBe(1);
      expect(await database.get("providerEntries", plan.providerEntries[0]!.id)).toMatchObject({
        externalId: "77",
        progress: 4,
        score: null,
        fieldKnowledge: { score: false },
      });
      expect(await database.get("migrationSidecar", "localSourceEntries")).toEqual({
        key: "localSourceEntries",
        records: [],
      });
      expect(await database.get("migrationSidecar", "unresolvedProviderEntries")).toEqual({
        key: "unresolvedProviderEntries",
        records: [],
      });
      expect(await database.get("migrationSidecar", "deletionIntents")).toEqual({
        key: "deletionIntents",
        records: [],
      });
      expect(await database.get("migrationSidecar", "otherStore:syncSessions")).toMatchObject({
        key: "otherStore:syncSessions",
        records: [{ sessionId: "session-1", provider: "animego" }],
      });
      expect(await database.get("migrationMetadata", "migration")).toMatchObject({
        value: { planDigest: result.planDigest, schemaVersion: 1 },
      });
    } finally {
      database.close();
    }
  });

  it("refuses an invalid plan before creating any database", async () => {
    const plan = await makePlan();
    plan.providerEntries.push({
      ...plan.providerEntries[0]!,
      id: createProviderEntryId(),
      externalId: "77",
    });
    const name = createLegacyMigrationTestDatabaseName();

    await expect(createLegacyMigrationTestDatabase(plan, name)).rejects.toThrow(/invalid migration plan/i);
    expect((await indexedDB.databases()).some((database) => database.name === name)).toBe(false);
  });

  it("does not open or overwrite an existing target database", async () => {
    const plan = await makePlan();
    const name = createLegacyMigrationTestDatabaseName();
    createdNames.push(name);
    const existing = await openDB(name, 1, {
      upgrade(database) {
        database.createObjectStore("keep", { keyPath: "id" });
      },
    });
    await existing.put("keep", { id: "original", value: "untouched" });
    existing.close();

    await expect(createLegacyMigrationTestDatabase(plan, name)).rejects.toThrow(/already exists/i);

    const verify = await openDB(name, 1);
    try {
      expect(await verify.get("keep", "original")).toEqual({ id: "original", value: "untouched" });
      expect(Array.from(verify.objectStoreNames)).toEqual(["keep"]);
    } finally {
      verify.close();
    }
  });
});
