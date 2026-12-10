import { describe, expect, it } from "vitest";
import type { AnimeIdentity } from "../src/core/types.js";
import {
  buildCatalogueSearchQueries,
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
        synonyms: ["First alias", "Second alias", "Third alias", "Fourth alias", "Fifth alias"],
      },
    };
    const catalogueHit = anime(
      "metadata:shikimori:888",
      "Fifth alias",
      { shikimori: "888" },
    );
    const localTarget = anime(
      "animego:3",
      "Fifth alias",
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

    expect(searched).toContain("Fifth alias");
    expect(matches).toHaveLength(1);
    expect(matches[0]?.anime.id).toBe("animego:3");
    expect(matches[0]?.sharedExternalIds).toContainEqual({
      service: "shikimori",
      id: "888",
    });
  });



  it("builds bounded root and seasonless discovery queries without changing identity", () => {
    const source = anime(
      "anixart:query-1",
      "Kuroko no Basket Season 2",
      { anixart: "query-1" },
    );

    const queries = buildCatalogueSearchQueries(source);

    expect(queries[0]).toBe("Kuroko no Basket Season 2");
    expect(queries).toContain("Kuroko no Basket");
    expect(queries.length).toBeLessThanOrEqual(8);
  });

  it("keeps aliases beyond the first five searchable", async () => {
    const source: AnimeIdentity = {
      ...anime("anixart:long-aliases", "Primary title", { anixart: "long-aliases" }),
      titles: {
        english: "Primary title",
        synonyms: [
          "Alias one",
          "Alias two",
          "Alias three",
          "Alias four",
          "Alias five",
          "Rare localized alias",
        ],
      },
    };
    const hit = anime(
      "metadata:shikimori:889",
      "Rare localized alias",
      { shikimori: "889" },
    );
    const local = anime(
      "animego:rare-alias",
      "Rare localized alias",
      { animego: "rare-alias", shikimori: "889" },
    );
    const searched: string[] = [];

    const matches = await discoverSharedCatalogueMatches(
      source,
      [local],
      [providerReturning((query) => {
        searched.push(query);
        return query === "Rare localized alias" ? [hit] : [];
      })],
    );

    expect(searched).toContain("Rare localized alias");
    expect(matches).toHaveLength(1);
    expect(matches[0]?.anime.id).toBe("animego:rare-alias");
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
