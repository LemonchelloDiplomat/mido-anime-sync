import { describe, expect, it } from "vitest";
import { canAdvanceSyncBaseline, createBidirectionalSyncPlan, verifyProviderEntry } from "../src/core/bidirectional-sync.js";
import type { AnimeIdentity, AnimeListEntry, AnimeSnapshotV4 } from "../src/core/types.js";

function anime(id: string, mal = "10", al = "20"): AnimeIdentity {
  return {
    id,
    titles: { english: "Example anime", synonyms: [] },
    externalIds: { myanimelist: mal, anilist: al },
  };
}

function entry(animeId: string, source: "local" | "myanimelist" | "anilist" | "shikimori", updatedAt: string, overrides: Partial<AnimeListEntry> = {}): AnimeListEntry {
  return {
    animeId, source, status: "WATCHING", progress: 3, score: 80, favorite: false,
    updatedAt, ...overrides,
  };
}

function remoteSnapshot(animeItems: AnimeIdentity[], entries: AnimeListEntry[]): AnimeSnapshotV4 {
  return {
    schemaVersion: 4, exportedAt: "2026-11-17T00:00:00.000Z",
    anime: animeItems, entries, sourceEntries: entries,
    conflictResolutions: [], animeRelations: [],
  };
}

describe("bidirectional sync planner", () => {
  it("does not advance the baseline after partial writes", () => {
    expect(canAdvanceSyncBaseline(1, 0)).toBe(false);
  });

  it("does not advance the baseline while conflicts remain unresolved", () => {
    expect(canAdvanceSyncBaseline(0, 1)).toBe(false);
  });

  it("advances the baseline only after a clean, fully resolved sync", () => {
    expect(canAdvanceSyncBaseline(0, 0)).toBe(true);
  });

  it("sends a newer local entry to the remote service", () => {
    const localAnime = anime("local:10");
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: entry(localAnime.id, "local", "2026-11-17T10:00:00.000Z", { progress: 5 }) }],
      remoteSnapshot([anime("anilist:20")], [entry("anilist:20", "anilist", "2026-11-16T10:00:00.000Z")]),
      "mal",
    );
    expect(plan.remoteUpdates).toHaveLength(1);
    expect(plan.remoteUpdates[0]?.entry.progress).toBe(5);
    expect(plan.localUpdates).toHaveLength(0);
  });

  it("imports a newer remote entry into the local library", () => {
    const localAnime = anime("local:10");
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: entry(localAnime.id, "local", "2026-11-16T10:00:00.000Z") }],
      remoteSnapshot([anime("mal:10")], [entry("mal:10", "myanimelist", "2026-11-17T10:00:00.000Z", { progress: 7 })]),
      "mal",
    );
    expect(plan.localUpdates).toHaveLength(1);
    expect(plan.localUpdates[0]?.entry.progress).toBe(7);
    expect(plan.remoteUpdates).toHaveLength(0);
  });

  it("creates missing remote entries from local records", () => {
    const localAnime = anime("local:10");
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: entry(localAnime.id, "local", "2026-11-17T10:00:00.000Z") }],
      remoteSnapshot([], []),
      "mal",
    );
    expect(plan.remoteCreates).toHaveLength(1);
    expect(plan.remoteCreates[0]?.externalId).toBe("10");
  });

  it("does not recreate a remote entry that disappeared after a stored baseline", () => {
    const localAnime = anime("local:10");
    const baseline = entry(localAnime.id, "myanimelist", "2026-11-15T10:00:00.000Z");
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: entry(localAnime.id, "local", "2026-11-17T10:00:00.000Z"), baseline }],
      remoteSnapshot([], []),
      "mal",
    );
    expect(plan.remoteCreates).toHaveLength(0);
    expect(plan.remoteUpdates).toHaveLength(0);
  });

  it("imports remote-only entries into the local library", () => {
    const remoteAnime = anime("mal:10");
    const plan = createBidirectionalSyncPlan([], remoteSnapshot([remoteAnime], [entry(remoteAnime.id, "myanimelist", "2026-11-17T10:00:00.000Z")]), "mal");
    expect(plan.localCreates).toHaveLength(1);
    expect(plan.localCreates[0]?.anime.id).toBe("mal:10");
  });

  it("blocks the whole entry when timestamps are equal and values differ", () => {
    const localAnime = anime("local:10");
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: entry(localAnime.id, "local", "2026-11-17T10:00:00.000Z", { progress: 5 }) }],
      remoteSnapshot([anime("mal:10")], [entry("mal:10", "myanimelist", "2026-11-17T10:00:00.000Z", { progress: 7 })]),
      "mal",
    );
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.remoteUpdates).toHaveLength(0);
    expect(plan.localUpdates).toHaveLength(0);
  });

  it("blocks the whole entry when either timestamp is invalid", () => {
    const localAnime = anime("local:10");
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: entry(localAnime.id, "local", "not-a-date", { progress: 5 }) }],
      remoteSnapshot([anime("mal:10")], [entry("mal:10", "myanimelist", "2026-11-17T10:00:00.000Z")]),
      "mal",
    );
    expect(plan.conflicts[0]?.reason).toBe("unknown_order");
    expect(plan.remoteUpdates).toHaveLength(0);
  });

  it("does not sync AniList favorites to MAL", () => {
    const localAnime = anime("local:10");
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: entry(localAnime.id, "local", "2026-11-17T10:00:00.000Z", { favorite: true }) }],
      remoteSnapshot([anime("mal:10")], [entry("mal:10", "myanimelist", "2026-11-17T10:00:00.000Z", { favorite: false })]),
      "mal",
    );
    expect(plan.conflicts).toHaveLength(0);
    expect(plan.unchanged).toBe(1);
  });

  it("syncs AniList favorites as a supported field", () => {
    const localAnime = anime("local:10");
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: entry(localAnime.id, "local", "2026-11-17T10:00:00.000Z", { favorite: true }) }],
      remoteSnapshot([anime("anilist:20")], [entry("anilist:20", "anilist", "2026-11-16T10:00:00.000Z")]),
      "anilist",
    );
    expect(plan.remoteUpdates[0]?.entry.favorite).toBe(true);
  });

  it("merges independent local and remote field changes against a baseline", () => {
    const localAnime = anime("local:10");
    const baseline = entry(localAnime.id, "myanimelist", "2026-11-15T10:00:00.000Z");
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: entry(localAnime.id, "local", "2026-11-17T10:00:00.000Z", { status: "COMPLETED", progress: 3 }), baseline }],
      remoteSnapshot([anime("mal:10")], [entry("mal:10", "myanimelist", "2026-11-16T10:00:00.000Z", { progress: 9 })]),
      "mal",
    );
    expect(plan.conflicts).toHaveLength(0);
    expect(plan.remoteUpdates[0]?.entry.status).toBe("COMPLETED");
    expect(plan.remoteUpdates[0]?.entry.progress).toBe(9);
    expect(plan.localUpdates[0]?.entry.progress).toBe(9);
  });

  it("uses the newest timestamp when both sides changed the same field since the baseline", () => {
    const localAnime = anime("local:10");
    const baseline = entry(localAnime.id, "myanimelist", "2026-11-15T10:00:00.000Z", { progress: 3 });
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: entry(localAnime.id, "local", "2026-11-17T10:00:00.000Z", { progress: 5 }), baseline }],
      remoteSnapshot([anime("mal:10")], [entry("mal:10", "myanimelist", "2026-11-16T10:00:00.000Z", { progress: 7 })]),
      "mal",
    );
    expect(plan.conflicts).toHaveLength(0);
    expect(plan.remoteUpdates).toHaveLength(1);
    expect(plan.remoteUpdates[0]?.entry.progress).toBe(5);
    expect(plan.localUpdates).toHaveLength(0);
  });

  it("imports the remote value when the remote timestamp is newer and both sides changed", () => {
    const localAnime = anime("local:10");
    const baseline = entry(localAnime.id, "myanimelist", "2026-11-15T10:00:00.000Z", { progress: 3 });
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: entry(localAnime.id, "local", "2026-11-16T10:00:00.000Z", { progress: 5 }), baseline }],
      remoteSnapshot([anime("mal:10")], [entry("mal:10", "myanimelist", "2026-11-17T10:00:00.000Z", { progress: 7 })]),
      "mal",
    );
    expect(plan.conflicts).toHaveLength(0);
    expect(plan.localUpdates).toHaveLength(1);
    expect(plan.localUpdates[0]?.entry.progress).toBe(7);
    expect(plan.remoteUpdates).toHaveLength(0);
  });

  it("keeps equal-timestamp concurrent edits unresolved instead of guessing", () => {
    const localAnime = anime("local:10");
    const baseline = entry(localAnime.id, "myanimelist", "2026-11-15T10:00:00.000Z", { progress: 3 });
    const timestamp = "2026-11-17T10:00:00.000Z";
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: entry(localAnime.id, "local", timestamp, { progress: 5 }), baseline }],
      remoteSnapshot([anime("mal:10")], [entry("mal:10", "myanimelist", timestamp, { progress: 7 })]),
      "mal",
    );
    expect(plan.conflicts).toMatchObject([{ field: "progress", reason: "same_timestamp", baselineValue: 3 }]);
    expect(plan.localUpdates).toHaveLength(0);
    expect(plan.remoteUpdates).toHaveLength(0);
  });

  it("rejects duplicate external IDs instead of choosing an arbitrary match", () => {
    const first = anime("local:1");
    const second = anime("local:2");
    expect(() => createBidirectionalSyncPlan(
      [{ anime: first, entry: entry(first.id, "local", "2026-11-17T10:00:00.000Z") }, { anime: second, entry: entry(second.id, "local", "2026-11-17T10:00:00.000Z") }],
      remoteSnapshot([], []),
      "mal",
    )).toThrow(/несколько аниме имеют один внешний ID/);
  });
  it("does not repeatedly sync a local MAL score that rounds to the stored value", () => {
    const localAnime = anime("local:10");
    const baseline = entry(localAnime.id, "myanimelist", "2026-11-16T10:00:00.000Z", { score: 80 });
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: entry(localAnime.id, "local", "2026-11-17T10:00:00.000Z", { score: 84 }), baseline }],
      remoteSnapshot([anime("mal:10")], [entry("mal:10", "myanimelist", "2026-11-16T10:00:00.000Z", { score: 80 })]),
      "mal",
    );
    expect(plan.remoteUpdates).toHaveLength(0);
    expect(plan.localUpdates).toHaveLength(0);
    expect(plan.conflicts).toHaveLength(0);
    expect(plan.unchanged).toBe(1);
  });

  it("uses MAL score precision on the first sync without creating a false conflict", () => {
    const localAnime = anime("local:10");
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: entry(localAnime.id, "local", "2026-11-17T10:00:00.000Z", { score: 84 }) }],
      remoteSnapshot([anime("mal:10")], [entry("mal:10", "myanimelist", "2026-11-17T10:00:00.000Z", { score: 80 })]),
      "mal",
    );
    expect(plan.conflicts).toHaveLength(0);
    expect(plan.remoteUpdates).toHaveLength(0);
    expect(plan.localUpdates).toHaveLength(0);
    expect(plan.unchanged).toBe(1);
  });

  it("detects a real local MAL score change at the provider's precision", () => {
    const localAnime = anime("local:10");
    const baseline = entry(localAnime.id, "myanimelist", "2026-11-15T10:00:00.000Z", { score: 80 });
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: entry(localAnime.id, "local", "2026-11-17T10:00:00.000Z", { score: 86 }), baseline }],
      remoteSnapshot([anime("mal:10")], [entry("mal:10", "myanimelist", "2026-11-16T10:00:00.000Z", { score: 80 })]),
      "mal",
    );
    expect(plan.conflicts).toHaveLength(0);
    expect(plan.remoteUpdates).toHaveLength(1);
    expect(plan.remoteUpdates[0]?.entry.score).toBe(86);
  });

  it("imports a remote entry into an existing catalog anime without creating a duplicate", () => {
    const localAnime = anime("local:10");
    const remoteAnime = anime("mal:10");
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: undefined }],
      remoteSnapshot([remoteAnime], [entry(remoteAnime.id, "myanimelist", "2026-11-17T10:00:00.000Z", { progress: 6 })]),
      "mal",
    );
    expect(plan.localCreates).toHaveLength(0);
    expect(plan.localUpdates).toHaveLength(1);
    expect(plan.localUpdates[0]).toMatchObject({
      animeId: localAnime.id,
      entry: { animeId: localAnime.id, source: "myanimelist", progress: 6 },
    });
  });

});



