import "fake-indexeddb/auto";

import { afterEach, describe, expect, it } from "vitest";
import { BrowserAnimeRepository } from "../src/storage/browser-repository.js";
import { createImportPreview } from "../src/core/import-preview.js";
import type {
  AnimeIdentity,
  AnimeListEntry,
  AnimeRelation,
  AnimeSnapshot,
  SyncOperation,
  SyncSession,
  SyncDeletionIntent,
} from "../src/core/types.js";

const repositories: BrowserAnimeRepository[] = [];

/**
 * Seeds legacy/corrupt identity states for reconciliation tests.
 * Production writes must go through saveAnime(), which validates uniqueness.
 */
async function seedAnimeWithDuplicateIdentity(
  repository: BrowserAnimeRepository,
  anime: AnimeIdentity,
): Promise<void> {
  const internal = repository as unknown as {
    db: { put: (store: string, value: AnimeIdentity) => Promise<unknown> };
  };
  await internal.db.put("anime", anime);
}

async function createRepository(): Promise<BrowserAnimeRepository> {
  const name = `anime-sync-test-${Date.now()}-${Math.random()}`;
  const repository = await BrowserAnimeRepository.open(name);

  repositories.push(repository);

  return repository;
}

function makeAnime(id: string): AnimeIdentity {
  return {
    id,
    titles: {
      english: `Anime ${id}`,
      synonyms: [],
    },
    externalIds: {},
    episodes: 12,
  };
}

function makeEntry(
  animeId: string,
  progress: number,
  updatedAt: string,
): AnimeListEntry {
  return {
    animeId,
    status: progress >= 12 ? "COMPLETED" : "WATCHING",
    progress,
    score: null,
    favorite: false,
    updatedAt,
    source: "myanimelist",
  };
}

function makeSnapshot(ids: string[], progress = 3): AnimeSnapshot {
  const entries = ids.map((id) =>
    makeEntry(id, progress, "2026-11-15T12:00:00.000Z"),
  );

  return {
    schemaVersion: 2,
    exportedAt: "2026-11-15T12:00:00.000Z",
    anime: ids.map(makeAnime),
    entries,
    sourceEntries: entries,
  };
}

async function createStatusConflict(
  repo: BrowserAnimeRepository,
  animeId: string,
): Promise<void> {
  await repo.saveAnime(makeAnime(animeId));

  await repo.saveSourceEntry({
    animeId,
    source: "myanimelist",
    progress: 8,
    status: "COMPLETED",
    score: null,
    favorite: false,
    updatedAt: "2026-11-14T12:00:00.000Z",
  });

  await repo.saveSourceEntry({
    animeId,
    source: "anilist",
    progress: 8,
    status: "WATCHING",
    score: null,
    favorite: false,
    updatedAt: "2026-11-15T12:00:00.000Z",
  });
}

afterEach(() => {
  for (const repository of repositories) {
    repository.close();
  }

  repositories.length = 0;
});

describe("BrowserAnimeRepository external ID uniqueness", () => {
  it("rejects assigning the same provider ID to a different anime without changing the library", async () => {
    const repo = await createRepository();
    const existing = makeAnime("existing-anime");
    existing.externalIds = { myanimelist: "12345" };
    await repo.saveAnime(existing);

    const duplicate = makeAnime("duplicate-anime");
    duplicate.externalIds = { myanimelist: " 12345 " };

    await expect(repo.saveAnime(duplicate)).rejects.toThrow(
      'External ID conflict for myanimelist: "12345" is already assigned to anime "existing-anime"',
    );

    expect(await repo.getAnime("existing-anime")).toEqual(existing);
    expect(await repo.getAnime("duplicate-anime")).toBeUndefined();
    expect((await repo.snapshot()).anime).toHaveLength(1);
  });

  it("allows updating the same anime and reusing a numeric ID on another provider", async () => {
    const repo = await createRepository();
    const existing = makeAnime("existing-anime");
    existing.externalIds = { myanimelist: "12345" };
    await repo.saveAnime(existing);

    await repo.saveAnime({
      ...existing,
      titles: { ...existing.titles, english: "Updated title" },
    });

    const otherProvider = makeAnime("other-provider-anime");
    otherProvider.externalIds = { anilist: "12345" };
    await repo.saveAnime(otherProvider);

    expect(await repo.getAnime("existing-anime")).toMatchObject({
      titles: { english: "Updated title" },
      externalIds: { myanimelist: "12345" },
    });
    expect(await repo.getAnime("other-provider-anime")).toEqual(otherProvider);
  });
});

describe("BrowserAnimeRepository external ID-only updates", () => {
  it("adds approved IDs without changing metadata or personal watch data", async () => {
    const repo = await createRepository();
    const anime = makeAnime("id-only-target");
    anime.titles.english = "Original title";
    anime.externalIds = { animego: "2278" };
    await repo.saveAnime(anime);
    await repo.saveSourceEntry({
      animeId: anime.id, source: "animego", progress: 13, status: "COMPLETED",
      score: 87, favorite: true, updatedAt: "2026-12-09T10:00:00.000Z",
    });
    const beforeEntries = await repo.getSourceEntries(anime.id);
    await repo.updateAnimeExternalIds(anime.id, { myanimelist: "46569", anilist: "128893" });
    const after = await repo.getAnime(anime.id);
    expect(after).toEqual({
      ...anime,
      externalIds: { animego: "2278", myanimelist: "46569", anilist: "128893" },
    });
    expect(await repo.getSourceEntries(anime.id)).toEqual(beforeEntries);
  });

  it("rejects an ID already assigned to another local anime", async () => {
    const repo = await createRepository();
    const owner = makeAnime("id-owner");
    owner.externalIds = { shikimori: "46569" };
    await repo.saveAnime(owner);
    const target = makeAnime("id-target");
    await repo.saveAnime(target);
    await expect(repo.updateAnimeExternalIds(target.id, { shikimori: "46569" })).rejects.toThrow("External ID conflict");
    expect(await repo.getAnime(target.id)).toEqual(target);
  });
});

describe("BrowserAnimeRepository merge", () => {
  it("saves provider baselines as one atomic batch", async () => {
    const repo = await createRepository();
    await repo.saveAnime(makeAnime("one"));
    await repo.saveAnime(makeAnime("two"));

    await repo.saveSourceEntries([
      makeEntry("one", 3, "2026-11-15T12:00:00.000Z"),
      makeEntry("two", 5, "2026-11-15T12:00:00.000Z"),
    ]);

    expect(await repo.getSourceEntries("one")).toHaveLength(1);
    expect(await repo.getSourceEntries("two")).toHaveLength(1);
  });

  it("rolls back the whole baseline batch if one anime is missing", async () => {
    const repo = await createRepository();
    await repo.saveAnime(makeAnime("exists"));

    await expect(repo.saveSourceEntries([
      makeEntry("exists", 3, "2026-11-15T12:00:00.000Z"),
      makeEntry("missing", 5, "2026-11-15T12:00:00.000Z"),
    ])).rejects.toThrow("Unknown animeId: missing");

    expect(await repo.getSourceEntries("exists")).toHaveLength(0);
  });

  it("preserves existing anime and adds new anime", async () => {
    const repo = await createRepository();

    for (let i = 1; i <= 10; i++) {
      const anime = makeAnime(`anime-${i}`);

      await repo.saveAnime(anime);
      await repo.saveEntry(makeEntry(anime.id, 3, "2026-11-14T12:00:00.000Z"));
    }

    await repo.mergeSnapshot(
      makeSnapshot(["anime-11", "anime-12", "anime-13"]),
    );

    const snapshot = await repo.snapshot();

    expect(snapshot.anime).toHaveLength(13);
    expect(snapshot.entries).toHaveLength(13);
    expect(snapshot.anime.map((anime) => anime.id)).toContain("anime-1");
    expect(snapshot.anime.map((anime) => anime.id)).toContain("anime-13");
  });

  it("keeps catalog-only records out of the personal library until a local entry is added", async () => {
    const repo = await createRepository();
    const anime = makeAnime("catalog-only");
    await repo.saveAnime(anime);

    expect(await repo.getAll()).toEqual([]);
    expect(await repo.getAllCatalogAnime()).toEqual([anime]);
    expect(await repo.getLibraryEntry(anime.id)).toBeUndefined();

    await repo.saveEntry({ ...makeEntry(anime.id, 2, "2026-11-18T10:00:00.000Z"), source: "local" });
    expect(await repo.getAll()).toHaveLength(1);
    expect(await repo.getEntry(anime.id)).toMatchObject({ progress: 2 });
  });

  it("backfills personal membership from legacy aggregate entries exactly once", async () => {
    const repository = await createRepository();
    const internal = repository as unknown as {
      db: {
        name: string;
        clear: (store: string) => Promise<void>;
        delete: (store: string, key: string) => Promise<void>;
      };
    };
    const databaseName = internal.db.name;
    const anime = makeAnime("legacy-membership");
    await repository.saveAnime(anime);
    await repository.saveEntry(makeEntry(anime.id, 3, "2026-11-18T10:00:00.000Z"));

    await internal.db.clear("libraryMembership");
    await internal.db.delete("appMetadata", "libraryMembershipInitializedV1");
    repository.close();

    const reopened = await BrowserAnimeRepository.open(databaseName);
    repositories.push(reopened);
    expect(await reopened.getAll()).toHaveLength(1);
    expect((await reopened.snapshot()).libraryMembership).toEqual([anime.id]);
  });

  it("removes only personal membership while preserving catalog and provider list rows", async () => {
    const repo = await createRepository();
    const anime = makeAnime("remove-from-personal-library");
    anime.externalIds = { myanimelist: "701", anilist: "702" };
    await repo.saveAnime(anime);
    await repo.saveEntry({ ...makeEntry(anime.id, 5, "2026-11-18T10:00:00.000Z"), source: "local" });
    await repo.saveSourceEntry({
      ...makeEntry(anime.id, 4, "2026-11-18T11:00:00.000Z"),
      source: "anilist",
    });
    const remoteEntry = {
      ...makeEntry(anime.id, 4, "2026-11-18T11:00:00.000Z"),
      source: "anilist" as const,
    };
    const intent: SyncDeletionIntent = {
      id: "delete-mal-remove-from-library",
      provider: "mal",
      animeId: anime.id,
      externalId: "701",
      anime,
      entry: { ...remoteEntry, source: "myanimelist" },
      createdAt: "2026-11-18T12:00:00.000Z",
    };

    await repo.removeFromLibrary(anime.id, [intent]);

    expect(await repo.getAnime(anime.id)).toEqual(anime);
    expect(await repo.getLibraryEntry(anime.id)).toBeUndefined();
    expect(await repo.getAll()).toEqual([]);
    expect(await repo.getAllCatalogAnime()).toEqual([anime]);
    expect(await repo.getSourceEntries(anime.id)).toEqual([remoteEntry]);
    expect(await repo.getDeletionIntents("mal")).toEqual([intent]);
    const snapshot = await repo.snapshot();
    expect(snapshot.entries).toHaveLength(1);
    expect(snapshot.libraryMembership).toEqual([]);
    const backup = await repo.fullBackupSnapshot();
    expect(backup.library.libraryMembership).toEqual([]);
    expect(backup.library.deletionIntents).toEqual([intent]);
  });

  it("merges provider aggregate rows without creating personal membership when explicitly excluded", async () => {
    const repo = await createRepository();
    const anime = makeAnime("merged-catalog-only");
    const providerEntry = {
      ...makeEntry(anime.id, 4, "2026-11-18T11:00:00.000Z"),
      source: "anilist" as const,
    };
    await repo.mergeSnapshot({
      schemaVersion: 4,
      exportedAt: "2026-11-18T12:00:00.000Z",
      anime: [anime],
      entries: [providerEntry],
      sourceEntries: [providerEntry],
      conflictResolutions: [],
      animeRelations: [],
      libraryMembership: [],
    });

    expect(await repo.getAll()).toEqual([]);
    expect(await repo.getAllCatalogAnime()).toEqual([anime]);
    expect(await repo.getSourceEntries(anime.id)).toEqual([providerEntry]);
    expect((await repo.snapshot()).libraryMembership).toEqual([]);
  });

  it("restores provider snapshots without re-adding explicitly removed library membership", async () => {
    const repo = await createRepository();
    const anime = makeAnime("restored-catalog-only");
    const providerEntry = {
      ...makeEntry(anime.id, 4, "2026-11-18T11:00:00.000Z"),
      source: "anilist" as const,
    };
    await repo.restoreSnapshot({
      schemaVersion: 4,
      exportedAt: "2026-11-18T12:00:00.000Z",
      anime: [anime],
      entries: [providerEntry],
      sourceEntries: [providerEntry],
      conflictResolutions: [],
      animeRelations: [],
      libraryMembership: [],
    });

    expect(await repo.getAll()).toEqual([]);
    expect(await repo.getAllCatalogAnime()).toEqual([anime]);
    expect(await repo.getLibraryEntry(anime.id)).toBeUndefined();
    expect(await repo.getSourceEntries(anime.id)).toEqual([providerEntry]);
    expect((await repo.snapshot()).libraryMembership).toEqual([]);
  });

  it("keeps local watch state when a provider list row is removed", async () => {
    const repo = await createRepository();
    const anime = makeAnime("provider-row-delete");
    await repo.saveAnime(anime);
    const local = { ...makeEntry(anime.id, 6, "2026-11-18T10:00:00.000Z"), source: "local" as const };
    await repo.saveEntry(local);
    await repo.saveSourceEntry({
      ...makeEntry(anime.id, 4, "2026-11-18T11:00:00.000Z"),
      source: "shikimori",
    });

    await repo.deleteSourceEntry(anime.id, "shikimori");

    expect(await repo.getEntry(anime.id)).toMatchObject({
      status: local.status,
      progress: 6,
    });
    expect(await repo.getSourceEntries(anime.id)).toEqual([local]);
    expect(await repo.getAll()).toHaveLength(1);
  });

  it("rejects a backup merge when an incoming provider ID belongs to another local anime", async () => {
    const repo = await createRepository();
    const existing = makeAnime("existing");
    existing.externalIds = { myanimelist: "123" };
    await repo.saveAnime(existing);
    await repo.saveEntry(makeEntry("existing", 4, "2026-11-14T12:00:00.000Z"));

    const incoming = makeSnapshot(["incoming"], 7);
    incoming.anime[0]!.externalIds = { myanimelist: "123" };

    await expect(repo.mergeSnapshot(incoming)).rejects.toThrow(
      /External ID conflict for myanimelist/,
    );

    expect(await repo.getAnime("existing")).toMatchObject({
      externalIds: { myanimelist: "123" },
    });
    expect(await repo.getAnime("incoming")).toBeUndefined();
    expect(await repo.getEntry("existing")).toMatchObject({ progress: 4 });
    expect(await repo.getEntry("incoming")).toBeUndefined();
  });

  it("rejects a mapped backup import that collides with an unrelated local provider ID", async () => {
    const repo = await createRepository();
    const target = makeAnime("target");
    target.externalIds = { myanimelist: "100" };
    await repo.saveAnime(target);
    const unrelated = makeAnime("unrelated");
    unrelated.externalIds = { anilist: "777" };
    await repo.saveAnime(unrelated);

    const incoming = makeSnapshot(["imported"], 8);
    incoming.anime[0]!.externalIds = { anilist: "777" };

    await expect(
      repo.mergeSnapshotWithMappings(incoming, { imported: "target" }),
    ).rejects.toThrow(/External ID conflict for anilist/);

    expect(await repo.getAnime("target")).toMatchObject({
      externalIds: { myanimelist: "100" },
    });
    expect(await repo.getAnime("unrelated")).toMatchObject({
      externalIds: { anilist: "777" },
    });
    expect(await repo.getAnime("imported")).toBeUndefined();
    expect(await repo.getEntry("target")).toBeUndefined();
  });

  it("updates matching entries without deleting other anime", async () => {
    const repo = await createRepository();

    await repo.saveAnime(makeAnime("shared"));
    await repo.saveAnime(makeAnime("keep"));

    await repo.saveEntry(makeEntry("shared", 3, "2026-11-14T12:00:00.000Z"));
    await repo.saveEntry(makeEntry("keep", 5, "2026-11-14T12:00:00.000Z"));

    const incoming = makeSnapshot(["shared"], 7);

    incoming.sourceEntries[0]!.updatedAt = "2026-11-15T12:00:00.000Z";
    incoming.entries[0]!.updatedAt = "2026-11-15T12:00:00.000Z";

    await repo.mergeSnapshot(incoming);

    const snapshot = await repo.snapshot();

    expect(snapshot.anime).toHaveLength(2);
    expect(snapshot.entries).toHaveLength(2);

    expect(await repo.getEntry("shared")).toMatchObject({
      progress: 7,
      status: "WATCHING",
    });

    expect(await repo.getEntry("keep")).toMatchObject({
      progress: 5,
    });
  });

  it("merges two anime records and preserves their source entries", async () => {
    const repo = await createRepository();

    const target: AnimeIdentity = {
      id: "target",
      titles: {
        english: "Death Note",
        synonyms: [],
      },
      externalIds: {
        myanimelist: "100",
      },
      episodes: 37,
    };

    const source: AnimeIdentity = {
      id: "source",
      titles: {
        romaji: "Desu Noto",
        synonyms: ["Death Note"],
      },
      externalIds: {
        anilist: "200",
      },
      episodes: 37,
    };

    await repo.saveAnime(target);
    await repo.saveAnime(source);

    await repo.saveSourceEntry({
      animeId: "target",
      source: "myanimelist",
      status: "WATCHING",
      progress: 5,
      score: 80,
      favorite: false,
      updatedAt: "2026-11-14T12:00:00.000Z",
    });

    await repo.saveSourceEntry({
      animeId: "source",
      source: "anilist",
      status: "WATCHING",
      progress: 8,
      score: 90,
      favorite: true,
      updatedAt: "2026-11-15T12:00:00.000Z",
    });

    await repo.mergeAnimeRecords("source", "target");

    const mergedAnime = await repo.getAnime("target");

    expect(mergedAnime).toMatchObject({
      id: "target",
      titles: {
        english: "Death Note",
        romaji: "Desu Noto",
      },
      externalIds: {
        myanimelist: "100",
        anilist: "200",
      },
    });

    expect(await repo.getAnime("source")).toBeUndefined();
    expect(await repo.getEntry("source")).toBeUndefined();

    expect(await repo.getEntry("target")).toMatchObject({
      animeId: "target",
      progress: 8,
      score: 90,
      favorite: true,
    });

    const targetSources = await repo.getSourceEntries("target");

    expect(targetSources).toHaveLength(2);
    expect(targetSources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "myanimelist",
          progress: 5,
        }),
        expect.objectContaining({
          source: "anilist",
          progress: 8,
        }),
      ]),
    );

    expect(await repo.getSourceEntries("source")).toHaveLength(0);

    const snapshot = await repo.snapshot();

    expect(snapshot.anime).toHaveLength(1);
    expect(snapshot.anime[0]?.id).toBe("target");
    expect(snapshot.sourceEntries).toHaveLength(2);
  });

  it("rejects merging different entries from the same service instead of losing one", async () => {
    const repo = await createRepository();

    const target = makeAnime("target");
    const source = makeAnime("source");

    await repo.saveAnime(target);
    await repo.saveAnime(source);

    await repo.saveSourceEntry({
      animeId: "target",
      source: "myanimelist",
      status: "WATCHING",
      progress: 3,
      score: 70,
      favorite: false,
      updatedAt: "2026-11-14T12:00:00.000Z",
    });

    await repo.saveSourceEntry({
      animeId: "source",
      source: "myanimelist",
      status: "WATCHING",
      progress: 9,
      score: 95,
      favorite: true,
      updatedAt: "2026-11-15T12:00:00.000Z",
    });

    await expect(repo.mergeAnimeRecords("source", "target")).rejects.toThrow(
      "both records contain different myanimelist source entries",
    );

    expect(await repo.getAnime("source")).toBeDefined();
    expect(await repo.getAnime("target")).toBeDefined();
    expect(await repo.getSourceEntries("source")).toHaveLength(1);
    expect(await repo.getSourceEntries("target")).toHaveLength(1);
  });

  it("does not merge records when external IDs conflict", async () => {
    const repo = await createRepository();

    const target: AnimeIdentity = {
      id: "target",
      titles: {
        english: "Anime Target",
        synonyms: [],
      },
      externalIds: {
        myanimelist: "100",
      },
    };

    const source: AnimeIdentity = {
      id: "source",
      titles: {
        english: "Anime Source",
        synonyms: [],
      },
      externalIds: {
        myanimelist: "999",
      },
    };

    await repo.saveAnime(target);
    await repo.saveAnime(source);

    await repo.saveSourceEntry({
      animeId: "target",
      source: "myanimelist",
      status: "WATCHING",
      progress: 3,
      score: null,
      favorite: false,
      updatedAt: "2026-11-14T12:00:00.000Z",
    });

    await repo.saveSourceEntry({
      animeId: "source",
      source: "anilist",
      status: "WATCHING",
      progress: 7,
      score: null,
      favorite: false,
      updatedAt: "2026-11-15T12:00:00.000Z",
    });

    await expect(repo.mergeAnimeRecords("source", "target")).rejects.toThrow(
      "External ID conflict for myanimelist",
    );

    expect(await repo.getAnime("target")).toBeDefined();
    expect(await repo.getAnime("source")).toBeDefined();

    expect(await repo.getEntry("target")).toMatchObject({
      progress: 3,
    });

    expect(await repo.getEntry("source")).toMatchObject({
      progress: 7,
    });

    expect(await repo.getSourceEntries("target")).toHaveLength(1);
    expect(await repo.getSourceEntries("source")).toHaveLength(1);
  });

  it("merges progress, score and favorite from different services", async () => {
    const repo = await createRepository();

    const anime = makeAnime("shared-anime");

    const malEntry: AnimeListEntry = {
      animeId: "shared-anime",
      status: "WATCHING",
      progress: 5,
      score: 70,
      favorite: true,
      updatedAt: "2026-11-14T12:00:00.000Z",
      source: "myanimelist",
    };

    const aniListEntry: AnimeListEntry = {
      animeId: "shared-anime",
      status: "WATCHING",
      progress: 8,
      score: 90,
      favorite: false,
      updatedAt: "2026-11-15T12:00:00.000Z",
      source: "anilist",
    };

    const snapshot: AnimeSnapshot = {
      schemaVersion: 2,
      exportedAt: "2026-11-15T12:00:00.000Z",
      anime: [anime],
      entries: [aniListEntry],
      sourceEntries: [malEntry, aniListEntry],
    };

    await repo.mergeSnapshot(snapshot);

    const result = await repo.getEntry("shared-anime");

    expect(result).toMatchObject({
      progress: 8,
      status: "WATCHING",
      score: 90,
      favorite: true,
    });

    const sources = await repo.getSourceEntries("shared-anime");

    expect(sources).toHaveLength(2);
  });

  it("does not let Anixart's unknown zero progress overwrite known AnimeGO progress or status", async () => {
    const repo = await createRepository();
    await repo.saveAnime(makeAnime("unknown-progress"));

    await repo.saveSourceEntries([
      {
        animeId: "unknown-progress",
        source: "animego",
        status: "WATCHING",
        progress: 12,
        score: 80,
        favorite: true,
        updatedAt: "2026-12-01T10:00:00.000Z",
        sourceMetadata: {
          progressKnown: true,
          statusKnown: true,
          scoreKnown: true,
          favoriteKnown: true,
        },
      },
      {
        animeId: "unknown-progress",
        source: "anixart",
        status: "COMPLETED",
        progress: 0,
        score: null,
        favorite: false,
        updatedAt: "2026-12-02T10:00:00.000Z",
        sourceMetadata: {
          progressKnown: false,
          statusKnown: true,
          scoreKnown: false,
          favoriteKnown: false,
        },
      },
    ]);

    expect(await repo.getEntry("unknown-progress")).toMatchObject({
      progress: 12,
      status: "WATCHING",
      score: 80,
      favorite: true,
    });
    expect(await repo.getSourceEntries("unknown-progress")).toHaveLength(2);
    expect(await repo.getConflicts("unknown-progress")).toHaveLength(0);
  });

  it("detects status conflicts through the repository", async () => {
    const repo = await createRepository();

    await createStatusConflict(repo, "conflict-anime");

    const animeConflicts = await repo.getConflicts("conflict-anime");

    expect(animeConflicts).toHaveLength(1);
    expect(animeConflicts[0]).toMatchObject({
      animeId: "conflict-anime",
      field: "status",
      reason: "concurrent_change",
    });

    expect([
      animeConflicts[0]!.localValue,
      animeConflicts[0]!.remoteValue,
    ]).toEqual(expect.arrayContaining(["COMPLETED", "WATCHING"]));

    const allConflicts = await repo.getConflicts();

    expect(allConflicts).toHaveLength(1);
  });

  it("saves a manual status resolution without changing source records", async () => {
    const repo = await createRepository();

    await createStatusConflict(repo, "resolved-anime");

    await repo.resolveStatusConflict("resolved-anime", "COMPLETED");

    expect(await repo.getConflicts("resolved-anime")).toHaveLength(0);

    expect(await repo.getEntry("resolved-anime")).toMatchObject({
      status: "COMPLETED",
      progress: 8,
    });

    const savedResolution = await repo.getConflictResolution("resolved-anime");

    expect(savedResolution).toMatchObject({
      animeId: "resolved-anime",
      status: "COMPLETED",
    });

    const sourceEntries = await repo.getSourceEntries("resolved-anime");

    expect(sourceEntries).toHaveLength(2);

    expect(sourceEntries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "myanimelist",
          status: "COMPLETED",
        }),
        expect.objectContaining({
          source: "anilist",
          status: "WATCHING",
        }),
      ]),
    );
  });

  it("shows a new conflict when source data changes after resolution", async () => {
    const repo = await createRepository();

    await createStatusConflict(repo, "changed-anime");

    await repo.resolveStatusConflict("changed-anime", "COMPLETED");

    expect(await repo.getConflicts("changed-anime")).toHaveLength(0);

    await repo.saveSourceEntry({
      animeId: "changed-anime",
      source: "myanimelist",
      progress: 9,
      status: "COMPLETED",
      score: null,
      favorite: false,
      updatedAt: "2026-11-16T12:00:00.000Z",
    });

    await repo.saveSourceEntry({
      animeId: "changed-anime",
      source: "anilist",
      progress: 9,
      status: "WATCHING",
      score: null,
      favorite: false,
      updatedAt: "2026-11-17T12:00:00.000Z",
    });

    const conflicts = await repo.getConflicts("changed-anime");

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      animeId: "changed-anime",
      field: "status",
      reason: "concurrent_change",
    });
  });
});

