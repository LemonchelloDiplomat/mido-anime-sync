import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnimeIdentity, ServiceId } from "../src/core/types.js";
import {
  applyApprovedMetadataEnrichment,
  autoEnrichAnimeMetadata,
  createLocalCatalogueLookupProvider,
  discoverExternalIdEnrichment,
  type AnimeMetadataLookupProvider,
  shikimoriTitleLookupProvider,
  aniListTitleLookupProvider,
  myAnimeListTitleLookupProvider,
  mapCatalogueMetadataLookupRow,
  createDefaultMetadataLookupProviders,
  getCatalogueProviderErrorMessage,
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
  it("preserves string and structured native HTTP errors instead of replacing them with a generic message", () => {
    expect(getCatalogueProviderErrorMessage("HTTP 403; host=shikimori.io")).toBe("HTTP 403; host=shikimori.io");
    expect(getCatalogueProviderErrorMessage({ message: "HTTP 429; retry-after=60" })).toBe("HTTP 429; retry-after=60");
  });

  it("reports the original Shikimori native-bridge error in enrichment diagnostics", async () => {
    const source = anime("animego:214", "animego", "214");
    const report = await discoverExternalIdEnrichment(source, [{
      service: "shikimori",
      searchByTitle: async () => {
        throw { message: "HTTP 403; content-type=text/plain; host=shikimori.io" };
      },
    }]);
    expect(report.errors).toEqual([{
      provider: "shikimori",
      message: "HTTP 403; content-type=text/plain; host=shikimori.io",
    }]);
  });

  it("treats zero MAL and Shikimori catalogue scores as unavailable", () => {
    const mal = mapCatalogueMetadataLookupRow("myanimelist", {
      mal_id: 123,
      title: "Unrated MAL title",
      score: 0,
    });
    const shikimori = mapCatalogueMetadataLookupRow("shikimori", {
      id: 456,
      name: "Unrated Shikimori title",
      score: 0,
    });
    expect(mal?.averageScore).toBeUndefined();
    expect(mal?.providerScores?.myanimelist?.averageScore).toBeUndefined();
    expect(shikimori?.averageScore).toBeUndefined();
    expect(shikimori?.providerScores?.shikimori?.averageScore).toBeUndefined();
  });

  it("prefers WebP poster variants and labels MAL/Shikimori poster provenance", () => {
    const mal = mapCatalogueMetadataLookupRow("myanimelist", {
      mal_id: 123,
      title: "WebP poster",
      images: {
        webp: { large_image_url: "https://img.example/poster.webp" },
        jpg: { large_image_url: "https://img.example/poster.jpg" },
      },
    });
    const shikimori = mapCatalogueMetadataLookupRow("shikimori", {
      id: 456,
      name: "Shikimori poster",
      poster: { original: "https://img.example/shiki.jpg" },
    });

    expect(mal).toMatchObject({ posterUrl: "https://img.example/poster.webp", posterSource: "MyAnimeList" });
    expect(shikimori).toMatchObject({ posterUrl: "https://img.example/shiki.jpg", posterSource: "Shikimori" });
  });

  it("omits zero AniList averages from title lookup results", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      data: { Page: { media: [{
        id: 500,
        title: { romaji: "Unrated title" },
        averageScore: 0,
        meanScore: 0,
      }] } },
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const rows = await aniListTitleLookupProvider.searchByTitle("Unrated title");
    expect(rows[0]?.averageScore).toBeUndefined();
    expect(rows[0]?.providerScores?.anilist?.averageScore).toBeUndefined();
    expect(rows[0]?.providerScores?.anilist?.meanScore).toBeUndefined();
  });

  it("includes every supported catalogue source in the default enrichment registry", () => {
    expect(createDefaultMetadataLookupProviders().map((provider) => provider.service)).toEqual([
      "anilist", "myanimelist", "shikimori", "animego", "yummyanime",
    ]);
    expect(createDefaultMetadataLookupProviders().map((provider) => provider.service)).not.toContain("anixart");
  });

  it("promotes a legacy provider-keyed ID and automatically enriches a unique localized-title match", async () => {
    const source = anime("animego:214", "animego", "214", {
      titles: { russian: "Атака титанов", synonyms: [] },
      externalIds: {},
      year: 2013,
      format: "TV",
    });
    const candidate = anime("anilist:999", "anilist", "999", {
      titles: {
        romaji: "Shingeki no Kyojin",
        english: "Attack on Titan",
        synonyms: ["Атака титанов"],
      },
      externalIds: { anilist: "999", myanimelist: "16498" },
      genres: ["Action", "Drama"],
      synopsis: "Humanity fights for survival.",
      bannerUrl: "https://example.test/banner.jpg",
    });
    const result = await autoEnrichAnimeMetadata(source, [{
      service: "anilist",
      searchByTitle: async () => [candidate],
    }]);

    expect(result.anime.id).toBe("animego:214");
    expect(result.anime.externalIds).toMatchObject({
      animego: "214",
      anilist: "999",
      myanimelist: "16498",
    });
    expect(result.anime.titles.russian).toBe("Атака титанов");
    expect(result.anime.genres).toContain("Action");
    expect(result.anime.synopsis).toBe("Humanity fights for survival.");
    expect(result.anime.bannerUrl).toBe("https://example.test/banner.jpg");
    expect(result.linkedProviders).toEqual(["anilist"]);
    expect(result.ambiguousProviders).toEqual([]);
  });

  it("uses imported Anixart rows as a local catalogue source without network access", async () => {
    const importedAnixart = anime("anixart:1952", "anixart", "1952", {
      titles: { russian: "Атака титанов", synonyms: ["Attack on Titan"] },
      externalIds: { anixart: "1952" },
      year: 2013,
      format: "TV",
      genres: ["Action", "Drama"],
      ageRating: "R17",
      providerScores: {
        anixart: {
          averageScore: { value: 4.5, scale: 5, normalizedValue: 90, kind: "average" },
        },
      },
    });
    const provider = createLocalCatalogueLookupProvider("anixart", [importedAnixart]);
    const rows = await provider.searchByTitle("Атака титанов");

    expect(rows).toEqual([importedAnixart]);
    expect(await provider.searchByTitle("One Piece")).toEqual([]);
  });

  it("automatically attaches an imported Anixart ID and metadata to a unique matching library title", async () => {
    const source = anime("animego:214", "animego", "214", {
      titles: { russian: "Атака титанов", synonyms: [] },
      externalIds: {},
      year: 2013,
      format: "TV",
    });
    const importedAnixart = anime("anixart:1952", "anixart", "1952", {
      titles: { russian: "Атака титанов", synonyms: ["Attack on Titan"] },
      externalIds: { anixart: "1952" },
      year: 2013,
      format: "TV",
      genres: ["Action", "Drama"],
    });
    const result = await autoEnrichAnimeMetadata(source, [
      createLocalCatalogueLookupProvider("anixart", [importedAnixart]),
    ]);

    expect(result.anime.id).toBe("animego:214");
    expect(result.anime.externalIds).toMatchObject({ animego: "214", anixart: "1952" });
    expect(result.anime.genres).toEqual(expect.arrayContaining(["Action", "Drama"]));
    expect(result.linkedProviders).toEqual(["anixart"]);
  });

  it("does not automatically link multiple equally strong catalogue candidates", async () => {
    const source = anime("animego:214", "animego", "214", {
      titles: { russian: "Атака титанов", synonyms: [] },
      externalIds: {},
    });
    const candidates = ["999", "1000"].map((id) => anime("anilist:" + id, "anilist", id, {
      titles: { english: "Attack on Titan", synonyms: ["Атака титанов"] },
    }));
    const result = await autoEnrichAnimeMetadata(source, [{
      service: "anilist",
      searchByTitle: async () => candidates,
    }]);

    expect(result.anime.externalIds.anilist).toBeUndefined();
    expect(result.ambiguousProviders).toEqual(["anilist"]);
    expect(result.linkedProviders).toEqual([]);
  });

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

  it("bridges different catalogue titles through a shared exact MAL ID", async () => {
    const source = anime("animego:214", "animego", "214", {
      titles: { english: "Localized Streaming Title", synonyms: [] },
      externalIds: { animego: "214", myanimelist: "12345" },
    });
    const candidate = anime("anilist:999", "anilist", "999", {
      titles: { romaji: "Different Official Catalogue Title", synonyms: [] },
      externalIds: { anilist: "999", myanimelist: "12345" },
    });
    const report = await discoverExternalIdEnrichment(source, [{
      service: "anilist",
      searchByTitle: async () => [candidate],
    }]);
    expect(report.candidates).toHaveLength(1);
    expect(report.candidates[0]).toMatchObject({
      externalId: "999",
      score: 90,
      status: "review",
    });
    expect(report.candidates[0]?.reasons).toContain("Совпадает точный MyAnimeList ID при разных названиях");
    expect(report.candidates[0]?.reasons).toContain("MyAnimeList ID может объединять несколько записей сезонов: нужна ручная проверка");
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
      expect(request.query).toContain("staff");
      expect(request.query).toContain("characters");
      expect(request.query).toContain("voiceActors");
      expect(request.query).toContain("tags");
      expect(request.query).toContain("meanScore");
      expect(request.query).toContain("bannerImage");
      expect(request.query).toContain("isMediaSpoiler");
      expect(request.query).toContain("isAdult");
      expect(request.query).not.toContain("isAdultSpoiler");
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
        startDate: { year: 2013, month: 4, day: 5 },
        endDate: { year: 2013, month: 6, day: 28 },
        averageScore: 82,
        meanScore: 79,
        description: "A detailed AniList synopsis.",
        season: "SPRING",
        duration: 24,
        countryOfOrigin: "JP",
        source: "MANGA",
        bannerImage: "https://example.test/banner.jpg",
        favourites: 321,
        popularity: 654,
        genres: ["Action", "Drama"],
        tags: [
          { name: "Revenge", category: "Theme", rank: 80, isGeneralSpoiler: false, isMediaSpoiler: false, isAdult: false },
          { name: "Shounen", category: "Demographic", rank: 90, isGeneralSpoiler: false, isMediaSpoiler: false, isAdult: false },
        ],
        studios: { nodes: [{ id: 7, name: "Studio Example", isAnimationStudio: true }] },
        staff: { edges: [{ role: "Director", node: { id: 8, name: { full: "Example Director" } } }] },
        characters: { edges: [{
          role: "MAIN",
          node: {
            id: 900,
            name: { full: "Example Hero", native: "主人公" },
            image: { large: "https://example.test/hero.jpg" },
            voiceActors: [{
              id: 901,
              name: { full: "Example Voice Actor" },
              languageV2: "Japanese",
            }],
          },
        }] },
        coverImage: { extraLarge: "https://example.test/poster.jpg", large: "https://example.test/poster-small.jpg" },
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
      startDate: "2013-04-05",
      endDate: "2013-06-28",
      season: "SPRING",
      seasonYear: 2013,
      durationMinutes: 24,
      countryOfOrigin: "JP",
      sourceMaterial: "MANGA",
      synopsis: "A detailed AniList synopsis.",
      posterUrl: "https://example.test/poster.jpg",
      posterSource: "AniList",
      bannerUrl: "https://example.test/banner.jpg",
      averageScore: 8.2,
      genres: ["Action", "Drama"],
      themes: ["Revenge"],
      demographics: ["Shounen"],
      studios: [{ name: "Studio Example", externalId: "7" }],
      staff: [{ name: "Example Director", externalId: "8", role: "Director" }],
      characters: [{
        name: "Example Hero",
        nativeName: "主人公",
        externalId: "900",
        role: "MAIN",
        imageUrl: "https://example.test/hero.jpg",
        voiceActors: [{
          name: "Example Voice Actor",
          externalId: "901",
          language: "Japanese",
          role: "Voice Actor",
        }],
      }],
      providerScores: {
        anilist: {
          averageScore: { value: 82, scale: 100, normalizedValue: 82, kind: "average" },
          meanScore: { value: 79, scale: 100, normalizedValue: 79, kind: "mean" },
          popularity: 654,
          favorites: 321,
        },
      },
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

});


