import "fake-indexeddb/auto";

import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { deleteDB, openDB, type DBSchema } from "idb";
import type {
  CatalogAnimeId,
  CatalogAnimeRecord,
  LibraryOwnerId,
  ProviderEntryId,
  ProviderLibraryEntry,
  UserLibraryEntry,
  UserLibraryEntryId,
} from "../src/core/catalog-library-model.js";
import type { LegacyMigrationPlan } from "../src/storage/legacy-migration-mapper.js";
import { CatalogLibraryRepository } from "../src/storage/catalog-library-repository.js";
import { CatalogLibraryAnimeRepositoryAdapter } from "../src/storage/catalog-library-anime-repository-adapter.js";

type RelationRecord = LegacyMigrationPlan["relations"][number];
type ConflictResolutionRecord = LegacyMigrationPlan["conflictResolutions"][number];

interface TestDatabase extends DBSchema {
  catalog: { key: string; value: CatalogAnimeRecord };
  libraryEntries: { key: string; value: UserLibraryEntry };
  providerEntries: { key: string; value: ProviderLibraryEntry };
  relations: { key: string; value: RelationRecord };
  conflictResolutions: { key: string; value: ConflictResolutionRecord };
  migrationSidecar: { key: string; value: { key: string; records: unknown[] } };
  migrationMetadata: { key: string; value: { key: string; value: unknown } };
}

const databaseNames: string[] = [];
const ownerId = "local-user:owner-1" as LibraryOwnerId;
const catalogId = "mido:catalog-1" as CatalogAnimeId;

function makeCatalog(id = catalogId): CatalogAnimeRecord {
  return {
    id,
    identity: {
      titles: { english: "Test anime", synonyms: [] },
      externalIds: { myanimelist: "100" },
      episodes: 12,
    },
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    metadataSources: [],
    relationIds: [],
  };
}

