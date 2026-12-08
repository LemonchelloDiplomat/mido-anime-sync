import "fake-indexeddb/auto";

import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { openDB, type DBSchema } from "idb";
import type { CatalogAnimeRecord } from "../src/core/catalog-library-model.js";
import type { AnimeSourceEntry } from "../src/core/types.js";
import type { LegacyMigrationPlan } from "../src/storage/legacy-migration-mapper.js";
import { CatalogLibraryOperationalSidecar } from "../src/storage/catalog-library-operational-sidecar.js";
import { CatalogLibraryRepository } from "../src/storage/catalog-library-repository.js";

type RelationRecord = LegacyMigrationPlan["relations"][number];
type ConflictResolutionRecord = LegacyMigrationPlan["conflictResolutions"][number];

interface TestDatabase extends DBSchema {
  catalog: { key: string; value: CatalogAnimeRecord };
  libraryEntries: { key: string; value: never };
  providerEntries: { key: string; value: never };
  relations: { key: string; value: RelationRecord };
  conflictResolutions: { key: string; value: ConflictResolutionRecord };
  migrationSidecar: { key: string; value: { key: string; records: unknown[] } };
  migrationMetadata: { key: string; value: { key: string; value: unknown } };
}

const databaseNames: string[] = [];

async function createSandbox(): Promise<string> {
  const name = `midahoshi-anime-sync-test-migration-${randomUUID()}`;
  databaseNames.push(name);
  const db = await openDB<TestDatabase>(name, 1, {
    upgrade(database) {
      database.createObjectStore("catalog", { keyPath: "id" });
      database.createObjectStore("libraryEntries", { keyPath: "id" });
      database.createObjectStore("providerEntries", { keyPath: "id" });
      database.createObjectStore("relations", { keyPath: "id" });
      database.createObjectStore("conflictResolutions", { keyPath: "catalogAnimeId" });
      database.createObjectStore("migrationSidecar", { keyPath: "key" });
      database.createObjectStore("migrationMetadata", { keyPath: "key" });
    },
  });
  await db.put("migrationMetadata", { key: "migration", value: { ownerId: "local-user:test" } });
  db.close();
  return name;
}

afterEach(async () => {
  const { deleteDB } = await import("idb");
  await Promise.all(databaseNames.splice(0).map((name) => deleteDB(name)));
});

