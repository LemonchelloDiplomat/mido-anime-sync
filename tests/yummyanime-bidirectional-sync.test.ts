import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnimeIdentity, AnimeListEntry } from "../src/core/types.js";
import type { BrowserAnimeRepository } from "../src/storage/browser-repository.js";
import { mergeYummyAccountEntries } from "../src/services/yummyanime.js";
import { applyYummyAnimeLibrarySync, prepareYummyAnimeLibrarySync, resolveYummyAnimeLibraryConflict, type YummyAnimeLibrarySyncPreview } from "../src/services/yummyanime-bidirectional-sync.js";

const anime: AnimeIdentity = {
  id: "local:1",
  titles: { english: "Example Anime", synonyms: [] },
  externalIds: { yummyanime: "77" },
  year: 2020,
  format: "TV",
};
const localEntry: AnimeListEntry = {
  animeId: anime.id, status: "WATCHING", progress: 1, score: 80, favorite: false,
  updatedAt: "2026-01-01T00:00:00.000Z", source: "local",
};
const baseline: AnimeListEntry = { ...localEntry, source: "yummyanime" };

function mockRepository() {
  return {
    getAll: vi.fn(async () => [{ anime, entry: localEntry, inLibrary: true }]),
    getSourceEntries: vi.fn(async () => [localEntry, baseline]),
    saveEntry: vi.fn(async () => undefined),
    saveSourceEntry: vi.fn(async () => undefined),
    saveSyncJournal: vi.fn(async () => undefined),
    updateSyncOperation: vi.fn(async () => undefined),
    updateSyncSession: vi.fn(async () => undefined),
  } as unknown as BrowserAnimeRepository & ReturnType<typeof makeRepositoryMocks>;
}
function makeRepositoryMocks() {
  return {
    getAll: vi.fn(), getSourceEntries: vi.fn(), saveEntry: vi.fn(), saveSourceEntry: vi.fn(),
    saveSyncJournal: vi.fn(), updateSyncOperation: vi.fn(), updateSyncSession: vi.fn(),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("YummyAnime bidirectional library sync", () => {
  it("previews remote changes against the last saved YummyAnime baseline", async () => {
    const repository = mockRepository();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      profile: {}, lists: [{ id: 0, name: "Watching" }],
      entries: [{
        anime_id: 77, title: "Example Anime", list_id: 0, progress: 3,
        score: 8, favorite: false, updated_at: "2026-01-02T00:00:00.000Z",
      }],
      count: 1,
    }), { status: 200 })));

    const preview = await prepareYummyAnimeLibrarySync(repository);
    expect(preview.matchedCount).toBe(1);
    expect(preview.plan.localUpdates).toHaveLength(1);
    expect(preview.plan.localUpdates[0]?.fields).toEqual(["progress"]);
    expect(preview.plan.localUpdates[0]?.entry.progress).toBe(3);
    expect(preview.plan.conflicts).toHaveLength(0);
  });

  it("keeps custom-list rows and plans local status, progress and rating writes when YummyAnime omits those fields", async () => {
    const localAnime: AnimeIdentity = { ...anime, externalIds: { yummyanime: "77" } };
    const oldBaseline: AnimeListEntry = { ...baseline, status: "WATCHING", progress: 1, score: 60, favorite: false };
    const changedLocal: AnimeListEntry = {
      ...localEntry, status: "COMPLETED", progress: 3, score: 90,
      updatedAt: "2026-01-03T00:00:00.000Z",
    };
    const repository = {
      getAll: vi.fn(async () => [{ anime: localAnime, entry: changedLocal, inLibrary: true }]),
      getSourceEntries: vi.fn(async () => [changedLocal, oldBaseline]),
      updateAnimeMetadata: vi.fn(async () => undefined),
    } as unknown as BrowserAnimeRepository;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/yummyanime/history")) return new Response(JSON.stringify({ entries: [] }), { status: 200 });
      return new Response(JSON.stringify({
        profile: {}, lists: [{ id: 99, name: "Моя пользовательская полка" }],
        entries: [{
          anime_id: 77, title: "Example Anime", list_id: 99,
          updated_at: "2026-01-02T00:00:00.000Z",
          anime: { id: 77, title: "Example Anime", remote_ids: { myanimelist_id: 12345 } },
        }],
        count: 1,
      }), { status: 200 });
    }));

    const preview = await prepareYummyAnimeLibrarySync(repository);
    expect(preview.matchedCount).toBe(1);
    expect(preview.plan.remoteUpdates).toHaveLength(1);
    expect(preview.plan.remoteUpdates[0]?.fields).toEqual(["status", "progress", "score"]);
  });

  it("automatically links YummyAnime IDs through a unique shared MAL ID", async () => {
    const localAnime: AnimeIdentity = {
      id: "local:crosswalk",
      titles: { english: "Sanka Re", synonyms: [] },
      externalIds: { myanimelist: "12345", anilist: "67890" },
      year: 2024,
      format: "TV",
    };
    const local: AnimeListEntry = { ...localEntry, animeId: localAnime.id };
    const updateAnimeMetadata = vi.fn(async () => undefined);
    const repository = {
      getAll: vi.fn(async () => [{ anime: localAnime, entry: local, inLibrary: true }]),
      getSourceEntries: vi.fn(async () => [local]),
      updateAnimeMetadata,
      saveEntry: vi.fn(async () => undefined),
      saveSourceEntry: vi.fn(async () => undefined),
      saveSyncJournal: vi.fn(async () => undefined),
      updateSyncOperation: vi.fn(async () => undefined),
      updateSyncSession: vi.fn(async () => undefined),
    } as unknown as BrowserAnimeRepository;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/yummyanime/history")) {
        return new Response(JSON.stringify({ entries: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({
        profile: {}, lists: [{ id: 0, name: "Watching" }],
        entries: [{
          anime_id: 77, title: "Sanka Re", list_id: 0, progress: 1,
          score: 8, favorite: false, updated_at: "2026-01-02T00:00:00.000Z",
          anime: { id: 77, title: "Sanka Re", remote_ids: { myanimelist_id: 12345, shikimori_id: 54321 } },
        }],
        count: 1,
      }), { status: 200 });
    }));

    const preview = await prepareYummyAnimeLibrarySync(repository);
    expect(preview.matchedCount).toBe(1);
    expect(preview.autoLinkedCount).toBe(1);
    expect(updateAnimeMetadata).toHaveBeenCalledWith("local:crosswalk", expect.objectContaining({
      externalIds: { myanimelist: "12345", anilist: "67890", shikimori: "54321", yummyanime: "77" },
    }));
  });

  it("does not auto-link split YummyAnime titles that share one MAL ID", async () => {
    const localAnime: AnimeIdentity = {
      id: "local:shared-mal",
      titles: { english: "Franchise Entry", synonyms: [] },
      externalIds: { myanimelist: "12345" },
      year: 2024,
      format: "TV",
    };
    const local: AnimeListEntry = { ...localEntry, animeId: localAnime.id };
    const repository = {
      getAll: vi.fn(async () => [{ anime: localAnime, entry: local, inLibrary: true }]),
      getSourceEntries: vi.fn(async () => [local]),
      updateAnimeMetadata: vi.fn(async () => undefined),
    } as unknown as BrowserAnimeRepository;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/yummyanime/history")) {
        return new Response(JSON.stringify({ entries: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({
        profile: {}, lists: [{ id: 0, name: "Watching" }],
        entries: [77, 78].map((id) => ({
          anime_id: id, title: "Franchise Entry " + id, list_id: 0, progress: 1,
          score: 8, favorite: false, updated_at: "2026-01-02T00:00:00.000Z",
          anime: { id, title: "Franchise Entry " + id, remote_ids: { myanimelist_id: 12345 } },
        })),
        count: 2,
      }), { status: 200 });
    }));

    const preview = await prepareYummyAnimeLibrarySync(repository);
    expect(preview.matchedCount).toBe(0);
    expect(preview.autoLinkedCount).toBe(0);
    expect(repository.updateAnimeMetadata).not.toHaveBeenCalled();
  });

  it("reads watched episode progress from YummyAnime player history", async () => {
    const repository = mockRepository();
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/yummyanime/history")) {
        return new Response(JSON.stringify({
          entries: [
            { anime_id: 77, title: "Example Anime", episode: 1, video_id: 701, date: 1767225600, end_time: 840, duration: 1440 },
            { anime_id: 77, title: "Example Anime", episode: 2, video_id: 702, date: 1767312000, end_time: 840, duration: 1440 },
          ],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        profile: {}, lists: [{ id: 0, name: "Watching" }],
        entries: [{
          anime_id: 77, title: "Example Anime", list_id: 0, progress: 1,
          score: 8, favorite: false, updated_at: "2026-01-01T00:00:00.000Z",
        }],
        count: 1,
      }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetcher);

    const preview = await prepareYummyAnimeLibrarySync(repository);
    expect(preview.plan.localUpdates).toHaveLength(1);
    expect(preview.plan.localUpdates[0]?.fields).toContain("progress");
    expect(preview.plan.localUpdates[0]?.entry.progress).toBe(2);
    expect(preview.remoteByAnimeId.get(anime.id)?.sourceMetadata).toEqual(expect.objectContaining({
      progressKnown: true,
      watchHistory: expect.objectContaining({ videoIds: ["701", "702"], lastPositionSeconds: 840, lastDurationSeconds: 1440 }),
    }));
    expect(fetcher).toHaveBeenNthCalledWith(2, expect.stringContaining("/api/yummyanime/history"), expect.any(Object));
  });

  it("applies remote-to-local changes to the provider source entry and journals the operation", async () => {
    const repository = mockRepository();
    const remoteEntry: AnimeListEntry = {
      ...baseline, progress: 3, updatedAt: "2026-01-02T00:00:00.000Z",
    };
    const preview: YummyAnimeLibrarySyncPreview = {
      plan: {
        provider: "yummyanime" as const,
        remoteUpdates: [],
        localUpdates: [{
          animeId: anime.id, externalId: "77", fields: ["progress"],
          entry: remoteEntry,
        }],
        conflicts: [], unmatchedRemote: [], unmatchedLocal: [], unchanged: 0, deletions: [],
      },
      matchedCount: 1, remoteOnlyCount: 0, localOnlyCount: 0,
      baselineByAnimeId: new Map([[anime.id, baseline]]),
      remoteByAnimeId: new Map([[anime.id, remoteEntry]]),
      animeById: new Map([[anime.id, anime]]),
    };

    const result = await applyYummyAnimeLibrarySync(repository, preview);
    expect(result.succeeded).toBe(1);
    expect(result.failed).toBe(0);
    expect(repository.saveEntry).toHaveBeenCalledWith(expect.objectContaining({
      animeId: anime.id, source: "local", progress: 3,
    }));
    expect(repository.saveSourceEntry).toHaveBeenCalledWith(expect.objectContaining({
      animeId: anime.id, source: "yummyanime", progress: 3,
    }));
    expect(repository.saveSyncJournal).toHaveBeenCalledOnce();
    expect(repository.updateSyncOperation).toHaveBeenCalledWith(
      expect.any(String), { status: "succeeded", attempts: 1 },
    );
    expect(repository.updateSyncSession).toHaveBeenCalledWith(
      result.sessionId, expect.objectContaining({ status: "succeeded", succeededCount: 1 }),
    );
  });

  it("pushes local progress through the verified YummyAnime video-ID endpoint", async () => {
    const repository = mockRepository();
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      ok: true, animeId: "77", previousProgress: 1, progress: 5, actions: [],
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    const preview: YummyAnimeLibrarySyncPreview = {
      plan: {
        provider: "yummyanime" as const,
        remoteUpdates: [{
          animeId: anime.id, externalId: "77", fields: ["progress"],
          entry: { ...baseline, progress: 5 },
        }],
        localUpdates: [], conflicts: [], unmatchedRemote: [], unmatchedLocal: [],
        unchanged: 0, deletions: [],
      },
      matchedCount: 1, remoteOnlyCount: 0, localOnlyCount: 0,
      baselineByAnimeId: new Map([[anime.id, baseline]]),
      remoteByAnimeId: new Map([[anime.id, baseline]]),
      animeById: new Map([[anime.id, anime]]),
    };

    const result = await applyYummyAnimeLibrarySync(repository, preview);
    expect(result.succeeded).toBe(1);
    expect(result.failed).toBe(0);
    expect(result.blockedProgress).toBe(0);
    expect(fetcher).toHaveBeenCalledWith("/api/yummyanime/progress/sync", expect.objectContaining({
      method: "POST",
    }));
  });

  it("keeps the local choice, writes it remotely and advances the provider baseline", async () => {
    const oldBaseline = { ...baseline, score: 70 };
    const changedLocal = { ...localEntry, score: 90, updatedAt: "2026-01-02T00:00:00.000Z" };
    const fetcher = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/yummyanime/lists")) {
        return new Response(JSON.stringify({
          profile: {}, lists: [{ id: 0, name: "Watching" }],
          entries: [{ anime_id: 77, title: "Example Anime", list_id: 0, progress: 1, score: 8, favorite: false, updated_at: "2026-01-02T00:00:00.000Z" }],
          count: 1,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetcher);
    const repository = {
      getAll: vi.fn(async () => [{ anime, entry: changedLocal, inLibrary: true }]),
      getSourceEntries: vi.fn(async () => [changedLocal, oldBaseline]),
      saveSourceEntry: vi.fn(async () => undefined),
      saveSyncJournal: vi.fn(async () => undefined),
      updateSyncOperation: vi.fn(async () => undefined),
      updateSyncSession: vi.fn(async () => undefined),
    } as unknown as BrowserAnimeRepository;
    const conflict = { animeId: anime.id, field: "score" as const, localValue: 90, remoteValue: 80, baselineValue: 70 };
    const preview: YummyAnimeLibrarySyncPreview = {
      plan: { provider: "yummyanime" as const, remoteUpdates: [], localUpdates: [], conflicts: [conflict], unmatchedRemote: [], unmatchedLocal: [], unchanged: 0, deletions: [] },
      matchedCount: 1, remoteOnlyCount: 0, localOnlyCount: 0,
      baselineByAnimeId: new Map([[anime.id, oldBaseline]]),
      remoteByAnimeId: new Map([[anime.id, { ...baseline, score: 80 }]]),
      animeById: new Map([[anime.id, anime]]),
    };
    const result = await resolveYummyAnimeLibraryConflict(repository, preview, conflict, "local");
    expect(result.choice).toBe("local");
    expect(fetcher.mock.calls.some(([url]) => String(url).includes("/api/yummyanime/rating"))).toBe(true);
    expect(repository.saveSourceEntry).toHaveBeenCalledWith(expect.objectContaining({ source: "yummyanime", score: 90 }));
    expect(repository.updateSyncOperation).toHaveBeenCalledWith(expect.any(String), { status: "succeeded", attempts: 1 });
  });

  it("resolves a remote choice by updating both local source and YummyAnime baseline", async () => {
    const remoteEntry = { ...baseline, progress: 4, updatedAt: "2026-01-02T00:00:00.000Z" };
    const changedLocal = { ...localEntry, progress: 2, updatedAt: "2026-01-02T00:00:00.000Z" };
    const repository = {
      getAll: vi.fn(async () => [{ anime, entry: changedLocal, inLibrary: true }]),
      getSourceEntries: vi.fn(async () => [changedLocal, baseline]),
      saveSourceEntry: vi.fn(async () => undefined),
      saveSyncJournal: vi.fn(async () => undefined),
      updateSyncOperation: vi.fn(async () => undefined),
      updateSyncSession: vi.fn(async () => undefined),
    } as unknown as BrowserAnimeRepository;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      profile: {}, lists: [{ id: 0, name: "Watching" }],
      entries: [{ anime_id: 77, title: "Example Anime", list_id: 0, progress: 4, score: 8, favorite: false, updated_at: remoteEntry.updatedAt }],
      count: 1,
    }), { status: 200 })));
    const conflict = { animeId: anime.id, field: "progress" as const, localValue: 2, remoteValue: 4, baselineValue: 1 };
    const preview: YummyAnimeLibrarySyncPreview = {
      plan: { provider: "yummyanime" as const, remoteUpdates: [], localUpdates: [], conflicts: [conflict], unmatchedRemote: [], unmatchedLocal: [], unchanged: 0, deletions: [] },
      matchedCount: 1, remoteOnlyCount: 0, localOnlyCount: 0,
      baselineByAnimeId: new Map([[anime.id, baseline]]), remoteByAnimeId: new Map([[anime.id, remoteEntry]]),
      animeById: new Map([[anime.id, anime]]),
    };
    const result = await resolveYummyAnimeLibraryConflict(repository, preview, conflict, "remote");
    expect(result.choice).toBe("remote");
    expect(repository.saveSourceEntry).toHaveBeenCalledWith(expect.objectContaining({ source: "local", progress: 4 }));
    expect(repository.saveSourceEntry).toHaveBeenCalledWith(expect.objectContaining({ source: "yummyanime", progress: 4 }));
    expect(repository.saveSyncJournal).toHaveBeenCalledOnce();
    expect(repository.updateSyncOperation).toHaveBeenCalledWith(expect.any(String), { status: "succeeded", attempts: 1 });
  });

  it("rejects a stale conflict preview before writing anything", async () => {
    const changedLocal = { ...localEntry, progress: 2, updatedAt: "2026-01-02T00:00:00.000Z" };
    const repository = {
      getAll: vi.fn(async () => [{ anime, entry: changedLocal, inLibrary: true }]),
      getSourceEntries: vi.fn(async () => [changedLocal, baseline]),
      saveSourceEntry: vi.fn(async () => undefined),
      saveSyncJournal: vi.fn(async () => undefined),
      updateSyncOperation: vi.fn(async () => undefined),
      updateSyncSession: vi.fn(async () => undefined),
    } as unknown as BrowserAnimeRepository;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      profile: {}, lists: [{ id: 0, name: "Watching" }],
      entries: [{ anime_id: 77, title: "Example Anime", list_id: 0, progress: 3, score: 8, favorite: false, updated_at: "2026-01-03T00:00:00.000Z" }],
      count: 1,
    }), { status: 200 })));
    const conflict = { animeId: anime.id, field: "progress" as const, localValue: 2, remoteValue: 4, baselineValue: 1 };
    const preview: YummyAnimeLibrarySyncPreview = {
      plan: { provider: "yummyanime" as const, remoteUpdates: [], localUpdates: [], conflicts: [conflict], unmatchedRemote: [], unmatchedLocal: [], unchanged: 0, deletions: [] },
      matchedCount: 1, remoteOnlyCount: 0, localOnlyCount: 0,
      baselineByAnimeId: new Map([[anime.id, baseline]]), remoteByAnimeId: new Map([[anime.id, { ...baseline, progress: 4 }]]),
      animeById: new Map([[anime.id, anime]]),
    };
    await expect(resolveYummyAnimeLibraryConflict(repository, preview, conflict, "remote")).rejects.toThrow("Конфликт изменился");
    expect(repository.saveSyncJournal).not.toHaveBeenCalled();
    expect(repository.saveSourceEntry).not.toHaveBeenCalled();
  });

  it("pushes a local progress conflict through the verified progress endpoint", async () => {
    const remoteEntry = { ...baseline, progress: 4, updatedAt: "2026-01-02T00:00:00.000Z" };
    const changedLocal = { ...localEntry, progress: 2, updatedAt: "2026-01-02T00:00:00.000Z" };
    const repository = {
      getAll: vi.fn(async () => [{ anime, entry: changedLocal, inLibrary: true }]),
      getSourceEntries: vi.fn(async () => [changedLocal, baseline]),
      saveSourceEntry: vi.fn(async () => undefined),
      saveSyncJournal: vi.fn(async () => undefined),
      updateSyncOperation: vi.fn(async () => undefined),
      updateSyncSession: vi.fn(async () => undefined),
    } as unknown as BrowserAnimeRepository;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      profile: {}, lists: [{ id: 0, name: "Watching" }],
      entries: [{ anime_id: 77, title: "Example Anime", list_id: 0, progress: 4, score: 8, favorite: false, updated_at: remoteEntry.updatedAt }],
      count: 1,
    }), { status: 200 })));
    const conflict = { animeId: anime.id, field: "progress" as const, localValue: 2, remoteValue: 4, baselineValue: 1 };
    const preview: YummyAnimeLibrarySyncPreview = {
      plan: { provider: "yummyanime" as const, remoteUpdates: [], localUpdates: [], conflicts: [conflict], unmatchedRemote: [], unmatchedLocal: [], unchanged: 0, deletions: [] },
      matchedCount: 1, remoteOnlyCount: 0, localOnlyCount: 0,
      baselineByAnimeId: new Map([[anime.id, baseline]]), remoteByAnimeId: new Map([[anime.id, remoteEntry]]),
      animeById: new Map([[anime.id, anime]]),
    };
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      profile: {}, lists: [{ id: 0, name: "Watching" }],
      entries: [{ anime_id: 77, title: "Example Anime", list_id: 0, progress: 4, score: 8, favorite: false, updated_at: remoteEntry.updatedAt }],
      count: 1,
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(resolveYummyAnimeLibraryConflict(repository, preview, conflict, "local")).resolves.toMatchObject({ choice: "local", field: "progress" });
    expect(fetcher).toHaveBeenCalledWith("/api/yummyanime/progress/sync", expect.objectContaining({ method: "POST" }));
    expect(repository.saveSyncJournal).toHaveBeenCalledOnce();
  });

  it("shares the same list-plus-history merge used by account import", async () => {
    const listEntry = { ...baseline, progress: 0, sourceMetadata: { yummyanimeListId: 0 } };
    const historyEntry = {
      ...baseline, progress: 2, updatedAt: "2026-01-02T00:00:00.000Z",
      sourceMetadata: { videoIds: ["702"], lastPositionSeconds: 840, lastDurationSeconds: 1440 },
    };
    const merged = mergeYummyAccountEntries([listEntry], {
      schemaVersion: 4, exportedAt: "2026-01-02T00:00:00.000Z",
      anime: [], entries: [historyEntry], sourceEntries: [historyEntry],
      conflictResolutions: [], animeRelations: [],
    });
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      animeId: anime.id, progress: 2,
      sourceMetadata: {
        yummyanimeListId: 0, progressKnown: true,
        watchHistory: { videoIds: ["702"], lastPositionSeconds: 840, lastDurationSeconds: 1440 },
      },
    });
  });

  it("keeps list synchronization available when player history endpoint fails", async () => {
    const repository = mockRepository();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/yummyanime/history")) {
        return new Response(JSON.stringify({ error: "Ошибка" }), { status: 502 });
      }
      return new Response(JSON.stringify({
        profile: {}, lists: [{ id: 0, name: "Watching" }],
        entries: [{
          anime_id: 77, title: "Example Anime", list_id: 0, progress: 0,
          score: 8, favorite: false, updated_at: "2026-01-02T00:00:00.000Z",
        }],
        count: 1,
      }), { status: 200 });
    }));
    const preview = await prepareYummyAnimeLibrarySync(repository);
    expect(preview.matchedCount).toBe(1);
    expect(preview.historyWarning).toContain("История просмотра YummyAnime недоступна");
    expect(preview.remoteByAnimeId.get(anime.id)?.progress).toBe(0);
    expect(preview.remoteByAnimeId.get(anime.id)?.sourceMetadata?.watchHistory).toBeUndefined();
  });

});