describe("Shikimori bidirectional sync", () => {
  it("maps Shikimori IDs and imports remote-only entries", () => {
    const remoteAnime: AnimeIdentity = {
      id: "shikimori:41",
      titles: { romaji: "Example", synonyms: [] },
      externalIds: { shikimori: "41" },
    };
    const remoteEntry: AnimeListEntry = {
      animeId: remoteAnime.id,
      source: "shikimori",
      status: "WATCHING",
      progress: 4,
      score: 80,
      favorite: false,
      updatedAt: "2026-11-17T10:00:00.000Z",
      sourceMetadata: { shikimoriRateId: 901 },
    };
    const plan = createBidirectionalSyncPlan([], remoteSnapshot([remoteAnime], [remoteEntry]), "shikimori");

    expect(plan.localCreates).toHaveLength(1);
    expect(plan.localCreates[0]?.anime.externalIds.shikimori).toBe("41");
    expect(plan.localCreates[0]?.entry.source).toBe("shikimori");
  });

  it("keeps the Shikimori source when attaching a remote list entry to an existing catalog anime", () => {
    const localAnime: AnimeIdentity = {
      id: "catalog:41",
      titles: { romaji: "Example", synonyms: [] },
      externalIds: { shikimori: "41" },
    };
    const remoteAnime: AnimeIdentity = {
      id: "shikimori:41",
      titles: { romaji: "Example", synonyms: [] },
      externalIds: { shikimori: "41" },
    };
    const remoteEntry: AnimeListEntry = {
      animeId: remoteAnime.id,
      source: "shikimori",
      status: "WATCHING",
      progress: 4,
      score: 80,
      favorite: false,
      updatedAt: "2026-11-17T10:00:00.000Z",
      sourceMetadata: { shikimoriRateId: 901 },
    };
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: undefined }],
      remoteSnapshot([remoteAnime], [remoteEntry]),
      "shikimori",
    );

    expect(plan.localCreates).toHaveLength(0);
    expect(plan.localUpdates).toHaveLength(1);
    expect(plan.localUpdates[0]?.entry).toMatchObject({
      animeId: localAnime.id,
      source: "shikimori",
      sourceMetadata: { shikimoriRateId: 901 },
    });
  });

  it("uses the ten-point score precision and does not sync favorites", () => {
    const localAnime: AnimeIdentity = {
      id: "local:41",
      titles: { romaji: "Example", synonyms: [] },
      externalIds: { shikimori: "41" },
    };
    const localEntry: AnimeListEntry = {
      animeId: localAnime.id,
      source: "local",
      status: "WATCHING",
      progress: 4,
      score: 84,
      favorite: true,
      updatedAt: "2026-11-17T10:00:00.000Z",
    };
    const remoteAnime: AnimeIdentity = {
      ...localAnime,
      id: "shikimori:41",
    };
    const remoteEntry: AnimeListEntry = {
      ...localEntry,
      animeId: remoteAnime.id,
      source: "shikimori",
      score: 80,
      favorite: false,
      sourceMetadata: { shikimoriRateId: 901 },
    };
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: localEntry }],
      remoteSnapshot([remoteAnime], [remoteEntry]),
      "shikimori",
    );

    expect(plan.conflicts).toHaveLength(0);
    expect(plan.remoteUpdates).toHaveLength(0);
    expect(plan.localUpdates).toHaveLength(0);
    expect(plan.unchanged).toBe(1);
  });
});


