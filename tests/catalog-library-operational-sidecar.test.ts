import "fake-indexeddb/auto";

import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { openDB, type DBSchema } from "idb";
import type { CatalogAnimeRecord } from "../src/core/catalog-library-model.js";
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
});