describe("catalogue metadata normalization", () => {
  it("maps rich MyAnimeList metadata without losing provider-native score details", () => {
    const mapped = mapCatalogueMetadataLookupRow("myanimelist", {
      mal_id: 123,
      title: "Kimi no Koto ga Da大大大大好きな100人の彼女",
      title_english: "The 100 Girlfriends Who Really, Really, Really, Really, Really Love You",
      title_japanese: "君のことが大大大大大好きな100人の彼女",
      title_synonyms: ["Hyakkano"],
      type: "TV",
      episodes: 12,
      duration: "23 min per ep",
      score: 8.2,
      scored_by: 12345,
      rating: "PG-13 - Teens 13 or older",
      aired: { from: "2023-10-08T00:00:00+00:00", to: "2023-12-24T00:00:00+00:00" },
      images: { jpg: { large_image_url: "https://example.test/poster.jpg" } },
      synopsis: "A sample synopsis.",
      genres: [{ name: "Comedy" }, { name: "Romance" }],
      studios: [{ mal_id: 1, name: "Bibury Animation Studios" }],
      producers: [{ mal_id: 2, name: "Producer" }],
      source: "Manga",
      status: "Finished Airing",
    });

    expect(mapped).toMatchObject({
      id: "metadata:myanimelist:123",
      year: 2023,
      format: "TV",
      episodes: 12,
      durationMinutes: 23,
      startDate: "2023-10-08T00:00:00+00:00",
      endDate: "2023-12-24T00:00:00+00:00",
      posterUrl: "https://example.test/poster.jpg",
      synopsis: "A sample synopsis.",
      genres: ["Comedy", "Romance"],
      studios: [{ name: "Bibury Animation Studios", externalId: "1" }],
      sourceMaterial: "Manga",
      ageRating: "PG13",
      releaseStatus: "RELEASED",
      providerScores: {
        myanimelist: {
          averageScore: {
            value: 8.2,
            scale: 10,
            voteCount: 12345,
          },
        },
      },
    });
    expect(mapped?.titles.synonyms).toContain("Hyakkano");
  });

  it("maps Shikimori Russian titles, posters, dates and score data", () => {
    const mapped = mapCatalogueMetadataLookupRow("shikimori", {
      id: 456,
      name: "Sankarea",
      russian: "Санка Рэа",
      english: "Sankarea: Undying Love",
      japanese: "さんかれあ",
      synonyms: ["Sanka Rea"],
      kind: "tv",
      episodes: 12,
      episodes_aired: 12,
      score: 7.3,
      rates_count: 2500,
      aired_on: "2012-04-06",
      released_on: "2012-06-29",
      poster: { original: "https://example.test/shikimori-poster.jpg" },
      description: "Shikimori synopsis.",
      genres: [{ name: "Comedy" }, { name: "Horror" }],
      studios: [{ id: 7, name: "Studio Deen" }],
      status: "released",
      season: "spring_2012",
    });

    expect(mapped).toMatchObject({
      id: "metadata:shikimori:456",
      year: 2012,
      format: "TV",
      episodes: 12,
      episodesAired: 12,
      startDate: "2012-04-06",
      endDate: "2012-06-29",
      posterUrl: "https://example.test/shikimori-poster.jpg",
      synopsis: "Shikimori synopsis.",
      genres: ["Comedy", "Horror"],
      studios: [{ name: "Studio Deen", externalId: "7" }],
      releaseStatus: "RELEASED",
      season: "SPRING",
      seasonYear: 2012,
    });
    expect(mapped?.titles.russian).toBe("Санка Рэа");
    expect(mapped?.titles.synonyms).toContain("Санка Рэа");
    expect(mapped?.providerScores?.shikimori?.averageScore?.voteCount).toBe(2500);
  });
});
