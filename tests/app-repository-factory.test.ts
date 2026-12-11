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
  it("opens a fresh production catalog database and leaves the legacy database untouched", async () => {
    const legacy = await openDB("midahoshi-anime-sync", 10, {
      upgrade(db) {
        db.createObjectStore("legacySentinel", { keyPath: "id" });
      },
    });
    await legacy.put("legacySentinel", { id: "keep-me" });
    legacy.close();

    const repository = await openAnimeRepository("midahoshi-anime-sync-catalog");
    try {
      expect(repository).toBeInstanceOf(CatalogLibraryAnimeRepositoryAdapter);
      expect(await repository.getAll()).toEqual([]);
      expect(await repository.getSyncOperations()).toEqual([]);

      const anime = {
        id: "catalog:test-title",
        titles: { english: "Runtime test title", synonyms: [] },
        externalIds: { anilist: "9001" },
        episodes: 12,
      };
      await repository.saveAnimeWithEntry(anime, {
        animeId: anime.id,
        source: "local",
        status: "WATCHING",
        progress: 4,
        score: 85,
        favorite: true,
        updatedAt: "2026-12-12T10:00:00.000Z",
      });
      await repository.enrichAnimeMetadata?.(
        anime.id,
        { ...anime, synopsis: "Verified synopsis" },
        "anilist",
        "9001",
        "2026-12-12T10:05:00.000Z",
      );
      const backup = await repository.fullBackupSnapshot?.();
      expect(backup).toMatchObject({
        format: "mido-anime-sync-full-backup",
        version: 2,
        library: { anime: [{ id: anime.id }], entries: [{ animeId: anime.id, progress: 4 }] },
      });
      expect(backup?.metadataProvenance?.[0]?.provenance.synopsis).toMatchObject({
        origin: "provider", provider: "anilist", externalId: "9001",
      });
      await repository.restoreFullBackup?.(backup);
      expect(await repository.getAnime(anime.id)).toMatchObject({ synopsis: "Verified synopsis" });
      expect(await repository.getEntry(anime.id)).toMatchObject({
        status: "WATCHING", progress: 4, score: 85, favorite: true,
      });

      const providerAnime = {
        id: "catalog:provider-import",
        titles: { english: "Imported provider title", synonyms: [] },
        externalIds: { animego: "ag-77" },
        episodes: 10,
      };
      await repository.saveAnimeWithEntry(providerAnime, {
        animeId: providerAnime.id,
        source: "animego",
        status: "WATCHING",
        progress: 2,
        score: null,
        favorite: false,
        updatedAt: "2026-12-12T11:00:00.000Z",
      });
      expect(await repository.getEntry(providerAnime.id)).toMatchObject({
        status: "WATCHING", progress: 2,
      });
      expect((await repository.getAll()).some((item) => item.anime.id === providerAnime.id)).toBe(true);

      await repository.deleteAnime(providerAnime.id);
      expect(await repository.getAnime(providerAnime.id)).toMatchObject({
        titles: { english: "Imported provider title" },
      });
      expect(await repository.getEntry(providerAnime.id)).toBeUndefined();
      expect(await repository.getSourceEntries(providerAnime.id)).toHaveLength(1);
      expect(await repository.getProviderDeletionIntents?.("animego")).toHaveLength(1);
      expect((await repository.getAll()).some((item) => item.anime.id === providerAnime.id)).toBe(false);

      const deletionBackup = await repository.fullBackupSnapshot?.();
      expect(deletionBackup?.library.anime.some((item) => item.id === providerAnime.id)).toBe(true);
      expect(deletionBackup?.providerDeletionIntents).toHaveLength(1);
      const restoredBackup = deletionBackup && {
        ...deletionBackup,
        providerDeletionIntents: deletionBackup.providerDeletionIntents?.map((intent) => ({
          ...intent, userId: "previous-device-owner",
        })),
      };
      await repository.restoreFullBackup?.(restoredBackup);
      expect(await repository.getAnime(providerAnime.id)).toBeDefined();
      expect((await repository.getAll()).some((item) => item.anime.id === providerAnime.id)).toBe(false);
      const restoredIntents = (await repository.fullBackupSnapshot?.())?.providerDeletionIntents;
      expect(restoredIntents).toHaveLength(1);
      expect(restoredIntents?.[0]?.userId).not.toBe("previous-device-owner");

      await repository.saveEntry({
        animeId: providerAnime.id,
        source: "local",
        status: "PLANNING",
        progress: 0,
        score: null,
        favorite: false,
        updatedAt: "2026-12-12T12:00:00.000Z",
      });
      expect((await repository.getAll()).some((item) => item.anime.id === providerAnime.id)).toBe(true);
      expect((await repository.fullBackupSnapshot?.())?.providerDeletionIntents).toHaveLength(0);

      const production = await openDB("midahoshi-anime-sync-catalog");
      const metadata = await production.get("migrationMetadata", "migration");
      production.close();
      expect(metadata?.value).toMatchObject({ schemaVersion: 1, mode: "fresh_catalog" });
      const original = await openDB("midahoshi-anime-sync");
      expect(await original.get("legacySentinel", "keep-me")).toEqual({ id: "keep-me" });
      expect(original.version).toBe(10);
      original.close();
    } finally {
      repository.close();
    }
  });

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