describe("BrowserAnimeRepository real-world two-title backup round-trip", () => {
  it("preserves Sankarea provider entries and YummyAnime watch metadata alongside a local-only title", async () => {
    const sourceRepo = await createRepository();
    const targetRepo = await createRepository();
    const exportedAt = "2026-11-22T13:22:41.593Z";

    const sankarea: AnimeIdentity = {
      ...makeAnime("anilist:11499"),
      titles: { english: "Sankarea", synonyms: [] },
      externalIds: { anilist: "11499", myanimelist: "11499" },
      year: 2012,
      format: "TV",
      episodes: 12,
      genres: ["Comedy", "Romance", "Supernatural"],
      averageScore: 7,
      startDate: "2012-04-06",
      releaseStatus: "RELEASED",
    };
    const blackClover: AnimeIdentity = {
      ...makeAnime("anilist:195604"),
      titles: { english: "Black Clover 2nd Season", synonyms: [] },
      externalIds: { anilist: "195604", myanimelist: "61967" },
      year: 2026,
      format: "TV",
      episodes: null,
      genres: ["Action", "Adventure", "Fantasy"],
      averageScore: 8.8,
      startDate: "2026-10-03",
      releaseStatus: "ONGOING",
    };

    await sourceRepo.saveAnime(sankarea);
    await sourceRepo.saveAnime(blackClover);
    await sourceRepo.saveSourceEntries([
      {
        animeId: sankarea.id,
        source: "local",
        status: "PLANNING",
        progress: 0,
        score: null,
        favorite: false,
        updatedAt: "2026-11-20T02:05:37.795Z",
      },
      {
        animeId: sankarea.id,
        source: "yummyanime",
        status: "WATCHING",
        progress: 4,
        score: null,
        favorite: false,
        updatedAt: "2026-11-20T02:05:37.795Z",
        sourceMetadata: {
          lastEpisode: 4,
          lastWatchedUrl: "https://old.yummyani.me/",
          lastWatchedAt: "2026-11-20T02:05:37.795Z",
          lastPositionSeconds: 1331,
          lastDurationSeconds: 1451,
        },
      },
      {
        animeId: blackClover.id,
        source: "local",
        status: "PLANNING",
        progress: 0,
        score: null,
        favorite: false,
        updatedAt: exportedAt,
      },
    ]);

    const exported = await sourceRepo.snapshot();
    exported.exportedAt = exportedAt;

    expect(exported.schemaVersion).toBe(4);
    expect(exported.anime).toHaveLength(2);
    expect(exported.entries).toHaveLength(2);
    expect(exported.sourceEntries).toHaveLength(3);

    await targetRepo.importSnapshot(exported);

    const restored = await targetRepo.snapshot();
    expect(restored.anime).toEqual(exported.anime);
    expect(restored.sourceEntries).toEqual(exported.sourceEntries);
    expect(restored.entries).toEqual(exported.entries);
    expect(await targetRepo.getSourceEntries(sankarea.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "local", status: "PLANNING", progress: 0 }),
        expect.objectContaining({
          source: "yummyanime",
          status: "WATCHING",
          progress: 4,
          sourceMetadata: {
            lastEpisode: 4,
            lastWatchedUrl: "https://old.yummyani.me/",
            lastWatchedAt: "2026-11-20T02:05:37.795Z",
            lastPositionSeconds: 1331,
            lastDurationSeconds: 1451,
          },
        }),
      ]),
    );
    expect(await targetRepo.getEntry(sankarea.id)).toMatchObject({
      source: "yummyanime",
      status: "WATCHING",
      progress: 4,
    });
    expect(await targetRepo.getEntry(blackClover.id)).toMatchObject({
      source: "local",
      status: "PLANNING",
      progress: 0,
    });

    const secondExport = await targetRepo.snapshot();
    await targetRepo.importSnapshot(secondExport);
    expect(await targetRepo.snapshot()).toMatchObject({
      anime: exported.anime,
      entries: exported.entries,
      sourceEntries: exported.sourceEntries,
    });
  });
});

