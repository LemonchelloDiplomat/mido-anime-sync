import { describe, expect, it } from "vitest";
import type { AnimeIdentity } from "../src/core/types.js";
import {
  createAnixartMetadataMigrationPatch,
  migrateStoredAnixartMetadata,
} from "../src/services/anixart-metadata-migration.js";

function anime(overrides: Partial<AnimeIdentity> = {}): AnimeIdentity {
  return {
    id: "animego:1",
    titles: { english: "Example", synonyms: [] },
    externalIds: { animego: "1", anixart: "10" },
    providerMetadata: {
      anixart: {
        category: "Сериал",
        releaseDate: "2016-07-09",
        rawAgeRating: "16+",
        statusId: 2,
      },
    },
    ...overrides,
  };
}

describe("stored Anixart metadata migration", () => {
  it("fills only missing shared fields from stored Anixart payload", () => {
    const source = anime({ year: 2016, synopsis: "Keep this synopsis", genres: ["Drama"] });
    const patch = createAnixartMetadataMigrationPatch(source);
    expect(patch?.fields).toEqual(["format", "startDate", "ageRating"]);
    expect(patch?.metadata).toMatchObject({
      id: "animego:1",
      format: "TV",
      startDate: "2016-07-09",
      startDateParts: { year: 2016, month: 7, day: 9 },
      ageRating: "R17",
      externalIds: { animego: "1", anixart: "10" },
    });
    expect(patch?.metadata.synopsis).toBeUndefined();
    expect(patch?.metadata.genres).toBeUndefined();
  });

  it("does not overwrite known common metadata and ignores unknown provider values", () => {
    const source = anime({
      format: "MOVIE",
      startDate: "2015-01-02",
      ageRating: "PG13",
      providerMetadata: {
        anixart: { category: "неизвестный формат", releaseDate: "31.02.2016", rawAgeRating: "??" },
      },
    });
    expect(createAnixartMetadataMigrationPatch(source)).toBeNull();
  });

  it("reports updated records and isolates per-record failures", async () => {
    const records = [anime(), anime({ id: "animego:2" }), anime({ id: "animego:3", providerMetadata: {} })];
    const result = await migrateStoredAnixartMetadata(records, async (id) => {
      if (id === "animego:2") throw new Error("write failed");
    });
    expect(result).toMatchObject({
      scanned: 3,
      eligible: 2,
      updated: 1,
      skipped: 2,
      updatedFields: { format: 1, startDate: 1, ageRating: 1 },
    });
    expect(result.errors).toEqual([{ animeId: "animego:2", message: "write failed" }]);
  });
});
