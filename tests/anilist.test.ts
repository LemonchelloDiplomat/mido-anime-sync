import { afterEach, describe, expect, it, vi } from "vitest";
import { browseAniListAnime, clearAniListBrowseCache, searchAniListAnime } from "../src/services/anilist.js";

const sampleMedia = {
  id: 154587,
  idMal: 52991,
  title: {
    romaji: "Sousou no Frieren",
    english: "Frieren: Beyond Journey's End",
    native: "葬送のフリーレン",
  },
  synonyms: ["Frieren"],
  format: "TV",
  status: "FINISHED",
  episodes: 28,
  seasonYear: 2023,
  startDate: { year: 2023, month: 9, day: 29 },
  averageScore: 91,
  description: "<p>A quiet <strong>journey</strong> begins.</p>",
  genres: ["Приключения", "Драма", "Фэнтези"],
  coverImage: {
    extraLarge: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx154587-abc.jpg",
    large: "https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx154587-abc.jpg",
  },
};

afterEach(() => {
  vi.restoreAllMocks();
  clearAniListBrowseCache();
});

describe("AniList catalogue search", () => {
  it("does not make a request for an empty or one-character query", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    await expect(searchAniListAnime(" ")).resolves.toEqual([]);
    await expect(searchAniListAnime("a")).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requests anime and maps AniList metadata to the local model", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        data: { Page: { media: [sampleMedia] } },
      }), { status: 200 }),
    );

    const result = await searchAniListAnime(" Frieren ");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [, request] = fetchMock.mock.calls[0]!;
    const body = JSON.parse(String(request?.body));
    expect(body.variables).toEqual({ search: "Frieren", page: 1, perPage: 20 });

    expect(result).toHaveLength(1);
    // AniList exposes MAL IDs, not Shikimori's native IDs. Never synthesize
    // a Shikimori ID from idMal because those identifiers are not universally identical.
    expect(result[0]?.externalIds).not.toHaveProperty("shikimori");
    expect(result[0]).toMatchObject({
      id: "anilist:154587",
      titles: {
        romaji: "Sousou no Frieren",
        english: "Frieren: Beyond Journey's End",
        native: "葬送のフリーレン",
        synonyms: ["Frieren"],
      },
      externalIds: { anilist: "154587", myanimelist: "52991" },
      year: 2023,
      format: "TV",
      episodes: 28,
      genres: ["Приключения", "Драма", "Фэнтези"],
      posterUrl: sampleMedia.coverImage.extraLarge,
      posterSource: "AniList",
      averageScore: 9.1,
      synopsis: "A quiet journey begins.",
      startDate: "2023-09-29",
      releaseStatus: "RELEASED",
    });
  });

  it("uses the season year if the exact start date is unavailable", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        data: { Page: { media: [{
          ...sampleMedia,
          startDate: { year: 2024, month: null, day: null },
          seasonYear: 2024,
          status: "RELEASING",
          format: "TV_SHORT",
          averageScore: null,
          idMal: null,
        }] } },
      }), { status: 200 }),
    );

    const [result] = await searchAniListAnime("Frieren");
    expect(result?.year).toBe(2024);
    expect(result?.startDate).toBeNull();
    expect(result?.format).toBe("TV_SHORT");
    expect(result?.releaseStatus).toBe("ONGOING");
    expect(result?.averageScore).toBeNull();
    expect(result?.externalIds.myanimelist).toBeUndefined();
  });

  it("reports AniList rate limiting clearly", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 429 }));
    await expect(searchAniListAnime("Frieren")).rejects.toThrow(/через минуту/i);
  });

  it("reports HTTP and GraphQL errors", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("", { status: 503 }),
    );
    await expect(searchAniListAnime("Frieren")).rejects.toThrow(/HTTP 503/);

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ errors: [{ message: "Invalid query" }] }), { status: 200 }),
    );
    await expect(searchAniListAnime("Frieren")).rejects.toThrow("Invalid query");
  });

  it("passes an abort signal to fetch", async () => {
    const controller = new AbortController();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ data: { Page: { media: [] } } }), { status: 200 }),
    );

    await searchAniListAnime("Frieren", controller.signal);
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });
});

