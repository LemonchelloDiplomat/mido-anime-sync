import { describe, expect, it } from "vitest";
import type { AnimeIdentity } from "../src/core/types.js";
import { clearStreamingResolverSessionCache, explainAnimeGoSearchMatches, getAnimeGoSearchQueries, getPlaybackAttemptOrder, getKnownCrossServiceIds, isDirectMediaUrl, matchStreamingSearchTitle, normalizeStreamingTitle, resolveEpisodePlayer, resolveStreamingIds, sortStreamingVoices, streamingResolverCapabilities } from "../src/services/streaming-resolver.js";

const anime: AnimeIdentity = {
  id: "anilist:1",
  year: 2023,
  titles: {
    romaji: "Sousou no Frieren",
    english: "Frieren: Beyond Journey's End",
    synonyms: ["Frieren"],
  },
  externalIds: { anilist: "1", myanimelist: "52991" },
};

describe("streaming resolver identity matching", () => {
  it("prefers an exact MAL identity over title-only candidates", () => {
    const result = matchStreamingSearchTitle(anime, [
      { provider: "animego", externalId: "wrong", url: "/", title: "Frieren", alternativeTitles: [], year: 2023 },
      { provider: "animego", externalId: "mal-match", url: "/", title: "Another title", alternativeTitles: [], year: 2020,
        identity: { ...anime, externalIds: { animego: "mal-match", myanimelist: "52991" } } },
    ]);
    expect(result?.externalId).toBe("mal-match");
  });

  it("matches normalized romaji/English titles when the year is compatible", () => {
    const result = matchStreamingSearchTitle(anime, [
      { provider: "yummyanime", externalId: "bad-year", url: "/", title: "Sousou no Frieren", alternativeTitles: [], year: 2022 },
      { provider: "yummyanime", externalId: "good", url: "/", title: "Frieren: Beyond Journey's End", alternativeTitles: [], year: 2023 },
    ]);
    expect(result?.externalId).toBe("good");
  });

  it("uses Russian/native AniList titles and later synonyms when matching provider catalogs", () => {
    const attackOnTitan: AnimeIdentity = {
      id: "anilist:16498",
      year: 2013,
      titles: {
        romaji: "Shingeki no Kyojin",
        english: "Attack on Titan",
        russian: "Атака титанов",
        native: "進撃の巨人",
        synonyms: ["Shingeki no Kyojin Season 1", "Attack on Titan Season One", "Атака титанов: Первый сезон", "進撃の巨人 Season 1"],
      },
      externalIds: { anilist: "16498", myanimelist: "16498" },
    };

    expect(matchStreamingSearchTitle(attackOnTitan, [
      { provider: "animego", externalId: "aot-s1", url: "/", title: "Атака титанов", alternativeTitles: [], year: 2013 },
    ])?.externalId).toBe("aot-s1");

    expect(matchStreamingSearchTitle(attackOnTitan, [
      { provider: "animego", externalId: "aot-alias", url: "/", title: "進撃の巨人 Season 1", alternativeTitles: [], year: 2013 },
    ])?.externalId).toBe("aot-alias");
  });

  it("does not silently fall back from AnimeGO when no reliable title is found", () => {
    expect(getPlaybackAttemptOrder("animego", true)).toEqual(["animego"]);
    expect(getPlaybackAttemptOrder("yummyanime", true)).toEqual(["yummyanime", "animego", "anixart"]);
    expect(getPlaybackAttemptOrder("yummyanime", false)).toEqual(["yummyanime"]);
  });

  it("never sends short initialisms such as AoT and SnK as standalone AnimeGO searches", () => {
    const attackOnTitan: AnimeIdentity = {
      id: "anilist:16498",
      titles: { romaji: "Shingeki no Kyojin", english: "Attack on Titan", russian: "Атака титанов",
        native: "進撃の巨人", synonyms: ["AoT", "SnK", "Attack on Titan Season One"] },
      externalIds: { anilist: "16498", myanimelist: "16498" },
    };
    expect(getAnimeGoSearchQueries(attackOnTitan)).toEqual([
      "Shingeki no Kyojin", "Attack on Titan", "Атака титанов", "進撃の巨人", "Attack on Titan Season One",
    ]);
  });

  it("does not match a provider title from a different known release year", () => {
    const result = matchStreamingSearchTitle(anime, [
      { provider: "animego", externalId: "wrong-year", url: "/", title: "Sousou no Frieren", alternativeTitles: [], year: 2022 },
    ]);
    expect(result).toBeNull();
  });

  it("normalizes ё/е and removes season suffixes without changing the core title", () => {
    expect(normalizeStreamingTitle("Атака титанов: 1 сезон")).toBe(normalizeStreamingTitle("Атака титанов"));
    expect(normalizeStreamingTitle("Ёжик в тумане")).toBe(normalizeStreamingTitle("Ежик в тумане"));
    expect(normalizeStreamingTitle("Attack on Titan Season 1")).toBe(normalizeStreamingTitle("Attack on Titan"));
  });

  it("explains close AnimeGO candidates without silently accepting them", () => {
    const result = explainAnimeGoSearchMatches(anime, [
      { provider: "animego", externalId: "close", url: "/", title: "Frieren Beyond Journey", alternativeTitles: [], year: 2023 },
    ]);
    expect(result).toHaveLength(1);
    const candidate = result[0]!;
    expect(candidate.accepted).toBe(false);
    expect(candidate.reason).toContain("close candidate");
    expect(candidate.score).toBeGreaterThanOrEqual(0.6);
  });

  it("uses a stored AnimeGO external ID before issuing title search requests", async () => {
    clearStreamingResolverSessionCache();
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/api/animego/anime/12345")) {
        return new Response(JSON.stringify({
          provider: "animego", externalId: "12345", url: "https://animego.me/anime/12345",
          title: "Attack on Titan", alternativeTitles: [], seasons: [], voices: [],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      throw new Error("unexpected request " + url);
    }) as typeof fetch;
    try {
      const identity: AnimeIdentity = {
        ...anime,
        externalIds: { ...anime.externalIds, animego: "12345" },
      };
      const result = await resolveStreamingIds(identity);
      expect(result.animego).toBe("12345");
      expect(calls.some((url) => url.includes("/api/animego/search"))).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
      clearStreamingResolverSessionCache();
    }
  });

  it("recognizes MP4 and HLS URLs as direct streams but rejects unsafe schemes", () => {
    expect(isDirectMediaUrl("https://cdn.example/video.mp4?token=abc")).toBe(true);
    expect(isDirectMediaUrl("https://cdn.example/master.m3u8")).toBe(true);
    expect(isDirectMediaUrl("javascript:alert(1)")).toBe(false);
    expect(isDirectMediaUrl("https://player.example/embed/123")).toBe(false);
  });

  it("sorts available player translations in a stable provider/name order", () => {
    const voices = sortStreamingVoices([
      { externalId: "z", name: "AniDUB", playerName: "Kodik", playerUrl: "https://kodik.example/embed/z" },
      { externalId: "a", name: "2x2", playerName: "CVH", playerUrl: "https://cvh.example/embed/a" },
      { externalId: "b", name: "AniLibria", playerName: "Kodik", playerUrl: "https://kodik.example/embed/b" },
      { externalId: "missing", name: "Unavailable", playerName: "Kodik", playerUrl: null },
    ]);
    expect(voices.map((voice) => voice.externalId)).toEqual(["a", "z", "b"]);
    expect(sortStreamingVoices(voices).map((voice) => voice.externalId)).toEqual(["a", "z", "b"]);
  });

  it("keeps MAL and Shikimori IDs distinct instead of assuming they are interchangeable", () => {
    expect(getKnownCrossServiceIds(anime)).toEqual({ mal: "52991", shikimori: null });
    expect(streamingResolverCapabilities).toMatchObject({ animego: true, yummyanime: true, anixart: false });
  });
  it("reuses voice tracks from title details instead of requesting the AnimeGO player endpoint twice", async () => {
    clearStreamingResolverSessionCache();
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/api/animego/anime/16")) {
        return new Response(JSON.stringify({
          provider: "animego",
          externalId: "16",
          url: "https://animego.me/anime/shingeki-no-kyojin-16",
          title: "Атака титанов",
          alternativeTitles: ["Shingeki no Kyojin"],
          seasons: [{
            number: 1,
            title: "Основной сезон",
            episodes: [{ externalId: "16", number: 1, title: "1 серия", url: "https://animego.me/anime/shingeki-no-kyojin-16", seasonNumber: 1 }],
          }],
          voices: [{
            externalId: "77:Aniboom:1",
            name: "Оригинал",
            playerName: "Aniboom",
            playerUrl: "https://aniboom.one/embed/example",
          }],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      throw new Error("unexpected request " + url);
    }) as typeof fetch;
    try {
      const result = await resolveEpisodePlayer(anime, 1, "animego", { animegoExternalId: "16" });
      expect(result.selectedVoice.name).toBe("Оригинал");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain("/api/animego/anime/16");
    } finally {
      globalThis.fetch = originalFetch;
      clearStreamingResolverSessionCache();
    }
  });

  it("loads episode 2 continuation tracks instead of reusing episode 1 embeds", async () => {
    clearStreamingResolverSessionCache();
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/api/animego/anime/16")) {
        return new Response(JSON.stringify({
          provider: "animego",
          externalId: "16",
          url: "https://animego.me/anime/shingeki-no-kyojin-16",
          title: "Атака титанов",
          alternativeTitles: ["Shingeki no Kyojin"],
          seasons: [{
            number: 1,
            title: "Основной сезон",
            episodes: [
              { externalId: "31", number: 1, title: "To You, in 2000 Years", url: "https://animego.me/anime/shingeki-no-kyojin-16", seasonNumber: 1 },
              { externalId: "32", number: 2, title: "That Day - The Fall of Shiganshina", url: "https://animego.me/anime/shingeki-no-kyojin-16", seasonNumber: 1 },
            ],
          }],
          voices: [{
            externalId: "1:AniBoom:1",
            name: "AniDUB",
            playerName: "AniBoom",
            playerUrl: "https://aniboom.one/embed/episode-1",
            episodeIds: ["31"],
          }],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/api/animego/episode/16?")) {
        return new Response(JSON.stringify({
          voices: [{
            externalId: "6:AniBoom:1",
            name: "Студийная Банда",
            playerName: "AniBoom",
            playerUrl: "https://aniboom.one/embed/PQmM3xGXDlG?episode=2&translation=1&episodes=1",
            episodeIds: ["32"],
          }],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      throw new Error("unexpected request " + url);
    }) as typeof fetch;
    try {
      const result = await resolveEpisodePlayer(anime, 2, "animego", { animegoExternalId: "16" });
      expect(result.episodeNumber).toBe(2);
      expect(result.selectedVoice.name).toBe("Студийная Банда");
      expect(result.url).toContain("episode=2");
      expect(calls).toHaveLength(2);
      expect(calls[0]).toContain("/api/animego/anime/16");
      expect(calls[1]).toContain("/api/animego/episode/16?referer=");
      expect(calls[1]).toContain("episode=2");
      expect(calls[1]).toContain("episodeId=32");
      expect(calls.some((url) => url.includes("/embed/episode-1"))).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
      clearStreamingResolverSessionCache();
    }
  });

});
