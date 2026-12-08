import "fake-indexeddb/auto";

import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { openDB, type DBSchema } from "idb";
import { CatalogLibraryAnimeRepositoryAdapter } from "../src/storage/catalog-library-anime-repository-adapter.js";
import { openAnimeRepository } from "../src/storage/app-repository-factory.js";

interface CatalogTestDatabase extends DBSchema {
  catalog: { key: string; value: { id: string } };
  libraryEntries: { key: string; value: { id: string } };
  providerEntries: { key: string; value: { id: string } };
  relations: { key: string; value: { id: string } };
  conflictResolutions: { key: string; value: { catalogAnimeId: string } };
  migrationSidecar: { key: string; value: { key: string; records: unknown[] } };
  migrationMetadata: { key: string; value: { key: string; value: unknown } };
}

const names: string[] = [];

async function createCatalogSandbox(version = 1): Promise<string> {
  const name = `midahoshi-anime-sync-test-migration-${randomUUID()}`;
  names.push(name);
  const database = await openDB<CatalogTestDatabase>(name, version, {
    upgrade(db) {
      db.createObjectStore("catalog", { keyPath: "id" });
      db.createObjectStore("libraryEntries", { keyPath: "id" });
      db.createObjectStore("providerEntries", { keyPath: "id" });
      db.createObjectStore("relations", { keyPath: "id" });
      db.createObjectStore("conflictResolutions", { keyPath: "catalogAnimeId" });
      db.createObjectStore("migrationSidecar", { keyPath: "key" });
      db.createObjectStore("migrationMetadata", { keyPath: "key" });
    },
  });
  await database.put("migrationMetadata", {
    key: "migration",
    value: { schemaVersion: 1, ownerId: "local-user:factory-test" },
  });
  database.close();
  return name;
}

afterEach(async () => {
  for (const name of names.splice(0)) {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("Test database deletion was blocked."));
    });
  }
});

describe("application repository factory", () => {
  it("opens an existing v1 migration sandbox through the catalog/library adapter", async () => {
    const name = await createCatalogSandbox();
    const repository = await openAnimeRepository(name);
    try {
      expect(repository).toBeInstanceOf(CatalogLibraryAnimeRepositoryAdapter);
      expect(await repository.getAll()).toEqual([]);
      expect(await repository.getSyncOperations()).toEqual([]);
      expect(await repository.getSyncSessions()).toEqual([]);
      expect(await repository.snapshot()).toMatchObject({
        schemaVersion: 4,
        anime: [],
        entries: [],
        sourceEntries: [],
        operational: { syncOperations: [], syncSessions: [] },
      });
    } finally {
      repository.close();
    }
  });

  it("rejects unsupported isolated schema versions without attempting an upgrade", async () => {
    const name = await createCatalogSandbox(2);
    await expect(openAnimeRepository(name)).rejects.toThrow(/Неподдерживаемая схема тестовой базы/);
    const databases = await indexedDB.databases();
    expect(databases.find((database) => database.name === name)?.version).toBe(2);
  });

  it("does not create a missing migration sandbox", async () => {
    const name = `midahoshi-anime-sync-test-migration-${randomUUID()}`;
    await expect(openAnimeRepository(name)).rejects.toThrow(/Тестовая база не найдена/);
    expect((await indexedDB.databases()).some((database) => database.name === name)).toBe(false);
  });

  it("rejects arbitrary database names before opening IndexedDB", async () => {
    await expect(openAnimeRepository("midahoshi-anime-sync-untrusted")).rejects.toThrow(/Недопустимое имя/);
  });
});