function makeLibraryEntry(id = "library-entry:1" as UserLibraryEntryId): UserLibraryEntry {
  return {
    id,
    userId: ownerId,
    catalogAnimeId: catalogId,
    status: "WATCHING",
    progress: 3,
    score: null,
    favorite: false,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

function makeProviderEntry(): ProviderLibraryEntry {
  return {
    id: "provider-entry:1" as ProviderEntryId,
    userId: ownerId,
    catalogAnimeId: catalogId,
    provider: "myanimelist",
    externalId: "100",
    status: "WATCHING",
    progress: 3,
    score: 80,
    favorite: false,
    updatedAt: "2026-12-01T00:00:00.000Z",
    fetchedAt: null,
    fieldKnowledge: { status: true, progress: true, score: true, favorite: true },
    providerMetadata: { listStatus: "watching" },
  };
}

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
  await db.put("catalog", makeCatalog());
  await db.put("libraryEntries", makeLibraryEntry());
  await db.put("providerEntries", makeProviderEntry());
  await db.put("migrationSidecar", { key: "localSourceEntries", records: [{ source: "local" }] });
  await db.put("migrationMetadata", { key: "migration", value: { schemaVersion: 1, ownerId } });
  db.close();
  return name;
}

afterEach(async () => {
  await Promise.all(databaseNames.splice(0).map((name) => deleteDB(name)));
});

describe("CatalogLibraryRepository", () => {
  it("enriches an existing catalog record instead of replacing it with a partial save", async () => {
    const name = await createSandbox();
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const adapter = new CatalogLibraryAnimeRepositoryAdapter(storage);
    try {
      await adapter.saveAnime({
        id: catalogId,
        titles: { english: "Test anime", romaji: "Test anime", synonyms: ["Localized title"] },
        externalIds: {
          anilist: "200",
          shikimori: "300",
          anixart: "400",
          animego: "500",
          yummyanime: "600",
        },
        genres: ["Drama"],
        synopsis: "Enriched synopsis",
        posterUrl: "https://images.example.test/anime/100.jpg",
        posterSource: "AniList",
        providerScores: {
          anilist: { averageScore: { value: 82, scale: 100, normalizedValue: 82, kind: "average", voteCount: 900 } },
        },
      });
      const saved = await storage.getCatalogAnime(catalogId);
      expect(saved?.identity).toMatchObject({
        titles: { english: "Test anime", synonyms: ["Localized title"] },
        externalIds: {
          myanimelist: "100",
          anilist: "200",
          shikimori: "300",
          anixart: "400",
          animego: "500",
          yummyanime: "600",
        },
        episodes: 12,
        genres: ["Drama"],
        synopsis: "Enriched synopsis",
        posterUrl: "https://images.example.test/anime/100.jpg",
        posterSource: "AniList",
        providerScores: { anilist: { averageScore: { value: 82, voteCount: 900 } } },
      });
    } finally {
      adapter.close();
    }
  });


  it("preserves existing metadata and rejects provider ID replacement on partial metadata updates", async () => {
    const name = await createSandbox();
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const adapter = new CatalogLibraryAnimeRepositoryAdapter(storage);
    try {
      await adapter.saveAnime({
        id: catalogId,
        titles: { english: "Test anime", synonyms: [] },
        externalIds: { myanimelist: "100" },
        episodes: 12,
        synopsis: "Previously imported synopsis",
        providerMetadata: {
          anixart: {
            category: "TV",
            details: { ageRating: "16+", country: "JP" },
          },
        },
      });

      await adapter.updateAnimeMetadata(catalogId, {
        id: catalogId,
        titles: { english: "Test anime", synonyms: ["New alias"] },
        externalIds: { anilist: "200" },
        providerMetadata: {
          anixart: { details: { country: "JP" } },
        },
      });

      expect(await adapter.getAnime(catalogId)).toMatchObject({
        externalIds: { myanimelist: "100", anilist: "200" },
        episodes: 12,
        synopsis: "Previously imported synopsis",
        titles: { synonyms: ["New alias"] },
        providerMetadata: {
          anixart: {
            category: "TV",
            details: { ageRating: "16+", country: "JP" },
          },
        },
      });

      await expect(adapter.updateAnimeMetadata(catalogId, {
        id: catalogId,
        titles: { english: "Conflicting response", synonyms: [] },
        externalIds: { myanimelist: "999" },
      })).rejects.toThrow(/External ID conflict for myanimelist/);
      expect((await adapter.getAnime(catalogId))?.externalIds.myanimelist).toBe("100");
    } finally {
      adapter.close();
    }
  });

  it("opens only an existing v1 migration sandbox and reads migrated records", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    try {
      expect(await repository.getCatalogAnime(catalogId)).toEqual(makeCatalog());
      expect(await repository.listLibraryEntries(ownerId)).toEqual([makeLibraryEntry()]);
      expect(await repository.listProviderEntries({ provider: "myanimelist" })).toEqual([makeProviderEntry()]);
      expect(await repository.getSidecarCollection("localSourceEntries")).toEqual([{ source: "local" }]);
      expect(await repository.getMigrationMetadata()).toMatchObject({ key: "migration" });
      expect(await repository.getCounts()).toMatchObject({
        catalog: 1, libraryEntries: 1, providerEntries: 1,
        relations: 0, conflictResolutions: 0,
        migrationSidecar: 1, migrationMetadata: 1,
      });
    } finally {
      repository.close();
    }
  });

  it("refuses missing databases, non-test names, and does not create a database", async () => {
    const missing = `midahoshi-anime-sync-test-migration-${randomUUID()}`;
    await expect(CatalogLibraryRepository.openExistingMigrationSandbox(missing)).rejects.toThrow(/does not exist/);
    await expect(CatalogLibraryRepository.openExistingMigrationSandbox("midahoshi-anime-sync")).rejects.toThrow(/isolated migration test database/);
    expect((await indexedDB.databases()).some((database) => database.name === missing)).toBe(false);
  });

  it("creates and updates library/provider rows only when their catalog record exists", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    try {
      const updated = { ...makeLibraryEntry(), progress: 7, favorite: true };
      await repository.saveLibraryEntry(updated);
      expect(await repository.getLibraryEntry(updated.id)).toEqual(updated);

      const provider = { ...makeProviderEntry(), progress: 7, providerMetadata: { listStatus: "watching", marker: 2 } };
      await repository.saveProviderEntry(provider);
      expect(await repository.getProviderEntry(provider.id)).toEqual(provider);
      await expect(repository.saveProviderEntry({
        ...provider, id: "provider-entry:duplicate" as ProviderEntryId,
      })).rejects.toThrow(/Provider external ID conflict for myanimelist/);

      await expect(repository.saveLibraryEntry({
        ...updated, id: "library-entry:missing" as UserLibraryEntryId, catalogAnimeId: "mido:missing" as CatalogAnimeId,
      })).rejects.toThrow("Unknown catalogAnimeId: mido:missing");
      await expect(repository.saveProviderEntry({
        ...provider, id: "provider-entry:missing" as ProviderEntryId, catalogAnimeId: "mido:missing" as CatalogAnimeId,
      })).rejects.toThrow("Unknown catalogAnimeId: mido:missing");
      expect(await repository.getLibraryEntry("library-entry:missing")).toBeUndefined();
      expect(await repository.getProviderEntry("provider-entry:missing")).toBeUndefined();
    } finally {
      repository.close();
    }
  });

  it("preserves unknown provider values as null and rejects invented defaults", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    try {
      const unknown = {
        ...makeProviderEntry(),
        id: "provider-entry:unknown" as ProviderEntryId,
        externalId: "101",
        progress: null,
        fieldKnowledge: { status: true, progress: false, score: true, favorite: true },
      };
      await repository.saveProviderEntry(unknown);
      expect(await repository.getProviderEntry(unknown.id)).toEqual(unknown);
      await expect(repository.saveProviderEntry({
        ...unknown, id: "provider-entry:invalid" as ProviderEntryId, progress: 0,
      })).rejects.toThrow("Unknown provider field progress must be null.");
    } finally {
      repository.close();
    }
  });

  it("deletes only the user library row and leaves catalog/provider data intact", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    try {
      await repository.deleteLibraryEntry("library-entry:1");
      expect(await repository.getLibraryEntry("library-entry:1")).toBeUndefined();
      expect(await repository.getCatalogAnime(catalogId)).toEqual(makeCatalog());
      expect(await repository.getProviderEntry("provider-entry:1")).toEqual(makeProviderEntry());
    } finally {
      repository.close();
    }
  });

  it("updates sidecar records transactionally while preserving unrelated records and fields", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    try {
      await repository.replaceSidecarCollection("syncOperations", [
        { id: "operation-1", provider: "animego", status: "pending", legacyField: { keep: true } },
        { id: "operation-2", provider: "anilist", status: "succeeded" },
      ]);
      await repository.upsertSidecarRecord("syncOperations", {
        id: "operation-1", provider: "animego", status: "succeeded",
        legacyField: { keep: true }, attempts: 2,
      }, "id");
      expect(await repository.getSidecarCollection("syncOperations")).toEqual([
        {
          id: "operation-1", provider: "animego", status: "succeeded",
          legacyField: { keep: true }, attempts: 2,
        },
        { id: "operation-2", provider: "anilist", status: "succeeded" },
      ]);
      await repository.deleteSidecarRecord("syncOperations", "operation-2", "id");
      expect(await repository.getSidecarCollection("syncOperations")).toEqual([{
        id: "operation-1", provider: "animego", status: "succeeded",
        legacyField: { keep: true }, attempts: 2,
      }]);
    } finally {
      repository.close();
    }
  });

  it("rejects malformed sidecar operations without changing the collection", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    try {
      await repository.replaceSidecarCollection("syncSessions", [{ sessionId: "session-1", status: "running" }]);
      await expect(repository.upsertSidecarRecord("syncSessions", { status: "failed" }, "sessionId"))
        .rejects.toThrow(/must have a non-empty ID/);
      await expect(repository.replaceSidecarCollection("syncSessions", null as unknown as unknown[]))
        .rejects.toThrow(/must be an array/);
      expect(await repository.getSidecarCollection("syncSessions"))
        .toEqual([{ sessionId: "session-1", status: "running" }]);
    } finally {
      repository.close();
    }
  });

  it("returns defensive copies so callers cannot mutate stored records by reference", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    try {
      const catalog = await repository.getCatalogAnime(catalogId);
      catalog!.identity.titles.english = "Mutated outside repository";
      const provider = await repository.getProviderEntry("provider-entry:1");
      provider!.providerMetadata.listStatus = "mutated";
      expect((await repository.getCatalogAnime(catalogId))?.identity.titles.english).toBe("Test anime");
      expect((await repository.getProviderEntry("provider-entry:1"))?.providerMetadata.listStatus).toBe("watching");
    } finally {
      repository.close();
    }
  });

  it("resolves catalog and provider rows by exact external IDs and rejects ambiguity", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    try {
      expect(await repository.findCatalogAnimeByExternalId("myanimelist", "100")).toEqual(makeCatalog());
      expect(await repository.findCatalogAnimeByExternalId("myanimelist", " 100 ")).toEqual(makeCatalog());
      expect(await repository.findCatalogAnimeByExternalId("anilist", "999")).toBeUndefined();
      expect(await repository.getProviderEntryByExternalId("myanimelist", "100", ownerId))
        .toEqual(makeProviderEntry());
      expect(await repository.getProviderEntryByExternalId("anilist", "100", ownerId)).toBeUndefined();

      await expect(repository.saveCatalogAnime({
        ...makeCatalog("mido:duplicate" as CatalogAnimeId),
        identity: { ...makeCatalog().identity, titles: { english: "Duplicate", synonyms: [] } },
      })).rejects.toThrow(/External ID conflict for myanimelist/);
      expect(await repository.findCatalogAnimeByExternalId("myanimelist", "100")).toEqual(makeCatalog());
    } finally {
      repository.close();
    }
  });


  it("adapts catalog cards, personal library, provider baselines and sync journal to the app contract", async () => {
    const name = await createSandbox();
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const adapter = new CatalogLibraryAnimeRepositoryAdapter(storage);
    try {
      const all = await adapter.getAll();
      expect(all).toHaveLength(1);
      expect(all[0]?.anime).toMatchObject({
        id: catalogId,
        titles: { english: "Test anime" },
        externalIds: { myanimelist: "100" },
      });
      expect(all[0]?.entry).toMatchObject({
        animeId: catalogId, source: "local", status: "WATCHING", progress: 3,
      });

      const sources = await adapter.getSourceEntries(catalogId);
      expect(sources).toHaveLength(2);
      expect(sources.find((entry) => entry.source === "myanimelist")).toMatchObject({
        animeId: catalogId, source: "myanimelist", progress: 3,
        sourceMetadata: { externalId: "100", progressKnown: true },
      });
      expect(sources.find((entry) => entry.source === "local")).toMatchObject({
        animeId: catalogId, status: "WATCHING", progress: 3,
      });

      await adapter.saveEntry({
        animeId: catalogId, source: "local", status: "COMPLETED",
        progress: 12, score: 90, favorite: true,
        updatedAt: "2026-12-09T10:00:00.000Z",
      });
      expect(await adapter.getEntry(catalogId)).toMatchObject({
        status: "COMPLETED", progress: 12, score: 90, favorite: true,
      });


      const otherProviderEntries = [
        { animeId: anime.id, source: "anilist" as const, status: "COMPLETED" as const, progress: 24, score: 92, favorite: true, updatedAt: "2026-12-08T09:30:00.000Z", sourceMetadata: { externalId: "201" } },
        { animeId: anime.id, source: "shikimori" as const, status: "ON_HOLD" as const, progress: 8, score: null, favorite: false, updatedAt: "2026-12-08T09:31:00.000Z", sourceMetadata: { externalId: "202" } },
        { animeId: anime.id, source: "anixart" as const, status: "PLANNING" as const, progress: 0, score: 75, favorite: false, updatedAt: "2026-12-08T09:32:00.000Z", sourceMetadata: { externalId: "203" } },
        { animeId: anime.id, source: "animego" as const, status: "WATCHING" as const, progress: 6, score: 80, favorite: false, updatedAt: "2026-12-08T09:33:00.000Z", sourceMetadata: { externalId: "204" } },
        { animeId: anime.id, source: "yummyanime" as const, status: "DROPPED" as const, progress: 3, score: 65, favorite: true, updatedAt: "2026-12-08T09:34:00.000Z", sourceMetadata: { externalId: "205" } },
      ];
      const operation = {
        id: "adapter-operation", sessionId: "adapter-session", provider: "mal" as const,
        direction: "local" as const, kind: "update" as const, animeId: catalogId,
        entry: {
          animeId: catalogId, source: "local" as const, status: "COMPLETED" as const,
          progress: 12, score: 90, favorite: true, updatedAt: "2026-12-09T10:00:00.000Z",
        },
        status: "pending" as const, attempts: 0,
        createdAt: "2026-12-09T10:00:00.000Z", updatedAt: "2026-12-09T10:00:00.000Z",
      };
      await adapter.saveSyncOperations([operation]);
      expect(await adapter.getSyncOperations()).toEqual([operation]);
      await adapter.updateSyncOperation(operation.id, { status: "succeeded" });
      expect((await adapter.getSyncOperations())[0]?.status).toBe("succeeded");
    } finally {
      adapter.close();
    }
  });


  it("writes catalog, library and provider batches atomically and rejects dangling references", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    try {
      const batchCatalogId = "mido:batch" as CatalogAnimeId;
      const batchCatalog = {
        ...makeCatalog(batchCatalogId),
        identity: { ...makeCatalog().identity, externalIds: { myanimelist: "101" } },
      };
      const goodProvider = {
        ...makeProviderEntry(), id: "provider-entry:batch-good" as ProviderEntryId,
        catalogAnimeId: batchCatalogId, externalId: "101",
      };
      const badProvider = {
        ...makeProviderEntry(), id: "provider-entry:batch-bad" as ProviderEntryId,
        catalogAnimeId: "mido:missing" as CatalogAnimeId, externalId: "102",
      };
      const goodLibrary = {
        ...makeLibraryEntry("library-entry:batch" as UserLibraryEntryId),
        catalogAnimeId: batchCatalogId,
      };
      await expect(repository.saveBatch({
        catalog: [batchCatalog],
        libraryEntries: [goodLibrary],
        providerEntries: [goodProvider, badProvider],
      })).rejects.toThrow("Unknown catalogAnimeId: mido:missing");
      expect(await repository.getLibraryEntry(goodLibrary.id)).toBeUndefined();
      expect(await repository.getProviderEntry(goodProvider.id)).toBeUndefined();

      await repository.saveBatch({ catalog: [batchCatalog], libraryEntries: [goodLibrary], providerEntries: [goodProvider] });
      expect(await repository.getCatalogAnime(batchCatalogId)).toEqual(batchCatalog);
      expect(await repository.getLibraryEntry(goodLibrary.id)).toEqual(goodLibrary);
      expect(await repository.getProviderEntry(goodProvider.id)).toEqual(goodProvider);
    } finally {
      repository.close();
    }
  });

  it("clears only the selected owner's personal library entries", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    try {
      const otherOwner = "local-user:other" as LibraryOwnerId;
      const otherEntry = { ...makeLibraryEntry("library-entry:other" as UserLibraryEntryId), userId: otherOwner };
      await repository.saveLibraryEntry(otherEntry);
      await repository.clearLibrary(ownerId);
      expect(await repository.listLibraryEntries()).toEqual([otherEntry]);
      expect(await repository.getCatalogAnime(catalogId)).toEqual(makeCatalog());
      expect(await repository.getProviderEntry("provider-entry:1")).toEqual(makeProviderEntry());
    } finally {
      repository.close();
    }
  });

  it("cascades catalog deletion and persists only matching remote deletion intents", async () => {
    const name = await createSandbox();
    const repository = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    try {
      const intent = {
        id: "deletion-intent:1", provider: "mal" as const, animeId: catalogId,
        externalId: "100", anime: { id: catalogId, ...makeCatalog().identity },
        entry: { animeId: catalogId, source: "local" as const, status: "WATCHING" as const,
          progress: 3, score: null, favorite: false, updatedAt: "2026-12-01T00:00:00.000Z" },
        createdAt: "2026-12-09T00:00:00.000Z",
      };
      await repository.replaceSidecarCollection("localSourceEntries", [
        { animeId: catalogId, source: "local" }, { animeId: "mido:keep", source: "local" },
      ]);
      await repository.deleteCatalogAnime(catalogId, [intent]);
      expect(await repository.getCatalogAnime(catalogId)).toBeUndefined();
      expect(await repository.listLibraryEntries(ownerId)).toEqual([]);
      expect(await repository.listProviderEntries()).toEqual([]);
      expect(await repository.getConflictResolution(catalogId)).toBeUndefined();
      expect(await repository.getSidecarCollection("localSourceEntries"))
        .toEqual([{ animeId: "mido:keep", source: "local" }]);
      expect(await repository.getSidecarCollection("deletionIntents")).toEqual([intent]);
      await expect(repository.deleteCatalogAnime("mido:missing", [{
        ...intent, id: "deletion-intent:wrong", animeId: "mido:someone-else",
      }])).rejects.toThrow(/must belong to the anime/);
    } finally {
      repository.close();
    }
  });


  it("clears catalog and list data atomically while retaining completed sync history", async () => {
    const name = await createSandbox();
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const adapter = new CatalogLibraryAnimeRepositoryAdapter(storage);
    try {
      await storage.replaceSidecarCollection("otherStore:syncOperations", [
        { id: "pending-1", animeId: catalogId, sessionId: "session-1", status: "pending", updatedAt: "old" },
        { id: "done-1", animeId: catalogId, sessionId: "session-0", status: "succeeded" },
      ]);
      await storage.replaceSidecarCollection("otherStore:syncSessions", [
        { sessionId: "session-1", status: "running", pendingCount: 1 },
        { sessionId: "session-0", status: "succeeded", pendingCount: 0 },
      ]);
      await storage.replaceSidecarCollection("deletionIntents", [{ id: "delete-1" }]);
      await adapter.clearLibrary();
      expect(await storage.getCounts()).toMatchObject({
        catalog: 0, libraryEntries: 0, providerEntries: 0, relations: 0, conflictResolutions: 0,
      });
      expect(await storage.getSidecarCollection("deletionIntents")).toEqual([]);
      expect(await storage.getSidecarCollection("otherStore:syncOperations")).toEqual([
        expect.objectContaining({ id: "pending-1", status: "cancelled" }),
        expect.objectContaining({ id: "done-1", status: "succeeded" }),
      ]);
      expect(await storage.getSidecarCollection("otherStore:syncSessions")).toEqual([
        expect.objectContaining({ sessionId: "session-1", status: "cancelled", pendingCount: 0 }),
        expect.objectContaining({ sessionId: "session-0", status: "succeeded" }),
      ]);
    } finally {
      adapter.close();
    }
  });


  it("restores a complete validated snapshot atomically and preserves unrelated sidecar data", async () => {
    const name = await createSandbox();
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const adapter = new CatalogLibraryAnimeRepositoryAdapter(storage);
    try {
      await storage.replaceSidecarCollection("otherStore:appMetadata", [{ key: "theme", value: "dark", updatedAt: "old" }]);
      await adapter.saveSyncOperations([{
        id: "old-pending", sessionId: "old-session", provider: "mal", direction: "local",
        kind: "update", animeId: catalogId,
        entry: {
          animeId: catalogId, source: "local", status: "WATCHING", progress: 3,
          score: null, favorite: false, updatedAt: "2026-12-08T09:00:00.000Z",
        },
        status: "pending", attempts: 0,
        createdAt: "2026-12-08T09:00:00.000Z", updatedAt: "2026-12-08T09:00:00.000Z",
      }]);
      await adapter.saveSyncSession({
        sessionId: "old-session", provider: "mal", status: "running",
        startedAt: "2026-12-08T09:00:00.000Z", operationCount: 1, succeededCount: 0,
        failedCount: 0, pendingCount: 1, unchangedCount: 0, conflictCount: 0, recoveredCount: 0,
      });
      const anime = {
        id: "mido:restored" as CatalogAnimeId,
        titles: { english: "Restored anime", synonyms: ["Alias"] },
        externalIds: {
          myanimelist: "200",
          anilist: "201",
          shikimori: "202",
          anixart: "203",
          animego: "204",
          yummyanime: "205",
        },
        episodes: 24,
        genres: ["Drama", "Mystery"],
        synopsis: "Complete metadata round-trip synopsis",
        posterUrl: "https://images.example.test/restored-poster.jpg",
        posterSource: "AniList",
        providerScores: {
          anilist: { averageScore: { value: 82, scale: 100, normalizedValue: 82, kind: "average", voteCount: 900 } },
          anixart: { averageScore: { value: 4, scale: 5, normalizedValue: 80, kind: "average", voteCount: 1200 } },
        },
        providerMetadata: {
          anixart: { category: "TV", details: { ageRating: "16+", country: "JP" } },
        },
        studios: [{ name: "Studio Test", role: "Animation" }],
        staff: [{ name: "Staff Test", role: "Director" }],
      };
      const localEntry = {
        animeId: anime.id, source: "local" as const, status: "WATCHING" as const,
        progress: 5, score: 90, favorite: true, updatedAt: "2026-12-08T10:00:00.000Z",
      };
      const providerEntry = {
        animeId: anime.id, source: "myanimelist" as const, status: "WATCHING" as const,
        progress: 4, score: 8, favorite: false, updatedAt: "2026-12-08T09:00:00.000Z",
        sourceMetadata: { externalId: "200", providerEntryId: 987, scoreScale: 10 },
      };
      const operation = {
        id: "restored-op", sessionId: "restored-session", provider: "mal" as const,
        direction: "local" as const, kind: "update" as const, animeId: anime.id,
        entry: localEntry, status: "pending" as const, attempts: 0,
        createdAt: "2026-12-08T10:00:00.000Z", updatedAt: "2026-12-08T10:00:00.000Z",
      };
      const session = {
        sessionId: "restored-session", provider: "mal" as const, status: "running" as const,
        startedAt: "2026-12-08T10:00:00.000Z", operationCount: 1, succeededCount: 0,
        failedCount: 0, pendingCount: 1, unchangedCount: 0, conflictCount: 0, recoveredCount: 0,
      };
      const snapshot = {
        schemaVersion: 4,
        exportedAt: "2026-12-08T10:00:00.000Z",
        anime: [anime],
        entries: [localEntry],
        sourceEntries: [localEntry, providerEntry, ...otherProviderEntries],
        conflictResolutions: [{
          animeId: anime.id, status: "WATCHING", fingerprint: "source-fingerprint",
          resolvedAt: "2026-12-08T10:00:00.000Z",
        }],
        animeRelations: [],
        deletionIntents: [],
        operational: { syncOperations: [operation], syncSessions: [session] },
      };
      await adapter.restoreSnapshot(snapshot);

      expect(await adapter.getAll()).toHaveLength(1);
      expect(await adapter.getAnime(anime.id)).toMatchObject({
        titles: anime.titles,
        externalIds: anime.externalIds,
        episodes: 24,
        genres: ["Drama", "Mystery"],
        synopsis: "Complete metadata round-trip synopsis",
        posterUrl: "https://images.example.test/restored-poster.jpg",
        posterSource: "AniList",
        providerScores: {
          anilist: { averageScore: { value: 82, voteCount: 900 } },
          anixart: { averageScore: { value: 4, voteCount: 1200 } },
        },
        providerMetadata: { anixart: { category: "TV", details: { ageRating: "16+", country: "JP" } } },
        studios: [{ name: "Studio Test", role: "Animation" }],
        staff: [{ name: "Staff Test", role: "Director" }],
      });
      const exported = await adapter.snapshot();
      expect(exported.anime[0]).toMatchObject({
        externalIds: anime.externalIds,
        posterUrl: anime.posterUrl,
        posterSource: anime.posterSource,
        providerMetadata: anime.providerMetadata,
        staff: anime.staff,
        studios: anime.studios,
      });

      const secondName = await createSandbox();
      const secondStorage = await CatalogLibraryRepository.openExistingMigrationSandbox(secondName);
      const secondAdapter = new CatalogLibraryAnimeRepositoryAdapter(secondStorage);
      try {
        await secondAdapter.restoreSnapshot(exported);
        expect(await secondAdapter.getAnime(anime.id)).toMatchObject({
          externalIds: anime.externalIds,
          posterUrl: anime.posterUrl,
          posterSource: anime.posterSource,
          providerScores: anime.providerScores,
          providerMetadata: anime.providerMetadata,
          staff: anime.staff,
          studios: anime.studios,
        });
      } finally {
        secondAdapter.close();
      }
      expect(await adapter.getEntry(anime.id)).toMatchObject({
        status: "WATCHING", progress: 5, score: 90, favorite: true,
      });
      expect(await adapter.getSourceEntries(anime.id)).toHaveLength(7);
      const restoredProviders = await storage.listProviderEntries({ catalogAnimeId: anime.id });
      expect(restoredProviders).toHaveLength(6);
      expect(restoredProviders).toEqual(expect.arrayContaining([
        expect.objectContaining({ provider: "myanimelist", externalId: "200", providerEntryId: 987, progress: 4, score: 8 }),
        expect.objectContaining({ provider: "anilist", externalId: "201", progress: 24, score: 92 }),
        expect.objectContaining({ provider: "shikimori", externalId: "202", progress: 8 }),
        expect.objectContaining({ provider: "anixart", externalId: "203", progress: 0, score: 75 }),
        expect.objectContaining({ provider: "animego", externalId: "204", progress: 6, score: 80 }),
        expect.objectContaining({ provider: "yummyanime", externalId: "205", progress: 3, score: 65 }),
      ]));
      expect(await adapter.getConflictResolution(anime.id)).toMatchObject({
        animeId: anime.id, status: "WATCHING", fingerprint: "source-fingerprint",
      });
      expect(await adapter.getSyncOperations()).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "old-pending", status: "cancelled" }),
        expect.objectContaining({ id: "restored-op", status: "cancelled" }),
      ]));
      expect(await adapter.getSyncSessions()).toEqual(expect.arrayContaining([
        expect.objectContaining({ sessionId: "old-session", status: "cancelled", pendingCount: 0 }),
        expect.objectContaining({ sessionId: "restored-session", status: "cancelled", pendingCount: 0 }),
      ]));
      expect(await storage.getSidecarCollection("otherStore:appMetadata"))
        .toEqual([{ key: "theme", value: "dark", updatedAt: "old" }]);
    } finally {
      adapter.close();
    }
  });

  it("rejects invalid snapshots before changing any stored records", async () => {
    const name = await createSandbox();
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const adapter = new CatalogLibraryAnimeRepositoryAdapter(storage);
    try {
      const before = await adapter.snapshot();
      const invalid = {
        schemaVersion: 4,
        anime: [{ id: "mido:only", titles: { synonyms: [] }, externalIds: {} }],
        entries: [],
        sourceEntries: [],
        conflictResolutions: [],
        animeRelations: [{
          id: "relation:broken", sourceAnimeId: "mido:only",
          targetAnimeId: "mido:missing", type: "SEQUEL",
        }],
        deletionIntents: [],
      };
      await expect(adapter.restoreSnapshot(invalid)).rejects.toThrow(/references missing anime/);
      expect(await adapter.snapshot()).toMatchObject({
        anime: before.anime,
        entries: before.entries,
        sourceEntries: before.sourceEntries,
      });
    } finally {
      adapter.close();
    }
  });


  it("cancels the full affected sync session when deleting an anime and deletes provider baselines by catalog ID", async () => {
    const name = await createSandbox();
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const adapter = new CatalogLibraryAnimeRepositoryAdapter(storage);
    try {
      const baseEntry = {
        animeId: catalogId, source: "local" as const, status: "WATCHING" as const,
        progress: 3, score: null, favorite: false, updatedAt: "2026-12-01T00:00:00.000Z",
      };
      const operations = [
        { id: "delete-op-1", sessionId: "delete-session", provider: "mal" as const, direction: "local" as const,
          kind: "update" as const, animeId: catalogId, entry: baseEntry, status: "pending" as const,
          attempts: 0, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" },
        { id: "delete-op-2", sessionId: "delete-session", provider: "mal" as const, direction: "local" as const,
          kind: "update" as const, animeId: "mido:other", entry: { ...baseEntry, animeId: "mido:other" },
          status: "in_progress" as const, attempts: 1, createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z" },
      ];
      await storage.replaceSidecarCollection("unresolvedProviderEntries", [{
        animeId: catalogId, source: "myanimelist", status: "WATCHING", progress: 3,
        score: null, favorite: false, updatedAt: "2026-12-01T00:00:00.000Z",
        sourceMetadata: { externalId: "legacy-100" },
      }]);
      await adapter.saveSyncOperations(operations);
      await adapter.saveSyncSession({
        sessionId: "delete-session", provider: "mal", status: "running",
        startedAt: "2026-12-01T00:00:00.000Z", operationCount: 2, succeededCount: 0,
        failedCount: 0, pendingCount: 2, unchangedCount: 0, conflictCount: 0, recoveredCount: 0,
      });

      await adapter.deleteSourceEntry(catalogId, "myanimelist");
      expect(await storage.listProviderEntries({ catalogAnimeId: catalogId })).toEqual([]);
      expect(await storage.getSidecarCollection("unresolvedProviderEntries")).toEqual([]);
      expect(await adapter.getAnime(catalogId)).toBeDefined();
      expect(await adapter.getEntry(catalogId)).toBeDefined();

      await adapter.deleteAnime(catalogId);
      expect(await adapter.getAnime(catalogId)).toBeUndefined();
      expect(await adapter.getEntry(catalogId)).toBeUndefined();
      expect(await adapter.getSyncOperations()).toMatchObject([
        { id: "delete-op-1", status: "cancelled" },
        { id: "delete-op-2", status: "cancelled" },
      ]);
      expect(await adapter.getSyncSessions()).toMatchObject([
        { sessionId: "delete-session", status: "cancelled", pendingCount: 0 },
      ]);
    } finally {
      adapter.close();
    }
  });


  it("previews and confirms a safe cross-provider duplicate merge through the app repository port", async () => {
    const name = await createSandbox();
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const adapter = new CatalogLibraryAnimeRepositoryAdapter(storage);
    try {
      const secondId = "mido:catalog-2" as CatalogAnimeId;
      await storage.saveCatalogAnime({
        ...makeCatalog(secondId),
        identity: {
          ...makeCatalog().identity,
          titles: { english: "Test anime alternate", synonyms: ["Alternate title"] },
          externalIds: { anilist: "999" },
        },
      });
      await storage.saveLibraryEntry({
        ...makeLibraryEntry("library-entry:2" as UserLibraryEntryId),
        catalogAnimeId: secondId,
      });
      await storage.saveProviderEntry({
        ...makeProviderEntry(),
        id: "provider-entry:anilist-999" as ProviderEntryId,
        catalogAnimeId: secondId,
        provider: "anilist",
        externalId: "999",
      });
      const preview = await adapter.previewAnimeMerge(secondId, catalogId);
      expect(preview.canMerge).toBe(true);
      expect(preview.sourceId).toBe(secondId);
      expect(preview.targetId).toBe(catalogId);
      expect(preview.mergedAnime?.externalIds).toMatchObject({
        myanimelist: "100", anilist: "999",
      });

      await adapter.confirmAnimeMerge(preview);
      expect(await adapter.getAnime(secondId)).toBeUndefined();
      expect(await adapter.getAnime(catalogId)).toMatchObject({
        externalIds: { myanimelist: "100", anilist: "999" },
      });
      expect(await storage.listProviderEntries({ catalogAnimeId: catalogId })).toHaveLength(2);
      expect(await storage.listProviderEntries({ catalogAnimeId: secondId })).toHaveLength(0);
      expect(await adapter.getEntry(catalogId)).toMatchObject({ progress: 3, status: "WATCHING" });
    } finally {
      adapter.close();
    }
  });

  it("rejects a duplicate merge preview after the library changes", async () => {
    const name = await createSandbox();
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const adapter = new CatalogLibraryAnimeRepositoryAdapter(storage);
    try {
      const secondId = "mido:catalog-stale" as CatalogAnimeId;
      await storage.saveCatalogAnime({
        ...makeCatalog(secondId),
        identity: { ...makeCatalog().identity, externalIds: { anilist: "998" } },
      });
      const preview = await adapter.previewAnimeMerge(secondId, catalogId);
      await adapter.saveEntry({
        animeId: catalogId, source: "local", status: "COMPLETED",
        progress: 12, score: 90, favorite: true, updatedAt: "2026-12-09T12:00:00.000Z",
      });
      await expect(adapter.confirmAnimeMerge(preview)).rejects.toThrow(/Library changed after preview/);
      expect(await adapter.getAnime(secondId)).toBeDefined();
    } finally {
      adapter.close();
    }
  });


  it("merges imported snapshots atomically without dropping existing provider or operational data", async () => {
    const name = await createSandbox();
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const adapter = new CatalogLibraryAnimeRepositoryAdapter(storage);
    try {
      const incomingAnime = {
        id: "mido:imported",
        titles: { english: "Imported title", synonyms: [] },
        externalIds: { anilist: "501" },
      };
      const existingAnime = await adapter.getAnime(catalogId);
      expect(existingAnime).toBeDefined();
      await adapter.mergeSnapshot({
        schemaVersion: 4,
        exportedAt: "2026-12-09T12:00:00.000Z",
        anime: [incomingAnime, existingAnime!],
        entries: [],
        sourceEntries: [{
          animeId: catalogId,
          source: "myanimelist",
          status: "PLANNING",
          progress: 0,
          score: null,
          favorite: false,
          updatedAt: "2026-12-13T12:00:00.000Z",
          sourceMetadata: {
            externalId: "100",
            statusKnown: false,
            progressKnown: false,
            scoreKnown: false,
            favoriteKnown: false,
            updatedAtKnown: false,
          },
        }],
        conflictResolutions: [],
        animeRelations: [],
        deletionIntents: [],
      });
      await adapter.mergeSnapshot({
        schemaVersion: 4,
        exportedAt: "2026-12-10T12:00:00.000Z",
        anime: [existingAnime!],
        entries: [],
        sourceEntries: [{
          animeId: catalogId,
          source: "myanimelist",
          status: "DROPPED",
          progress: 1,
          score: 10,
          favorite: true,
          updatedAt: "2026-12-10T12:00:00.000Z",
          sourceMetadata: {
            externalId: "100",
            statusKnown: true,
            progressKnown: true,
            scoreKnown: true,
            favoriteKnown: true,
            updatedAtKnown: true,
          },
        }],
        conflictResolutions: [],
        animeRelations: [],
        deletionIntents: [],
      });
      expect(await adapter.getAnime(catalogId)).toBeDefined();
      expect(await adapter.getAnime("mido:imported")).toMatchObject({
        titles: { english: "Imported title" }, externalIds: { anilist: "501" },
      });
      expect(await storage.listProviderEntries({ catalogAnimeId: catalogId })).toMatchObject([
        {
          provider: "myanimelist", externalId: "100", status: "WATCHING",
          progress: 3, score: 80, favorite: false, updatedAt: "2026-12-13T12:00:00.000Z",
          fieldKnowledge: { status: true, progress: true, score: true, favorite: true },
        },
      ]);
      expect(await adapter.getEntry(catalogId)).toMatchObject({ progress: 3, status: "WATCHING" });
    } finally {
      adapter.close();
    }
  });

  it("rejects snapshot imports with external ID collisions without partial writes", async () => {
    const name = await createSandbox();
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const adapter = new CatalogLibraryAnimeRepositoryAdapter(storage);
    try {
      const before = await adapter.snapshot();
      await expect(adapter.mergeSnapshot({
        schemaVersion: 4,
        anime: [{
          id: "mido:external-collision",
          titles: { english: "Collision", synonyms: [] },
          externalIds: { myanimelist: "100" },
        }],
        entries: [],
        sourceEntries: [],
        conflictResolutions: [],
        animeRelations: [],
        deletionIntents: [],
      })).rejects.toThrow(/External ID conflict/);
      expect((await adapter.snapshot()).anime).toEqual(before.anime);
      expect((await adapter.snapshot()).entries).toEqual(before.entries);
    } finally {
      adapter.close();
    }
  });

  it("maps an imported card to an existing target without overwriting different local values", async () => {
    const name = await createSandbox();
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const adapter = new CatalogLibraryAnimeRepositoryAdapter(storage);
    try {
      const importedId = "mido:import-mapped";
      const sameLocal = {
        animeId: importedId, source: "local" as const, status: "WATCHING" as const,
        progress: 3, score: null, favorite: false, updatedAt: "2026-12-01T00:00:00.000Z",
      };
      await adapter.mergeSnapshotWithMappings({
        schemaVersion: 4,
        anime: [{
          id: importedId, titles: { english: "Mapped title", synonyms: [] },
          externalIds: { anilist: "777" },
        }],
        entries: [sameLocal],
        sourceEntries: [sameLocal],
        conflictResolutions: [],
        animeRelations: [],
        deletionIntents: [],
      }, { [importedId]: catalogId });
      expect(await adapter.getAnime(importedId)).toBeUndefined();
      expect(await adapter.getAnime(catalogId)).toMatchObject({
        externalIds: { myanimelist: "100", anilist: "777" },
      });
      expect(await adapter.getEntry(catalogId)).toMatchObject({ progress: 3, status: "WATCHING" });
    } finally {
      adapter.close();
    }
  });


  it("round-trips audit-only legacy rows that are not attached to a canonical catalog card", async () => {
    const name = await createSandbox();
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const adapter = new CatalogLibraryAnimeRepositoryAdapter(storage);
    try {
      const orphanLocal = { source: "local", legacyAuditMarker: "keep-local" };
      const unresolvedProvider = {
        animeId: "legacy:unresolved-animego",
        source: "animego",
        status: "PLANNING",
        progress: 0,
        score: null,
        favorite: false,
        updatedAt: "2026-12-01T00:00:00.000Z",
        sourceMetadata: { progressKnown: false, externalId: null, legacyAuditMarker: "keep-provider" },
      };
      await storage.replaceSidecarCollection("localSourceEntries", [orphanLocal]);
      await storage.replaceSidecarCollection("unresolvedProviderEntries", [unresolvedProvider]);
      const snapshot = await adapter.snapshot();
      expect(snapshot.preserved.localSourceEntries).toContainEqual(orphanLocal);
      expect(snapshot.preserved.unresolvedProviderEntries).toContainEqual(unresolvedProvider);

      await adapter.restoreSnapshot(snapshot);
      expect(await storage.getSidecarCollection("localSourceEntries")).toContainEqual(orphanLocal);
      expect(await storage.getSidecarCollection("unresolvedProviderEntries")).toContainEqual(unresolvedProvider);
    } finally {
      adapter.close();
    }
  });


  it("preserves known provider fields and nested metadata when a refresh omits them", async () => {
    const name = await createSandbox();
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const adapter = new CatalogLibraryAnimeRepositoryAdapter(storage);
    try {
      await adapter.saveSourceEntry({
        animeId: catalogId,
        source: "myanimelist",
        status: "PLANNING",
        progress: 0,
        score: null,
        favorite: false,
        updatedAt: "2026-12-13T12:00:00.000Z",
        sourceMetadata: {
          externalId: "100",
          statusKnown: false,
          progressKnown: false,
          scoreKnown: false,
          favoriteKnown: false,
          updatedAtKnown: false,
          list: { fetchedPage: 2, optionalField: null },
        },
      });

      const provider = (await storage.listProviderEntries({ catalogAnimeId: catalogId }))[0]!;
      expect(provider).toMatchObject({
        status: "WATCHING",
        progress: 3,
        score: 80,
        favorite: false,
        updatedAt: "2026-12-13T12:00:00.000Z",
        fieldKnowledge: { status: true, progress: true, score: true, favorite: true },
        providerMetadata: {
          listStatus: "watching",
          list: { fetchedPage: 2 },
          statusKnown: true,
          progressKnown: true,
          scoreKnown: true,
          favoriteKnown: true,
          updatedAtKnown: false,
        },
      });

      await adapter.saveSourceEntry({
        animeId: catalogId,
        source: "myanimelist",
        status: "DROPPED",
        progress: 1,
        score: 10,
        favorite: true,
        updatedAt: "2026-12-10T12:00:00.000Z",
        sourceMetadata: {
          externalId: "100",
          statusKnown: true,
          progressKnown: true,
          scoreKnown: true,
          favoriteKnown: true,
          updatedAtKnown: true,
        },
      });
      const afterStaleRefresh = (await storage.listProviderEntries({ catalogAnimeId: catalogId }))[0]!;
      expect(afterStaleRefresh).toMatchObject({
        status: "WATCHING",
        progress: 3,
        score: 80,
        favorite: false,
        updatedAt: "2026-12-13T12:00:00.000Z",
        providerMetadata: { updatedAtKnown: false },
      });
    } finally {
      adapter.close();
    }
  });

  it("covers remaining repository-port operations: metadata, relations, conflicts, sessions and deletion intents", async () => {
    const name = await createSandbox();
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(name);
    const adapter = new CatalogLibraryAnimeRepositoryAdapter(storage);
    try {
      const relatedId = "mido:related" as CatalogAnimeId;
      await adapter.saveAnime({
        id: relatedId,
        titles: { english: "Related anime", synonyms: [] },
        externalIds: {},
      });
      await adapter.saveAnimeRelation({
        id: "relation:sequel",
        sourceAnimeId: catalogId,
        targetAnimeId: relatedId,
        type: "SEQUEL",
      });
      expect(await adapter.getAnimeRelations(catalogId)).toMatchObject([
        { id: "relation:sequel", sourceAnimeId: catalogId, targetAnimeId: relatedId, type: "SEQUEL" },
      ]);

      const anime = await adapter.getAnime(catalogId);
      await adapter.updateAnimeMetadata(catalogId, {
        ...anime!,
        titles: { english: "Updated test anime", synonyms: ["Updated alias"] },
      });
      expect(await adapter.getAnime(catalogId)).toMatchObject({
        titles: { english: "Updated test anime", synonyms: ["Updated alias"] },
      });

      await adapter.saveSourceEntries([
        {
          animeId: catalogId, source: "myanimelist", status: "WATCHING",
          progress: 3, score: 8, favorite: false, updatedAt: "2026-12-08T09:00:00.000Z",
          sourceMetadata: { externalId: "100" },
        },
        {
          animeId: catalogId, source: "anilist", status: "COMPLETED",
          progress: 3, score: 9, favorite: false, updatedAt: "2026-12-08T10:00:00.000Z",
          sourceMetadata: { externalId: "200" },
        },
      ]);
      expect(await adapter.getConflicts(catalogId)).not.toHaveLength(0);
      await adapter.resolveStatusConflict(catalogId, "COMPLETED");
      expect(await adapter.getEntry(catalogId)).toMatchObject({ status: "COMPLETED" });
      expect(await adapter.getConflictResolution(catalogId)).toMatchObject({
        animeId: catalogId, status: "COMPLETED",
      });
      expect(await adapter.getConflicts(catalogId)).toEqual([]);

      const session = {
        sessionId: "contract-session", provider: "mal" as const, status: "running" as const,
        startedAt: "2026-12-08T10:00:00.000Z", operationCount: 0, succeededCount: 0,
        failedCount: 0, pendingCount: 0, unchangedCount: 0, conflictCount: 0, recoveredCount: 0,
      };
      await adapter.saveSyncSession(session);
      await adapter.updateSyncSession(session.sessionId, {
        status: "succeeded", finishedAt: "2026-12-08T10:01:00.000Z",
      });
      expect(await adapter.getSyncSessions()).toMatchObject([
        { sessionId: session.sessionId, status: "succeeded" },
      ]);

      const deletedAnimeId = "mido:pending-delete";
      const deletionIntent = {
        id: "contract-deletion-intent",
        provider: "mal" as const,
        animeId: deletedAnimeId,
        externalId: "555",
        anime: {
          id: deletedAnimeId,
          titles: { english: "Pending delete", synonyms: [] },
          externalIds: { myanimelist: "555" },
        },
        entry: {
          animeId: deletedAnimeId, source: "myanimelist" as const, status: "WATCHING" as const,
          progress: 2, score: null, favorite: false, updatedAt: "2026-12-08T10:00:00.000Z",
        },
        createdAt: "2026-12-08T10:00:00.000Z",
      };
      await adapter.saveDeletionIntents([deletionIntent]);
      expect(await adapter.getDeletionIntents("mal")).toEqual([deletionIntent]);
      await adapter.deleteDeletionIntent(deletionIntent.id);
      expect(await adapter.getDeletionIntents("mal")).toEqual([]);

      const newAnimeId = "mido:created-with-provider" as CatalogAnimeId;
      await adapter.saveAnimeWithEntry({
        id: newAnimeId,
        titles: { english: "Created with provider", synonyms: [] },
        externalIds: { myanimelist: "700" },
      }, {
        animeId: newAnimeId, source: "myanimelist", status: "PLANNING",
        progress: 0, score: null, favorite: false,
        updatedAt: "2026-12-08T11:00:00.000Z",
        sourceMetadata: { externalId: "700" },
      });
      expect(await adapter.getAnime(newAnimeId)).toBeDefined();
      expect(await storage.listProviderEntries({ catalogAnimeId: newAnimeId })).toHaveLength(1);
    } finally {
      adapter.close();
    }
  });

});
