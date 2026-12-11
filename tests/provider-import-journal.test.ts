import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import type { AnimeIdentity, AnimeListEntry, AnimeSnapshotV4 } from "../src/core/types.js";
import type { ProviderImportBatch } from "../src/services/provider-import-pipeline.js";
import { ProviderImportJournal } from "../src/services/provider-import-journal.js";

function makeBatch(count = 3, warnings: ProviderImportBatch["warnings"] = []): ProviderImportBatch {
  const anime: AnimeIdentity[] = [];
  const sourceEntries: AnimeListEntry[] = [];
  for (let index = 0; index < count; index++) {
    const id = "yummyanime:" + (index + 1);
    anime.push({
      id,
      titles: { english: "Title " + index, synonyms: [] },
      externalIds: { yummyanime: String(index + 1) },
    });
    sourceEntries.push({
      animeId: id,
      source: "yummyanime",
      status: "WATCHING",
      progress: index,
      score: null,
      favorite: false,
      updatedAt: "2026-12-12T00:00:00.000Z",
    });
  }
  const snapshot: AnimeSnapshotV4 = {
    schemaVersion: 4,
    exportedAt: "2026-12-12T00:00:00.000Z",
    anime,
    entries: sourceEntries,
    sourceEntries,
    conflictResolutions: [],
    animeRelations: [],
  };
  return {
    provider: "yummyanime",
    fetchedAt: snapshot.exportedAt,
    snapshot,
    warnings,
    fieldCoverage: {
      status: { known: count, unknown: 0 },
      progress: { known: count, unknown: 0 },
      score: { known: 0, unknown: count },
      favorite: { known: count, unknown: 0 },
    },
    summary: { received: count, accepted: count, linkedById: 0, linkedBySafeTitle: 0, newRecords: count },
  };
}

describe("provider import journal", () => {
  it("resumes an interrupted chunked import without replaying completed chunks", async () => {
    const journal = new ProviderImportJournal("provider-import-resume-" + crypto.randomUUID());
    const applied: string[] = [];
    let calls = 0;
    const repository = {
      async mergeSnapshot(snapshot: AnimeSnapshotV4) {
        calls++;
        if (calls === 2) throw new Error("temporary storage failure");
        applied.push(...snapshot.sourceEntries.map(entry => entry.animeId));
      },
    };
    await expect(journal.applyBatch(makeBatch(), repository, { chunkSize: 1 })).rejects.toThrow("temporary storage failure");
    const failed = (await journal.list("yummyanime"))[0]!;
    expect(failed.state).toBe("failed");
    expect(failed.appliedRows).toBe(1);
    expect(failed.nextRowIndex).toBe(1);
    expect(applied).toEqual(["yummyanime:1"]);

    const resumed = await journal.resumeIncomplete("yummyanime", repository, { chunkSize: 1 });
    expect(resumed).toHaveLength(1);
    expect(resumed[0]?.state).toBe("completed");
    expect(resumed[0]?.appliedRows).toBe(3);
    expect(applied).toEqual(["yummyanime:1", "yummyanime:2", "yummyanime:3"]);
  });

  it("persists an identity collision report and never applies a blocked batch", async () => {
    const warning: ProviderImportBatch["warnings"][number] = {
      code: "identity-review",
      externalId: "44",
      message: "conflicting external IDs",
      candidateIds: ["catalog:1"],
    };
    const journal = new ProviderImportJournal("provider-import-blocked-" + crypto.randomUUID());
    let writes = 0;
    const record = await journal.applyBatch(makeBatch(1, [warning]), {
      async mergeSnapshot() { writes++; },
    });
    expect(record.state).toBe("blocked");
    expect(record.warnings).toEqual([warning]);
    expect(writes).toBe(0);
    expect((await journal.list("yummyanime"))[0]?.warnings[0]?.externalId).toBe("44");
  });
});