describe("AniList public catalog discovery", () => {
  it("loads a populated first page without requiring a search query", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        data: { Page: { pageInfo: { hasNextPage: true, total: 8123 }, media: [sampleMedia] } },
      }), { status: 200 }),
    );

    const result = await browseAniListAnime();

    expect(fetchMock).toHaveBeenCalledOnce();
    const [, request] = fetchMock.mock.calls[0]!;
    const body = JSON.parse(String(request?.body));
    expect(body.variables).toMatchObject({
      search: null, page: 1, perPage: 24, genres: null, format: null,
      status: null, year: null, sort: ["POPULARITY_DESC"],
    });
    expect(result).toMatchObject({
      page: 1, hasNextPage: true, total: 8123,
      items: [{ id: "anilist:154587", externalIds: { anilist: "154587" } }],
    });
  });

  it("passes catalogue filters, sorting and pagination and composes the abort signal with a timeout", async () => {
    const controller = new AbortController();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        data: { Page: { pageInfo: { hasNextPage: false, total: 1 }, media: [sampleMedia] } },
      }), { status: 200 }),
    );

    const result = await browseAniListAnime({
      query: "Frieren", page: 3, perPage: 30, genres: ["Fantasy", "Drama"],
      format: "TV", status: "FINISHED", year: 2023, sort: "SCORE_DESC",
    }, controller.signal);

    const [, request] = fetchMock.mock.calls[0]!;
    const body = JSON.parse(String(request?.body));
    expect(body.variables).toEqual({
      search: "Frieren", page: 3, perPage: 30, genres: ["Fantasy", "Drama"],
      format: "TV", status: "FINISHED", year: 2023, sort: ["SCORE_DESC"],
    });
    expect(request?.signal).toBeInstanceOf(AbortSignal);
    expect(request?.signal).not.toBe(controller.signal);
    expect(request?.signal?.aborted).toBe(false);
    controller.abort();
    expect(request?.signal?.aborted).toBe(true);
    expect(result.hasNextPage).toBe(false);
  });

  it("clamps page size and reports HTTP and GraphQL failures", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    fetchMock.mockResolvedValueOnce(new Response("", { status: 503 }));
    await expect(browseAniListAnime({ perPage: 100 })).rejects.toThrow(/HTTP 503/);

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ errors: [{ message: "Invalid filter" }] }), { status: 200 }));
    await expect(browseAniListAnime()).rejects.toThrow("Invalid filter");
  });

  it("retries an unexpectedly empty unfiltered catalogue with a minimal AniList query", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: { Page: { pageInfo: { hasNextPage: false, currentPage: 1, total: 0 }, media: [] } },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: { Page: { pageInfo: { hasNextPage: true, currentPage: 1, total: 8123 }, media: [sampleMedia] } },
      }), { status: 200 }));

    const result = await browseAniListAnime();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const fallbackBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(fallbackBody.query).toContain("BrowseAnimeFallback");
    expect(fallbackBody.query).not.toContain("staff");
    expect(fallbackBody.query).toContain("description");
    expect(result).toMatchObject({ total: 8123, hasNextPage: true });
    expect(result.items).toHaveLength(1);
  });

  it("reports a suspiciously empty popular catalogue instead of showing a false no-results state", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: { Page: { pageInfo: { hasNextPage: false, currentPage: 1, total: 0 }, media: [] } },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: { Page: { pageInfo: { hasNextPage: false, currentPage: 1, total: 0 }, media: [] } },
      }), { status: 200 }));

    await expect(browseAniListAnime()).rejects.toThrow(/дважды вернул пустой список/i);
  });

  it("reuses a recent discovery page from the in-memory session cache", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({
        data: { Page: { pageInfo: { hasNextPage: false, currentPage: 1, total: 1 }, media: [sampleMedia] } },
      }), { status: 200 }),
    );
    await browseAniListAnime();
    await browseAniListAnime();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not convert malformed GraphQL payloads into an empty catalogue", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ data: { Page: {} } }), { status: 200 }),
    );
    await expect(browseAniListAnime()).rejects.toThrow(/неполный ответ/i);
  });

  it("explains network failures separately from a genuinely empty result", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(browseAniListAnime()).rejects.toThrow(/подключиться к AniList GraphQL/i);
  });
});