describe("BrowserAnimeRepository V3 backups", () => {
  it("exports manual conflict resolutions in schema version 3", async () => {
    const repo = await createRepository();

    await createStatusConflict(repo, "export-anime");
    await repo.resolveStatusConflict("export-anime", "COMPLETED");

    const snapshot = await repo.snapshot();

    expect(snapshot.schemaVersion).toBe(4);
    expect(snapshot.conflictResolutions).toHaveLength(1);
    expect(snapshot.conflictResolutions[0]).toMatchObject({
      animeId: "export-anime",
      status: "COMPLETED",
    });
  });

  it("restores manual conflict resolutions from a V3 backup", async () => {
    const sourceRepo = await createRepository();

    await createStatusConflict(sourceRepo, "restore-anime");
    await sourceRepo.resolveStatusConflict("restore-anime", "COMPLETED");

    const backup = await sourceRepo.snapshot();

    const targetRepo = await createRepository();
    await targetRepo.importSnapshot(backup);

    expect(await targetRepo.getEntry("restore-anime")).toMatchObject({
      status: "COMPLETED",
      progress: 8,
    });

    expect(await targetRepo.getConflicts("restore-anime")).toHaveLength(0);

    expect(
      await targetRepo.getConflictResolution("restore-anime"),
    ).toMatchObject({
      animeId: "restore-anime",
      status: "COMPLETED",
    });

    expect(await targetRepo.getSourceEntries("restore-anime")).toHaveLength(2);
  });

  it("ignores a V3 conflict resolution when its fingerprint is outdated", async () => {
    const sourceRepo = await createRepository();

    await createStatusConflict(sourceRepo, "stale-anime");
    await sourceRepo.resolveStatusConflict("stale-anime", "COMPLETED");

    const backup = await sourceRepo.snapshot();

    backup.conflictResolutions[0]!.fingerprint = "outdated-fingerprint";

    const targetRepo = await createRepository();
    await targetRepo.importSnapshot(backup);

    expect(
      await targetRepo.getConflictResolution("stale-anime"),
    ).toBeUndefined();

    const conflicts = await targetRepo.getConflicts("stale-anime");

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      animeId: "stale-anime",
      field: "status",
    });
  });

  it("cancels unfinished sync operations and sessions when importing a replacement snapshot", async () => {
    const repo = await createRepository();
    const now = "2026-11-17T12:00:00.000Z";

    await repo.saveAnime(makeAnime("old-anime"));
    await repo.saveSourceEntry(makeEntry("old-anime", 4, now));

    const session: SyncSession = {
      sessionId: "import-session",
      provider: "anilist",
      status: "running",
      startedAt: now,
      operationCount: 1,
      succeededCount: 0,
      failedCount: 0,
      pendingCount: 1,
      unchangedCount: 0,
      conflictCount: 0,
      recoveredCount: 0,
    };
    const operation: SyncOperation = {
      id: "pending-import-operation",
      sessionId: session.sessionId,
      provider: "anilist",
      direction: "remote",
      kind: "update",
      animeId: "old-anime",
      entry: { ...makeEntry("old-anime", 4, now), source: "anilist" },
      status: "pending",
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    };

    await repo.saveSyncSession(session);
    await repo.saveSyncOperations([operation]);

    await repo.importSnapshot(makeSnapshot(["new-anime"], 7));

    expect(await repo.getAnime("old-anime")).toBeUndefined();
    expect(await repo.getAnime("new-anime")).toBeDefined();
    expect(await repo.getUnfinishedSyncOperations()).toEqual([]);
    expect(await repo.getSyncOperations()).toEqual([
      expect.objectContaining({
        id: operation.id,
        animeId: "old-anime",
        status: "cancelled",
      }),
    ]);
    expect(await repo.getSyncSessions()).toEqual([
      expect.objectContaining({
        sessionId: session.sessionId,
        status: "cancelled",
        pendingCount: 0,
      }),
    ]);
  });

  it("keeps the existing library intact when a replacement snapshot is invalid", async () => {
    const repo = await createRepository();
    const existing = makeAnime("existing-before-invalid-restore");
    const existingEntry = makeEntry(existing.id, 6, "2026-11-17T12:00:00.000Z");
    await repo.saveAnimeWithEntry(existing, existingEntry);

    await expect(repo.restoreSnapshot({
      schemaVersion: 4,
      exportedAt: "2026-11-17T12:00:00.000Z",
      anime: [makeAnime("incoming-anime")],
      entries: [{
        ...makeEntry("missing-anime", 2, "2026-11-17T12:00:00.000Z"),
      }],
      sourceEntries: [],
      conflictResolutions: [],
      animeRelations: [],
    })).rejects.toThrow("Entry references missing anime");

    expect(await repo.getAnime(existing.id)).toEqual(existing);
    expect(await repo.getSourceEntries(existing.id)).toEqual([existingEntry]);
    expect(await repo.getEntry(existing.id)).toMatchObject({ progress: 6 });
    expect(await repo.getAnime("incoming-anime")).toBeUndefined();
  });

  it("restores aggregate-only anime from a mixed snapshot without data loss", async () => {
    const repo = await createRepository();
    const first = makeAnime("provider-backed-anime");
    const second = makeAnime("legacy-only-anime");
    const providerEntry = {
      ...makeEntry(first.id, 4, "2026-11-17T12:00:00.000Z"),
      source: "anilist" as const,
    };
    const legacyEntry = {
      ...makeEntry(second.id, 9, "2026-11-17T12:00:00.000Z"),
      source: "local" as const,
    };

    await repo.restoreSnapshot({
      schemaVersion: 4,
      exportedAt: "2026-11-17T12:00:00.000Z",
      anime: [first, second],
      entries: [providerEntry, legacyEntry],
      sourceEntries: [providerEntry],
      conflictResolutions: [],
      animeRelations: [],
    });

    expect(await repo.getAnime(first.id)).toEqual(first);
    expect(await repo.getAnime(second.id)).toEqual(second);
    expect(await repo.getSourceEntries(first.id)).toEqual([providerEntry]);
    expect(await repo.getSourceEntries(second.id)).toEqual([legacyEntry]);
    expect(await repo.getEntry(first.id)).toMatchObject({ progress: 4, source: "anilist" });
    expect(await repo.getEntry(second.id)).toMatchObject({ progress: 9, source: "local" });
  });

  it("imports a V2 backup without conflict resolutions", async () => {
    const repo = await createRepository();

    const backup = makeSnapshot(["legacy-anime"], 6);

    await repo.importSnapshot(backup);

    expect(await repo.getAnime("legacy-anime")).toBeDefined();

    expect(await repo.getEntry("legacy-anime")).toMatchObject({
      progress: 6,
      status: "WATCHING",
    });

    expect(await repo.getSourceEntries("legacy-anime")).toHaveLength(1);

    const upgradedBackup = await repo.snapshot();

    expect(upgradedBackup.schemaVersion).toBe(4);
    expect(upgradedBackup.conflictResolutions).toHaveLength(0);
  });

  it("imports a V1 backup and migrates entries into source entries", async () => {
    const repo = await createRepository();

    const entry = makeEntry("v1-anime", 4, "2026-11-15T12:00:00.000Z");

    const backup = {
      schemaVersion: 1,
      exportedAt: "2026-11-15T12:00:00.000Z",
      anime: [makeAnime("v1-anime")],
      entries: [entry],
    };

    await repo.importSnapshot(backup);

    expect(await repo.getAnime("v1-anime")).toBeDefined();

    expect(await repo.getEntry("v1-anime")).toMatchObject({
      progress: 4,
      status: "WATCHING",
    });

    expect(await repo.getSourceEntries("v1-anime")).toHaveLength(1);

    const upgradedBackup = await repo.snapshot();

    expect(upgradedBackup.schemaVersion).toBe(4);
    expect(upgradedBackup.sourceEntries).toHaveLength(1);
  });
});

describe("BrowserAnimeRepository mapped import", () => {
  it("maps an imported anime to an existing record and preserves both libraries", async () => {
    const repo = await createRepository();

    const target: AnimeIdentity = {
      id: "target",
      titles: {
        english: "Death Note",
        synonyms: [],
      },
      externalIds: {
        myanimelist: "100",
      },
      episodes: 37,
    };

    const keep = makeAnime("keep");

    await repo.saveAnime(target);
    await repo.saveAnime(keep);

    await repo.saveSourceEntry({
      animeId: "target",
      source: "myanimelist",
      status: "WATCHING",
      progress: 5,
      score: 80,
      favorite: false,
      updatedAt: "2026-11-14T12:00:00.000Z",
    });

    await repo.saveEntry(makeEntry("keep", 3, "2026-11-14T12:00:00.000Z"));

    const imported = makeSnapshot(["imported"], 8);

    imported.anime[0]!.titles.english = "Death Note";
    imported.anime[0]!.externalIds = {
      anilist: "200",
    };

    imported.sourceEntries[0]!.source = "anilist";
    imported.entries[0]!.source = "anilist";

    await repo.mergeSnapshotWithMappings(imported, {
      imported: "target",
    });

    const snapshot = await repo.snapshot();

    expect(snapshot.anime).toHaveLength(2);
    expect(snapshot.anime.map((anime) => anime.id)).toContain("target");
    expect(snapshot.anime.map((anime) => anime.id)).not.toContain("imported");

    expect(await repo.getAnime("target")).toMatchObject({
      id: "target",
      externalIds: {
        myanimelist: "100",
        anilist: "200",
      },
    });

    expect(await repo.getEntry("target")).toMatchObject({
      animeId: "target",
      progress: 8,
    });

    expect(await repo.getSourceEntries("target")).toHaveLength(2);

    expect(await repo.getAnime("keep")).toBeDefined();
    expect(await repo.getEntry("keep")).toMatchObject({
      progress: 3,
    });
  });

  it("rejects mappings when the target anime does not exist", async () => {
    const repo = await createRepository();

    const imported = makeSnapshot(["imported"]);

    await expect(
      repo.mergeSnapshotWithMappings(imported, {
        imported: "missing-target",
      }),
    ).rejects.toThrow("Mapping target not found: missing-target");

    expect(await repo.getAnime("imported")).toBeUndefined();
    expect(await repo.getAnime("missing-target")).toBeUndefined();

    const snapshot = await repo.snapshot();

    expect(snapshot.anime).toHaveLength(0);
    expect(snapshot.entries).toHaveLength(0);
  });

  it("rejects two imported anime mapped to the same target", async () => {
    const repo = await createRepository();

    await repo.saveAnime(makeAnime("target"));

    const imported = makeSnapshot(["imported-1", "imported-2"]);

    await expect(
      repo.mergeSnapshotWithMappings(imported, {
        "imported-1": "target",
        "imported-2": "target",
      }),
    ).rejects.toThrow("Duplicate anime mapping detected");

    expect(await repo.getAnime("target")).toBeDefined();
    expect(await repo.getAnime("imported-1")).toBeUndefined();
    expect(await repo.getAnime("imported-2")).toBeUndefined();

    const snapshot = await repo.snapshot();

    expect(snapshot.anime).toHaveLength(1);
  });

  it("rejects mappings when external IDs conflict and preserves existing data", async () => {
    const repo = await createRepository();

    const target: AnimeIdentity = {
      id: "target",
      titles: {
        english: "Anime Target",
        synonyms: [],
      },
      externalIds: {
        myanimelist: "100",
      },
    };

    await repo.saveAnime(target);

    await repo.saveSourceEntry({
      animeId: "target",
      source: "myanimelist",
      status: "WATCHING",
      progress: 5,
      score: 80,
      favorite: true,
      updatedAt: "2026-11-14T12:00:00.000Z",
    });

    const imported = makeSnapshot(["imported"], 9);

    imported.anime[0]!.titles.english = "Anime Target";
    imported.anime[0]!.externalIds = {
      myanimelist: "999",
    };

    await expect(
      repo.mergeSnapshotWithMappings(imported, {
        imported: "target",
      }),
    ).rejects.toThrow("External ID conflict for myanimelist");

    expect(await repo.getAnime("target")).toMatchObject({
      externalIds: {
        myanimelist: "100",
      },
    });

    expect(await repo.getAnime("imported")).toBeUndefined();

    expect(await repo.getEntry("target")).toMatchObject({
      progress: 5,
      score: 80,
      favorite: true,
    });

    expect(await repo.getSourceEntries("target")).toHaveLength(1);

    const snapshot = await repo.snapshot();

    expect(snapshot.anime).toHaveLength(1);
    expect(snapshot.entries).toHaveLength(1);
  });

  it("rejects chained mappings", async () => {
    const repo = await createRepository();

    await repo.saveAnime(makeAnime("target"));

    const imported = makeSnapshot(["imported-1", "imported-2"]);

    await expect(
      repo.mergeSnapshotWithMappings(imported, {
        "imported-1": "imported-2",
        "imported-2": "target",
      }),
    ).rejects.toThrow("Chained anime mappings are not allowed");

    expect(await repo.getAnime("target")).toBeDefined();
    expect(await repo.getAnime("imported-1")).toBeUndefined();
    expect(await repo.getAnime("imported-2")).toBeUndefined();
  });
});