describe("shared metadata bidirectional sync", () => {
  it("propagates a local-only rewatch count change to the provider", () => {
    const localAnime = anime("local:rewatch");
    const baseline = entry(localAnime.id, "myanimelist", "2026-11-15T10:00:00.000Z", {
      sharedMetadata: { rewatchCount: 1, startedAt: "2025-01-01" },
    });
    const localEntry = entry(localAnime.id, "local", "2026-11-17T10:00:00.000Z", {
      sharedMetadata: { rewatchCount: 3, startedAt: "2025-01-01" },
    });
    const remoteEntry = entry("mal:rewatch", "myanimelist", "2026-11-16T10:00:00.000Z", {
      sharedMetadata: { rewatchCount: 1, startedAt: "2025-01-01" },
    });
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: localEntry, baseline }],
      remoteSnapshot([anime("mal:rewatch")], [remoteEntry]),
      "mal",
    );

    expect(plan.conflicts).toHaveLength(0);
    expect(plan.remoteUpdates).toHaveLength(1);
    expect(plan.remoteUpdates[0]?.entry.sharedMetadata?.rewatchCount).toBe(3);
  });

  it("imports a remote-only completion date change into the local entry", () => {
    const localAnime = anime("local:date");
    const baseline = entry(localAnime.id, "anilist", "2026-11-15T10:00:00.000Z", {
      sharedMetadata: { rewatchCount: 0, completedAt: "2025-01-01" },
    });
    const localEntry = entry(localAnime.id, "local", "2026-11-16T10:00:00.000Z", {
      sharedMetadata: { rewatchCount: 0, completedAt: "2025-01-01" },
    });
    const remoteEntry = entry("anilist:date", "anilist", "2026-11-17T10:00:00.000Z", {
      sharedMetadata: { rewatchCount: 0, completedAt: "2025-02-01" },
    });
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: localEntry, baseline }],
      remoteSnapshot([anime("anilist:date")], [remoteEntry]),
      "anilist",
    );

    expect(plan.conflicts).toHaveLength(0);
    expect(plan.localUpdates).toHaveLength(1);
    expect(plan.localUpdates[0]?.entry.sharedMetadata?.completedAt).toBe("2025-02-01");
  });

  it("uses last-modified-wins for concurrent changes to shared metadata", () => {
    const localAnime = anime("local:conflict");
    const baseline = entry(localAnime.id, "myanimelist", "2026-11-15T10:00:00.000Z", {
      sharedMetadata: { rewatchCount: 1 },
    });
    const localEntry = entry(localAnime.id, "local", "2026-11-17T10:00:00.000Z", {
      sharedMetadata: { rewatchCount: 2 },
    });
    const remoteEntry = entry("mal:conflict", "myanimelist", "2026-11-16T10:00:00.000Z", {
      sharedMetadata: { rewatchCount: 4 },
    });
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: localEntry, baseline }],
      remoteSnapshot([anime("mal:conflict")], [remoteEntry]),
      "mal",
    );

    expect(plan.conflicts).toHaveLength(0);
    expect(plan.remoteUpdates).toHaveLength(1);
    expect(plan.remoteUpdates[0]?.entry.sharedMetadata?.rewatchCount).toBe(2);
    expect(plan.localUpdates).toHaveLength(0);
  });

  it("does not treat unsupported Shikimori dates as sync conflicts", () => {
    const localAnime: AnimeIdentity = {
      id: "local:shiki",
      titles: { english: "Example anime", synonyms: [] },
      externalIds: { shikimori: "41" },
    };
    const remoteAnime: AnimeIdentity = {
      ...localAnime,
      id: "shikimori:shiki",
    };
    const baseline = entry(localAnime.id, "shikimori", "2026-11-15T10:00:00.000Z", {
      sharedMetadata: { rewatchCount: 1 },
    });
    const localEntry = entry(localAnime.id, "local", "2026-11-17T10:00:00.000Z", {
      sharedMetadata: { rewatchCount: 1, startedAt: "2025-01-01" },
    });
    const remoteEntry = entry("shikimori:shiki", "shikimori", "2026-11-16T10:00:00.000Z", {
      sharedMetadata: { rewatchCount: 1, completedAt: "2025-02-01" },
    });
    const plan = createBidirectionalSyncPlan(
      [{ anime: localAnime, entry: localEntry, baseline }],
      remoteSnapshot([remoteAnime], [remoteEntry]),
      "shikimori",
    );

    expect(plan.conflicts).toHaveLength(0);
    expect(plan.remoteUpdates).toHaveLength(0);
    expect(plan.localUpdates).toHaveLength(0);
    expect(plan.unchanged).toBe(1);
  });
});


