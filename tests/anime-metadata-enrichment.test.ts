import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnimeIdentity, ServiceId } from "../src/core/types.js";
import {
  applyApprovedMetadataEnrichment,
  createDefaultMetadataLookupProviders,
  createStaticMetadataLookupProvider,
  discoverExternalIdEnrichment,
  findAniListMetadataMatch,
  type AnimeMetadataLookupProvider,
  shikimoriTitleLookupProvider,
  aniListTitleLookupProvider,
  myAnimeListTitleLookupProvider,
} from "../src/services/anime-metadata-enrichment.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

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

  it("emits verified candidates before starting the next provider lookup", async () => {
    const source = anime("animego:214", "animego", "214");
    const anilistCandidate = anime("anilist:999", "anilist", "999");
    const shikimoriCandidate = anime("shikimori:777", "shikimori", "777");
    const events: string[] = [];
    const providers: AnimeMetadataLookupProvider[] = [
      {
        service: "anilist",
        searchByTitle: async () => [anilistCandidate],
      },
      {
        service: "shikimori",
        searchByTitle: async () => {
          events.push("search:shikimori");
          return [shikimoriCandidate];
        },
      },
    ];

    const report = await discoverExternalIdEnrichment(source, providers, "", {
      onProviderCandidates: async (provider, candidates) => {
        events.push(`callback:${provider}:${candidates.length}`);
      },
    });

    expect(events[0]).toBe("callback:anilist:1");
    expect(events[1]).toBe("search:shikimori");
    expect(events).toContain("callback:shikimori:1");
    expect(report.candidates.map((candidate) => candidate.externalId)).toEqual(["999", "777"]);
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

  it("does not bridge unrelated catalogue titles through a shared exact MAL ID alone", async () => {
    const source = anime("animego:214", "animego", "214", {
      titles: { english: "Blue Box Season 2", synonyms: [] },
      externalIds: { animego: "214", myanimelist: "12345" },
      year: 2026,
      format: "TV",
    });
    const candidate = anime("anilist:999", "anilist", "999", {
      titles: { romaji: "Grand Blue Season 2", synonyms: [] },
      externalIds: { anilist: "999", myanimelist: "12345" },
      year: 2026,
      format: "TV",
    });
    const report = await discoverExternalIdEnrichment(source, [{
      service: "anilist",
      searchByTitle: async () => [candidate],
    }]);
    expect(report.candidates).toHaveLength(0);
  });

  it("keeps fuzzy title candidates at manual-review confidence only", async () => {
    const source = anime("animego:214", "animego", "214", {
      titles: { english: "Kuroko's Basketball 2", synonyms: [] },
    });
    const candidate = anime("anilist:999", "anilist", "999", {
      titles: { english: "Kuroko's Basketball Season 2", synonyms: [] },
    });
    const report = await discoverExternalIdEnrichment(source, [{
      service: "anilist",
      searchByTitle: async () => [candidate],
    }]);
    expect(report.candidates).toHaveLength(1);
    expect(report.candidates[0]?.status).toBe("review");
    expect(report.candidates[0]?.reasons).toContain(
      "Похожие названия при совпадающих годе и формате: требуется ручная проверка",
    );
  });

  it("rejects a shared MAL ID when explicit season markers contradict each other", async () => {
    const source = anime("animego:214", "animego", "214", {
      titles: { english: "Kuroko's Basketball Season 2", synonyms: [] },
      externalIds: { animego: "214", myanimelist: "12345" },
    });
    const wrongSeason = anime("anilist:999", "anilist", "999", {
      titles: { english: "Kuroko's Basketball Season 1", synonyms: [] },
      externalIds: { anilist: "999", myanimelist: "12345" },
    });
    const report = await discoverExternalIdEnrichment(source, [{
      service: "anilist",
      searchByTitle: async () => [wrongSeason],
    }]);
    expect(report.candidates).toHaveLength(0);
  });

  it("searches AniList with a minimal identity GraphQL query and maps canonical IDs", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body ?? "{}")) as { query?: string; variables?: Record<string, unknown> };
      expect(request.query).toContain("idMal");
      expect(request.query).not.toContain("staff");
      expect(request.variables).toEqual({ search: "Example Anime" });
      return new Response(JSON.stringify({ data: { Page: { media: [{
        id: 456,
        idMal: 12345,
        title: { romaji: "Example Anime", english: "Example Anime", native: "例" },
        synonyms: ["Example"],
        format: "TV",
        status: "FINISHED",
        episodes: 12,
        seasonYear: 2013,
        startDate: { year: 2013, month: 4, day: 2 },
        endDate: { year: 2013, month: 6, day: 18 },
        season: "SPRING",
        source: "MANGA",
        duration: 24,
        averageScore: 81,
        meanScore: 80,
        popularity: 1234,
        favourites: 56,
        description: "A complete catalogue synopsis.",
        bannerImage: "https://example.com/banner.jpg",
        countryOfOrigin: "JP",
        genres: ["Comedy", "Romance"],
        tags: [{ name: "School", rank: 85, isGeneralSpoiler: false, isAdultSpoiler: false, category: "THEME" }],
        studios: { nodes: [{ id: 6180, name: "Bibury Animation Studios" }] },
        coverImage: { extraLarge: "https://example.com/cover.jpg", large: "https://example.com/cover-small.jpg" },
      }] } } }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const [candidate] = await aniListTitleLookupProvider.searchByTitle("Example Anime");
    expect(candidate).toMatchObject({
      id: "metadata:anilist:456",
      externalIds: { anilist: "456", myanimelist: "12345" },
      year: 2013,
      format: "TV",
      episodes: 12,
      startDate: "2013-04-02",
      endDate: "2013-06-18",
      season: "SPRING",
      durationMinutes: 24,
      sourceMaterial: "MANGA",
      releaseStatus: "RELEASED",
      synopsis: "A complete catalogue synopsis.",
      genres: ["Comedy", "Romance"],
      studios: [{ name: "Bibury Animation Studios", externalId: "6180", role: "MAIN" }],
      tags: [{ name: "School", category: "THEME", rank: 85, isSpoiler: false, isAdult: false }],
      posterUrl: "https://example.com/cover.jpg",
      averageScore: 8.1,
      providerScores: { anilist: { averageScore: { value: 81, scale: 100, normalizedValue: 81, kind: "average" } } },
    });
  });

  it("uses the Tenrai MAL catalogue endpoint instead of the retired Jikan host", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain("https://api.tenrai.org/v1/anime?q=Example");
      expect(String(input)).not.toContain("api.jikan.moe");
      return new Response(JSON.stringify({ data: [{
        mal_id: 12345,
        title: "Example Anime",
        title_english: "Example Anime",
        title_japanese: "例",
        title_synonyms: ["Example"],
        type: "TV",
        episodes: 12,
        year: 2013,
        score: 8.1,
      }] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const [candidate] = await myAnimeListTitleLookupProvider.searchByTitle("Example");
    expect(candidate).toMatchObject({
      externalIds: { myanimelist: "12345" },
      year: 2013,
      format: "TV",
      episodes: 12,
    });
  });

  it("uses the current Shikimori .io API host", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toContain("https://shikimori.io/api/animes?search=Example%20Anime&limit=10");
      return new Response(JSON.stringify([{
        id: 52991,
        name: "Sousou no Frieren",
        russian: "Провожающая в последний путь Фрирен",
        kind: "tv",
        episodes: 28,
      }]), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const [candidate] = await shikimoriTitleLookupProvider.searchByTitle("Example Anime");
    expect(candidate?.externalIds.shikimori).toBe("52991");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps Shikimori native ID separate and imports only an explicit MAL mapping", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([{
      id: "z456",
      malId: "12345",
      name: "Example Anime",
      russian: "Пример",
      aired_on: "2013-01-01",
      kind: "tv",
      episodes: 12,
    }]), { status: 200 })));

    const [candidate] = await shikimoriTitleLookupProvider.searchByTitle("Example Anime");
    expect(candidate?.externalIds).toEqual({
      shikimori: "456",
      myanimelist: "12345",
    });
  });

  it("does not invent a MAL ID when Shikimori has no explicit mapping", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([{
      id: 456,
      malId: null,
      name: "Unmapped Anime",
      kind: "tv",
    }]), { status: 200 })));

    const [candidate] = await shikimoriTitleLookupProvider.searchByTitle("Unmapped Anime");
    expect(candidate?.externalIds).toEqual({ shikimori: "456" });
  });

  it("preserves Shikimori HTTP metadata and a short body preview for non-JSON responses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      "<html><title>Attention required</title><body>Request blocked</body></html>",
      { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
    )));

    await expect(shikimoriTitleLookupProvider.searchByTitle("Example Anime")).rejects.toThrow(
      /Catalogue parse error: Shikimori returned non-JSON content; HTTP 200; content-type=text\/html; charset=utf-8; final-url=.*body-preview=<html>/,
    );
  });

  it("preserves Shikimori HTTP status and response details for forbidden requests", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      "Access denied",
      { status: 403, headers: { "content-type": "text/plain" } },
    )));

    await expect(shikimoriTitleLookupProvider.searchByTitle("Example Anime")).rejects.toThrow(
      /HTTP 403; content-type=text\/plain; final-url=.*body-preview=Access denied/,
    );
  });

  it("does not overwrite an existing external ID and requires approval", async () => {
    const source = anime("animego:214", "animego", "214");
    const candidate = anime("anilist:999", "anilist", "999", {
      externalIds: { anilist: "999", myanimelist: "12345" },
    });
    const report = await discoverExternalIdEnrichment(source, [{
      service: "anilist", searchByTitle: async () => [candidate],
    }]);
    expect(() => applyApprovedMetadataEnrichment(source, report.candidates[0]!, false)).toThrow("явного подтверждения");
    const enriched = applyApprovedMetadataEnrichment(source, report.candidates[0]!, true);
    expect(enriched.externalIds).toMatchObject({
      animego: "214",
      anilist: "999",
      myanimelist: "12345",
    });
  });

  it("searches providers with known IDs so existing links can be verified", async () => {
    const source = anime("animego:214", "animego", "214", {
      externalIds: { animego: "214", anilist: "999" },
      titles: { english: "Kuroko's Basketball 2", synonyms: [] },
    });
    const existing = anime("anilist:999", "anilist", "999", {
      titles: { english: "Kuroko's Basketball 2", synonyms: [] },
      externalIds: { anilist: "999" },
    });
    const search = vi.fn(async () => [existing]);
    const report = await discoverExternalIdEnrichment(source, [{ service: "anilist", searchByTitle: search }]);
    expect(search).toHaveBeenCalled();
    expect(report.skippedProviders).toEqual([]);
    expect(report.candidates).toContainEqual(expect.objectContaining({
      provider: "anilist",
      externalId: "999",
    }));
  });

  it("matches different provider titles through a shared catalogue ID", async () => {
    const source = anime("animego:214", "animego", "214", {
      titles: { english: "Kuroko's Basketball 2", romaji: "Kuroko no Basuke TV-2", synonyms: [] },
      episodes: 120,
    });
    const local = anime("anixart:1952", "anixart", "1952", {
      titles: { english: "Kuroko no Basuke TV-2", romaji: "Kuroko no Basuke 2nd Season", synonyms: [] },
      episodes: 24,
    });
    const canonical = anime("anilist:999", "anilist", "999", {
      titles: { english: "Kuroko's Basketball 2", romaji: "Kuroko no Basuke TV-2", synonyms: [] },
      externalIds: { anilist: "999", myanimelist: "12345" },
      episodes: 24,
    });
    const provider: AnimeMetadataLookupProvider = {
      service: "anilist",
      searchByTitle: vi.fn(async (title: string) => title.toLowerCase().includes("kuroko") ? [canonical] : []),
    };
    const { discoverSharedCatalogueMatches } = await import("../src/services/anime-metadata-enrichment.js");
    const matches = await discoverSharedCatalogueMatches(source, [local], [provider]);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      anime: { id: "anixart:1952" },
      providers: ["anilist"],
      strongEvidenceProviders: ["anilist"],
    });
    expect(matches[0]?.reasons).toContain("Количество эпизодов различается, но это не опровергает совпадение: сервисы могут считать серии по-разному");
  });

  it("uses fuzzy title evidence only when a canonical catalogue search independently finds the same record", async () => {
    const source = anime("animego:214", "animego", "214", {
      titles: { english: "Kuroko's Basketball 2", synonyms: [] },
    });
    const local = anime("anixart:1952", "anixart", "1952", {
      titles: { english: "Kuroko's Basketball Season 2", synonyms: [] },
    });
    const canonical = anime("anilist:999", "anilist", "999", {
      titles: { english: "Kuroko's Basketball Season 2", synonyms: [] },
    });
    const provider: AnimeMetadataLookupProvider = {
      service: "anilist",
      searchByTitle: async () => [canonical],
    };
    const { discoverSharedCatalogueMatches } = await import("../src/services/anime-metadata-enrichment.js");
    const matches = await discoverSharedCatalogueMatches(source, [local], [provider]);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      anime: { id: "anixart:1952" },
      score: 90,
      strongEvidenceProviders: [],
    });
    expect(matches[0]?.reasons).toContain("Сопоставление требует ручной проверки");
  });

  it("does not link a sequel to the first season through a shared catalogue search", async () => {
    const source = anime("animego:214", "animego", "214", {
      titles: { english: "Kuroko's Basketball 2", romaji: "Kuroko no Basuke TV-2", synonyms: [] },
    });
    const firstSeason = anime("anixart:1951", "anixart", "1951", {
      titles: { english: "Kuroko's Basketball", romaji: "Kuroko no Basuke", synonyms: [] },
    });
    const seasonTwoCatalogue = anime("catalogue:999", "anilist", "999", {
      titles: { english: "Kuroko's Basketball 2", romaji: "Kuroko no Basuke TV-2", synonyms: [] },
    });
    const provider: AnimeMetadataLookupProvider = {
      service: "anilist",
      searchByTitle: async (title) => title.toLowerCase().includes("kuroko") ? [seasonTwoCatalogue] : [],
    };
    const { discoverSharedCatalogueMatches } = await import("../src/services/anime-metadata-enrichment.js");
    expect(await discoverSharedCatalogueMatches(source, [firstSeason], [provider])).toHaveLength(0);
  });

  it("rejects an explicitly different season even when titles share the franchise name", async () => {
    const source = anime("animego:214", "animego", "214", {
      titles: { english: "Kuroko's Basketball Season 2", romaji: "Kuroko no Basuke TV-2", synonyms: [] },
    });
    const firstSeason = anime("anixart:1951", "anixart", "1951", {
      titles: { english: "Kuroko's Basketball Season 1", romaji: "Kuroko no Basuke TV-1", synonyms: [] },
    });
    const catalogue = anime("catalogue:999", "anilist", "999", {
      titles: { english: "Kuroko's Basketball Season 2", romaji: "Kuroko no Basuke TV-2", synonyms: [] },
    });
    const provider: AnimeMetadataLookupProvider = {
      service: "anilist",
      searchByTitle: async () => [catalogue],
    };
    const { discoverSharedCatalogueMatches } = await import("../src/services/anime-metadata-enrichment.js");
    expect(await discoverSharedCatalogueMatches(source, [firstSeason], [provider])).toHaveLength(0);
  });

  it("keeps the Kuroko season-two cross-service match despite different episode totals", async () => {
    const source = anime("animego:214", "animego", "214", {
      titles: { english: "Kuroko's Basketball 2", synonyms: [] },
      episodes: 120,
    });
    const local = anime("anixart:1952", "anixart", "1952", {
      titles: { romaji: "Kuroko no Basuke TV-2", synonyms: ["Kuroko no Basuke 2nd Season"] },
      episodes: 24,
    });
    const catalogue = anime("catalogue:999", "anilist", "999", {
      titles: {
        english: "Kuroko's Basketball 2",
        romaji: "Kuroko no Basuke 2nd Season",
        synonyms: [],
      },
      externalIds: { anilist: "999", myanimelist: "12345" },
      episodes: 24,
    });
    const provider: AnimeMetadataLookupProvider = {
      service: "anilist",
      searchByTitle: async (title) => title.toLowerCase().includes("kuroko") ? [catalogue] : [],
    };
    const { discoverSharedCatalogueMatches } = await import("../src/services/anime-metadata-enrichment.js");
    const matches = await discoverSharedCatalogueMatches(source, [local], [provider]);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.anime.id).toBe("anixart:1952");
    expect(matches[0]?.sharedExternalIds).toEqual([{ service: "anilist", id: "999" }]);
    expect(matches[0]?.reasons).toContain("Количество эпизодов различается, но это не опровергает совпадение: сервисы могут считать серии по-разному");
  });

  it("adds only a small bonus for matching episode totals and never penalizes different totals", async () => {
    const source = anime("animego:episode-source", "animego", "episode-source", {
      episodes: 12, year: null, format: "UNKNOWN",
    });
    const sameCount = anime("anilist:episode-same", "anilist", "episode-same", {
      episodes: 12, year: null, format: "UNKNOWN",
    });
    const differentCount = anime("anilist:episode-different", "anilist", "episode-different", {
      episodes: 24, year: null, format: "UNKNOWN",
    });
    const sameReport = await discoverExternalIdEnrichment(source, [{
      service: "anilist", searchByTitle: async () => [sameCount],
    }]);
    const differentReport = await discoverExternalIdEnrichment(source, [{
      service: "anilist", searchByTitle: async () => [differentCount],
    }]);
    expect(sameReport.candidates[0]?.score).toBe(65);
    expect(sameReport.candidates[0]?.reasons).toContain("Совпадает количество эпизодов (+5)");
    expect(differentReport.candidates[0]?.score).toBe(60);
    expect(differentReport.candidates[0]?.reasons).toContain("Количество эпизодов различается и не снижает оценку");
  });

  it("raises confidence when an exact title and episode count are corroborated by a second catalogue", async () => {
    const source = anime("anixart:2891", "anixart", "2891", {
      titles: { english: "Небо, где встретились звёзды", synonyms: [] },
      year: 2019, format: "TV", episodes: 12,
    });
    const local = anime("animego:1290", "animego", "1290", {
      titles: { english: "Небо, где встретились звёзды", synonyms: [] },
      year: null, format: "UNKNOWN", episodes: 12,
    });
    const aniListRow = anime("metadata:anilist:104052", "anilist", "104052", {
      titles: { english: "Небо, где встретились звёзды", synonyms: [] },
      externalIds: { anilist: "104052", myanimelist: "37972" },
      year: 2019, format: "TV", episodes: 12,
    });
    const malRow = anime("metadata:myanimelist:37972", "myanimelist", "37972", {
      titles: { english: "Небо, где встретились звёзды", synonyms: [] },
      externalIds: { myanimelist: "37972" },
      year: 2019, format: "TV", episodes: 12,
    });
    const providers: AnimeMetadataLookupProvider[] = [
      { service: "anilist", searchByTitle: async () => [aniListRow] },
      { service: "myanimelist", searchByTitle: async () => [malRow] },
    ];
    const { discoverSharedCatalogueMatches } = await import("../src/services/anime-metadata-enrichment.js");
    const matches = await discoverSharedCatalogueMatches(source, [local], providers);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      anime: { id: "animego:1290" },
      providers: ["anilist", "myanimelist"],
      score: 80,
    });
    expect(matches[0]?.sharedExternalIds).toEqual(expect.arrayContaining([
      { service: "anilist", id: "104052" },
      { service: "myanimelist", id: "37972" },
    ]));
    expect(matches[0]?.reasons).toContain("Совпадение дополнительно подтверждено другим каталогом (+15)");
    expect(matches[0]?.reasons).toContain("Количество эпизодов совпадает и служит дополнительным слабым подтверждением");
  });

  it("reuses successful catalogue title lookups across a whole batch session", async () => {
    const sharedTitle = { english: "Shared catalogue title", synonyms: [] };
    const source = anime("anixart:source", "anixart", "source", { titles: sharedTitle });
    const local = anime("animego:local", "animego", "local", {
      titles: sharedTitle,
      externalIds: { animego: "local", anilist: "999" },
    });
    const catalogue = anime("metadata:anilist:999", "anilist", "999", { titles: sharedTitle });
    const searchByTitle = vi.fn(async () => [catalogue]);
    const provider: AnimeMetadataLookupProvider = { service: "anilist", searchByTitle };
    const { createCatalogueLookupSession, discoverSharedCatalogueMatches } =
      await import("../src/services/anime-metadata-enrichment.js");
    const session = createCatalogueLookupSession();

    await discoverSharedCatalogueMatches(source, [local], [provider], { session });
    await discoverSharedCatalogueMatches(source, [local], [provider], { session });

    expect(searchByTitle).toHaveBeenCalledTimes(1);
  });

  it("keeps healthy catalogue matches when another provider fails", async () => {
    const source = anime("anixart:source", "anixart", "source");
    const local = anime("animego:local", "animego", "local", {
      externalIds: { animego: "local", myanimelist: "12345" },
    });
    const catalogue = anime("metadata:mal:12345", "myanimelist", "12345");
    const failedProvider: AnimeMetadataLookupProvider = {
      service: "anilist",
      searchByTitle: async () => { throw new Error("HTTP 429"); },
    };
    const healthyProvider: AnimeMetadataLookupProvider = {
      service: "myanimelist",
      searchByTitle: async () => [catalogue],
    };
    const errors: string[] = [];
    const { discoverSharedCatalogueMatches } = await import("../src/services/anime-metadata-enrichment.js");

    const matches = await discoverSharedCatalogueMatches(
      source,
      [local],
      [failedProvider, healthyProvider],
      { onProviderError: (provider, message) => errors.push(`${provider}: ${message}`) },
    );

    expect(matches).toHaveLength(1);
    expect(matches[0]?.anime.id).toBe(local.id);
    expect(errors).toContain("anilist: HTTP 429");
  });

  it("rejects shared-catalogue candidates with a conflicting year", async () => {
    const source = anime("animego:214", "animego", "214");
    const wrongYear = anime("anixart:1", "anixart", "1", { year: 2024 });
    const provider: AnimeMetadataLookupProvider = { service: "anilist", searchByTitle: async () => [anime("anilist:999", "anilist", "999")] };
    const { discoverSharedCatalogueMatches } = await import("../src/services/anime-metadata-enrichment.js");
    expect(await discoverSharedCatalogueMatches(source, [wrongYear], [provider])).toHaveLength(0);
  });

  it("does not cache failed catalogue lookups, allowing a later provider retry", async () => {
    const { createCatalogueLookupSession } = await import("../src/services/anime-metadata-enrichment.js");
    let attempts = 0;
    const provider: AnimeMetadataLookupProvider = {
      service: "shikimori",
      searchByTitle: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("HTTP 429");
        return [];
      },
    };
    const session = createCatalogueLookupSession();

    await expect(session.search(provider, "Retryable Anime")).rejects.toThrow("HTTP 429");
    await expect(session.search(provider, "Retryable Anime")).resolves.toEqual([]);
    expect(attempts).toBe(2);
  });

  it("supports retrying one failed catalogue without querying healthy providers again", async () => {
    const source = anime("anixart:retry", "anixart", "retry");
    const local = anime("animego:retry", "animego", "retry", {
      externalIds: { animego: "retry", shikimori: "456" },
    });
    const healthySearch = vi.fn(async () => [anime("metadata:mal:12345", "myanimelist", "12345")]);
    const failedSearch = vi.fn(async () => { throw new Error("HTTP 429"); });
    const healthy: AnimeMetadataLookupProvider = { service: "myanimelist", searchByTitle: healthySearch };
    const failed: AnimeMetadataLookupProvider = { service: "shikimori", searchByTitle: failedSearch };
    const { discoverSharedCatalogueMatches } = await import("../src/services/anime-metadata-enrichment.js");

    await discoverSharedCatalogueMatches(source, [local], [healthy]);
    const healthyCallsBeforeRetry = healthySearch.mock.calls.length;
    await expect(discoverSharedCatalogueMatches(source, [local], [failed])).rejects.toThrow("HTTP 429");

    expect(healthyCallsBeforeRetry).toBeGreaterThan(0);
    expect(healthySearch).toHaveBeenCalledTimes(healthyCallsBeforeRetry);
    expect(failedSearch).toHaveBeenCalled();
  });


  it("rejects unrelated sequel titles before a shared catalogue ID can connect them", async () => {
    const source = anime("anixart:blue-box", "anixart", "blue-box", {
      titles: { english: "Blue Box Season 2", synonyms: [] },
      year: 2026,
      format: "TV",
    });
    const unrelated = anime("animego:grand-blue", "animego", "grand-blue", {
      titles: { english: "Grand Blue Season 2", synonyms: [] },
      year: 2026,
      format: "TV",
    });
    const search = vi.fn(async () => [anime("catalogue:shared", "anilist", "shared", {
      titles: { english: "Blue Box Season 2", synonyms: [] },
      year: 2026,
      format: "TV",
    })]);
    const { discoverSharedCatalogueMatches } = await import("../src/services/anime-metadata-enrichment.js");

    expect(await discoverSharedCatalogueMatches(source, [unrelated], [{
      service: "anilist",
      searchByTitle: search,
    }])).toEqual([]);
    expect(search).not.toHaveBeenCalled();
  });

  it("rejects a franchise spin-off subtitle even when year and format match", async () => {
    const source = anime("anixart:konosuba", "anixart", "konosuba", {
      titles: { english: "По велению адской сестры", synonyms: [] },
      year: 2015,
      format: "TV",
    });
    const spinOff = anime("animego:explosion", "animego", "explosion", {
      titles: { english: "По велению адской сестры Взрыв", synonyms: [] },
      year: 2015,
      format: "TV",
    });
    const search = vi.fn(async () => [source]);
    const { discoverSharedCatalogueMatches } = await import("../src/services/anime-metadata-enrichment.js");

    expect(await discoverSharedCatalogueMatches(source, [spinOff], [{
      service: "shikimori",
      searchByTitle: search,
    }])).toEqual([]);
    expect(search).not.toHaveBeenCalled();
  });

  it("keeps translated numeric titles reviewable when catalogue identity independently agrees", async () => {
    const source = anime("anixart:100-girls", "anixart", "100-girls", {
      titles: { english: "100 девушек, которые очень-очень-очень-очень-очень сильно тебя любят", synonyms: [] },
      year: 2023,
      format: "TV",
    });
    const local = anime("animego:100-girls", "animego", "100-girls", {
      titles: { english: "Сто девушек, которые очень-очень-очень-очень-очень сильно тебя любят", synonyms: [] },
      year: 2023,
      format: "TV",
    });
    const canonical = anime("catalogue:100-girls", "anilist", "100-girls", {
      titles: { english: "100 девушек, которые очень-очень-очень-очень-очень сильно тебя любят", synonyms: [] },
      year: 2023,
      format: "TV",
    });
    const { discoverSharedCatalogueMatches } = await import("../src/services/anime-metadata-enrichment.js");
    const matches = await discoverSharedCatalogueMatches(source, [local], [{
      service: "anilist",
      searchByTitle: async () => [canonical],
    }]);

    expect(matches).toHaveLength(1);
    expect(matches[0]?.anime.id).toBe(local.id);
  });

  it("matches cross-language season titles from an exact local search hit with corroborating identity fields", async () => {
    const source = anime("animego:100-girls-s3", "animego", "100-girls-s3", {
      titles: { english: "Сто девушек, которые очень-очень-очень-очень-очень сильно тебя любят 3", synonyms: [] },
      year: 2026,
      format: "TV",
      episodes: 12,
    });
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body ?? "{}")) as { variables?: { search?: string } };
      expect(request.variables?.search).toContain("Сто девушек");
      return new Response(JSON.stringify({ data: { Page: { media: [{
        id: 300001,
        idMal: 999001,
        title: {
          romaji: "Kimi no Koto ga Daidaidaidaidaisuki na 100-nin no Kanojo 3rd Season",
          english: "The 100 Girlfriends Who Really, Really, Really, Really, Really Love You Season 3",
          native: "君のことが大大大大大好きな100人の彼女 3期",
        },
        synonyms: ["Hyakkano 3rd Season"],
        format: "TV",
        status: "NOT_YET_RELEASED",
        episodes: 12,
        seasonYear: 2026,
        startDate: { year: 2026, month: 7, day: 1 },
        endDate: { year: null, month: null, day: null },
        season: "SUMMER",
        source: "MANGA",
        duration: 24,
        averageScore: 0,
        meanScore: 0,
        popularity: 1000,
        favourites: 10,
        description: "Season three synopsis.",
        bannerImage: null,
        countryOfOrigin: "JP",
        genres: ["Comedy", "Romance"],
        tags: [],
        studios: { nodes: [{ id: 1, name: "Bibury Animation Studios" }] },
        coverImage: { extraLarge: "https://example.com/100-girls.jpg", large: null },
      }] } } }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await findAniListMetadataMatch(source);
    expect(result?.metadata.externalIds).toMatchObject({ anilist: "300001", myanimelist: "999001" });
    expect(result?.metadata.titles).toMatchObject({
      english: source.titles.english,
      romaji: "Kimi no Koto ga Daidaidaidaidaisuki na 100-nin no Kanojo 3rd Season",
      native: "君のことが大大大大大好きな100人の彼女 3期",
    });
    expect(result?.metadata.titles.synonyms).toContain("Hyakkano 3rd Season");
    expect(result?.score).toBeGreaterThanOrEqual(75);
  });

  it("bridges Russian-only catalogue titles through Shikimori and resolves AniList by exact MAL ID", async () => {
    const source = anime("animego:100-girls-s3", "animego", "100-girls-s3", {
      titles: { english: "Сто девушек, которые очень-очень-очень-очень-очень сильно тебя любят 3", synonyms: [] },
      year: 2026,
      format: "TV",
      episodes: 12,
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("graphql.anilist.co")) {
        const body = String(init?.body ?? "");
        if (body.includes("SearchAnimeIdentity")) {
          return new Response(JSON.stringify({ data: { Page: { media: [] } } }), { status: 200 });
        }
        expect(body).toContain("EnrichAnimeByMalIds");
        return new Response(JSON.stringify({ data: { anime0: {
          id: 300001,
          idMal: 999001,
          title: {
            romaji: "Kimi no Koto ga Daidaidaidaidaisuki na 100-nin no Kanojo 3rd Season",
            english: "The 100 Girlfriends Who Really, Really, Really, Really, Really Love You Season 3",
            native: "君のことが大大大大大好きな100人の彼女 3期",
          },
          synonyms: ["Hyakkano 3rd Season"],
          format: "TV",
          status: "NOT_YET_RELEASED",
          episodes: 12,
          seasonYear: 2026,
          startDate: { year: 2026, month: 7, day: 1 },
          endDate: { year: null, month: null, day: null },
          averageScore: 0,
          meanScore: 0,
          popularity: 1000,
          favourites: 10,
          description: "Season three synopsis.",
          season: "SUMMER",
          duration: 24,
          countryOfOrigin: "JP",
          source: "MANGA",
          bannerImage: null,
          tags: [],
          studios: { nodes: [{ id: 1, name: "Bibury Animation Studios", isAnimationStudio: true }] },
          staff: { edges: [] },
          genres: ["Comedy", "Romance"],
          coverImage: { extraLarge: "https://example.com/100-girls.jpg", large: null },
        } } }), { status: 200 });
      }
      expect(url).toContain("https://shikimori.io/api/animes?search=");
      return new Response(JSON.stringify([{
        id: 700001,
        mal_id: 999001,
        name: "Kimi no Koto ga Daidaidaidaidaisuki na 100-nin no Kanojo 3rd Season",
        russian: source.titles.english,
        kind: "tv",
        episodes: 12,
        year: 2026,
      }]), { status: 200, headers: { "content-type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await findAniListMetadataMatch(source);
    expect(result?.metadata.externalIds).toMatchObject({ anilist: "300001", myanimelist: "999001" });
    expect(result?.metadata.synopsis).toBe("Season three synopsis.");
    expect(result?.reasons).toContain("Русское название подтверждено каталогом Shikimori, AniList найден по точному MAL ID");
  });

  it("accepts a unique exact-title result for an Anixart-only sparse local record", async () => {
    const source: AnimeIdentity = {
      id: "local:anixart-only",
      titles: { english: "Редкое русское название", synonyms: [] },
      externalIds: { anixart: "1952" },
      year: null,
      episodes: null,
    };
    const candidate: AnimeIdentity = {
      id: "catalogue:animego:77",
      titles: { romaji: "Редкое русское название", synonyms: [] },
      externalIds: { animego: "77" },
      year: null,
      episodes: null,
    };
    const report = await discoverExternalIdEnrichment(source, [{
      service: "animego", searchByTitle: async () => [candidate],
    }]);
    expect(report.candidates).toHaveLength(1);
    expect(report.candidates[0]).toMatchObject({ externalId: "77", status: "suggested", score: 60 });
  });

  it("uses the exact local search alias to validate cross-language catalogue hits", async () => {
    const source = anime("local:anixart-only", "anixart", "1952", {
      titles: { english: "Русское название сезон 3", synonyms: [] },
      year: 2026, format: "TV", episodes: 12,
    });
    const candidate = anime("catalogue:shikimori:300", "shikimori", "300", {
      titles: { romaji: "Japanese Romaji Season 3", english: "English Season 3", native: "日本語 第三期", synonyms: [] },
      externalIds: { shikimori: "300", myanimelist: "12345" },
      year: 2026, format: "TV", episodes: 12,
    });
    const searched: string[] = [];
    const report = await discoverExternalIdEnrichment(source, [{
      service: "shikimori",
      searchByTitle: async (query) => { searched.push(query); return [candidate]; },
    }]);
    expect(searched).toContain("Русское название сезон 3");
    expect(report.candidates).toHaveLength(1);
    expect(report.candidates[0]).toMatchObject({ externalId: "300", status: "suggested", score: 100 });
  });

  it("can search only missing provider IDs without re-querying already linked catalogues", async () => {
    const source = anime("local:partial", "anixart", "1952", {
      externalIds: { anixart: "1952", animego: "77" },
    });
    const alreadyLinked = vi.fn(async () => [anime("animego:77", "animego", "77")]);
    const missingProvider = vi.fn(async () => [anime("anilist:300", "anilist", "300")]);
    const report = await discoverExternalIdEnrichment(source, [
      { service: "animego", searchByTitle: alreadyLinked },
      { service: "anilist", searchByTitle: missingProvider },
    ], "", { onlyMissingIds: true, maxQueries: 2, stopAfterStrongMatch: true });
    expect(alreadyLinked).not.toHaveBeenCalled();
    expect(missingProvider).toHaveBeenCalledTimes(1);
    expect(report.skippedProviders).toContain("animego");
    expect(report.candidates[0]?.externalId).toBe("300");
  });

  it("registers all five public catalogue lookup providers", () => {
    expect(createDefaultMetadataLookupProviders().map((provider) => provider.service)).toEqual([
      "anilist", "myanimelist", "shikimori", "animego", "yummyanime",
    ]);
  });

  it("can discover Anixart IDs from connected/imported account-list identities", async () => {
    const indexed = anime("anixart:1952", "anixart", "1952", {
      titles: { english: "Русское название", romaji: "Original title", synonyms: ["Alternate title"] },
    });
    const provider = createStaticMetadataLookupProvider("anixart", [indexed]);
    const results = await provider.searchByTitle("Alternate title");
    expect(results).toHaveLength(1);
    expect(results[0]?.externalIds.anixart).toBe("1952");
  });

});