describe("BrowserAnimeRepository relations", () => {
  it("saves and retrieves anime relations", async () => {
    const repo = await createRepository();

    await repo.saveAnime(makeAnime("anime-1"));
    await repo.saveAnime(makeAnime("anime-2"));
    await repo.saveAnime(makeAnime("anime-3"));

    const relation1: AnimeRelation = {
      id: "relation-1",
      sourceAnimeId: "anime-1",
      targetAnimeId: "anime-2",
      type: "SEQUEL",
    };

    const relation2: AnimeRelation = {
      id: "relation-2",
      sourceAnimeId: "anime-3",
      targetAnimeId: "anime-1",
      type: "PREQUEL",
    };

    await repo.saveAnimeRelation(relation1);
    await repo.saveAnimeRelations([relation2]);

    expect(await repo.getAnimeRelations()).toHaveLength(2);

    expect(await repo.getAnimeRelations("anime-1")).toHaveLength(2);
    expect(await repo.getAnimeRelations("anime-2")).toEqual([relation1]);
    expect(await repo.getAnimeRelations("anime-3")).toEqual([relation2]);
  });

  it("persists an evidence-backed SAME_WORK link without merging anime records", async () => {
    const sourceRepo = await createRepository();
    const animego = makeAnime("animego:214");
    animego.externalIds = { animego: "214" };
    animego.titles.english = "Kuroko's Basketball 2";
    animego.episodes = 120;
    const anixart = makeAnime("anixart:1952");
    anixart.externalIds = { anixart: "1952" };
    anixart.titles.romaji = "Kuroko no Basuke TV-2";
    anixart.episodes = 24;
    await sourceRepo.saveAnime(animego);
    await sourceRepo.saveAnime(anixart);

    const relation: AnimeRelation = {
      id: "same-work-kuroko-s2",
      sourceAnimeId: animego.id,
      targetAnimeId: anixart.id,
      type: "SAME_WORK",
      identityEvidence: [{
        provider: "anilist",
        externalId: "999",
        method: "shared_catalogue_record",
        confirmedAt: "2026-12-03T10:00:00.000Z",
      }],
    };
    await sourceRepo.saveAnimeRelation(relation);

    expect(await sourceRepo.getAnimeRelations()).toEqual([relation]);
    expect((await sourceRepo.snapshot()).anime).toHaveLength(2);

    const targetRepo = await createRepository();
    await targetRepo.importSnapshot(await sourceRepo.snapshot());
    expect(await targetRepo.getAnimeRelations()).toEqual([relation]);
    expect(await targetRepo.getAnime("animego:214")).toMatchObject({
      externalIds: { animego: "214" },
      episodes: 120,
    });
    expect(await targetRepo.getAnime("anixart:1952")).toMatchObject({
      externalIds: { anixart: "1952" },
      episodes: 24,
    });
  });

  it("merges reversed SAME_WORK links and keeps all distinct catalogue evidence", async () => {
    const repo = await createRepository();
    await repo.saveAnime(makeAnime("first"));
    await repo.saveAnime(makeAnime("second"));
    await repo.saveAnimeRelations([
      {
        id: "same-work-a",
        sourceAnimeId: "first",
        targetAnimeId: "second",
        type: "SAME_WORK",
        identityEvidence: [{
          provider: "anilist",
          externalId: "999",
          method: "shared_catalogue_record",
          confirmedAt: "2026-12-03T10:00:00.000Z",
        }],
      },
      {
        id: "same-work-b",
        sourceAnimeId: "second",
        targetAnimeId: "first",
        type: "SAME_WORK",
        identityEvidence: [{
          provider: "myanimelist",
          externalId: "12345",
          method: "shared_catalogue_record",
          confirmedAt: "2026-12-03T10:01:00.000Z",
        }],
      },
    ]);

    const links = await repo.getAnimeRelations();
    expect(links).toHaveLength(1);
    expect(links[0]?.identityEvidence).toHaveLength(2);
  });

  it("rejects SAME_WORK links without explicit catalogue evidence", async () => {
    const repo = await createRepository();
    await repo.saveAnime(makeAnime("first"));
    await repo.saveAnime(makeAnime("second"));

    await expect(repo.saveAnimeRelation({
      id: "invalid-same-work",
      sourceAnimeId: "first",
      targetAnimeId: "second",
      type: "SAME_WORK",
    })).rejects.toThrow("SAME_WORK relation requires identity evidence");

    expect(await repo.getAnimeRelations()).toHaveLength(0);
  });

  it("restores anime relations from a V4 backup", async () => {
    const sourceRepo = await createRepository();

    await sourceRepo.saveAnime(makeAnime("anime-1"));
    await sourceRepo.saveAnime(makeAnime("anime-2"));

    const relation: AnimeRelation = {
      id: "backup-relation",
      sourceAnimeId: "anime-1",
      targetAnimeId: "anime-2",
      type: "SEQUEL",
      seasonNumber: 2,
    };

    await sourceRepo.saveAnimeRelation(relation);

    const backup = await sourceRepo.snapshot();

    const targetRepo = await createRepository();
    await targetRepo.importSnapshot(backup);

    expect(await targetRepo.getAnimeRelations()).toEqual([relation]);

    const restoredBackup = await targetRepo.snapshot();

    expect(restoredBackup.schemaVersion).toBe(4);
    expect(restoredBackup.animeRelations).toEqual([relation]);
  });

  it("remaps anime relations during mapped import", async () => {
    const sourceRepo = await createRepository();

    await sourceRepo.saveAnime(makeAnime("imported"));
    await sourceRepo.saveAnime(makeAnime("other"));

    await sourceRepo.saveAnimeRelations([
      {
        id: "mapped-relation-1",
        sourceAnimeId: "imported",
        targetAnimeId: "other",
        type: "SEQUEL",
      },
      {
        id: "mapped-relation-2",
        sourceAnimeId: "other",
        targetAnimeId: "imported",
        type: "PREQUEL",
      },
    ]);

    const backup = await sourceRepo.snapshot();

    const targetRepo = await createRepository();
    await targetRepo.saveAnime(makeAnime("target"));

    await targetRepo.mergeSnapshotWithMappings(backup, {
      imported: "target",
    });

    const relations = await targetRepo.getAnimeRelations();

    expect(relations).toHaveLength(2);

    expect(relations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "mapped-relation-1",
          sourceAnimeId: "target",
          targetAnimeId: "other",
        }),
        expect.objectContaining({
          id: "mapped-relation-2",
          sourceAnimeId: "other",
          targetAnimeId: "target",
        }),
      ]),
    );

    expect(await targetRepo.getAnime("imported")).toBeUndefined();
    expect(await targetRepo.getAnime("target")).toBeDefined();
    expect(await targetRepo.getAnime("other")).toBeDefined();
  });

  it("includes anime relations in exported snapshots", async () => {
    const repo = await createRepository();

    await repo.saveAnime(makeAnime("anime-1"));
    await repo.saveAnime(makeAnime("anime-2"));

    const relation: AnimeRelation = {
      id: "relation-1",
      sourceAnimeId: "anime-1",
      targetAnimeId: "anime-2",
      type: "SEQUEL",
      seasonNumber: 2,
    };

    await repo.saveAnimeRelation(relation);

    const snapshot = await repo.snapshot();

    expect(snapshot.schemaVersion).toBe(4);
    expect(snapshot.animeRelations).toEqual([relation]);
  });

  it("remaps anime relations when merging anime records", async () => {
    const repo = await createRepository();

    await repo.saveAnime(makeAnime("source"));
    await repo.saveAnime(makeAnime("target"));
    await repo.saveAnime(makeAnime("other"));

    const relations: AnimeRelation[] = [
      {
        id: "relation-1",
        sourceAnimeId: "source",
        targetAnimeId: "other",
        type: "SEQUEL",
      },
      {
        id: "relation-2",
        sourceAnimeId: "other",
        targetAnimeId: "source",
        type: "PREQUEL",
      },
    ];

    await repo.saveAnimeRelations(relations);

    await repo.mergeAnimeRecords("source", "target");

    const savedRelations = await repo.getAnimeRelations();

    expect(savedRelations).toHaveLength(2);

    expect(savedRelations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "relation-1",
          sourceAnimeId: "target",
          targetAnimeId: "other",
          type: "SEQUEL",
        }),
        expect.objectContaining({
          id: "relation-2",
          sourceAnimeId: "other",
          targetAnimeId: "target",
          type: "PREQUEL",
        }),
      ]),
    );

    expect(savedRelations).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceAnimeId: "source",
        }),
      ]),
    );

    expect(savedRelations).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          targetAnimeId: "source",
        }),
      ]),
    );
  });

  it("cancels a Shikimori deletion intent when restoring its anime identity", async () => {
    const repo = await createRepository();
    const anime = makeAnime("shikimori:41");
    anime.externalIds = { shikimori: "41" };
    const entry = {
      ...makeEntry(anime.id, 5, "2026-11-18T10:00:00.000Z"),
      source: "shikimori" as const,
    };
    await repo.saveAnimeWithEntry(anime, entry);
    const intent: SyncDeletionIntent = {
      id: "delete-shikimori-41",
      provider: "shikimori",
      animeId: anime.id,
      externalId: "41",
      anime,
      entry,
      createdAt: "2026-11-18T12:00:00.000Z",
    };
    await repo.deleteAnime(anime.id, [intent]);
    expect(await repo.getDeletionIntents("shikimori")).toHaveLength(1);

    await repo.restoreSnapshot({
      schemaVersion: 4,
      exportedAt: "2026-11-19T12:00:00.000Z",
      anime: [anime],
      entries: [entry],
      sourceEntries: [entry],
      conflictResolutions: [],
      animeRelations: [],
      deletionIntents: [],
    });

    expect(await repo.getDeletionIntents("shikimori")).toEqual([]);
    expect(await repo.getAnime(anime.id)).toMatchObject({ externalIds: { shikimori: "41" } });
  });

  it("cancels a Shikimori deletion intent when merging an imported snapshot", async () => {
    const repo = await createRepository();
    const anime = makeAnime("shikimori:42");
    anime.externalIds = { shikimori: "42" };
    const entry = {
      ...makeEntry(anime.id, 3, "2026-11-18T10:00:00.000Z"),
      source: "shikimori" as const,
    };
    await repo.saveAnimeWithEntry(anime, entry);
    const intent: SyncDeletionIntent = {
      id: "delete-shikimori-42",
      provider: "shikimori",
      animeId: anime.id,
      externalId: "42",
      anime,
      entry,
      createdAt: "2026-11-18T12:00:00.000Z",
    };
    await repo.deleteAnime(anime.id, [intent]);

    await repo.mergeSnapshotWithMappings({
      schemaVersion: 4,
      exportedAt: "2026-11-19T12:00:00.000Z",
      anime: [anime],
      entries: [entry],
      sourceEntries: [entry],
      conflictResolutions: [],
      animeRelations: [],
      deletionIntents: [],
    }, {});

    expect(await repo.getDeletionIntents("shikimori")).toEqual([]);
    expect(await repo.getAnime(anime.id)).toMatchObject({ externalIds: { shikimori: "42" } });
  });

  it("cancels unfinished sync sessions that reference an anime being deleted", async () => {
    const repo = await createRepository();
    const now = "2026-11-20T12:00:00.000Z";
    const animeIds = ["deleted-anime", "same-session-anime", "unrelated-anime"];

    for (const id of animeIds) {
      await repo.saveAnime(makeAnime(id));
    }

    const createOperation = (id: string, sessionId: string): SyncOperation => ({
      id: `operation-${id}`,
      sessionId,
      provider: "anilist",
      direction: "remote",
      kind: "update",
      animeId: id,
      entry: { ...makeEntry(id, 4, now), source: "anilist" },
      status: "pending",
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    });
    const createSession = (sessionId: string, operationCount: number): SyncSession => ({
      sessionId,
      provider: "anilist",
      status: "running",
      startedAt: now,
      operationCount,
      succeededCount: 0,
      failedCount: 0,
      pendingCount: operationCount,
      unchangedCount: 0,
      conflictCount: 0,
      recoveredCount: 0,
    });

    await repo.saveSyncSession(createSession("affected-session", 2));
    await repo.saveSyncSession(createSession("unrelated-session", 1));
    await repo.saveSyncOperations([
      createOperation("deleted-anime", "affected-session"),
      createOperation("same-session-anime", "affected-session"),
      createOperation("unrelated-anime", "unrelated-session"),
    ]);

    await repo.deleteAnime("deleted-anime");

    const operations = await repo.getSyncOperations();
    expect(operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "operation-deleted-anime",
          animeId: "deleted-anime",
          status: "cancelled",
        }),
        expect.objectContaining({
          id: "operation-same-session-anime",
          animeId: "same-session-anime",
          status: "cancelled",
        }),
        expect.objectContaining({
          id: "operation-unrelated-anime",
          animeId: "unrelated-anime",
          status: "pending",
        }),
      ]),
    );
    expect(await repo.getUnfinishedSyncOperations()).toEqual([
      expect.objectContaining({ id: "operation-unrelated-anime" }),
    ]);
    expect(await repo.getSyncSessions()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionId: "affected-session",
          status: "cancelled",
          pendingCount: 0,
        }),
        expect.objectContaining({
          sessionId: "unrelated-session",
          status: "running",
          pendingCount: 1,
        }),
      ]),
    );
  });

  it("removes anime relations when deleting an anime", async () => {
    const repo = await createRepository();

    await repo.saveAnime(makeAnime("anime-1"));
    await repo.saveAnime(makeAnime("anime-2"));
    await repo.saveAnime(makeAnime("anime-3"));

    await repo.saveAnimeRelations([
      {
        id: "relation-1",
        sourceAnimeId: "anime-1",
        targetAnimeId: "anime-2",
        type: "SEQUEL",
      },
      {
        id: "relation-2",
        sourceAnimeId: "anime-3",
        targetAnimeId: "anime-1",
        type: "PREQUEL",
      },
      {
        id: "relation-3",
        sourceAnimeId: "anime-2",
        targetAnimeId: "anime-3",
        type: "SIDE_STORY",
      },
    ]);

    await repo.deleteAnime("anime-1");

    const savedRelations = await repo.getAnimeRelations();

    expect(savedRelations).toHaveLength(1);
    expect(savedRelations[0]).toMatchObject({
      id: "relation-3",
      sourceAnimeId: "anime-2",
      targetAnimeId: "anime-3",
    });
  });
});

describe("BrowserAnimeRepository catalog metadata", () => {
  it("enriches anime metadata without changing personal watch-list data", async () => {
    const repo = await createRepository();
    const anime = makeAnime("mal:100");
    anime.externalIds = { myanimelist: "100" };
    await repo.saveAnime(anime);
    await repo.saveEntry({
      animeId: "mal:100",
      source: "myanimelist",
      status: "WATCHING",
      progress: 7,
      score: 90,
      favorite: true,
      updatedAt: "2026-11-16T12:00:00.000Z",
    });

    await repo.updateAnimeMetadata("mal:100", {
      id: "anilist:123",
      titles: {
        english: "Example Anime",
        romaji: "Rei Anime",
        native: "例アニメ",
        synonyms: ["Anime mal:100", "Example"],
      },
      externalIds: { anilist: "123", myanimelist: "100" },
      year: 2023,
      format: "TV",
      episodes: 11,
      genres: ["Drama", "Mystery"],
      posterUrl: "https://example.com/poster.jpg",
      averageScore: 8.7,
      startDate: "2023-04-01",
      releaseStatus: "RELEASED",
    });

    expect(await repo.getAnime("mal:100")).toMatchObject({
      id: "mal:100",
      externalIds: { myanimelist: "100", anilist: "123" },
      titles: {
        english: "Example Anime",
        romaji: "Rei Anime",
        native: "例アニメ",
        synonyms: ["Anime mal:100", "Example"],
      },
      year: 2023,
      format: "TV",
      episodes: 11,
      genres: ["Drama", "Mystery"],
      posterUrl: "https://example.com/poster.jpg",
      averageScore: 8.7,
    });

    expect(await repo.getEntry("mal:100")).toMatchObject({
      animeId: "mal:100",
      status: "WATCHING",
      progress: 7,
      score: 90,
      favorite: true,
    });
    expect(await repo.getSourceEntries("mal:100")).toMatchObject([
      {
        source: "myanimelist",
        status: "WATCHING",
        progress: 7,
        score: 90,
        favorite: true,
      },
    ]);
  });

  it("round-trips expanded provider metadata through a V4 backup", async () => {
    const sourceRepo = await createRepository();
    const anime: AnimeIdentity = {
      ...makeAnime("metadata-roundtrip"),
      externalIds: { myanimelist: "100", anilist: "200" },
      synopsis: "Original synopsis",
      background: "Production background",
      bannerUrl: "https://example.com/banner.jpg",
      season: "SPRING",
      seasonYear: 2024,
      durationMinutes: 24,
      episodesAired: 12,
      themes: ["Space"],
      demographics: ["Seinen"],
      tags: [{ name: "Found Family", category: "Theme", rank: 92 }],
      studios: [{ name: "Sunrise", externalId: "14" }],
      producers: [{ name: "Bandai Visual", externalId: "23" }],
      licensors: [{ name: "Example Licensee", externalId: "24" }],
      staff: [{ name: "Director A", externalId: "5", role: "Director", language: "Japanese" }],
      providerScores: {
        myanimelist: {
          meanScore: { value: 8.5, scale: 10, normalizedValue: 85, kind: "mean", voteCount: 1200 },
        },
        anilist: {
          averageScore: { value: 86, scale: 100, normalizedValue: 86, kind: "average" },
        },
      },
      providerMetadata: {
        myanimelist: { rank: 42, rating: "pg_13" },
        anilist: { popularity: 900, favourites: 120 },
      },
    };

    await sourceRepo.saveAnime(anime);
    const backup = await sourceRepo.snapshot();

    const targetRepo = await createRepository();
    await targetRepo.importSnapshot(backup);

    expect(await targetRepo.getAnime(anime.id)).toEqual(anime);
    const restoredBackup = await targetRepo.snapshot();
    expect(restoredBackup.anime[0]).toEqual(anime);
    expect(restoredBackup.schemaVersion).toBe(4);
  });

  it("rejects catalog metadata with a conflicting external ID", async () => {
    const repo = await createRepository();
    const anime = makeAnime("mal:100");
    anime.externalIds = { myanimelist: "100", anilist: "123" };
    await repo.saveAnime(anime);

    await expect(repo.updateAnimeMetadata("mal:100", {
      id: "anilist:999",
      titles: { english: "Wrong match", synonyms: [] },
      externalIds: { myanimelist: "100", anilist: "999" },
    })).rejects.toThrow(/ID conflict for anilist/);

    expect(await repo.getAnime("mal:100")).toMatchObject({
      externalIds: { myanimelist: "100", anilist: "123" },
      titles: { english: "Anime mal:100" },
    });
  });

  it("rejects catalog metadata that claims an external ID owned by another anime", async () => {
    const repo = await createRepository();
    const target = makeAnime("mal:100");
    target.externalIds = { myanimelist: "100" };
    await repo.saveAnime(target);

    const owner = makeAnime("anilist:123");
    owner.externalIds = { anilist: "123" };
    await repo.saveAnime(owner);

    await expect(repo.updateAnimeMetadata("mal:100", {
      id: "anilist:123",
      titles: { english: "Potential duplicate", synonyms: [] },
      externalIds: { myanimelist: "100", anilist: "123" },
    })).rejects.toThrow(/External ID conflict for anilist/);

    expect(await repo.getAnime("mal:100")).toMatchObject({
      id: "mal:100",
      externalIds: { myanimelist: "100" },
      titles: { english: "Anime mal:100" },
    });
    expect(await repo.getAnime("anilist:123")).toMatchObject({
      id: "anilist:123",
      externalIds: { anilist: "123" },
    });
  });
});


