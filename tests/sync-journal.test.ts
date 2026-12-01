import { describe, expect, it } from "vitest";
import type { SyncOperation } from "../src/core/types.js";
import { summarizeSyncOperations } from "../src/core/sync-journal.js";

function operation(
  id: string,
  status: SyncOperation["status"],
): SyncOperation {
  return {
    id,
    sessionId: "session-1",
    provider: "mal",
    direction: "remote",
    kind: "update",
    animeId: "anime-1",
    entry: {
      animeId: "anime-1",
      source: "myanimelist",
      status: "WATCHING",
      progress: 3,
      score: 80,
      favorite: false,
      updatedAt: "2026-12-01T10:00:00.000Z",
    },
    status,
    attempts: 1,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:01.000Z",
  };
}

describe("sync journal summaries", () => {
  it("derives session counters from every durable operation state", () => {
    const operations = [
      operation("pending", "pending"),
      operation("running", "in_progress"),
      operation("success", "succeeded"),
      operation("failure", "failed"),
      operation("cancelled", "cancelled"),
    ];

    expect(summarizeSyncOperations(operations)).toEqual({
      operationCount: 5,
      succeededCount: 1,
      failedCount: 1,
      pendingCount: 2,
    });
  });

  it("returns zeroed counters for an empty no-change session", () => {
    expect(summarizeSyncOperations([])).toEqual({
      operationCount: 0,
      succeededCount: 0,
      failedCount: 0,
      pendingCount: 0,
    });
  });

  it("does not mutate the stored operation records", () => {
    const operations = [operation("cancelled", "cancelled")];
    const before = structuredClone(operations);

    summarizeSyncOperations(operations);

    expect(operations).toEqual(before);
  });
});
