import { describe, expect, it } from "vitest";
import type { AnimeIdentity, AnimeListEntry, ServiceId } from "../src/core/types.js";
import { buildProviderImportBatch, fetchProviderImportBatch } from "../src/services/provider-import-pipeline.js";

function anime(id: string, provider: ServiceId, externalId: string, title = "Example Anime"): AnimeIdentity {
  return {
    id,
    year: 2020,
    format: "TV",
    titles: { english: title, synonyms: [] },
    externalIds: { [provider]: externalId },
  };
}
function entry(id: string, provider: ServiceId, metadata: Record<string, unknown> = {}): AnimeListEntry {
  return {
    animeId: id,
    source: provider,
    status: "WATCHING",
    progress: 3,
    score: null,
    favorite: false,
    updatedAt: "2026-12-12T00:00:00.000Z",
    sourceMetadata: metadata,
  };
}

describe("shared provider import pipeline", () => {
  const providers: ServiceId[] = [
    "myanimelist", "anilist", "shikimori", "animego", "yummyanime", "anixart",
  ];

  it("executes adapter fetch and parse in order and forwards the abort signal", async () => {
    const controller = new AbortController();
    const incoming = anime("remote:1", "myanimelist", "123");
    const calls: string[] = [];
    const batch = await fetchProviderImportBatch({
      provider: "myanimelist",
      async fetch(signal) {
        expect(signal).toBe(controller.signal);
        calls.push("fetch");
        return { rows: 1 };
      },
      parse(payload, signal) {
        expect(payload).toEqual({ rows: 1 });
        expect(signal).toBe(controller.signal);
        calls.push("parse");
        return [{ anime: incoming, entry: entry(incoming.id, "myanimelist") }];
      },
    }, [], { signal: controller.signal, now: () => "2026-12-12T00:00:00.000Z" });
    expect(calls).toEqual(["fetch", "parse"]);
    expect(batch.summary.accepted).toBe(1);
  });

  it.each(providers)("accepts a provider-owned row for %s", (provider) => {
    const rowAnime = anime("remote:1", provider, "123");
    const batch = buildProviderImportBatch(provider, [
      { anime: rowAnime, entry: entry(rowAnime.id, provider) },
    ], []);
    expect(batch.summary).toEqual({
      received: 1, accepted: 1, linkedById: 0, linkedBySafeTitle: 0, newRecords: 1,
    });
    expect(batch.snapshot.sourceEntries[0]?.source).toBe(provider);
    expect(batch.snapshot.anime[0]?.externalIds[provider]).toBe("123");
  });

  it("links exact same-provider IDs to the existing canonical record", () => {
    const existing = anime("catalog:1", "myanimelist", "55");
    const incoming = anime("remote:1", "myanimelist", "55", "Another Display Title");
    const batch = buildProviderImportBatch("myanimelist", [
      { anime: incoming, entry: entry(incoming.id, "myanimelist") },
    ], [existing]);
    expect(batch.snapshot.anime).toHaveLength(1);
    expect(batch.snapshot.anime[0]?.id).toBe("catalog:1");
    expect(batch.snapshot.sourceEntries[0]?.animeId).toBe("catalog:1");
    expect(batch.summary.linkedById).toBe(1);
  });

  it("uses only a unique safe exact title, year and format fallback", () => {
    const existing = anime("catalog:1", "myanimelist", "55");
    const incoming = anime("remote:1", "anixart", "99");
    const batch = buildProviderImportBatch("anixart", [
      { anime: incoming, entry: entry(incoming.id, "anixart") },
    ], [existing]);
    expect(batch.snapshot.anime[0]?.id).toBe("catalog:1");
    expect(batch.snapshot.sourceEntries[0]?.animeId).toBe("catalog:1");
    expect(batch.summary.linkedBySafeTitle).toBe(1);
    expect(batch.snapshot.anime[0]?.externalIds.anixart).toBe("99");
  });

  it("keeps ambiguous and contradictory identities separate with review warnings", () => {
    const first = anime("catalog:1", "myanimelist", "55");
    const second = anime("catalog:2", "anilist", "77");
    const incoming = anime("remote:1", "anixart", "99");
    const ambiguous = buildProviderImportBatch("anixart", [
      { anime: incoming, entry: entry(incoming.id, "anixart") },
    ], [first, second]);
    expect(ambiguous.warnings[0]?.code).toBe("ambiguous-title");
    expect(ambiguous.snapshot.anime[0]?.id).toBe("remote:1");

    const existingWithAnixart = {
      ...first,
      externalIds: { myanimelist: "55", anixart: "99" },
    };
    const conflictingIncoming = {
      ...incoming,
      externalIds: { anixart: "99", myanimelist: "different" },
    };
    const conflict = buildProviderImportBatch("anixart", [
      { anime: conflictingIncoming, entry: entry(conflictingIncoming.id, "anixart") },
    ], [existingWithAnixart]);
    expect(conflict.warnings[0]?.code).toBe("identity-review");
    expect(conflict.snapshot.anime[0]?.id).toBe("remote:1");
  });

  it("preserves unknown-field markers and reports coverage without inventing values", () => {
    const incoming = anime("remote:1", "yummyanime", "88");
    const sourceEntry = entry(incoming.id, "yummyanime", {
      progressKnown: false,
      scoreKnown: false,
      favoriteKnown: false,
    });
    const batch = buildProviderImportBatch("yummyanime", [
      { anime: incoming, entry: sourceEntry },
    ], []);
    expect(batch.snapshot.sourceEntries[0]?.progress).toBe(3);
    expect(batch.snapshot.sourceEntries[0]?.score).toBeNull();
    expect(batch.snapshot.sourceEntries[0]?.sourceMetadata?.progressKnown).toBe(false);
    expect(batch.fieldCoverage.progress).toEqual({ known: 0, unknown: 1 });
    expect(batch.fieldCoverage.score).toEqual({ known: 0, unknown: 1 });
    expect(batch.fieldCoverage.favorite).toEqual({ known: 0, unknown: 1 });
  });

  it("does not map two different remote IDs onto one local catalog item", () => {
    const existing = anime("catalog:1", "myanimelist", "55");
    const first = anime("remote:1", "anixart", "101");
    const second = anime("remote:2", "anixart", "102");
    const batch = buildProviderImportBatch("anixart", [
      { anime: first, entry: entry(first.id, "anixart") },
      { anime: second, entry: entry(second.id, "anixart") },
    ], [existing]);
    expect(batch.snapshot.sourceEntries.map((item) => item.animeId)).toEqual(["catalog:1", "remote:2"]);
    expect(batch.warnings.some((warning) => warning.message.includes("претендуют на одну локальную карточку"))).toBe(true);
  });

  it("marks fields unsupported by a provider capability as unknown", () => {
    const incoming = anime("remote:1", "myanimelist", "123");
    const batch = buildProviderImportBatch("myanimelist", [
      { anime: incoming, entry: entry(incoming.id, "myanimelist") },
    ], []);
    expect(batch.fieldCoverage.favorite).toEqual({ known: 0, unknown: 1 });
  });

  it("rejects duplicate provider IDs instead of choosing an arbitrary row", () => {
    const first = anime("remote:1", "animego", "77");
    const second = anime("remote:2", "animego", "77");
    expect(() => buildProviderImportBatch("animego", [
      { anime: first, entry: entry(first.id, "animego") },
      { anime: second, entry: entry(second.id, "animego") },
    ], [])).toThrow(/duplicate identity/i);
  });

  it("rejects rows whose declared source does not match the selected provider", () => {
    const incoming = anime("remote:1", "anixart", "77");
    const batch = buildProviderImportBatch("animego", [
      { anime: incoming, entry: entry(incoming.id, "anixart") },
    ], []);
    expect(batch.summary.accepted).toBe(0);
    expect(batch.warnings[0]?.code).toBe("invalid-row");
  });
});