describe("BrowserAnimeRepository sync operation journal", () => {

  it("atomically creates an anime with its first provider entry", async () => {
    const repo = await createRepository();
    const anime = makeAnime("atomic-create");
    const entry = makeEntry("atomic-create", 2, "2026-11-17T12:00:00.000Z");

    await repo.saveAnimeWithEntry(anime, entry);

    expect(await repo.getAnime("atomic-create")).toEqual(anime);
    expect(await repo.getSourceEntries("atomic-create")).toEqual([entry]);
    expect(await repo.getEntry("atomic-create")).toMatchObject({
      animeId: "atomic-create",
      progress: 2,
      source: "myanimelist",
    });
  });

  it("rejects mismatched anime and entry IDs without creating either record", async () => {
    const repo = await createRepository();

    await expect(
      repo.saveAnimeWithEntry(
        makeAnime("anime-one"),
        makeEntry("anime-two", 2, "2026-11-17T12:00:00.000Z"),
      ),
    ).rejects.toThrow("Anime and entry IDs must match");

    expect(await repo.getAnime("anime-one")).toBeUndefined();
    expect(await repo.getEntry("anime-two")).toBeUndefined();
  });

  it("rejects a provider import when its local ID and external IDs point to different anime", async () => {
    const repo = await createRepository();
    const localTarget = makeAnime("local-target");
    localTarget.externalIds = { myanimelist: "100" };
    await repo.saveAnime(localTarget);

    const externalIdOwner = makeAnime("local-owner");
    externalIdOwner.externalIds = { anilist: "123" };
    await repo.saveAnime(externalIdOwner);

    const incoming = makeAnime("local-target");
    incoming.externalIds = { myanimelist: "100", anilist: "123" };

    await expect(
      repo.saveAnimeWithEntry(
        incoming,
        makeEntry("local-target", 3, "2026-11-17T12:00:00.000Z"),
      ),
    ).rejects.toThrow(/несколько локальных записей/);

    expect(await repo.getAnime("local-target")).toMatchObject({
      externalIds: { myanimelist: "100" },
      titles: { english: "Anime local-target" },
    });
    expect(await repo.getAnime("local-owner")).toMatchObject({
      externalIds: { anilist: "123" },
      titles: { english: "Anime local-owner" },
    });
    expect(await repo.getSourceEntries("local-target")).toEqual([]);
  });
  it("restores the library and preserves completed sync history", async () => {
    const repo = await createRepository();
    const now = "2026-11-17T12:00:00.000Z";
    const completedOperation: SyncOperation = {
      id: "completed-operation",
      sessionId: "completed-session",
      provider: "mal",
      direction: "local",
      kind: "create",
      animeId: "old-anime",
      anime: makeAnime("old-anime"),
      entry: makeEntry("old-anime", 4, now),
      status: "succeeded",
      attempts: 1,
      createdAt: now,
      updatedAt: now,
    };
    await repo.saveSyncOperations([completedOperation]);
    await repo.saveAnime(makeAnime("old-anime"));

    await repo.restoreSnapshot(makeSnapshot(["restored-anime"], 7));

    expect(await repo.getAnime("old-anime")).toBeUndefined();
    expect(await repo.getAnime("restored-anime")).toBeDefined();
    expect(await repo.getEntry("restored-anime")).toMatchObject({ progress: 7 });
    expect(await repo.getSyncOperations()).toEqual([completedOperation]);
  });

  it("marks unfinished sync operations and their sessions as interrupted by restore", async () => {
    const repo = await createRepository();
    const now = "2026-11-17T12:00:00.000Z";
    const session: SyncSession = {
      sessionId: "restore-session",
      provider: "anilist",
      status: "running",
      startedAt: now,
      operationCount: 2,
      succeededCount: 1,
      failedCount: 0,
      pendingCount: 1,
      unchangedCount: 0,
      conflictCount: 0,
      recoveredCount: 0,
    };
    const succeeded: SyncOperation = {
      id: "restore-succeeded",
      sessionId: session.sessionId,
      provider: "anilist",
      direction: "local",
      kind: "update",
      animeId: "old-anime",
      entry: makeEntry("old-anime", 2, now),
      status: "succeeded",
      attempts: 1,
      createdAt: now,
      updatedAt: now,
    };
    const pending: SyncOperation = {
      ...succeeded,
      id: "restore-pending",
      status: "pending",
      attempts: 0,
    };
    await repo.saveSyncSession(session);
    await repo.saveSyncOperations([succeeded, pending]);

    await repo.restoreSnapshot(makeSnapshot(["restored-anime"]));

    expect(await repo.getUnfinishedSyncOperations()).toEqual([]);
    expect(await repo.getSyncOperations()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: succeeded.id, status: "succeeded" }),
        expect.objectContaining({
          id: pending.id,
          status: "cancelled",
          error: expect.stringContaining("прервана восстановлением"),
        }),
      ]),
    );
    expect(await repo.getSyncSessions()).toEqual([
      expect.objectContaining({
        sessionId: session.sessionId,
        status: "cancelled",
        pendingCount: 0,
        succeededCount: 1,
        failedCount: 0,
        error: expect.stringContaining("прервана восстановлением"),
      }),
    ]);
  });

  it("clears personal membership while preserving catalog, provider rows and sync history", async () => {
    const repo = await createRepository();
    const now = "2026-11-18T12:00:00.000Z";
    await repo.saveAnime(makeAnime("remove-one"));
    await repo.saveAnime(makeAnime("remove-two"));
    await repo.saveEntry({ ...makeEntry("remove-one", 4, now), source: "local" });
    await repo.saveSourceEntry({
      ...makeEntry("remove-one", 4, now),
      source: "anilist",
    });
    await repo.saveAnimeRelation({
      id: "remove-relation",
      sourceAnimeId: "remove-one",
      targetAnimeId: "remove-two",
      type: "SEQUEL",
    });

    const session: SyncSession = {
      sessionId: "clear-session",
      provider: "mal",
      status: "running",
      startedAt: now,
      operationCount: 1,
      succeededCount: 0,
      failedCount: 0,
      pendingCount: 1,
      unchangedCount: 0,
      conflictCount: 0,
      recoveredCount: 0,
    };
    const operation: SyncOperation = {
      id: "clear-pending",
      sessionId: session.sessionId,
      provider: "mal",
      direction: "local",
      kind: "update",
      animeId: "remove-one",
      entry: makeEntry("remove-one", 4, now),
      status: "pending",
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    };
    await repo.saveSyncSession(session);
    await repo.saveSyncOperations([operation]);

    await repo.clearLibrary();

    const snapshot = await repo.snapshot();
    expect(snapshot.anime).toHaveLength(2);
    expect(snapshot.entries).toHaveLength(1);
    expect(snapshot.sourceEntries).toEqual([
      expect.objectContaining({ animeId: "remove-one", source: "anilist" }),
    ]);
    expect(snapshot.libraryMembership).toEqual([]);
    expect(snapshot.animeRelations).toHaveLength(1);
    expect(snapshot.deletionIntents).toEqual([]);
    expect(await repo.getAll()).toEqual([]);
    expect(await repo.getAnime("remove-one")).toBeDefined();
    expect(await repo.getLibraryEntry("remove-one")).toBeUndefined();
    expect(await repo.getUnfinishedSyncOperations()).toEqual([]);
    expect(await repo.getSyncOperations()).toMatchObject([
      {
        id: operation.id,
        status: "cancelled",
        error: expect.stringContaining("очисткой личной библиотеки"),
      },
    ]);
    expect(await repo.getSyncSessions()).toMatchObject([
      {
        sessionId: session.sessionId,
        status: "cancelled",
        pendingCount: 0,
        error: expect.stringContaining("очисткой личной библиотеки"),
      },
    ]);
  });

  it("persists operations and tracks independent completion states", async () => {
    const repo = await createRepository();
    const now = "2026-11-17T12:00:00.000Z";
    const operation: SyncOperation = {
      id: "session-1-local-1",
      sessionId: "session-1",
      provider: "mal",
      direction: "local",
      kind: "create",
      animeId: "anime-1",
      anime: makeAnime("anime-1"),
      entry: makeEntry("anime-1", 4, now),
      status: "pending",
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    };

    await repo.saveSyncOperations([operation]);

    expect(await repo.getUnfinishedSyncOperations("mal")).toEqual([operation]);
    expect(await repo.getUnfinishedSyncOperations("anilist")).toEqual([]);

    await repo.updateSyncOperation(operation.id, {
      status: "in_progress",
      attempts: 1,
    });
    await repo.updateSyncOperation(operation.id, {
      status: "failed",
      error: "Network interrupted",
    });

    expect(await repo.getUnfinishedSyncOperations()).toMatchObject([
      {
        id: operation.id,
        status: "failed",
        attempts: 1,
        error: "Network interrupted",
      },
    ]);

    await repo.updateSyncOperation(operation.id, { status: "succeeded" });

    expect(await repo.getUnfinishedSyncOperations()).toEqual([]);
    expect(await repo.getSyncOperations()).toMatchObject([
      {
        id: operation.id,
        status: "succeeded",
        attempts: 1,
      },
    ]);
  });

  it("rejects updates for unknown journal operations", async () => {
    const repo = await createRepository();
    await expect(
      repo.updateSyncOperation("missing-operation", { status: "succeeded" }),
    ).rejects.toThrow("Unknown sync operation: missing-operation");
  });

  it("persists sessions even when a sync has no operations", async () => {
    const repo = await createRepository();
    const session: SyncSession = {
      sessionId: "no-op-session",
      provider: "anilist",
      status: "running",
      startedAt: "2026-11-17T12:00:00.000Z",
      operationCount: 0,
      succeededCount: 0,
      failedCount: 0,
      pendingCount: 0,
      unchangedCount: 0,
      conflictCount: 0,
      recoveredCount: 0,
    };

    await repo.saveSyncSession(session);
    await repo.updateSyncSession(session.sessionId, {
      status: "succeeded",
      finishedAt: "2026-11-17T12:00:05.000Z",
      unchangedCount: 42,
    });

    expect(await repo.getSyncSessions()).toEqual([{
      ...session,
      status: "succeeded",
      finishedAt: "2026-11-17T12:00:05.000Z",
      unchangedCount: 42,
    }]);
  });

  it("rejects updates for unknown sync sessions", async () => {
    const repo = await createRepository();
    await expect(
      repo.updateSyncSession("missing-session", { status: "failed" }),
    ).rejects.toThrow("Unknown sync session: missing-session");
  });

  it("upgrades a version 1 database through every schema version and preserves legacy entries", async () => {
    const name = `anime-sync-v1-upgrade-${Date.now()}-${Math.random()}`;
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      database.createObjectStore("anime", { keyPath: "id" });
      database.createObjectStore("entries", { keyPath: "animeId" });
    };
    const oldDatabase = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const anime = makeAnime("legacy-v1-anime");
    const entry = {
      ...makeEntry("legacy-v1-anime", 9, "2026-11-17T12:00:00.000Z"),
      score: 85,
      favorite: true,
      sourceMetadata: { legacyNote: "must survive migration" },
    };
    await new Promise<void>((resolve, reject) => {
      const transaction = oldDatabase.transaction(["anime", "entries"], "readwrite");
      transaction.objectStore("anime").put(anime);
      transaction.objectStore("entries").put(entry);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    oldDatabase.close();

    const upgraded = await BrowserAnimeRepository.open(name);
    repositories.push(upgraded);

    expect(await upgraded.getAnime("legacy-v1-anime")).toEqual(anime);
    expect(await upgraded.getEntry("legacy-v1-anime")).toEqual(entry);
    expect(await upgraded.getSourceEntries("legacy-v1-anime")).toEqual([entry]);
    expect(await upgraded.getSyncOperations()).toEqual([]);
    expect(await upgraded.getSyncSessions()).toEqual([]);
    expect(await upgraded.getDeletionIntents()).toEqual([]);
  });

  it("adds the version 7 deletion-intent store without changing version 6 sync history", async () => {
    const name = `anime-sync-v6-upgrade-${Date.now()}-${Math.random()}`;
    const request = indexedDB.open(name, 6);
    request.onupgradeneeded = () => {
      const database = request.result;
      database.createObjectStore("anime", { keyPath: "id" });
      database.createObjectStore("entries", { keyPath: "animeId" });
      database.createObjectStore("sourceEntries", { keyPath: ["animeId", "source"] });
      database.createObjectStore("conflictResolutions", { keyPath: "animeId" });
      database.createObjectStore("animeRelations", { keyPath: "id" });
      const operations = database.createObjectStore("syncOperations", { keyPath: "id" });
      operations.createIndex("by-session", "sessionId");
      operations.createIndex("by-status", "status");
      operations.createIndex("by-provider", "provider");
      const sessions = database.createObjectStore("syncSessions", { keyPath: "sessionId" });
      sessions.createIndex("by-started-at", "startedAt");
      sessions.createIndex("by-provider", "provider");
      sessions.createIndex("by-status", "status");
    };
    const oldDatabase = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const session: SyncSession = {
      sessionId: "v6-session",
      provider: "anilist",
      status: "succeeded",
      startedAt: "2026-11-17T12:00:00.000Z",
      finishedAt: "2026-11-17T12:00:05.000Z",
      operationCount: 1,
      succeededCount: 1,
      failedCount: 0,
      pendingCount: 0,
      unchangedCount: 0,
      conflictCount: 0,
      recoveredCount: 0,
    };
    await new Promise<void>((resolve, reject) => {
      const transaction = oldDatabase.transaction("syncSessions", "readwrite");
      transaction.objectStore("syncSessions").put(session);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    oldDatabase.close();

    const upgraded = await BrowserAnimeRepository.open(name);
    repositories.push(upgraded);

    expect(await upgraded.getSyncSessions()).toEqual([session]);
    expect(await upgraded.getDeletionIntents()).toEqual([]);
  });

  it("upgrades a version 5 journal and keeps unfinished operations readable", async () => {
    const name = `anime-sync-v5-upgrade-${Date.now()}-${Math.random()}`;
    const request = indexedDB.open(name, 5);
    request.onupgradeneeded = () => {
      const database = request.result;
      database.createObjectStore("anime", { keyPath: "id" });
      database.createObjectStore("entries", { keyPath: "animeId" });
      database.createObjectStore("sourceEntries", { keyPath: ["animeId", "source"] });
      database.createObjectStore("conflictResolutions", { keyPath: "animeId" });
      database.createObjectStore("animeRelations", { keyPath: "id" });
      const operations = database.createObjectStore("syncOperations", { keyPath: "id" });
      operations.createIndex("by-session", "sessionId");
      operations.createIndex("by-status", "status");
      operations.createIndex("by-provider", "provider");
    };
    const oldDatabase = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const operation: SyncOperation = {
      id: "legacy-session-local-0",
      sessionId: "legacy-session",
      provider: "mal",
      direction: "local",
      kind: "create",
      animeId: "legacy-anime",
      entry: makeEntry("legacy-anime", 2, "2026-11-17T12:00:00.000Z"),
      status: "in_progress",
      attempts: 1,
      createdAt: "2026-11-17T12:00:00.000Z",
      updatedAt: "2026-11-17T12:00:01.000Z",
    };
    await new Promise<void>((resolve, reject) => {
      const transaction = oldDatabase.transaction("syncOperations", "readwrite");
      transaction.objectStore("syncOperations").put(operation);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    oldDatabase.close();

    const upgraded = await BrowserAnimeRepository.open(name);
    repositories.push(upgraded);

    expect(await upgraded.getUnfinishedSyncOperations("mal")).toEqual([operation]);
    expect(await upgraded.getSyncSessions()).toEqual([]);
  });

  it("upgrades an existing version 4 database without losing its anime records", async () => {
    const name = `anime-sync-v4-upgrade-${Date.now()}-${Math.random()}`;
    const request = indexedDB.open(name, 4);
    request.onupgradeneeded = () => {
      const database = request.result;
      database.createObjectStore("anime", { keyPath: "id" });
      database.createObjectStore("entries", { keyPath: "animeId" });
      database.createObjectStore("sourceEntries", { keyPath: ["animeId", "source"] });
      database.createObjectStore("conflictResolutions", { keyPath: "animeId" });
      database.createObjectStore("animeRelations", { keyPath: "id" });
    };
    const oldDatabase = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = oldDatabase.transaction("anime", "readwrite");
      transaction.objectStore("anime").put(makeAnime("preserved-anime"));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    oldDatabase.close();

    const upgraded = await BrowserAnimeRepository.open(name);
    repositories.push(upgraded);

    expect(await upgraded.getAnime("preserved-anime")).toMatchObject({
      id: "preserved-anime",
    });
    expect(await upgraded.getUnfinishedSyncOperations()).toEqual([]);
  });
});


describe("BrowserAnimeRepository identity reconciliation", () => {
  it("stores a cross-provider import on the existing canonical anime and keeps both source entries", async () => {
    const repo = await createRepository();
    const existing = makeAnime("mal:100");
    existing.titles.english = "Example Anime";
    existing.externalIds = { myanimelist: "100" };
    await repo.saveAnime(existing);
    await repo.saveSourceEntry({
      ...makeEntry("mal:100", 10, "2026-11-18T10:00:00.000Z"),
      source: "myanimelist",
      score: 80,
      sourceMetadata: { comments: "MAL note" },
    });

    const imported = makeAnime("anilist:200");
    imported.titles.english = "Example Anime";
    imported.externalIds = { myanimelist: "100", anilist: "200" };
    await repo.saveAnimeWithEntry(imported, {
      ...makeEntry("anilist:200", 8, "2026-11-18T11:00:00.000Z"),
      source: "anilist",
      score: 90,
      favorite: true,
      sourceMetadata: { repeat: 1 },
    });

    const snapshot = await repo.snapshot();
    expect(snapshot.anime).toHaveLength(1);
    expect(snapshot.anime[0]).toMatchObject({
      id: "mal:100",
      externalIds: { myanimelist: "100", anilist: "200" },
    });
    expect(snapshot.sourceEntries).toHaveLength(2);
    expect(snapshot.sourceEntries).toEqual(expect.arrayContaining([
      expect.objectContaining({ animeId: "mal:100", source: "myanimelist", progress: 10, score: 80, sourceMetadata: { comments: "MAL note" } }),
      expect.objectContaining({ animeId: "mal:100", source: "anilist", progress: 8, score: 90, favorite: true, sourceMetadata: { repeat: 1 } }),
    ]));
    expect(snapshot.entries[0]).toMatchObject({ animeId: "mal:100", progress: 10, favorite: true });
  });

  it("removes only the Shikimori source entry and preserves other providers", async () => {
    const repo = await createRepository();
    const anime = makeAnime("shikimori:41");
    anime.externalIds = { shikimori: "41" };
    await repo.saveAnime(anime);
    await repo.saveSourceEntry({
      ...makeEntry(anime.id, 5, "2026-11-18T10:00:00.000Z"),
      source: "shikimori",
      sourceMetadata: { shikimoriRateId: 901 },
    });
    await repo.saveSourceEntry({
      ...makeEntry(anime.id, 3, "2026-11-18T11:00:00.000Z"),
      source: "anilist",
      sourceMetadata: { anilistEntryId: 902 },
    });

    await repo.deleteSourceEntry(anime.id, "shikimori");

    const snapshot = await repo.snapshot();
    expect(snapshot.anime).toHaveLength(1);
    expect(snapshot.sourceEntries).toHaveLength(1);
    expect(snapshot.sourceEntries[0]).toMatchObject({
      animeId: anime.id,
      source: "anilist",
      sourceMetadata: { anilistEntryId: 902 },
    });
    expect(snapshot.entries[0]).toMatchObject({ animeId: anime.id, progress: 3 });
  });

  it("repairs an existing exact-ID duplicate pair without dropping provider baselines", async () => {
    const repo = await createRepository();
    const mal = makeAnime("mal:100");
    mal.titles = { english: "Shared Anime", synonyms: [] };
    mal.externalIds = { myanimelist: "100" };
    const anilist = makeAnime("anilist:200");
    anilist.titles = { english: "Shared Anime", synonyms: [] };
    anilist.externalIds = { myanimelist: "100", anilist: "200" };
    await repo.saveAnime(mal);
    await seedAnimeWithDuplicateIdentity(repo, anilist);
    await repo.saveSourceEntry({
      ...makeEntry("mal:100", 10, "2026-11-18T10:00:00.000Z"),
      source: "myanimelist",
      sourceMetadata: { comments: "preserve me" },
    });
    await repo.saveSourceEntry({
      ...makeEntry("anilist:200", 8, "2026-11-18T11:00:00.000Z"),
      source: "anilist",
      sourceMetadata: { repeat: 2 },
    });

    const result = await repo.reconcileExactIdentityDuplicates();
    const snapshot = await repo.snapshot();

    expect(result).toEqual({ mergedPairs: 1, skippedPairs: 0 });
    expect(snapshot.anime).toHaveLength(1);
    expect(snapshot.anime[0]?.externalIds).toEqual({ myanimelist: "100", anilist: "200" });
    expect(snapshot.sourceEntries).toHaveLength(2);
    expect(snapshot.sourceEntries).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: "myanimelist", sourceMetadata: { comments: "preserve me" } }),
      expect.objectContaining({ source: "anilist", sourceMetadata: { repeat: 2 } }),
    ]));
  });

  it("does not migrate an exact-title AnimeGO/Anixart pair based only on equal episode totals", async () => {
    const repo = await createRepository();
    const animego = makeAnime("animego:91");
    animego.titles = { english: "91 Days", synonyms: [] };
    animego.externalIds = { animego: "91" };
    animego.year = null;
    animego.episodes = 12;
    const anixart = makeAnime("anixart:9101");
    anixart.titles = { english: "91 Days", synonyms: [] };
    anixart.externalIds = { anixart: "9101" };
    anixart.year = null;
    anixart.episodes = 12;
    await repo.saveAnime(animego);
    await repo.saveAnime(anixart);
    await repo.saveSourceEntry({
      ...makeEntry(animego.id, 12, "2026-12-01T10:00:00.000Z"),
      source: "animego",
      sourceMetadata: { progressKnown: true },
    });
    await repo.saveSourceEntry({
      ...makeEntry(anixart.id, 0, "2026-12-02T10:00:00.000Z"),
      source: "anixart",
      sourceMetadata: { progressKnown: false },
    });

    const result = await repo.reconcileExactIdentityDuplicates();
    const snapshot = await repo.snapshot();

    expect(result).toEqual({ mergedPairs: 0, skippedPairs: 0 });
    expect(snapshot.anime.map((item) => item.id).sort()).toEqual(["animego:91", "anixart:9101"]);
    expect(snapshot.sourceEntries).toHaveLength(2);
    expect(snapshot.sourceEntries).toEqual(expect.arrayContaining([
      expect.objectContaining({ animeId: "animego:91", source: "animego", progress: 12 }),
      expect.objectContaining({
        animeId: "anixart:9101",
        source: "anixart",
        sourceMetadata: { progressKnown: false },
      }),
    ]));
    expect(snapshot.entries).toHaveLength(2);
  });

  it("ignores an Anixart local entry that exactly mirrors its unknown provider baseline", async () => {
    const repo = await createRepository();
    const animego = makeAnime("animego:91");
    animego.titles = { english: "Same Anime", synonyms: [] };
    animego.externalIds = { animego: "91" };
    animego.year = null;
    const anixart = makeAnime("anixart:9101");
    anixart.titles = { english: "Same Anime", synonyms: [] };
    anixart.externalIds = { anixart: "9101" };
    anixart.year = null;
    await repo.saveAnime(animego);
    await repo.saveAnime(anixart);

    const animegoTime = "2026-11-27T07:13:06.051Z";
    const anixartTime = "2026-12-05T10:58:39.669Z";
    await repo.saveSourceEntries([
      {
        ...makeEntry(animego.id, 12, animegoTime),
        source: "animego",
        status: "PLANNING",
        sourceMetadata: { progressKnown: true, statusKnown: false },
      },
      {
        ...makeEntry(animego.id, 12, animegoTime),
        source: "local",
        status: "COMPLETED",
      },
      {
        ...makeEntry(anixart.id, 0, anixartTime),
        source: "anixart",
        status: "COMPLETED",
        sourceMetadata: { progressKnown: false, statusKnown: true },
      },
      {
        ...makeEntry(anixart.id, 0, anixartTime),
        source: "local",
        status: "COMPLETED",
      },
    ]);

    const preview = await repo.previewAnimeMerge(anixart.id, animego.id);
    expect(preview.canMerge).toBe(true);
    expect(preview.localEntryMerge?.conflicts).toHaveLength(0);
    await repo.confirmAnimeMerge(preview);

    const snapshot = await repo.snapshot();
    expect(snapshot.anime).toHaveLength(1);
    expect(snapshot.sourceEntries).toHaveLength(3);
    expect(snapshot.sourceEntries).toEqual(expect.arrayContaining([
      expect.objectContaining({ animeId: animego.id, source: "animego", progress: 12 }),
      expect.objectContaining({
        animeId: animego.id,
        source: "anixart",
        progress: 0,
        sourceMetadata: { progressKnown: false, statusKnown: true },
      }),
      expect.objectContaining({ animeId: animego.id, source: "local", progress: 12, status: "COMPLETED" }),
    ]));
    expect(snapshot.entries[0]).toMatchObject({
      animeId: animego.id,
      progress: 12,
      status: "COMPLETED",
    });
  });

  it("does not migrate a title match when two equally supported targets exist", async () => {
    const repo = await createRepository();
    const animegoA = makeAnime("animego:91");
    animegoA.titles = { english: "Same Anime", synonyms: [] };
    animegoA.externalIds = { animego: "91" };
    animegoA.year = 2019;
    animegoA.format = "TV";
    const animegoB = makeAnime("animego:92");
    animegoB.titles = { english: "Same Anime", synonyms: [] };
    animegoB.externalIds = { animego: "92" };
    animegoB.year = 2019;
    animegoB.format = "TV";
    const anixart = makeAnime("anixart:9101");
    anixart.titles = { english: "Same Anime", synonyms: [] };
    anixart.externalIds = { anixart: "9101" };
    anixart.year = 2019;
    anixart.format = "TV";
    await repo.saveAnime(animegoA);
    await repo.saveAnime(animegoB);
    await repo.saveAnime(anixart);

    const result = await repo.reconcileExactIdentityDuplicates();

    expect(result).toEqual({ mergedPairs: 0, skippedPairs: 2 });
    expect((await repo.snapshot()).anime).toHaveLength(3);
  });

  it("remaps sync journal and pending deletion references when anime identities are merged", async () => {
    const repo = await createRepository();
    const mal = makeAnime("mal:100");
    mal.externalIds = { myanimelist: "100" };
    const anilist = makeAnime("anilist:200");
    anilist.externalIds = { myanimelist: "100", anilist: "200" };
    const malEntry: AnimeListEntry = {
      ...makeEntry("mal:100", 6, "2026-11-18T10:00:00.000Z"),
      source: "myanimelist",
    };
    const aniEntry: AnimeListEntry = {
      ...makeEntry("anilist:200", 8, "2026-11-18T11:00:00.000Z"),
      source: "anilist",
    };
    const deletionIntent: SyncDeletionIntent = {
      id: "delete-mal-100",
      provider: "mal",
      animeId: "mal:100",
      externalId: "100",
      anime: mal,
      entry: malEntry,
      createdAt: "2026-11-18T12:00:00.000Z",
    };

    await repo.saveAnime(mal);
    await seedAnimeWithDuplicateIdentity(repo, anilist);
    await repo.saveSourceEntry(malEntry);
    await repo.saveSourceEntry(aniEntry);

    // Seed a pending intent directly: saving a source entry intentionally
    // cancels a matching pending remote deletion.
    const internal = repo as unknown as {
      db: { put: (store: string, value: SyncDeletionIntent) => Promise<unknown> };
    };
    await internal.db.put("deletionIntents", deletionIntent);

    const operation: SyncOperation = {
      id: "operation-1",
      sessionId: "session-1",
      provider: "mal",
      direction: "remote",
      kind: "update",
      animeId: "mal:100",
      externalId: "100",
      entry: malEntry,
      anime: mal,
      status: "pending",
      attempts: 0,
      createdAt: "2026-11-18T12:00:00.000Z",
      updatedAt: "2026-11-18T12:00:00.000Z",
    };
    await repo.saveSyncOperations([operation]);

    await repo.mergeAnimeRecords("mal:100", "anilist:200");

    const operations = await repo.getSyncOperations();
    const deletionIntents = await repo.getDeletionIntents();
    const snapshot = await repo.snapshot();

    expect(operations[0]).toMatchObject({
      animeId: "anilist:200",
      entry: { animeId: "anilist:200" },
      anime: { id: "anilist:200" },
    });
    expect(deletionIntents[0]).toMatchObject({
      animeId: "anilist:200",
      externalId: "100",
      entry: { animeId: "anilist:200" },
      anime: { id: "anilist:200" },
    });
    expect(snapshot.anime).toHaveLength(1);
    expect(snapshot.sourceEntries).toHaveLength(2);
  });

  it("skips duplicate groups that contain multiple records for the same provider", async () => {
    const repo = await createRepository();
    const first = makeAnime("first");
    first.externalIds = { myanimelist: "100" };
    const second = makeAnime("second");
    second.externalIds = { myanimelist: "100", anilist: "200" };
    await repo.saveAnime(first);
    await seedAnimeWithDuplicateIdentity(repo, second);
    await repo.saveSourceEntry(makeEntry("first", 5, "2026-11-18T10:00:00.000Z"));
    await repo.saveSourceEntry(makeEntry("second", 7, "2026-11-18T11:00:00.000Z"));

    const result = await repo.reconcileExactIdentityDuplicates();

    expect(result).toEqual({ mergedPairs: 0, skippedPairs: 1 });
    expect((await repo.snapshot()).anime).toHaveLength(2);
  });
});


