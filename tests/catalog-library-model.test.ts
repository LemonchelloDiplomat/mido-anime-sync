import { describe, expect, it } from "vitest";
import {
  createCatalogAnimeId,
  createCatalogAnimeRecord,
  createLocalLibraryProfile,
  createProviderEntryId,
  createProviderLibraryEntry,
  createUserLibraryEntry,
} from "../src/core/catalog-library-model.js";

const identity = {
  titles: { english: "Example Anime", synonyms: ["Example"] },
  externalIds: { myanimelist: "123", anilist: "456" },
  year: 2024,
};

describe("catalog and personal-library domain constructors", () => {
  it("creates Mido-owned catalog IDs independently from provider IDs", () => {
    const id = createCatalogAnimeId();
    expect(id).toMatch(/^mido:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    expect(id).not.toBe("mido:123");
    expect(id).not.toBe("mido:456");
  });

  it("creates a stable local owner profile that can be persisted", () => {
    const profile = createLocalLibraryProfile("2026-12-08T10:00:00.000Z");
    expect(profile).toMatchObject({
      kind: "local",
      createdAt: "2026-12-08T10:00:00.000Z",
      updatedAt: "2026-12-08T10:00:00.000Z",
    });
    expect(profile.id).toMatch(/^local-user:/);
  });

  it("creates catalog metadata without creating a personal library entry", () => {
    const catalog = createCatalogAnimeRecord(identity, {
      now: "2026-12-08T10:00:00.000Z",
      relationIds: ["related-1", "related-1"],
      metadataSources: [{
        provider: "myanimelist",
        externalId: "123",
        fetchedAt: "2026-12-08T09:00:00.000Z",
        suppliedFields: ["titles.english", "year"],
      }],
    });
    expect(catalog.id).toMatch(/^mido:/);
    expect(catalog.identity).toEqual(identity);
    expect(catalog).not.toHaveProperty("status");
    expect(catalog.relationIds).toEqual(["related-1"]);
    expect(catalog.metadataSources[0]?.provider).toBe("myanimelist");
  });

  it("creates user-owned state as a separate record linked to the catalog", () => {
    const owner = createLocalLibraryProfile().id;
    const catalogId = createCatalogAnimeId();
    const entry = createUserLibraryEntry({
      userId: owner,
      catalogAnimeId: catalogId,
      status: "WATCHING",
      progress: 3,
      score: 85,
      favorite: true,
      now: "2026-12-08T10:00:00.000Z",
    });
    expect(entry).toMatchObject({
      userId: owner,
      catalogAnimeId: catalogId,
      status: "WATCHING",
      progress: 3,
      score: 85,
      favorite: true,
    });
    expect(entry.id).toMatch(/^library-entry:/);
  });

  it("rejects invalid personal progress and score values", () => {
    const common = {
      userId: createLocalLibraryProfile().id,
      catalogAnimeId: createCatalogAnimeId(),
      status: "WATCHING" as const,
    };
    expect(() => createUserLibraryEntry({ ...common, progress: -1 })).toThrow(/progress/);
    expect(() => createUserLibraryEntry({ ...common, progress: 1.5 })).toThrow(/progress/);
    expect(() => createUserLibraryEntry({ ...common, score: 101 })).toThrow(/score/);
  });

  it("keeps unknown provider fields null instead of coercing them to false or zero", () => {
    const owner = createLocalLibraryProfile().id;
    const entry = createProviderLibraryEntry({
      id: createProviderEntryId(),
      userId: owner,
      catalogAnimeId: createCatalogAnimeId(),
      provider: "anixart",
      externalId: "1952",
      status: "WATCHING",
      progress: null,
      score: null,
      favorite: null,
      updatedAt: null,
      fetchedAt: "2026-12-08T10:00:00.000Z",
      fieldKnowledge: {
        status: true,
        progress: false,
        score: false,
        favorite: false,
      },
      providerMetadata: { rawStatus: "watching" },
    });
    expect(entry.progress).toBeNull();
    expect(entry.score).toBeNull();
    expect(entry.favorite).toBeNull();
    expect(entry.fieldKnowledge).toEqual({
      status: true,
      progress: false,
      score: false,
      favorite: false,
    });
  });

  it("rejects unknown provider fields represented as false or zero", () => {
    expect(() => createProviderLibraryEntry({
      id: createProviderEntryId(),
      userId: createLocalLibraryProfile().id,
      catalogAnimeId: createCatalogAnimeId(),
      provider: "animego",
      externalId: "214",
      status: "WATCHING",
      progress: 0,
      score: null,
      favorite: null,
      updatedAt: null,
      fetchedAt: "2026-12-08T10:00:00.000Z",
      fieldKnowledge: {
        status: true,
        progress: false,
        score: false,
        favorite: false,
      },
      providerMetadata: {},
    })).toThrow(/Unknown provider field progress/);
  });
});
