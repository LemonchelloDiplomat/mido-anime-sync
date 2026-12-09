import { describe, expect, it } from "vitest";
import { mergeLocalAnimeEntries } from "../src/core/local-entry-merge.js";
import type { AnimeSourceEntry } from "../src/core/types.js";

function entry(overrides: Partial<AnimeSourceEntry> = {}): AnimeSourceEntry {
  return {
    animeId: "source-anime",
    source: "local",
    status: "WATCHING",
    progress: 4,
    score: 8,
    favorite: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("field-level local entry merge", () => {
  it("combines one-sided values and keeps the latest timestamp", () => {
    const result = mergeLocalAnimeEntries(
      entry({ sharedMetadata: { startedAt: "2025-01-01" }, sourceMetadata: { note: "from target" } }),
      entry({
        animeId: "target-anime",
        sharedMetadata: { completedAt: "2025-02-01" },
        sourceMetadata: { extra: "from source" },
        updatedAt: "2026-02-01T00:00:00.000Z",
      }),
      "target-anime",
    );

    expect(result.conflicts).toEqual([]);
    expect(result.mergedEntry).toMatchObject({
      animeId: "target-anime",
      source: "local",
      sharedMetadata: { startedAt: "2025-01-01", completedAt: "2025-02-01" },
      sourceMetadata: { note: "from target", extra: "from source" },
      updatedAt: "2026-02-01T00:00:00.000Z",
    });
  });

  it("does not silently choose between conflicting user fields", () => {
    const result = mergeLocalAnimeEntries(
      entry({ progress: 4, score: 7 }),
      entry({ animeId: "target-anime", progress: 9, score: 9 }),
      "target-anime",
    );

    expect(result.mergedEntry).toBeUndefined();
    expect(result.conflicts.map((item) => item.key)).toEqual(["progress", "score"]);
  });

  it("applies only the explicit choice for each conflicting field", () => {
    const result = mergeLocalAnimeEntries(
      entry({ progress: 4, score: 7, favorite: false }),
      entry({ animeId: "target-anime", progress: 9, score: 9, favorite: true }),
      "target-anime",
      { progress: "source", score: "target", favorite: "source" },
    );

    expect(result.conflicts).toEqual([]);
    expect(result.mergedEntry).toMatchObject({
      animeId: "target-anime",
      progress: 9,
      score: 7,
      favorite: true,
    });
  });

  it("detects conflicts inside shared and provider-specific metadata", () => {
    const result = mergeLocalAnimeEntries(
      entry({ sharedMetadata: { rewatchCount: 1 }, sourceMetadata: { custom: "A" } }),
      entry({ animeId: "target-anime", sharedMetadata: { rewatchCount: 2 }, sourceMetadata: { custom: "B" } }),
      "target-anime",
    );

    expect(result.conflicts.map((item) => item.key)).toEqual([
      "sharedMetadata.rewatchCount",
      "sourceMetadata.custom",
    ]);
  });

  it("retains a single local entry and remaps it to the target", () => {
    const result = mergeLocalAnimeEntries(undefined, entry(), "target-anime");
    expect(result).toMatchObject({
      conflicts: [],
      mergedEntry: { animeId: "target-anime", progress: 4, source: "local" },
    });
  });
});