describe("BrowserAnimeRepository migration regression", () => {
  it("upgrades a version 7 database to version 11 without losing user data", async () => {
    const name = `anime-sync-v7-upgrade-${Date.now()}-${Math.random()}`;
    const request = indexedDB.open(name, 7);
    request.onupgradeneeded = () => {
      const database = request.result;
      database.createObjectStore("anime", { keyPath: "id" });
      database.createObjectStore("entries", { keyPath: "animeId" });
      database.createObjectStore("sourceEntries", { keyPath: ["animeId", "source"] });
      database.createObjectStore("conflictResolutions", { keyPath: "animeId" });
      database.createObjectStore("animeRelations", { keyPath: "id" });
      const operations = database.createObjectStore("syncOperations", { keyPath: "id" });
      operations.createIndex("by-session", "sessionId");
      operations.createIndex("by-status", "status");
      operations.createIndex("by-provider", "provider");
      const sessions = database.createObjectStore("syncSessions", { keyPath: "sessionId" });
      sessions.createIndex("by-started-at", "startedAt");
      sessions.createIndex("by-provider", "provider");
      sessions.createIndex("by-status", "status");
      const deletions = database.createObjectStore("deletionIntents", { keyPath: "id" });
      deletions.createIndex("by-provider", "provider");
      deletions.createIndex("by-created-at", "createdAt");
    };
    const oldDatabase = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    const anime = makeAnime("preserved-v7-anime");
    const entry = makeEntry(anime.id, 6, "2026-11-30T12:00:00.000Z");
    const session: SyncSession = {
      sessionId: "preserved-v7-session",
      provider: "anilist",
      status: "succeeded",
      startedAt: "2026-11-30T12:00:00.000Z",
      finishedAt: "2026-11-30T12:00:05.000Z",
      operationCount: 1,
      succeededCount: 1,
      failedCount: 0,
      pendingCount: 0,
      unchangedCount: 0,
      conflictCount: 0,
      recoveredCount: 0,
    };

    await new Promise<void>((resolve, reject) => {
      const transaction = oldDatabase.transaction(
        ["anime", "entries", "sourceEntries", "syncSessions"],
        "readwrite",
      );
      transaction.objectStore("anime").put(anime);
      transaction.objectStore("entries").put(entry);
      transaction.objectStore("sourceEntries").put(entry);
      transaction.objectStore("syncSessions").put(session);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    oldDatabase.close();

    const upgraded = await BrowserAnimeRepository.open(name);
    repositories.push(upgraded);

    expect(await upgraded.getAnime(anime.id)).toEqual(anime);
    expect(await upgraded.getEntry(anime.id)).toEqual(entry);
    expect(await upgraded.getSourceEntries(anime.id)).toEqual([entry]);
    expect(await upgraded.getSyncSessions()).toEqual([session]);

    const inspectionRequest = indexedDB.open(name);
    const migratedDatabase = await new Promise<IDBDatabase>((resolve, reject) => {
      inspectionRequest.onsuccess = () => resolve(inspectionRequest.result);
      inspectionRequest.onerror = () => reject(inspectionRequest.error);
    });

    expect(migratedDatabase.version).toBe(11);
    expect(migratedDatabase.objectStoreNames.contains("appMetadata")).toBe(true);
    expect(migratedDatabase.objectStoreNames.contains("importHistory")).toBe(true);
    expect(migratedDatabase.objectStoreNames.contains("libraryMembership")).toBe(true);

    const inspection = migratedDatabase.transaction(
      ["appMetadata", "importHistory", "libraryMembership"],
      "readonly",
    );
    const metadataStore = inspection.objectStore("appMetadata");
    const importHistoryStore = inspection.objectStore("importHistory");
    const membershipStore = inspection.objectStore("libraryMembership");
    expect(importHistoryStore.indexNames.contains("by-started-at")).toBe(true);
    expect(importHistoryStore.indexNames.contains("by-provider")).toBe(true);
    expect(membershipStore.keyPath).toBe("animeId");

    const schemaVersion = await new Promise<unknown>((resolve, reject) => {
      const getRequest = metadataStore.get("schemaVersion");
      getRequest.onsuccess = () => resolve(getRequest.result);
      getRequest.onerror = () => reject(getRequest.error);
    });
    expect(schemaVersion).toMatchObject({ key: "schemaVersion", value: 11 });

    migratedDatabase.close();
  });

  it("upgrades a version 2 database while preserving its provider baseline", async () => {
    const name = `anime-sync-v2-upgrade-${Date.now()}-${Math.random()}`;
    const request = indexedDB.open(name, 2);
    request.onupgradeneeded = () => {
      const database = request.result;
      database.createObjectStore("anime", { keyPath: "id" });
      database.createObjectStore("entries", { keyPath: "animeId" });
      database.createObjectStore("sourceEntries", { keyPath: ["animeId", "source"] });
    };
    const oldDatabase = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const anime = makeAnime("legacy-v2-anime");
    const entry = {
      ...makeEntry("legacy-v2-anime", 6, "2026-11-17T12:00:00.000Z"),
      source: "anilist" as const,
      score: 88,
      favorite: true,
      sourceMetadata: { anilistEntryId: 2201 },
    };
    await new Promise<void>((resolve, reject) => {
      const transaction = oldDatabase.transaction(
        ["anime", "entries", "sourceEntries"],
        "readwrite",
      );
      transaction.objectStore("anime").put(anime);
      transaction.objectStore("entries").put(entry);
      transaction.objectStore("sourceEntries").put(entry);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    oldDatabase.close();

    const upgraded = await BrowserAnimeRepository.open(name);
    repositories.push(upgraded);

    expect(await upgraded.getAnime(anime.id)).toEqual(anime);
    expect(await upgraded.getEntry(anime.id)).toEqual(entry);
    expect(await upgraded.getSourceEntries(anime.id)).toEqual([entry]);
    expect(await upgraded.getSyncOperations()).toEqual([]);
    expect(await upgraded.getSyncSessions()).toEqual([]);
    expect(await upgraded.getDeletionIntents()).toEqual([]);
  });

  it("upgrades a version 3 database while preserving conflict decisions", async () => {
    const name = `anime-sync-v3-upgrade-${Date.now()}-${Math.random()}`;
    const request = indexedDB.open(name, 3);
    request.onupgradeneeded = () => {
      const database = request.result;
      database.createObjectStore("anime", { keyPath: "id" });
      database.createObjectStore("entries", { keyPath: "animeId" });
      database.createObjectStore("sourceEntries", { keyPath: ["animeId", "source"] });
      database.createObjectStore("conflictResolutions", { keyPath: "animeId" });
    };
    const oldDatabase = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const anime = makeAnime("legacy-v3-anime");
    const entry = makeEntry(anime.id, 7, "2026-11-17T12:00:00.000Z");
    const resolution = {
      animeId: anime.id,
      status: "WATCHING" as const,
      fingerprint: "legacy-v3-fingerprint",
      resolvedAt: "2026-11-17T12:01:00.000Z",
    };
    await new Promise<void>((resolve, reject) => {
      const transaction = oldDatabase.transaction(
        ["anime", "entries", "sourceEntries", "conflictResolutions"],
        "readwrite",
      );
      transaction.objectStore("anime").put(anime);
      transaction.objectStore("entries").put(entry);
      transaction.objectStore("sourceEntries").put(entry);
      transaction.objectStore("conflictResolutions").put(resolution);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    oldDatabase.close();

    const upgraded = await BrowserAnimeRepository.open(name);
    repositories.push(upgraded);

    expect(await upgraded.getAnime(anime.id)).toEqual(anime);
    expect(await upgraded.getSourceEntries(anime.id)).toEqual([entry]);
    expect(await upgraded.getConflictResolution(anime.id)).toEqual(resolution);
    expect(await upgraded.getAnimeRelations()).toEqual([]);
    expect(await upgraded.getSyncOperations()).toEqual([]);
    expect(await upgraded.getSyncSessions()).toEqual([]);
    expect(await upgraded.getDeletionIntents()).toEqual([]);
  });
});

describe("BrowserAnimeRepository duplicate merge idempotency", () => {
  it("does not change the library when exact-identity reconciliation is repeated", async () => {
    const repo = await createRepository();
    const mal = makeAnime("mal:700");
    mal.titles = { english: "Shared Anime", synonyms: [] };
    mal.externalIds = { myanimelist: "700" };
    const anilist = makeAnime("anilist:900");
    anilist.titles = { english: "Shared Anime", synonyms: [] };
    anilist.externalIds = { myanimelist: "700", anilist: "900" };
    await repo.saveAnime(mal);
    await seedAnimeWithDuplicateIdentity(repo, anilist);
    await repo.saveSourceEntry({
      ...makeEntry(mal.id, 12, "2026-11-18T10:00:00.000Z"),
      source: "myanimelist",
      score: 91,
      favorite: true,
      sourceMetadata: { comments: "kept" },
    });
    await repo.saveSourceEntry({
      ...makeEntry(anilist.id, 8, "2026-11-18T11:00:00.000Z"),
      source: "anilist",
      score: 87,
      sourceMetadata: { repeat: 3 },
    });

    expect(await repo.reconcileExactIdentityDuplicates()).toEqual({
      mergedPairs: 1,
      skippedPairs: 0,
    });
    const firstSnapshot = await repo.snapshot();

    expect(await repo.reconcileExactIdentityDuplicates()).toEqual({
      mergedPairs: 0,
      skippedPairs: 0,
    });
    const secondSnapshot = await repo.snapshot();

    expect(secondSnapshot.anime).toEqual(firstSnapshot.anime);
    expect(secondSnapshot.entries).toEqual(firstSnapshot.entries);
    expect(secondSnapshot.sourceEntries).toEqual(firstSnapshot.sourceEntries);
    expect(secondSnapshot.conflictResolutions).toEqual(firstSnapshot.conflictResolutions);
    expect(secondSnapshot.animeRelations).toEqual(firstSnapshot.animeRelations);
    expect(secondSnapshot.deletionIntents).toEqual(firstSnapshot.deletionIntents);
  });
});


describe("BrowserAnimeRepository duplicate conflict safety", () => {
  it("does not auto-merge exact-ID collisions with different titles, years or formats", async () => {
    const repo = await createRepository();
    const first = makeAnime("animego:kuroko-1");
    first.externalIds = { animego: "214", myanimelist: "100" };
    first.titles = { english: "Kuroko's Basketball", synonyms: [] };
    first.year = 2012;
    first.format = "TV";

    const second = makeAnime("anixart:kuroko-2");
    second.externalIds = { anixart: "1952", myanimelist: "100", anilist: "999" };
    second.titles = { english: "Kuroko's Basketball 2", synonyms: [] };
    second.year = 2013;
    second.format = "MOVIE";

    await repo.saveAnime(first);
    await seedAnimeWithDuplicateIdentity(repo, second);

    const result = await repo.reconcileExactIdentityDuplicates();

    expect(result).toEqual({ mergedPairs: 0, skippedPairs: 1 });
    expect(await repo.getAnime(first.id)).toEqual(first);
    expect(await repo.getAnime(second.id)).toEqual(second);
  });

  it("keeps records separate when one shared provider ID hides a conflicting external ID", async () => {
    const repo = await createRepository();
    const first = makeAnime("first-record");
    first.externalIds = { myanimelist: "100", anilist: "200" };
    const second = makeAnime("second-record");
    second.externalIds = { myanimelist: "100", anilist: "999" };
    await repo.saveAnime(first);
    await seedAnimeWithDuplicateIdentity(repo, second);
    const firstEntry = {
      ...makeEntry(first.id, 5, "2026-11-18T10:00:00.000Z"),
      source: "myanimelist" as const,
    };
    const secondEntry = {
      ...makeEntry(second.id, 7, "2026-11-18T11:00:00.000Z"),
      source: "anilist" as const,
    };
    await repo.saveSourceEntry(firstEntry);
    await repo.saveSourceEntry(secondEntry);

    const result = await repo.reconcileExactIdentityDuplicates();

    expect(result).toEqual({ mergedPairs: 0, skippedPairs: 1 });
    expect(await repo.getAnime(first.id)).toEqual(first);
    expect(await repo.getAnime(second.id)).toEqual(second);
    expect(await repo.getSourceEntries(first.id)).toEqual([firstEntry]);
    expect(await repo.getSourceEntries(second.id)).toEqual([secondEntry]);
  });
});

describe("three-tracker import order integration", () => {
  const providers = {
    mal: {
      id: "mal:1001",
      source: "myanimelist" as const,
      externalIds: { myanimelist: "1001" },
      progress: 4,
      status: "WATCHING" as const,
      score: 90,
      favorite: false,
      sourceMetadata: { tags: ["mal-tag"], comments: "MAL note", timesRewatched: 0 },
    },
    anilist: {
      id: "anilist:2001",
      source: "anilist" as const,
      externalIds: { myanimelist: "1001", anilist: "2001" },
      progress: 7,
      status: "REWATCHING" as const,
      score: 85,
      favorite: true,
      sourceMetadata: { notes: "AniList note", repeat: 2 },
    },
    shikimori: {
      id: "shikimori:3001",
      source: "shikimori" as const,
      externalIds: { myanimelist: "1001", shikimori: "3001" },
      progress: 12,
      status: "COMPLETED" as const,
      score: 80,
      favorite: false,
      sourceMetadata: { shikimoriRateId: 9001, rewatches: 3, text: "Shikimori note" },
    },
  };

  const orders = [
    ["mal", "anilist", "shikimori"],
    ["mal", "shikimori", "anilist"],
    ["anilist", "shikimori", "mal"],
    ["anilist", "mal", "shikimori"],
    ["shikimori", "anilist", "mal"],
    ["shikimori", "mal", "anilist"],
  ] as const;

  it.each(orders.map((order) => ({ order })))("converges to one anime with all three provider records for order $order", async ({ order }) => {
    const repo = await createRepository();

    for (const provider of order) {
      const config = providers[provider];
      const snapshot = makeSnapshot([config.id], config.progress);
      snapshot.anime[0]!.externalIds = { ...config.externalIds };
      snapshot.entries[0]!.source = config.source;
      snapshot.entries[0]!.status = config.status;
      snapshot.entries[0]!.score = config.score;
      snapshot.entries[0]!.favorite = config.favorite;
      snapshot.entries[0]!.sourceMetadata = structuredClone(config.sourceMetadata);
      snapshot.sourceEntries[0]!.source = config.source;
      snapshot.sourceEntries[0]!.status = config.status;
      snapshot.sourceEntries[0]!.score = config.score;
      snapshot.sourceEntries[0]!.favorite = config.favorite;
      snapshot.sourceEntries[0]!.sourceMetadata = structuredClone(config.sourceMetadata);

      const current = await repo.snapshot();
      const preview = createImportPreview(snapshot.anime, current.anime);
      expect(preview.summary).toEqual({
        total: 1,
        new: current.anime.length === 0 ? 1 : 0,
        matched: current.anime.length === 0 ? 0 : 1,
      });

      const match = preview.items[0]!.matchedAnime;
      const mappings = match ? { [config.id]: match.id } : {};
      await repo.mergeSnapshotWithMappings(snapshot, mappings);
    }

    const result = await repo.snapshot();
    expect(result.anime).toHaveLength(1);
    expect(result.anime[0]!.externalIds).toEqual({
      myanimelist: "1001",
      anilist: "2001",
      shikimori: "3001",
    });
    expect(result.sourceEntries).toHaveLength(3);
    expect(result.sourceEntries.map((entry) => entry.source).sort()).toEqual([
      "anilist",
      "myanimelist",
      "shikimori",
    ]);
    expect(result.sourceEntries.find((entry) => entry.source === "myanimelist")?.sourceMetadata)
      .toEqual(providers.mal.sourceMetadata);
    expect(result.sourceEntries.find((entry) => entry.source === "anilist")?.sourceMetadata)
      .toEqual(providers.anilist.sourceMetadata);
    expect(result.sourceEntries.find((entry) => entry.source === "shikimori")?.sourceMetadata)
      .toEqual(providers.shikimori.sourceMetadata);
    expect(result.sourceEntries.find((entry) => entry.source === "myanimelist"))
      .toMatchObject({ status: "WATCHING", progress: 4, score: 90, favorite: false });
    expect(result.sourceEntries.find((entry) => entry.source === "anilist"))
      .toMatchObject({ status: "REWATCHING", progress: 7, score: 85, favorite: true });
    expect(result.sourceEntries.find((entry) => entry.source === "shikimori"))
      .toMatchObject({ status: "COMPLETED", progress: 12, score: 80, favorite: false });
  });
});



describe("BrowserAnimeRepository merge preview", () => {
  it("can merge several duplicate cards sequentially into one canonical record", async () => {
    const repo = await createRepository();
    const target = makeAnime("canonical-anime");
    target.externalIds = { myanimelist: "100" };
    const sourceOne = makeAnime("duplicate-anilist");
    sourceOne.externalIds = { anilist: "200" };
    const sourceTwo = makeAnime("duplicate-shikimori");
    sourceTwo.externalIds = { shikimori: "300" };
    await repo.saveAnime(target);
    await repo.saveAnime(sourceOne);
    await repo.saveAnime(sourceTwo);

    await repo.saveSourceEntries([
      {
        ...makeEntry(target.id, 3, "2026-11-18T10:00:00.000Z"),
        source: "myanimelist",
      },
      {
        ...makeEntry(sourceOne.id, 5, "2026-11-18T11:00:00.000Z"),
        source: "anilist",
      },
      {
        ...makeEntry(sourceTwo.id, 8, "2026-11-18T12:00:00.000Z"),
        source: "shikimori",
      },
    ]);

    const firstPreview = await repo.previewAnimeMerge(sourceOne.id, target.id);
    expect(firstPreview.canMerge).toBe(true);
    await repo.confirmAnimeMerge(firstPreview);

    // A new preview is mandatory after each merge because the fingerprint
    // changes as the canonical record accumulates provider IDs and entries.
    const secondPreview = await repo.previewAnimeMerge(sourceTwo.id, target.id);
    expect(secondPreview.canMerge).toBe(true);
    await repo.confirmAnimeMerge(secondPreview);

    const result = await repo.snapshot();
    expect(result.anime).toHaveLength(1);
    expect(result.anime[0]?.id).toBe(target.id);
    expect(result.anime[0]?.externalIds).toEqual({
      myanimelist: "100",
      anilist: "200",
      shikimori: "300",
    });
    expect(result.sourceEntries).toHaveLength(3);
    expect(result.sourceEntries.map((entry) => entry.source).sort()).toEqual([
      "anilist",
      "myanimelist",
      "shikimori",
    ]);
    expect(result.sourceEntries.every((entry) => entry.animeId === target.id)).toBe(true);
  });

  it("previews a safe merge without changing the library, then applies it after confirmation", async () => {
    const repo = await createRepository();
    const target = makeAnime("target-anime");
    target.externalIds = { myanimelist: "100" };
    const source = makeAnime("source-anime");
    source.externalIds = { anilist: "200" };
    await repo.saveAnime(target);
    await repo.saveAnime(source);
    const targetEntry = {
      ...makeEntry(target.id, 4, "2026-11-18T10:00:00.000Z"),
      source: "myanimelist" as const,
      score: 91,
    };
    const sourceEntry = {
      ...makeEntry(source.id, 7, "2026-11-18T11:00:00.000Z"),
      source: "anilist" as const,
      score: 85,
    };
    await repo.saveSourceEntry(targetEntry);
    await repo.saveSourceEntry(sourceEntry);

    const before = await repo.snapshot();
    const preview = await repo.previewAnimeMerge(source.id, target.id);

    expect(preview.canMerge).toBe(true);
    expect(preview.conflicts).toEqual([]);
    expect(preview.mergedAnime?.externalIds).toEqual({
      myanimelist: "100",
      anilist: "200",
    });
    expect(preview.sourceEntries).toEqual([sourceEntry]);
    expect(preview.targetEntries).toEqual([targetEntry]);
    const afterPreview = await repo.snapshot();
    expect({ ...afterPreview, exportedAt: before.exportedAt }).toEqual(before);

    await repo.confirmAnimeMerge(preview);
    expect(await repo.getAnime(source.id)).toBeUndefined();
    expect((await repo.getAnime(target.id))?.externalIds).toEqual({
      myanimelist: "100",
      anilist: "200",
    });
    expect(await repo.getSourceEntries(target.id)).toHaveLength(2);
    expect(await repo.getSourceEntries(target.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "myanimelist", score: 91 }),
        expect.objectContaining({ source: "anilist", score: 85 }),
      ]),
    );
  });

  it("persists catalogue IDs supplied by an approved merge preview", async () => {
    const repo = await createRepository();
    const target = makeAnime("animego:2278");
    target.externalIds = { animego: "2278" };
    const source = makeAnime("anixart:17853");
    source.externalIds = { anixart: "17853" };
    await repo.saveAnime(target);
    await repo.saveAnime(source);

    const preview = await repo.previewAnimeMerge(source.id, target.id, {
      localEntryChoice: "none",
      externalIdsToAdd: { anilist: "128893", shikimori: "46569" },
    });

    expect(preview.canMerge).toBe(true);
    expect(preview.mergedAnime?.externalIds).toEqual({
      animego: "2278",
      anixart: "17853",
      anilist: "128893",
      shikimori: "46569",
    });
    await repo.confirmAnimeMerge(preview);

    expect(await repo.getAnime(source.id)).toBeUndefined();
    expect((await repo.getAnime(target.id))?.externalIds).toEqual({
      animego: "2278",
      anixart: "17853",
      anilist: "128893",
      shikimori: "46569",
    });
  });

  it("blocks a proposed catalogue ID that contradicts an ID already on the target", async () => {
    const repo = await createRepository();
    const target = makeAnime("animego:target-id-conflict");
    target.externalIds = { animego: "2278", anilist: "111" };
    const source = makeAnime("anixart:source-id-conflict");
    await repo.saveAnime(target);
    await repo.saveAnime(source);

    const preview = await repo.previewAnimeMerge(source.id, target.id, {
      externalIdsToAdd: { anilist: "128893" },
    });

    expect(preview.canMerge).toBe(false);
    expect(preview.conflicts.join(" ")).toContain("External ID conflict for anilist");
    expect(await repo.getAnime(target.id)).toEqual(target);
    expect(await repo.getAnime(source.id)).toEqual(source);
  });

  it("blocks catalogue IDs already assigned to another anime during merge preview", async () => {
    const repo = await createRepository();
    const target = makeAnime("animego:2278");
    const source = makeAnime("anixart:17853");
    const owner = makeAnime("other:record");
    owner.externalIds = { anilist: "128893" };
    await repo.saveAnime(target);
    await repo.saveAnime(source);
    await repo.saveAnime(owner);

    const preview = await repo.previewAnimeMerge(source.id, target.id, {
      externalIdsToAdd: { anilist: "128893" },
    });

    expect(preview.canMerge).toBe(false);
    expect(preview.conflicts.join(" ")).toContain("External ID conflict for anilist");
    expect(await repo.getAnime(source.id)).toEqual(source);
    expect(await repo.getAnime(target.id)).toEqual(target);
  });

  it("shows both local library entries and blocks a merge when their data conflicts", async () => {
    const repo = await createRepository();
    const target = makeAnime("target-local-preview");
    const source = makeAnime("source-local-preview");
    await repo.saveAnime(target);
    await repo.saveAnime(source);
    const targetEntry = { ...makeEntry(target.id, 2, "2026-11-18T10:00:00.000Z"), source: "local" as const, score: 80 };
    const sourceEntry = { ...makeEntry(source.id, 6, "2026-11-18T11:00:00.000Z"), source: "local" as const, score: 95 };
    await repo.saveEntry(targetEntry);
    await repo.saveEntry(sourceEntry);

    const preview = await repo.previewAnimeMerge(source.id, target.id);

    expect(preview.targetLocalEntry).toEqual(targetEntry);
    expect(preview.sourceLocalEntry).toEqual(sourceEntry);
    expect(preview.canMerge).toBe(false);
    expect(preview.conflicts).toContain("Обе записи содержат разные исходные данные сервиса local.");
  });

  it("blocks a preview when both records contain different entries from the same provider", async () => {
    const repo = await createRepository();
    const target = makeAnime("target-provider-collision");
    const source = makeAnime("source-provider-collision");
    await repo.saveAnime(target);
    await repo.saveAnime(source);
    await repo.saveSourceEntry({
      ...makeEntry(target.id, 3, "2026-11-18T10:00:00.000Z"),
      source: "myanimelist",
    });
    await repo.saveSourceEntry({
      ...makeEntry(source.id, 8, "2026-11-18T11:00:00.000Z"),
      source: "myanimelist",
    });

    const preview = await repo.previewAnimeMerge(source.id, target.id);
    expect(preview.canMerge).toBe(false);
    expect(preview.conflicts.join(" ")).toContain("myanimelist");
    await expect(repo.confirmAnimeMerge(preview)).rejects.toThrow(
      "Cannot apply a blocked anime merge preview",
    );
    expect(await repo.getAnime(source.id)).toEqual(source);
    expect(await repo.getSourceEntries(source.id)).toHaveLength(1);
  });

  it("rejects confirmation when library data changed after the preview", async () => {
    const repo = await createRepository();
    const target = makeAnime("target-stale-preview");
    target.externalIds = { myanimelist: "300" };
    const source = makeAnime("source-stale-preview");
    source.externalIds = { anilist: "400" };
    await repo.saveAnime(target);
    await repo.saveAnime(source);

    const preview = await repo.previewAnimeMerge(source.id, target.id);
    expect(preview.canMerge).toBe(true);

    await repo.saveSourceEntry({
      ...makeEntry(target.id, 2, "2026-11-18T12:00:00.000Z"),
      source: "myanimelist",
    });

    await expect(repo.confirmAnimeMerge(preview)).rejects.toThrow(
      "Library changed after preview",
    );
    expect(await repo.getAnime(source.id)).toEqual(source);
    expect(await repo.getAnime(target.id)).toEqual(target);
  });
  it("resolves conflicting local entries only after an explicit choice and preserves external provider entries", async () => {
    const repo = await createRepository();
    const target = makeAnime("target-local-choice");
    const source = makeAnime("source-local-choice");
    await repo.saveAnime(target);
    await repo.saveAnime(source);

    const targetLocal = {
      ...makeEntry(target.id, 0, "2026-11-18T10:00:00.000Z"),
      source: "local" as const,
      score: null,
    };
    const sourceLocal = {
      ...makeEntry(source.id, 12, "2026-11-18T11:00:00.000Z"),
      source: "local" as const,
      score: null,
    };
    await repo.saveEntry(targetLocal);
    await repo.saveEntry(sourceLocal);
    await repo.saveSourceEntry({
      ...makeEntry(target.id, 4, "2026-11-18T10:30:00.000Z"),
      source: "animego",
    });
    await repo.saveSourceEntry({
      ...makeEntry(source.id, 7, "2026-11-18T11:30:00.000Z"),
      source: "anixart",
    });

    const blocked = await repo.previewAnimeMerge(source.id, target.id);
    expect(blocked.canMerge).toBe(false);
    expect(blocked.conflicts).toContain("Обе записи содержат разные исходные данные сервиса local.");

    const resolved = await repo.previewAnimeMerge(source.id, target.id, {
      localEntryChoice: "source",
    });
    expect(resolved.canMerge).toBe(true);
    expect(resolved.localEntryChoice).toBe("source");

    await repo.confirmAnimeMerge(resolved);

    expect(await repo.getAnime(source.id)).toBeUndefined();
    expect(await repo.getEntry(target.id)).toMatchObject({
      animeId: target.id,
      source: "local",
      progress: 12,
    });
    const retainedSources = await repo.getSourceEntries(target.id);
    expect(retainedSources).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: "animego", progress: 4 }),
      expect.objectContaining({ source: "anixart", progress: 7 }),
      expect.objectContaining({ source: "local", progress: 12 }),
    ]));
    expect(retainedSources.filter((entry) => entry.source === "local")).toHaveLength(1);
  });

  it("merges local entries field by field after explicit choices and preserves unrelated values", async () => {
    const repo = await createRepository();
    const target = makeAnime("target-field-merge");
    const source = makeAnime("source-field-merge");
    await repo.saveAnime(target);
    await repo.saveAnime(source);

    await repo.saveEntry({
      ...makeEntry(target.id, 4, "2026-11-18T10:00:00.000Z"),
      source: "local",
      score: 70,
      favorite: false,
      sharedMetadata: { startedAt: "2026-01-01" },
      sourceMetadata: { targetOnly: "preserve-me" },
    });
    await repo.saveEntry({
      ...makeEntry(source.id, 9, "2026-11-18T11:00:00.000Z"),
      source: "local",
      score: 90,
      favorite: true,
      sharedMetadata: { completedAt: "2026-02-01" },
      sourceMetadata: { sourceOnly: "also-preserve-me" },
    });

    const blocked = await repo.previewAnimeMerge(source.id, target.id);
    expect(blocked.canMerge).toBe(false);
    expect(blocked.localEntryMerge?.conflicts.map((field) => field.key)).toEqual([
      "progress",
      "score",
      "favorite",
    ]);

    const resolved = await repo.previewAnimeMerge(source.id, target.id, {
      localEntryFieldChoices: {
        progress: "source",
        score: "target",
        favorite: "source",
      },
    });
    expect(resolved.canMerge).toBe(true);
    expect(resolved.localEntryMerge?.mergedEntry).toMatchObject({
      animeId: target.id,
      source: "local",
      progress: 9,
      score: 70,
      favorite: true,
      sharedMetadata: {
        startedAt: "2026-01-01",
        completedAt: "2026-02-01",
      },
      sourceMetadata: {
        targetOnly: "preserve-me",
        sourceOnly: "also-preserve-me",
      },
    });

    await repo.confirmAnimeMerge(resolved);
    expect(await repo.getAnime(source.id)).toBeUndefined();
    expect(await repo.getEntry(target.id)).toMatchObject({
      animeId: target.id,
      source: "local",
      progress: 9,
      score: 70,
      favorite: true,
    });
    const localEntries = (await repo.getSourceEntries(target.id)).filter((entry) => entry.source === "local");
    expect(localEntries).toHaveLength(1);
    expect(localEntries[0]).toMatchObject({
      progress: 9,
      score: 70,
      favorite: true,
      sharedMetadata: { startedAt: "2026-01-01", completedAt: "2026-02-01" },
      sourceMetadata: { targetOnly: "preserve-me", sourceOnly: "also-preserve-me" },
    });
  });
});

