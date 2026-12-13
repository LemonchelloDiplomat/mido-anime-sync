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

  it("prioritizes a unique external-ID claim over a weaker title claim to the same target", () => {
    const exactIdIncoming = identity("anixart:9101", { anixart: "9101", myanimelist: "123" });
    const titleOnlyIncoming = identity("anixart:9102", { anixart: "9102" });
    const local = identity("local:1", { myanimelist: "123" });
    for (const item of [exactIdIncoming, titleOnlyIncoming, local]) {
      item.titles = { english: "Same Anime", synonyms: [] };
      item.year = null;
      item.episodes = 12;
    }

    const first = snapshot(exactIdIncoming);
    const second = snapshot(titleOnlyIncoming);
    const imported: AnimeSnapshotV4 = {
      ...first,
      anime: [...first.anime, ...second.anime],
      entries: [...first.entries, ...second.entries],
      sourceEntries: [...first.sourceEntries, ...second.sourceEntries],
    };

    const result = reconcileStreamingAccountSnapshot(imported, [local]);

    expect(result.anime.map((anime) => anime.id).sort()).toEqual(["anixart:9102", "local:1"]);
    expect(result.anime.find((anime) => anime.id === "local:1")?.externalIds).toMatchObject({
      myanimelist: "123",
      anixart: "9101",
    });
    expect(result.entries.map((entry) => entry.animeId).sort()).toEqual(["anixart:9102", "local:1"]);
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

  it("enriches an existing AnimeGO identity with Anixart metadata without losing local metadata", () => {
    const incoming = identity("anixart:9101", { anixart: "9101" });
    incoming.titles = { english: "91 день", romaji: "91 Days", synonyms: ["91 Days: Anixart"] };
    incoming.year = 2016;
    incoming.format = "TV";
    incoming.synopsis = "Описание из Anixart";
    incoming.startDate = "2016-07-09";
    incoming.genres = ["Драма", "Криминал"];
    incoming.studios = [{ name: "Madhouse" }];
    incoming.providerScores = {
      anixart: { averageScore: { value: 4.2, scale: 5, normalizedValue: 84, kind: "average", voteCount: 1200 } },
    };
    incoming.providerMetadata = { anixart: { category: "Сериал", statusId: 2 } };

    const local = identity("animego:91", { animego: "91" });
    local.titles = { english: "91 день", romaji: "91 Days", synonyms: ["91 Days"] };
    local.year = 2016;
    local.format = "TV";
    local.synopsis = null;
    local.genres = ["Драма"];
    local.studios = [{ name: "Madhouse" }];
    local.providerScores = {
      animego: { averageScore: { value: 8.1, scale: 10, normalizedValue: 81, kind: "average", voteCount: 500 } },
    };
    const imported = snapshot(incoming);
    imported.sourceEntries[0] = { ...imported.sourceEntries[0]!, source: "anixart" };

    const result = reconcileStreamingAccountSnapshot(imported, [local]);
    expect(result.anime).toHaveLength(1);
    expect(result.anime[0]?.id).toBe("animego:91");
    expect(result.anime[0]?.externalIds).toMatchObject({ animego: "91", anixart: "9101" });
    expect(result.anime[0]?.synopsis).toBe("Описание из Anixart");
    expect(result.anime[0]?.genres).toEqual(expect.arrayContaining(["Драма", "Криминал"]));
    expect(result.anime[0]?.providerScores).toMatchObject({
      animego: { averageScore: { value: 8.1, scale: 10 } },
      anixart: { averageScore: { value: 4.2, scale: 5, voteCount: 1200 } },
    });
    expect(result.anime[0]?.providerMetadata?.anixart).toMatchObject({ category: "Сериал", statusId: 2 });
    expect(result.sourceEntries[0]?.animeId).toBe("animego:91");
  });

  it("replaces a root-only placeholder poster with a real incoming poster URL", () => {
    const incoming = identity("animego:123", { animego: "123" });
    incoming.posterUrl = "https://img.cdngos.com/posters/123.jpg";
    incoming.posterSource = "AnimeGO";
    const local = identity("local:1", { animego: "123" });
    local.posterUrl = "https://cdngos.com";
    local.posterSource = "Legacy";
    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local]);
    expect(result.anime[0]?.posterUrl).toBe("https://img.cdngos.com/posters/123.jpg");
    expect(result.anime[0]?.posterSource).toBe("AnimeGO");
  });

  it("does not merge title-only matches when year and episode totals are unknown", () => {
    const incoming = identity("yummyanime:456", { yummyanime: "456" });
    const local = identity("local:1");
    incoming.year = null;
    local.year = null;
    incoming.episodes = null;
    local.episodes = null;
    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local]);

    expect(result.anime.map((anime) => anime.id)).toEqual(["yummyanime:456"]);
    expect(result.entries[0]?.animeId).toBe("yummyanime:456");
  });

  it("does not auto-merge exact-title matches based only on equal positive episode totals", () => {
    const incoming = identity("anixart:9101", { anixart: "9101" });
    const local = identity("animego:91", { animego: "91" });
    incoming.titles = { english: "91 день", romaji: "91 Days", synonyms: [] };
    local.titles = { english: "91 день", romaji: "91 Days", synonyms: [] };
    incoming.year = null;
    local.year = null;
    delete incoming.format;
    delete local.format;
    incoming.episodes = 12;
    local.episodes = 12;
    const imported = snapshot(incoming);
    imported.sourceEntries[0] = { ...imported.sourceEntries[0]!, source: "anixart" };

    const result = reconcileStreamingAccountSnapshot(imported, [local]);

    expect(result.anime.map((anime) => anime.id)).toEqual(["anixart:9101"]);
    expect(result.anime[0]?.externalIds).toEqual({ anixart: "9101" });
    expect(result.sourceEntries[0]?.animeId).toBe("anixart:9101");
  });

  it("does not merge exact-title matches when episode totals differ and year is unknown", () => {
    const incoming = identity("anixart:9101", { anixart: "9101" });
    const local = identity("animego:91", { animego: "91" });
    incoming.year = null;
    local.year = null;
    incoming.episodes = 24;
    local.episodes = 12;
    incoming.titles = { english: "Same Anime", synonyms: [] };
    local.titles = { english: "Same Anime", synonyms: [] };
    const imported = snapshot(incoming);
    imported.sourceEntries[0] = { ...imported.sourceEntries[0]!, source: "anixart" };

    const result = reconcileStreamingAccountSnapshot(imported, [local]);

    expect(result.anime.map((anime) => anime.id)).toEqual(["anixart:9101"]);
  });

  it("does not treat a matching year alone as proof when format is unknown and episode totals differ", () => {
    const incoming = identity("anixart:9101", { anixart: "9101" });
    const local = identity("animego:91", { animego: "91" });
    incoming.year = 2016;
    local.year = 2016;
    delete incoming.format;
    delete local.format;
    incoming.episodes = 24;
    local.episodes = 12;
    incoming.titles = { english: "Same Anime", synonyms: [] };
    local.titles = { english: "Same Anime", synonyms: [] };
    const imported = snapshot(incoming);
    imported.sourceEntries[0] = { ...imported.sourceEntries[0]!, source: "anixart" };

    const result = reconcileStreamingAccountSnapshot(imported, [local]);

    expect(result.anime.map((anime) => anime.id)).toEqual(["anixart:9101"]);
  });

  it("allows matching year and format to corroborate provider-dependent episode totals", () => {
    const incoming = identity("anixart:9101", { anixart: "9101" });
    const local = identity("animego:91", { animego: "91" });
    incoming.year = 2016;
    local.year = 2016;
    incoming.format = "TV";
    local.format = "TV";
    incoming.episodes = 120;
    local.episodes = 24;
    incoming.titles = { english: "Same Anime", synonyms: [] };
    local.titles = { english: "Same Anime", synonyms: [] };
    const imported = snapshot(incoming);
    imported.sourceEntries[0] = { ...imported.sourceEntries[0]!, source: "anixart" };

    const result = reconcileStreamingAccountSnapshot(imported, [local]);

    expect(result.anime).toHaveLength(1);
    expect(result.anime[0]?.id).toBe("animego:91");
    expect(result.anime[0]?.externalIds).toMatchObject({ animego: "91", anixart: "9101" });
  });

  it("keeps explicitly different seasons separate even when title and episode totals match", () => {
    const incoming = identity("anixart:9101", { anixart: "9101" });
    const local = identity("animego:91", { animego: "91" });
    incoming.year = null;
    local.year = null;
    incoming.format = "TV";
    local.format = "TV";
    incoming.episodes = 12;
    local.episodes = 12;
    incoming.titles = { english: "Same Anime Season 2", synonyms: [] };
    local.titles = { english: "Same Anime Season 1", synonyms: [] };
    const imported = snapshot(incoming);
    imported.sourceEntries[0] = { ...imported.sourceEntries[0]!, source: "anixart" };

    const result = reconcileStreamingAccountSnapshot(imported, [local]);

    expect(result.anime.map((anime) => anime.id)).toEqual(["anixart:9101"]);
  });

  it("does not merge exact-title matches with conflicting known formats", () => {
    const incoming = identity("anixart:9101", { anixart: "9101" });
    const local = identity("animego:91", { animego: "91" });
    incoming.year = null;
    local.year = null;
    incoming.format = "MOVIE";
    local.format = "TV";
    incoming.titles = { english: "Same Anime", synonyms: [] };
    local.titles = { english: "Same Anime", synonyms: [] };
    const imported = snapshot(incoming);
    imported.sourceEntries[0] = { ...imported.sourceEntries[0]!, source: "anixart" };

    const result = reconcileStreamingAccountSnapshot(imported, [local]);

    expect(result.anime.map((anime) => anime.id)).toEqual(["anixart:9101"]);
  });

  it("keeps reverse-import records separate when only equal episode totals support the title match", () => {
    const incoming = identity("animego:91", { animego: "91" });
    const local = identity("anixart:9101", { anixart: "9101" });
    incoming.titles = { english: "91 Days", synonyms: [] };
    local.titles = { english: "91 Days", synonyms: [] };
    incoming.year = null;
    local.year = null;
    incoming.episodes = 12;
    local.episodes = 12;
    const imported = snapshot(incoming);
    imported.sourceEntries[0] = { ...imported.sourceEntries[0]!, source: "animego" };

    const result = reconcileStreamingAccountSnapshot(imported, [local]);

    expect(result.anime.map((anime) => anime.id)).toEqual(["animego:91"]);
    expect(result.anime[0]?.externalIds).toEqual({ animego: "91" });
    expect(result.sourceEntries[0]?.animeId).toBe("animego:91");
  });

  it("leaves ambiguous exact-ID matches separate instead of choosing one duplicate", () => {
    const incoming = identity("yummyanime:456", { yummyanime: "456", myanimelist: "123" });
    const localA = identity("local:1", { myanimelist: "123" });
    const localB = identity("local:2", { myanimelist: "123" });
    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [localA, localB]);

    expect(result.anime.map((anime) => anime.id)).toEqual(["yummyanime:456"]);
    expect(result.entries[0]?.animeId).toBe("yummyanime:456");
  });
  it("maps Anixart to the single exact-title and same-year local record", () => {
    const incoming = identity("anixart:9101", { anixart: "9101" });
    incoming.titles = { english: "91 день", romaji: "91 Days", synonyms: [] };
    incoming.year = 2016;
    incoming.format = "TV";
    const local = identity("animego:91", { animego: "91" });
    local.titles = { english: "91 день", romaji: "91 Days", synonyms: [] };
    local.year = 2016;
    local.format = "TV";
    incoming.episodes = 12;
    local.episodes = 24;

    const imported = snapshot(incoming);
    imported.sourceEntries[0] = { ...imported.sourceEntries[0]!, source: "anixart" };
    const result = reconcileStreamingAccountSnapshot(imported, [local]);

    expect(result.anime).toHaveLength(1);
    expect(result.anime[0]?.id).toBe("animego:91");
    expect(result.anime[0]?.externalIds).toMatchObject({ animego: "91", anixart: "9101" });
    expect(result.sourceEntries[0]?.animeId).toBe("animego:91");
  });

  it("does not title-match across different known release years", () => {
    const incoming = identity("anixart:9101", { anixart: "9101" });
    incoming.titles = { english: "91 день", romaji: "91 Days", synonyms: [] };
    incoming.year = 2017;
    const local = identity("animego:91", { animego: "91" });
    local.titles = { english: "91 день", romaji: "91 Days", synonyms: [] };
    local.year = 2016;

    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local]);
    expect(result.anime.map((anime) => anime.id)).toEqual(["anixart:9101"]);
  });

  it("does not title-match when multiple local records are equally eligible", () => {
    const incoming = identity("anixart:9101", { anixart: "9101" });
    incoming.year = 2016;
    const localA = identity("animego:91", { animego: "91" });
    const localB = identity("local:91", { myanimelist: "91" });
    for (const local of [localA, localB]) {
      local.year = 2016;
      local.titles = { english: "91 Days", synonyms: [] };
    }
    incoming.titles = { english: "91 Days", synonyms: [] };

    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [localA, localB]);
    expect(result.anime.map((anime) => anime.id)).toEqual(["anixart:9101"]);
  });

  it("does not title-match when external IDs from the same provider conflict", () => {
    const incoming = identity("anixart:9101", { anixart: "9101", myanimelist: "999" });
    incoming.year = 2016;
    incoming.titles = { english: "91 Days", synonyms: [] };
    const local = identity("animego:91", { animego: "91", myanimelist: "123" });
    local.year = 2016;
    local.titles = { english: "91 Days", synonyms: [] };

    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local]);
    expect(result.anime.map((anime) => anime.id)).toEqual(["anixart:9101"]);
  });


  it("keeps complete metadata when multiple imported rows converge on one local ID", () => {
    const sameId = identity("local:1");
    sameId.externalIds = {};
    sameId.genres = ["Drama"];
    sameId.providerMetadata = { myanimelist: { imported: true } };

    const linked = identity("anixart:9101", { animego: "91", anixart: "9101" });
    linked.genres = ["Mystery"];
    linked.staff = [{ name: "Aoi Director", role: "Director" }];
    linked.tags = [{ name: "Psychological", category: "Theme" }];
    linked.providerScores = {
      anixart: { averageScore: { value: 4.2, scale: 5, normalizedValue: 84, kind: "average", voteCount: 1200 } },
    };
    linked.providerMetadata = { anixart: { category: "TV", statusId: 2 } };

    const imported = snapshot(sameId);
    const linkedSnapshot = snapshot(linked);
    imported.anime.push(...linkedSnapshot.anime);
    imported.entries.push(...linkedSnapshot.entries);
    imported.sourceEntries.push(...linkedSnapshot.sourceEntries);
    imported.sourceEntries[1] = { ...imported.sourceEntries[1]!, source: "anixart" };

    const local = identity("local:1", { animego: "91" });
    local.genres = ["Action"];
    const result = reconcileStreamingAccountSnapshot(imported, [local]);

    expect(result.anime).toHaveLength(1);
    const merged = result.anime[0]!;
    expect(merged.id).toBe("local:1");
    expect(merged.externalIds).toMatchObject({ animego: "91", anixart: "9101" });
    expect(merged.genres).toEqual(expect.arrayContaining(["Action", "Drama", "Mystery"]));
    expect(merged.staff).toEqual([{ name: "Aoi Director", role: "Director" }]);
    expect(merged.tags).toEqual([{ name: "Psychological", category: "Theme" }]);
    expect(merged.providerScores?.anixart?.averageScore).toMatchObject({ value: 4.2, scale: 5 });
    expect(merged.providerMetadata).toMatchObject({
      myanimelist: { imported: true },
      anixart: { category: "TV", statusId: 2 },
    });
    expect(result.entries.map((entry) => entry.animeId)).toEqual(["local:1", "local:1"]);
    expect(result.sourceEntries.map((entry) => entry.animeId)).toEqual(["local:1", "local:1"]);
  });
});
