import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { openDB } from "idb";
import {
  reconcileAnimeGoEntry,
  saveAnimeGoBaseline,
} from "../src/services/animego-sync-state.js";

const DATABASE_NAME = "mido-anime-sync-animego-state";

async function resetState() {
  const db = await openDB(DATABASE_NAME, 1);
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
