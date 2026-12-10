import { describe, expect, it } from "vitest";
import type { AnimeIdentity } from "../src/core/types.js";
import {
  discoverSharedCatalogueMatches,
  type AnimeMetadataLookupProvider,
} from "../src/services/anime-metadata-enrichment.js";

function anime(
  id: string,
  title: string,
  externalIds: AnimeIdentity["externalIds"],
  year = 2020,
): AnimeIdentity {
  return {
    id,
    titles: { english: title, synonyms: [] },
    externalIds,
    year,
    format: "TV",
  };
}

function providerReturning(
  resolve: (query: string) => AnimeIdentity[],
): AnimeMetadataLookupProvider {
  return {
    service: "shikimori",
    async searchByTitle(query) {
      return resolve(query);
    },
  };
}

describe("Anixart catalogue candidate quality", () => {
  it("rejects unrelated same-year search hits even when the catalogue ID is present locally", async () => {
    const source = anime(
      "anixart:1",
      "Волейбол!! Битва концепций",
      { anixart: "1" },
      2021,
    );
    const unrelatedCatalogueHit = anime(
      "metadata:shikimori:777",
      "Баскетбол Куроко: Последняя игра",
      { shikimori: "777" },
      2021,
    );
    const localTarget = anime(
      "animego:2",
      "Баскетбол Куроко: Последняя игра",
      { animego: "2", shikimori: "777" },
      2021,
    );

    const matches = await discoverSharedCatalogueMatches(
      source,
      [localTarget],
      [providerReturning(() => [unrelatedCatalogueHit])],
    );

    expect(matches).toEqual([]);
  });

  it("searches localized synonyms beyond the three primary title fields", async () => {
    const source: AnimeIdentity = {
      ...anime("anixart:2", "Русское название", { anixart: "2" }),
      titles: {
        english: "Русское название",
        romaji: "Original title",
        native: "原題",
        synonyms: ["First alias", "Second alias"],
      },
    };
    const catalogueHit = anime(
      "metadata:shikimori:888",
      "Second alias",
      { shikimori: "888" },
    );
    const localTarget = anime(
      "animego:3",
      "Second alias",
      { animego: "3", shikimori: "888" },
    );
    const searched: string[] = [];

    const matches = await discoverSharedCatalogueMatches(
      source,
      [localTarget],
      [providerReturning((query) => {
        searched.push(query);
        return query === "Second alias" ? [catalogueHit] : [];
      })],
    );

    expect(searched).toContain("Second alias");
    expect(matches).toHaveLength(1);
    expect(matches[0]?.anime.id).toBe("animego:3");
    expect(matches[0]?.sharedExternalIds).toContainEqual({
      service: "shikimori",
      id: "888",
    });
  });


  it("does not accept unrelated titles merely because their MAL IDs are shared", async () => {
    const source = {
      ...anime("anixart:blue-box-2", "Голубая шкатулка 2", {
        anixart: "blue-box-2",
        myanimelist: "12345",
      }, 2026),
    };
    const unrelatedCatalogueHit = {
      ...anime("metadata:shikimori:grand-blue-2", "Необъятный океан 2", {
        shikimori: "2222",
        myanimelist: "12345",
      }, 2026),
    };
    const localTarget = {
      ...anime("animego:grand-blue-2", "Необъятный океан 2", {
        animego: "grand-blue-2",
        shikimori: "2222",
        myanimelist: "12345",
      }, 2026),
    };

    const matches = await discoverSharedCatalogueMatches(
      source,
      [localTarget],
      [providerReturning(() => [unrelatedCatalogueHit])],
    );

    expect(matches).toEqual([]);
  });

  it("does not bridge an unnumbered OVA to a separately numbered OVA", async () => {
    const source = {
      ...anime("anixart:ova-1", "KonoSuba OVA", { anixart: "ova-1" }),
      format: "OVA" as const,
    };
    const secondOva = {
      ...anime("metadata:shikimori:ova-2", "KonoSuba 2 OVA", { shikimori: "ova-2" }),
      format: "OVA" as const,
    };
    const localTarget = {
      ...anime("animego:ova-2", "KonoSuba 2 OVA", { animego: "ova-2", shikimori: "ova-2" }),
      format: "OVA" as const,
    };

    const matches = await discoverSharedCatalogueMatches(
      source,
      [localTarget],
      [providerReturning(() => [secondOva])],
    );

    expect(matches).toEqual([]);
  });

  it("does not bridge an explicitly numbered season to an unnumbered catalogue hit", async () => {
    const source = anime(
      "anixart:3",
      "Attack on Titan Season 2",
      { anixart: "3" },
      2017,
    );
    const unnumberedCatalogueHit = anime(
      "metadata:shikimori:999",
      "Attack on Titan",
      { shikimori: "999" },
      2017,
    );
    const localTarget = anime(
      "animego:4",
      "Attack on Titan Season 2",
      { animego: "4", shikimori: "999" },
      2017,
    );

    const matches = await discoverSharedCatalogueMatches(
      source,
      [localTarget],
      [providerReturning(() => [unnumberedCatalogueHit])],
    );

    expect(matches).toEqual([]);
  });
});
