import { describe, expect, it } from "vitest";
import type { AnimeIdentity, AnimeListEntry, AnimeSnapshotV4 } from "../src/core/types.js";
import { reconcileStreamingAccountSnapshot } from "../src/services/streaming-account-import.js";

function identity(id: string, externalIds: AnimeIdentity["externalIds"] = {}): AnimeIdentity {
  return {
    id,
    titles: { romaji: "Same Anime", synonyms: [] },
    externalIds,
    year: 2024,
    episodes: 12,
    genres: [],
    posterUrl: null,
    averageScore: null,
  };
}

function snapshot(anime: AnimeIdentity): AnimeSnapshotV4 {
  const entry: AnimeListEntry = {
    animeId: anime.id,
    status: "WATCHING",
    progress: 4,
    score: null,
    favorite: false,
    updatedAt: "2026-11-20T00:00:00.000Z",
    source: "yummyanime",
  };
  return {
    schemaVersion: 4,
    exportedAt: "2026-11-20T00:00:00.000Z",
    anime: [anime],
    entries: [entry],
    sourceEntries: [entry],
    conflictResolutions: [],
    animeRelations: [],
  };
}

describe("streaming account import reconciliation", () => {
  it("maps a YummyAnime record to an existing title only through an exact MAL ID", () => {
    const incoming = identity("yummyanime:456", { yummyanime: "456", myanimelist: "123" });
    const local = identity("local:1", { myanimelist: "123" });
    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local]);

    expect(result.anime).toHaveLength(1);
    expect(result.anime[0]?.id).toBe("local:1");
    expect(result.anime[0]?.externalIds).toMatchObject({ myanimelist: "123", yummyanime: "456" });
    expect(result.entries[0]?.animeId).toBe("local:1");
    expect(result.sourceEntries[0]?.animeId).toBe("local:1");
  });

  it("reconciles AnimeGO and AnixART snapshots through exact provider IDs", () => {
    for (const [service, externalId] of [["animego", "naruto-123"], ["anixart", "7360"]] as const) {
      const incoming = identity(service + ":" + externalId, { [service]: externalId });
      const local = identity("local:" + service, { [service]: externalId });
      const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local]);
      expect(result.anime).toHaveLength(1);
      expect(result.anime[0]?.id).toBe(local.id);
      expect(result.entries[0]?.animeId).toBe(local.id);
    }
  });

  it("replaces a root-only placeholder poster with a real incoming poster URL", () => {
    const incoming = identity("animego:123", { animego: "123" });
    incoming.posterUrl = "https://img.cdngos.com/posters/123.jpg";
    const local = identity("local:1", { animego: "123" });
    local.posterUrl = "https://cdngos.com";
    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local]);
    expect(result.anime[0]?.posterUrl).toBe("https://img.cdngos.com/posters/123.jpg");
  });

  it("does not merge matching titles when there is no shared external ID", () => {
    const incoming = identity("yummyanime:456", { yummyanime: "456" });
    const local = identity("local:1");
    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local]);

    expect(result.anime.map((anime) => anime.id)).toEqual(["yummyanime:456"]);
    expect(result.entries[0]?.animeId).toBe("yummyanime:456");
  });

  it("matches Anixart records to an existing title by exact alias, year and episode count", () => {
    const incoming = identity("anixart:7360", { anixart: "7360" });
    incoming.titles = { english: "Наруто", romaji: "Naruto", synonyms: ["ナルト"], };
    incoming.year = 2002;
    incoming.episodes = 220;
    const local = identity("mal:20", { myanimelist: "20" });
    local.titles = { english: "Naruto", romaji: "Naruto", synonyms: ["Наруто", "ナルト"] };
    local.year = 2002;
    local.episodes = 220;

    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local], "anixart");

    expect(result.anime).toHaveLength(1);
    expect(result.anime[0]?.id).toBe("mal:20");
    expect(result.anime[0]?.externalIds).toMatchObject({ anixart: "7360", myanimelist: "20" });
    expect(result.entries[0]?.animeId).toBe("mal:20");
    expect(result.sourceEntries[0]?.animeId).toBe("mal:20");
  });

  it("does not merge Anixart exact-title matches with conflicting years or episode counts", () => {
    const incoming = identity("anixart:7360", { anixart: "7360" });
    incoming.titles = { english: "Same Anime", synonyms: [] };
    incoming.year = 2024;
    incoming.episodes = 12;
    const differentYear = identity("mal:20", { myanimelist: "20" });
    differentYear.year = 2010;
    const differentEpisodes = identity("mal:21", { myanimelist: "21" });
    differentEpisodes.year = 2024;
    differentEpisodes.episodes = 24;

    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [differentYear, differentEpisodes], "anixart");

    expect(result.anime.map((anime) => anime.id)).toEqual(["anixart:7360"]);
  });

  it("leaves Anixart title matches separate when the exact title is ambiguous", () => {
    const incoming = identity("anixart:7360", { anixart: "7360" });
    const first = identity("mal:20", { myanimelist: "20" });
    const second = identity("anilist:20", { anilist: "20" });
    first.titles = { english: "Same Anime", synonyms: [] };
    second.titles = { english: "Same Anime", synonyms: [] };

    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [first, second], "anixart");

    expect(result.anime.map((anime) => anime.id)).toEqual(["anixart:7360"]);
  });

  it("leaves ambiguous exact-ID matches separate instead of choosing one duplicate", () => {
    const incoming = identity("yummyanime:456", { yummyanime: "456", myanimelist: "123" });
    const localA = identity("local:1", { myanimelist: "123" });
    const localB = identity("local:2", { myanimelist: "123" });
    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [localA, localB]);

    expect(result.anime.map((anime) => anime.id)).toEqual(["yummyanime:456"]);
    expect(result.entries[0]?.animeId).toBe("yummyanime:456");
  });
});