describe("CatalogLibraryOperationalSidecar", () => {
  it("persists and updates sync sessions without losing operational counters", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const sidecar = new CatalogLibraryOperationalSidecar(repository);
    try {
      await sidecar.saveSyncSession({
        sessionId: "session-1", provider: "mal", status: "running",
        startedAt: "2026-12-08T10:00:00.000Z", operationCount: 3,
        succeededCount: 1, failedCount: 0, pendingCount: 2,
        unchangedCount: 0, conflictCount: 0, recoveredCount: 0,
      });
      await sidecar.updateSyncSession("session-1", {
        status: "succeeded", finishedAt: "2026-12-08T10:01:00.000Z",
        succeededCount: 3, pendingCount: 0,
      });
      expect(await sidecar.getSyncSessions()).toEqual([{
        sessionId: "session-1", provider: "mal", status: "succeeded",
        startedAt: "2026-12-08T10:00:00.000Z", finishedAt: "2026-12-08T10:01:00.000Z",
        operationCount: 3, succeededCount: 3, failedCount: 0, pendingCount: 0,
        unchangedCount: 0, conflictCount: 0, recoveredCount: 0,
      }]);
      await expect(sidecar.updateSyncSession("missing", { status: "failed" }))
        .rejects.toThrow("Unknown sync session: missing");
    } finally {
      repository.close();
    }
  });

  it("applies concurrent operation and session patches atomically", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const sidecar = new CatalogLibraryOperationalSidecar(repository);
    try {
      const operation = {
        id: "operation-concurrent", sessionId: "session-concurrent", provider: "mal" as const,
        direction: "local" as const, kind: "update" as const, animeId: "anime-1",
        entry: {} as never, status: "pending" as const, attempts: 0,
        createdAt: "2026-12-08T10:00:00.000Z", updatedAt: "2026-12-08T10:00:00.000Z",
      };
      await sidecar.saveSyncOperations([operation]);
      await Promise.all([
        sidecar.updateSyncOperation(operation.id, { status: "succeeded" }),
        sidecar.updateSyncOperation(operation.id, { attempts: 2 }),
      ]);
      expect((await sidecar.getSyncOperations())[0]).toMatchObject({
        id: operation.id, status: "succeeded", attempts: 2,
      });

      await sidecar.saveSyncSession({
        sessionId: "session-concurrent", provider: "mal", status: "running",
        startedAt: "2026-12-08T10:00:00.000Z", operationCount: 2,
        succeededCount: 0, failedCount: 0, pendingCount: 2,
        unchangedCount: 0, conflictCount: 0, recoveredCount: 0,
      });
      await Promise.all([
        sidecar.updateSyncSession("session-concurrent", { succeededCount: 2 }),
        sidecar.updateSyncSession("session-concurrent", { pendingCount: 0, status: "succeeded" }),
      ]);
      expect((await sidecar.getSyncSessions())[0]).toMatchObject({
        sessionId: "session-concurrent", status: "succeeded",
        succeededCount: 2, pendingCount: 0, operationCount: 2,
      });
    } finally {
      repository.close();
    }
  });

  it("filters unfinished sync operations by provider and updates existing operation fields", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const sidecar = new CatalogLibraryOperationalSidecar(repository);
    try {
      const operation = (id: string, provider: "mal" | "anilist", status: "pending" | "succeeded") => ({
        id, sessionId: "session-1", provider, direction: "local_to_remote", kind: "progress",
        animeId: "anime-1", entry: {}, status, attempts: 0,
        createdAt: "2026-12-08T10:00:00.000Z", updatedAt: "2026-12-08T10:00:00.000Z",
        preservedLegacyFlag: true,
      });
      await sidecar.saveSyncOperations([
        operation("operation-1", "mal", "pending"),
        operation("operation-2", "anilist", "succeeded"),
      ] as never);
      expect((await sidecar.getUnfinishedSyncOperations()).map((item) => item.id)).toEqual(["operation-1"]);
      expect((await sidecar.getUnfinishedSyncOperations("mal")).map((item) => item.id)).toEqual(["operation-1"]);
      await sidecar.updateSyncOperation("operation-1", { status: "succeeded", attempts: 1 });
      const updated = (await sidecar.getSyncOperations())[0]!;
      expect(updated).toMatchObject({ id: "operation-1", status: "succeeded", attempts: 1, preservedLegacyFlag: true });
      await expect(sidecar.updateSyncOperation("missing", { status: "failed" }))
        .rejects.toThrow("Unknown sync operation: missing");
    } finally {
      repository.close();
    }
  });

  it("preserves app metadata, import history and legacy membership sidecar records", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const sidecar = new CatalogLibraryOperationalSidecar(repository);
    try {
      await sidecar.saveAppMetadata([
        { key: "lastImport", value: "2026-12-08T10:00:00.000Z", updatedAt: "2026-12-08T10:00:00.000Z", legacyFlag: "keep-me" },
        { key: "libraryOwner", value: "local-user:test", updatedAt: "2026-12-08T10:00:00.000Z" },
      ]);
      expect(await sidecar.getAppMetadata()).toEqual([
        { key: "lastImport", value: "2026-12-08T10:00:00.000Z", updatedAt: "2026-12-08T10:00:00.000Z", legacyFlag: "keep-me" },
        { key: "libraryOwner", value: "local-user:test", updatedAt: "2026-12-08T10:00:00.000Z" },
      ]);
      await sidecar.deleteAppMetadata("libraryOwner");
      expect((await sidecar.getAppMetadata()).map((item) => item.key)).toEqual(["lastImport"]);

      await sidecar.saveImportHistory([
        {
          id: "import-old", provider: "animego", kind: "account_list_import",
          status: "succeeded", importedCount: 4, skippedCount: 1,
          startedAt: "2026-12-07T10:00:00.000Z", finishedAt: "2026-12-07T10:01:00.000Z",
          providerSpecific: { cursor: "abc" },
        },
        {
          id: "import-new", provider: "yummyanime", kind: "account_list_import",
          status: "failed", importedCount: 0, skippedCount: 0,
          startedAt: "2026-12-08T10:00:00.000Z", finishedAt: "2026-12-08T10:01:00.000Z",
          error: "temporary failure",
        },
      ]);
      const history = await sidecar.getImportHistory();
      expect(history.map((item) => item.id)).toEqual(["import-new", "import-old"]);
      expect(history[1]).toMatchObject({ providerSpecific: { cursor: "abc" }, importedCount: 4 });
      await sidecar.deleteImportHistory("import-old");
      expect((await sidecar.getImportHistory()).map((item) => item.id)).toEqual(["import-new"]);

      await sidecar.saveLibraryMembership([
        { animeId: "anime-2", pinned: true, customGroup: "later" },
        { animeId: "anime-1", pinned: false },
      ]);
      expect(await sidecar.getLibraryMembership()).toEqual([
        { animeId: "anime-1", pinned: false },
        { animeId: "anime-2", pinned: true, customGroup: "later" },
      ]);
      await sidecar.deleteLibraryMembership("anime-2");
      expect((await sidecar.getLibraryMembership()).map((item) => item.animeId)).toEqual(["anime-1"]);
    } finally {
      repository.close();
    }
  });


  it("keeps preserved local and unresolved provider source rows addressable", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const sidecar = new CatalogLibraryOperationalSidecar(repository);
    const base = {
      animeId: "anime-1", status: "WATCHING" as const, progress: 2,
      score: null, favorite: false, updatedAt: "2026-12-08T10:00:00.000Z",
    };
    const localEntry: AnimeSourceEntry = {
      ...base, source: "local", sourceMetadata: { legacyMarker: "keep" },
    };
    const unresolvedEntry: AnimeSourceEntry = {
      ...base, source: "animego", sourceMetadata: { externalId: null, customFlag: true },
    };
    try {
      await sidecar.replacePreservedLocalSourceEntries([localEntry]);
      await sidecar.replaceUnresolvedProviderEntries([unresolvedEntry]);
      expect(await sidecar.getPreservedLocalSourceEntries()).toEqual([localEntry]);
      expect(await sidecar.getUnresolvedProviderEntries()).toEqual([unresolvedEntry]);
      await expect(sidecar.replacePreservedLocalSourceEntries([
        localEntry, { ...localEntry, sourceMetadata: { duplicate: true } },
      ])).rejects.toThrow("Duplicate source entry key");
      await expect(sidecar.replacePreservedLocalSourceEntries([unresolvedEntry]))
        .rejects.toThrow("source=local");
    } finally {
      repository.close();
    }
  });

});
