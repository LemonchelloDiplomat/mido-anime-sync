import { describe, expect, it } from "vitest";
import type { AnimeIdentity, AnimeListEntry } from "../src/core/types.js";
import { buildYummySyncWritePlan } from "../src/services/yummyanime-sync-plan.js";

function anime(id: string, externalId?: string): AnimeIdentity {
  return { id, titles: { english: "Example " + id, synonyms: [] }, externalIds: externalId ? { yummyanime: externalId } : {} };
}
function entry(id: string, favorite: boolean, listId?: string): AnimeListEntry {
  return {
    animeId: id, source: "local", status: "WATCHING", progress: 4, score: 80,
    favorite, updatedAt: "2026-12-12T00:00:00.000Z",
  };
}
function remote(id: string, favorite: boolean, listId: string): { anime: AnimeIdentity; entry: AnimeListEntry } {
  return {
    anime: anime("remote:" + id, id),
    entry: {
      ...entry("remote:" + id, favorite),
      source: "yummyanime",
      sourceMetadata: { favoriteKnown: true, yummyanimeListId: listId },
    },
  };
}

describe("YummyAnime write planning", () => {
  it("writes only changed mapped statuses and changed favorite values", () => {
    const localAnime = anime("local:1", "1");
    const localEntry = { ...entry(localAnime.id, false), status: "COMPLETED" as const };
    const plan = buildYummySyncWritePlan(
      [{ anime: localAnime, entry: localEntry }],
      [remote("1", true, "0")],
      { COMPLETED: 2 },
    );
    expect(plan.operations).toEqual([
      { externalId: "1", kind: "list", listId: 2, animeId: "local:1", title: "Example local:1" },
      { externalId: "1", kind: "favorite", favorite: false, animeId: "local:1", title: "Example local:1" },
    ]);
  });

  it("does not send unmapped statuses or interpret unknown favorite as false", () => {
    const localAnime = anime("local:1", "1");
    const localEntry = { ...entry(localAnime.id, false), status: "WATCHING" as const };
    const unknownRemote = remote("1", false, "0");
    unknownRemote.entry.sourceMetadata = { favoriteKnown: false, yummyanimeListId: "0" };
    const plan = buildYummySyncWritePlan([{ anime: localAnime, entry: localEntry }], [unknownRemote], {});
    expect(plan.operations).toEqual([]);
    expect(plan.unmappedStatuses).toEqual(["WATCHING"]);
  });

  it("adds a local favorite when the title is not yet present remotely", () => {
    const localAnime = anime("local:1", "1");
    const plan = buildYummySyncWritePlan(
      [{ anime: localAnime, entry: entry(localAnime.id, true) }],
      [],
      {},
    );
    expect(plan.operations).toEqual([
      { externalId: "1", kind: "favorite", favorite: true, animeId: "local:1", title: "Example local:1" },
    ]);
  });

  it("skips duplicate local external IDs and rejects duplicate remote IDs", () => {
    const first = anime("local:1", "1");
    const second = anime("local:2", "1");
    const plan = buildYummySyncWritePlan([
      { anime: first, entry: entry(first.id, true) },
      { anime: second, entry: entry(second.id, false) },
    ], [], {});
    expect(plan.duplicateExternalIds).toEqual(["1"]);
    expect(plan.operations).toHaveLength(0);
    expect(() => buildYummySyncWritePlan(
      [{ anime: first, entry: entry(first.id, true) }],
      [remote("1", false, "0"), remote("1", true, "1")],
      {},
    )).toThrow(/duplicate account ID/i);
  });
});