describe("automatic merge local baseline selection", () => {
  it("keeps the non-Anixart local baseline and ignores Anixart's unknown zero progress", async () => {
    const repo = await createRepository();
    const target = makeAnime("animego:1290");
    target.externalIds = { animego: "1290", myanimelist: "37972", anilist: "104052" };
    const source = makeAnime("anixart:2891");
    source.externalIds = { anixart: "2891" };
    await repo.saveAnime(target);
    await repo.saveAnime(source);
    await repo.saveSourceEntries([
      {
        animeId: target.id, source: "local", status: "COMPLETED", progress: 12,
        score: null, favorite: false, updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        animeId: target.id, source: "animego", status: "COMPLETED", progress: 12,
        score: null, favorite: false, updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        animeId: source.id, source: "local", status: "PLANNING", progress: 0,
        score: null, favorite: false, updatedAt: "2026-12-02T00:00:00.000Z",
      },
      {
        animeId: source.id, source: "anixart", status: "PLANNING", progress: 0,
        score: null, favorite: false, updatedAt: "2026-12-02T00:00:00.000Z",
        sourceMetadata: { progressKnown: false, statusKnown: true, scoreKnown: false, favoriteKnown: false },
      },
    ]);

    const preview = await repo.previewAnimeMerge(source.id, target.id, { localEntryChoice: "target" });
    expect(preview.canMerge).toBe(true);
    await repo.confirmAnimeMerge(preview);

    expect(await repo.getEntry(target.id)).toMatchObject({ progress: 12, status: "COMPLETED" });
    const mergedSources = await repo.getSourceEntries(target.id);
    expect(mergedSources).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: "animego", progress: 12 }),
      expect.objectContaining({ source: "anixart", progress: 0, sourceMetadata: { progressKnown: false, statusKnown: true, scoreKnown: false, favoriteKnown: false } }),
      expect.objectContaining({ source: "local", progress: 12 }),
    ]));
    expect(mergedSources).toHaveLength(3);
  });

  it("drops an Anixart-derived local placeholder when the canonical record has no local baseline", async () => {
    const repo = await createRepository();
    const target = makeAnime("catalogue:target");
    target.externalIds = { myanimelist: "37972" };
    const source = makeAnime("anixart:only");
    source.externalIds = { anixart: "2891" };
    await repo.saveAnime(target);
    await repo.saveAnime(source);
    await repo.saveSourceEntries([
      {
        animeId: source.id, source: "local", status: "PLANNING", progress: 0,
        score: null, favorite: false, updatedAt: "2026-12-02T00:00:00.000Z",
      },
      {
        animeId: source.id, source: "anixart", status: "PLANNING", progress: 0,
        score: null, favorite: false, updatedAt: "2026-12-02T00:00:00.000Z",
        sourceMetadata: { progressKnown: false, statusKnown: true, scoreKnown: false, favoriteKnown: false },
      },
    ]);

    const preview = await repo.previewAnimeMerge(source.id, target.id, { localEntryChoice: "none" });
    expect(preview.canMerge).toBe(true);
    await repo.confirmAnimeMerge(preview);

    const mergedSources = await repo.getSourceEntries(target.id);
    expect(mergedSources.map((entry) => entry.source)).toEqual(["anixart"]);
    expect(await repo.getSourceEntries(source.id)).toHaveLength(0);
  });
});



