import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { openDB } from "idb";
import {
  reconcileAnimeGoEntry,
  resolveAnimeGoRemoteValues,
  saveAnimeGoBaseline,
} from "../src/services/animego-sync-state.js";

const DATABASE_NAME = "mido-anime-sync-animego-state";

async function resetState() {
  const db = await openDB(DATABASE_NAME, 1, {
    upgrade(database) {
      if (!database.objectStoreNames.contains("baselines")) {
        database.createObjectStore("baselines", { keyPath: "externalId" });
      }
      if (!database.objectStoreNames.contains("conflicts")) {
        database.createObjectStore("conflicts", { keyPath: "id" });
      }
    },
  });
  await db.clear("baselines");
  await db.clear("conflicts");
  db.close();
}

const base = {
  externalId: "123",
  animeId: "local:123",
  title: "Example anime",
  titleUrl: "https://animego.me/anime/example-123",
};

const remote = { status: "WATCHING" as const, progress: 3, score: 70 };
const local = { status: "WATCHING" as const, progress: 5, score: 70 };

afterEach(resetState);

describe("AnimeGO account snapshot field presence", () => {
  it("uses the last confirmed baseline for omitted progress and score", () => {
    const values = resolveAnimeGoRemoteValues({
      remote: { status: "WATCHING", progress: 0, score: null },
      known: { progress: false, score: false },
      baseline: {
        externalId: "123",
        status: "WATCHING",
        progress: 8,
        score: null,
        updatedAt: "2026-12-12T10:00:00.000Z",
      },
      local: { status: "WATCHING", progress: 9, score: 70 },
    });
    expect(values).toEqual({ status: "WATCHING", progress: 8, score: null });
  });

  it("uses current local values as the initial fallback when no baseline exists", () => {
    const values = resolveAnimeGoRemoteValues({
      remote: { status: "WATCHING", progress: 0, score: null },
      known: { progress: false, score: false },
      local: { status: "WATCHING", progress: 6, score: 90 },
    });
    expect(values).toEqual({ status: "WATCHING", progress: 6, score: 90 });
  });

  it("does not mask explicitly supplied zero progress or an empty score", () => {
    const values = resolveAnimeGoRemoteValues({
      remote: { status: "WATCHING", progress: 0, score: null },
      known: { progress: true, score: true },
      baseline: {
        externalId: "123",
        status: "WATCHING",
        progress: 7,
        score: 80,
        updatedAt: "2026-12-12T10:00:00.000Z",
      },
      local: { status: "WATCHING", progress: 7, score: 80 },
    });
    expect(values).toEqual({ status: "WATCHING", progress: 0, score: null });
  });
});

describe("AnimeGO last-modified-wins reconciliation", () => {
  it("exports a newer local edit on the first sync when timestamps are comparable", async () => {
    const result = await reconcileAnimeGoEntry({
      ...base,
      local,
      remote,
      localUpdatedAt: "2026-12-12T12:00:03.000Z",
      updatedAt: "2026-12-12T12:00:00.000Z",
    });

    expect(result.conflicts).toHaveLength(0);
    expect(result.outbound).toContain("progress");
    expect(result.values.progress).toBe(5);
    expect(result.baseline.progress).toBe(3);
  });

  it("keeps a newer remote edit on the first sync", async () => {
    const result = await reconcileAnimeGoEntry({
      ...base,
      local,
      remote,
      localUpdatedAt: "2026-12-12T12:00:00.000Z",
      updatedAt: "2026-12-12T12:00:03.000Z",
      remoteTimestampKnown: true,
    });

    expect(result.conflicts).toHaveLength(0);
    expect(result.outbound).not.toContain("progress");
    expect(result.values.progress).toBe(3);
  });

  it("does not treat a later fetch time as proof that the remote edit is newer", async () => {
    const result = await reconcileAnimeGoEntry({
      ...base,
      local,
      remote,
      localUpdatedAt: "2026-12-12T12:00:00.000Z",
      updatedAt: "2026-12-12T12:00:03.000Z",
      remoteTimestampKnown: false,
    });

    expect(result.conflicts.map((item) => item.field)).toContain("progress");
    expect(result.outbound).not.toContain("progress");
  });

  it("uses the newest timestamp when both sides changed after a baseline", async () => {
    await saveAnimeGoBaseline({
      externalId: base.externalId,
      status: "WATCHING",
      progress: 3,
      score: 70,
      updatedAt: "2026-12-11T12:00:00.000Z",
    });

    const result = await reconcileAnimeGoEntry({
      ...base,
      local,
      remote: { ...remote, progress: 4 },
      localUpdatedAt: "2026-12-12T12:00:03.000Z",
      updatedAt: "2026-12-12T12:00:00.000Z",
    });

    expect(result.conflicts).toHaveLength(0);
    expect(result.outbound).toContain("progress");
    expect(result.values.progress).toBe(5);
  });

  it("keeps a real conflict when timestamps are equal or unavailable", async () => {
    const result = await reconcileAnimeGoEntry({
      ...base,
      local,
      remote,
      localUpdatedAt: "2026-12-12T12:00:00.000Z",
      updatedAt: "2026-12-12T12:00:00.000Z",
    });

    expect(result.conflicts.map((item) => item.field)).toContain("progress");
    expect(result.outbound).not.toContain("progress");
  });
});
