import { describe, expect, it, vi } from "vitest";
import type { AnimeIdentity, ServiceId } from "../src/core/types.js";
import {
  applyApprovedMetadataEnrichment,
  discoverExternalIdEnrichment,
  type AnimeMetadataLookupProvider,
} from "../src/services/anime-metadata-enrichment.js";

function anime(id: string, service: ServiceId, externalId: string, overrides: Partial<AnimeIdentity> = {}): AnimeIdentity {
  return {
    id,
    titles: { romaji: "Kuroko no Basuke TV-2", english: "Kuroko's Basketball 2", synonyms: [] },
    externalIds: { [service]: externalId },
    year: 2013,
    format: "TV",
    episodes: 24,
    ...overrides,
  };
}

describe("external ID metadata enrichment", () => {
  it("discovers missing provider IDs using title, year and format evidence", async () => {
    const source = anime("animego:214", "animego", "214", { externalIds: { animego: "214" } });
    const candidate = anime("anilist:999", "anilist", "999");
    const provider: AnimeMetadataLookupProvider = {
      service: "anilist",
      searchByTitle: vi.fn(async () => [candidate]),
    };
    const report = await discoverExternalIdEnrichment(source, [provider]);
    expect(report.candidates).toHaveLength(1);
    expect(report.candidates[0]).toMatchObject({ provider: "anilist", externalId: "999", score: 100, status: "suggested" });
  });

  it("does not use episode-count differences as a rejection signal", async () => {
    const source = anime("animego:214", "animego", "214", { episodes: 120 });
    const candidate = anime("anilist:999", "anilist", "999", { episodes: 24 });
    const report = await discoverExternalIdEnrichment(source, [{
      service: "anilist", searchByTitle: async () => [candidate],
    }]);
    expect(report.candidates[0]?.externalId).toBe("999");
  });

  it("rejects a candidate with a conflicting release year or format", async () => {
    const source = anime("animego:214", "animego", "214");
    const wrongYear = anime("anilist:1", "anilist", "1", { year: 2020 });
    const wrongFormat = anime("anilist:2", "anilist", "2", { format: "MOVIE" });
    const report = await discoverExternalIdEnrichment(source, [{
      service: "anilist", searchByTitle: async () => [wrongYear, wrongFormat],
    }]);
    expect(report.candidates).toHaveLength(0);
  });

  it("rejects title candidates whose known provider IDs contradict the local identity", async () => {
    const source = anime("animego:214", "animego", "214", {
      externalIds: { animego: "214", myanimelist: "123" },
    });
    const wrongMAL = anime("anilist:999", "anilist", "999", {
      externalIds: { anilist: "999", myanimelist: "456" },
    });
    const report = await discoverExternalIdEnrichment(source, [{
      service: "anilist", searchByTitle: async () => [wrongMAL],
    }]);
    expect(report.candidates).toHaveLength(0);
  });

  it("does not overwrite an existing external ID and requires approval", async () => {
    const source = anime("animego:214", "animego", "214");
    const candidate = anime("anilist:999", "anilist", "999");
    const report = await discoverExternalIdEnrichment(source, [{
      service: "anilist", searchByTitle: async () => [candidate],
    }]);
    expect(() => applyApprovedMetadataEnrichment(source, report.candidates[0]!, false)).toThrow("явного подтверждения");
    const enriched = applyApprovedMetadataEnrichment(source, report.candidates[0]!, true);
    expect(enriched.externalIds).toMatchObject({ animego: "214", anilist: "999" });
  });

  it("skips providers for which an ID is already known", async () => {
    const source = anime("animego:214", "animego", "214", { externalIds: { animego: "214", anilist: "999" } });
    const search = vi.fn(async () => []);
    const report = await discoverExternalIdEnrichment(source, [{ service: "anilist", searchByTitle: search }]);
    expect(search).not.toHaveBeenCalled();
    expect(report.skippedProviders).toEqual(["anilist"]);
  });
});
