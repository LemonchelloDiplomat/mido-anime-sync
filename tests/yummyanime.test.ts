import { describe, expect, it } from "vitest";
import {
  parseYummyAccountSnapshot,
  parseYummyDetails,
  parseYummySearch,
  parseYummyWatchHistory,
  mergeYummyAccountEntries,
  markYummyProgressUnknown,
} from "../src/services/yummyanime.js";

const catalogFixture = {
  response: {
    anime: [{
      anime_id: 10001,
      title: "Sample Chronicle",
      original_title: "サンプル",
      other_titles: ["Sample Chronicle EN"],
      year: 2024,
      type: "tv",
      anime_status: { alias: "ongoing" },
      description: "Synopsis",
      poster: { huge: "https://img.example/poster.jpg" },
      rating: { average: 8.2 },
      episodes: { aired: 12, count: 24 },
      genres: [{ title: "Adventure" }],
      remote_ids: { myanimelist_id: 900001, shikimori_id: 900002 },
    }],
    total: 1,
    limit: 20,
    offset: 0,
  },
};

describe("YummyAnime adapter", () => {
  it("parses search results and keeps verified external IDs", () => {
    const result = parseYummySearch(catalogFixture, 1);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      provider: "yummyanime",
      externalId: "10001",
      title: "Sample Chronicle",
      year: 2024,
      episodeCount: 24,
      posterUrl: "https://img.example/poster.jpg",
      rating: 8.2,
    });
    expect(result.items[0]?.url).toContain("yummyani.me");
    expect(result.hasNextPage).toBe(false);
  });

  it("does not invent a catalog rating when the API omits or returns an invalid value", () => {
    const withoutRating = parseYummySearch({ response: { anime: [{ anime_id: 1, title: "No rating" }], total: 1, limit: 20, offset: 0 } });
    const invalidRating = parseYummySearch({ response: { anime: [{ anime_id: 2, title: "Invalid rating", rating: { average: 12 } }], total: 1, limit: 20, offset: 0 } });
    expect(withoutRating.items[0]?.rating).toBeUndefined();
    expect(invalidRating.items[0]?.rating).toBeUndefined();
  });

  it("maps episode variants and retains player URLs only in live catalog details", () => {
    const details = parseYummyDetails({
      response: {
        anime_id: 10001,
        anime_url: "https://yummyani.me/catalog/item/sample-chronicle",
        title: "Sample Chronicle",
        episodes: { count: 24 },
      },
    }, {
      response: [
        {
          video_id: 50001,
          number: "1",
          iframe_url: "https://player.example/embed?token=temporary",
          data: { dubbing: "Studio Example", player: "Kodik" },
        },
        {
          video_id: 50002,
          number: "1",
          data: { translation: "Subtitles Team", player: "Sibnet" },
        },
        {
          video_id: 50003,
          number: "2",
          data: JSON.stringify({ translation: "Subtitles Team", player: "Sibnet" }),
        },
      ],
    });
    expect(details.seasons[0]?.episodes.map((episode) => episode.number)).toEqual([1, 2]);
    expect(details.seasons[0]?.episodes[0]?.voiceTracks).toEqual([
      { externalId: "50001", name: "Studio Example", playerUrl: "https://player.example/embed?token=temporary", playerName: "Kodik" },
      { externalId: "50002", name: "Subtitles Team", playerUrl: null, playerName: "Sibnet" },
    ]);
    expect(details.seasons[0]?.episodes[1]?.voiceTracks).toEqual([
      { externalId: "50003", name: "Subtitles Team", playerUrl: null, playerName: "Sibnet" },
    ]);
    expect(details.voices.map((voice) => voice.name)).toEqual(["Studio Example", "Subtitles Team"]);
    expect(details.seasons[0]?.episodes[1]?.voiceTracks?.[0]?.playerUrl).toBeNull();
    expect(details.seasons[0]?.episodes[0]?.voiceTracks?.[0]?.playerUrl).toContain("player.example");
  });

  it("imports a YummyAnime list into its own source entries without touching other services", () => {
    const snapshot = parseYummyAccountSnapshot({
      response: [{
        anime_id: 10001,
        title: "Sample Chronicle",
        year: 2024,
        episodes: { count: 24 },
        poster: { huge: "https://img.example/poster.jpg" },
        user: {
          rate: 9,
          list: {
            is_fav: true,
            list: { id: 0, title: "Watching" },
            progress: 5,
          },
        },
        date: 1786000000,
      }],
    });
    expect(snapshot.anime[0]?.id).toBe("yummyanime:10001");
    expect(snapshot.entries[0]).toMatchObject({
      animeId: "yummyanime:10001",
      source: "yummyanime",
      status: "WATCHING",
      progress: 5,
      score: 90,
      favorite: true,
    });
    expect(snapshot.sourceEntries).toEqual(snapshot.entries);
  });

  it("groups remote watch history by title and keeps the furthest episode", () => {
    const snapshot = parseYummyWatchHistory({
      response: [
        { anime_id: 10001, anime_title: "Sample Chronicle", episode: 2, video_id: 50002, date: 1786000000, time: 300, duration: 1440 },
        { anime_id: 10001, anime_title: "Sample Chronicle", episode: 5, video_id: 50005, date: 1786100000, time: 90, duration: 1440 },
      ],
    });
    expect(snapshot.entries).toHaveLength(1);
    expect(snapshot.entries[0]).toMatchObject({
      animeId: "yummyanime:10001",
      source: "yummyanime",
      status: "WATCHING",
      progress: 5,
    });
    expect(snapshot.entries[0]?.sourceMetadata?.videoIds).toEqual(["50002", "50005"]);
  });

  it("treats an explicit zero account rating as a known unscored value", () => {
    const snapshot = parseYummyAccountSnapshot({
      response: [{
        anime_id: 10004, title: "Unrated Chronicle",
        user: { rate: 0, list: { list: { id: 0, title: "Watching" }, progress: 0 } },
      }],
    });
    expect(snapshot.entries[0]).toMatchObject({
      score: null,
      sourceMetadata: { scoreKnown: true, originalScore: 0 },
    });
  });

  it("parses the provider's nested watch-history shape with ep_title and anime metadata", () => {
    const snapshot = parseYummyWatchHistory({
      response: [
        { anime: { id: 10002, title: "Nested Chronicle", poster: { huge: "https://img.example/nested.jpg" } },
          video: { id: 51001, number: 1 }, ep_title: "1", watched_at: "2026-12-10T12:00:00.000Z" },
        { anime_id: 10002, anime_title: "Nested Chronicle", ep_title: "2", video_id: 51002 },
      ],
    });
    expect(snapshot.anime).toHaveLength(1);
    expect(snapshot.anime[0]).toMatchObject({
      id: "yummyanime:10002",
      titles: { romaji: "Nested Chronicle" },
      posterUrl: "https://img.example/nested.jpg",
    });
    expect(snapshot.entries[0]).toMatchObject({ animeId: "yummyanime:10002", progress: 2, sourceMetadata: { statusKnown: false, progressKnown: true, scoreKnown: false, favoriteKnown: false } });
    expect(snapshot.entries[0]?.sourceMetadata?.videoIds).toEqual(["51001", "51002"]);
  });

  it("merges watch history into list entries without replacing status, score or favorite", () => {
    const list = parseYummyAccountSnapshot({
      response: [{
        anime_id: 10003, title: "List Chronicle",
        user: { rate: 9, list: { list: { id: 0, title: "Watching" }, progress: 2, is_fav: true } },
      }],
    });
    const history = parseYummyWatchHistory({
      response: [
        { anime_id: 10003, anime_title: "List Chronicle", ep_title: "4", video_id: 52004 },
      ],
    });
    const merged = mergeYummyAccountEntries(list.entries, history);
    expect(merged[0]).toMatchObject({
      status: "WATCHING", progress: 4, score: 90, favorite: true,
      sourceMetadata: { statusKnown: true, progressKnown: true, scoreKnown: true, favoriteKnown: true },
    });
  });

  it("preserves known fields when the provider returns an unknown list status", () => {
    const snapshot = parseYummyAccountSnapshot({
      response: [{
        anime_id: 10005,
        title: "Future Status Chronicle",
        user: { rate: 8, list: { list: { id: 99, title: "New provider state" }, progress: 3, is_fav: true } },
      }],
    });
    expect(snapshot.entries).toHaveLength(1);
    expect(snapshot.entries[0]).toMatchObject({
      status: "PLANNING",
      progress: 3,
      score: 80,
      favorite: true,
      sourceMetadata: {
        statusKnown: false,
        progressKnown: true,
        scoreKnown: true,
        favoriteKnown: true,
      },
    });
  });

  it("accepts lower and zero progress from a complete YummyAnime watch-history snapshot", () => {
    const list = parseYummyAccountSnapshot({
      response: [{
        anime_id: 10006,
        title: "Progress Reset Chronicle",
        user: { rate: 9, list: { list: { id: 0, title: "Watching" }, progress: 5, is_fav: true } },
      }, {
        anime_id: 10007,
        title: "Progress Cleared Chronicle",
        user: { rate: 7, list: { list: { id: 0, title: "Watching" }, progress: 4 } },
      }],
    });
    const history = parseYummyWatchHistory({
      response: [{ anime_id: 10006, anime_title: "Progress Reset Chronicle", ep_title: "3", video_id: 53003 }],
    });
    const merged = mergeYummyAccountEntries(list.entries, history);
    expect(merged.find((entry) => entry.animeId === "yummyanime:10006")).toMatchObject({
      progress: 3,
      score: 90,
      favorite: true,
      sourceMetadata: { progressKnown: true, scoreKnown: true, favoriteKnown: true },
    });
    expect(merged.find((entry) => entry.animeId === "yummyanime:10007")).toMatchObject({
      progress: 0,
      score: 70,
      sourceMetadata: { progressKnown: true, scoreKnown: true },
    });
  });

  it("marks only progress unknown when watch history cannot be fetched", () => {
    const snapshot = parseYummyAccountSnapshot({
      response: [{
        anime_id: 10008,
        title: "History Offline Chronicle",
        user: { rate: 8, list: { list: { id: 0, title: "Watching" }, progress: 5, is_fav: true } },
      }],
    });
    const [entry] = markYummyProgressUnknown(snapshot.entries);
    expect(entry).toMatchObject({
      status: "WATCHING",
      progress: 5,
      score: 80,
      favorite: true,
      sourceMetadata: {
        statusKnown: true,
        progressKnown: false,
        scoreKnown: true,
        favoriteKnown: true,
      },
    });
  });

  it("rejects malformed and duplicate account records instead of silently dropping them", () => {
    expect(() => parseYummyAccountSnapshot({ response: [{ title: "Missing ID" }] }))
      .toThrow("без корректного ID");
    expect(() => parseYummyAccountSnapshot({ response: [
      { anime_id: 10001, title: "One", user: { list: { list: { id: 0 } } } },
      { anime_id: 10001, title: "Duplicate", user: { list: { list: { id: 1 } } } },
    ] })).toThrow("повторяющийся ID");
  });
});
