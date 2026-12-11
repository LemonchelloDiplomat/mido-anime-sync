import { describe, expect, it } from "vitest";
import type { AnimeListEntry, ServiceId } from "../src/core/types.js";
import { buildProviderExportPayload, getUnknownProviderExportFields } from "../src/services/provider-export-pipeline.js";

function entry(provider: ServiceId): AnimeListEntry {
  return {
    animeId: "catalog:1",
    source: provider,
    status: "COMPLETED",
    progress: 12,
    score: 80,
    favorite: true,
    updatedAt: "2026-12-12T00:00:00.000Z",
  };
}

describe("capability-aware provider export pipeline", () => {
  it.each(["myanimelist", "anilist", "shikimori", "animego", "yummyanime", "anixart"] as ServiceId[])(
    "exports only writable personal fields for %s",
    (provider) => {
      const payload = buildProviderExportPayload(provider, "123", entry(provider));
      expect(payload.provider).toBe(provider);
      expect(payload.externalId).toBe("123");
      expect(payload.fields).not.toHaveProperty("catalogMetadata");
      if (provider === "yummyanime") {
        expect(payload.fields).toEqual({ status: "COMPLETED", progress: 12, score: 80, favorite: true });
        expect(payload.unsupportedFields).toEqual([]);
      }
      if (provider === "animego" || provider === "myanimelist" || provider === "shikimori") {
        expect(payload.fields).toEqual({ status: "COMPLETED", progress: 12, score: 80 });
      }
      if (provider === "anilist") {
        expect(payload.fields).toEqual({ status: "COMPLETED", progress: 12, score: 80, favorite: true });
      }
      if (provider === "anixart") {
        expect(payload.fields).toEqual({});
        expect(payload.unsupportedFields).toContain("status");
      }
    },
  );

  it("blocks full-entry writes when a provider snapshot explicitly omitted writable fields", () => {
    const partial = {
      ...entry("shikimori"),
      sourceMetadata: { statusKnown: true, progressKnown: false, scoreKnown: false },
    };
    expect(getUnknownProviderExportFields("shikimori", partial)).toEqual(["progress", "score"]);
    expect(getUnknownProviderExportFields("myanimelist", {
      ...partial,
      sourceMetadata: { favoriteKnown: false },
    })).toEqual([]);
  });

  it("allows provider adapters to map normalized values before transport", () => {
    const payload = buildProviderExportPayload("myanimelist", "321", entry("myanimelist"), {
      status: () => "WATCHING",
      progress: episodes => episodes + 1,
      score: score => score === null ? null : score / 10,
    });
    expect(payload.fields).toEqual({ status: "WATCHING", progress: 13, score: 8 });
  });

  it("rejects malformed external IDs, progress and scores", () => {
    expect(() => buildProviderExportPayload("anilist", " ", entry("anilist"))).toThrow(/external ID/i);
    expect(() => buildProviderExportPayload("anilist", "1", { ...entry("anilist"), progress: -1 })).toThrow(/progress/i);
    expect(() => buildProviderExportPayload("anilist", "1", { ...entry("anilist"), score: 101 })).toThrow(/score/i);
  });
});