describe("BrowserAnimeRepository full user-data backups", () => {
  it("exports and restores library, sync journal and import history without replaying pending writes", async () => {
    const source = await createRepository();
    const restored = await createRepository();
    const anime = makeAnime("full-backup-anime");
    const entry = { ...makeEntry(anime.id, 4, "2026-12-11T10:00:00.000Z"), source: "local" as const };
    await source.saveAnime(anime);
    await source.saveEntry(entry);

    const session: SyncSession = {
      sessionId: "full-backup-session",
      provider: "mal",
      status: "running",
      startedAt: "2026-12-11T10:00:00.000Z",
      operationCount: 1,
      succeededCount: 0,
      failedCount: 0,
      pendingCount: 1,
      unchangedCount: 0,
      conflictCount: 0,
      recoveredCount: 0,
    };
    const operation: SyncOperation = {
      id: "full-backup-operation",
      sessionId: session.sessionId,
      provider: "mal",
      direction: "local",
      kind: "update",
      animeId: anime.id,
      entry,
      status: "pending",
      attempts: 0,
      createdAt: "2026-12-11T10:00:00.000Z",
      updatedAt: "2026-12-11T10:00:00.000Z",
    };
    await source.saveSyncSession(session);
    await source.saveSyncOperations([operation]);

    const sourceInternal = source as unknown as {
      db: { put: (store: string, value: unknown) => Promise<unknown> };
    };
    await sourceInternal.db.put("importHistory", {
      id: "full-backup-import",
      provider: "animego",
      kind: "account_list_import",
      status: "succeeded",
      importedCount: 12,
      skippedCount: 2,
      startedAt: "2026-12-11T09:00:00.000Z",
      finishedAt: "2026-12-11T09:01:00.000Z",
    });

    const backup = await source.fullBackupSnapshot();
    expect(backup.library.anime).toHaveLength(1);
    expect(backup.library.libraryMembership).toEqual([anime.id]);
    expect(backup.syncOperations).toHaveLength(1);
    expect(backup.syncSessions).toHaveLength(1);
    expect(backup.importHistory).toHaveLength(1);

    await restored.restoreFullBackup(backup);

    expect(await restored.getAnime(anime.id)).toMatchObject({ titles: { english: anime.titles.english } });
    expect(await restored.getEntry(anime.id)).toMatchObject({ progress: 4 });
    expect(await restored.getAll()).toHaveLength(1);
    expect(await restored.getSyncOperations()).toMatchObject([
      { id: operation.id, status: "cancelled" },
    ]);
    expect(await restored.getSyncSessions()).toMatchObject([
      { sessionId: session.sessionId, status: "cancelled", pendingCount: 0 },
    ]);

    const restoredInternal = restored as unknown as {
      db: { getAll: (store: string) => Promise<unknown[]> };
    };
    expect(await restoredInternal.db.getAll("importHistory")).toMatchObject([
      { id: "full-backup-import", provider: "animego", importedCount: 12 },
    ]);
  });

  it("rejects an invalid full backup before changing the current library", async () => {
    const repo = await createRepository();
    await repo.saveAnime(makeAnime("keep-existing"));
    const before = await repo.snapshot();

    await expect(repo.restoreFullBackup({
      format: "mido-anime-sync-full-backup",
      version: 1,
      exportedAt: "2026-12-11T10:00:00.000Z",
      library: before,
      syncOperations: [{ id: "invalid" }],
      syncSessions: [],
      importHistory: [],
    })).rejects.toThrow("В резервной копии обнаружена некорректная операция синхронизации.");

    const after = await repo.snapshot();
    expect({ ...after, exportedAt: before.exportedAt }).toEqual(before);
  });
});