describe("provider write read-back verification", () => {
  it("compares MAL scores at the provider's ten-point precision", () => {
    const expected = entry("anime-1", "local", "2026-11-15T10:00:00.000Z", { score: 85 });
    const actual = entry("anime-1", "myanimelist", "2026-11-15T10:00:01.000Z", { score: 90 });
    expect(verifyProviderEntry("mal", expected, actual)).toEqual([]);
  });

  it("reports mismatched status, progress and score after a successful HTTP response", () => {
    const expected = entry("anime-1", "local", "2026-11-15T10:00:00.000Z", {
      status: "COMPLETED", progress: 12, score: 90,
    });
    const actual = entry("anime-1", "myanimelist", "2026-11-15T10:00:01.000Z", {
      status: "WATCHING", progress: 8, score: 70,
    });
    expect(verifyProviderEntry("mal", expected, actual)).toEqual([
      "status: expected COMPLETED, received WATCHING",
      "progress: expected 12, received 8",
      "score: expected 90, received 70",
    ]);
  });

  it("verifies AniList favorites but does not require unsupported MAL favorites", () => {
    const expected = entry("anime-1", "local", "2026-11-15T10:00:00.000Z", { favorite: true });
    const actual = entry("anime-1", "anilist", "2026-11-15T10:00:01.000Z", { favorite: false });
    expect(verifyProviderEntry("anilist", expected, actual)).toContain("favorite: expected true, received false");
    expect(verifyProviderEntry("mal", expected, actual)).toEqual([]);
  });
});

