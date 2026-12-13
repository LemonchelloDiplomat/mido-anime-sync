import { describe, expect, it } from "vitest";
import {
  parseYummyAccountSnapshot,
  parseYummyDetails,
  parseYummySearch,
  parseYummyWatchHistory,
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
    const nullRating = parseYummySearch({ response: { anime: [{ anime_id: 3, title: "Null rating", rating: { average: null } }], total: 1, limit: 20, offset: 0 } });
    expect(withoutRating.items[0]?.rating).toBeUndefined();
    expect(invalidRating.items[0]?.rating).toBeUndefined();
    expect(nullRating.items[0]?.rating).toBeUndefined();
  });

  it("maps the full set of available title metadata without inventing missing fields", () => {
    const details = parseYummyDetails({
      response: {
        anime_id: 10001,
        anime_url: "https://yummyani.me/catalog/item/sample-chronicle",
        title: "Sample Chronicle",
        title_english: "Sample Chronicle EN",
        title_russian: "Примерная хроника",
        japanese: "サンプル",
        other_titles: ["Sample Chronicle Alt"],
        year: 2024,
        type: "tv",
        anime_status: { alias: "ongoing" },
        description: "Synopsis",
        background: "Production background",
        banner_url: "https://img.example/banner.jpg",
        poster: { huge: "https://img.example/poster.jpg" },
        rating: { average: 8.2 },
        episodes: { aired: 12, count: 24 },
        duration: "24 min",
        season: "fall_2024",
        start_date: "2024-10-01",
        end_date: "2024-12-20",
        age_rating: "PG-13",
        source: "Manga",
        country: "JP",
        genres: [{ title: "Adventure" }],
        tags: [{ title: "Found family", category: "Theme" }],
        themes: [{ title: "Time travel" }],
        demographics: [{ title: "Seinen" }],
        studios: [{ id: 7, name: "Studio Example" }],
        producers: [{ id: 8, name: "Producer Example" }],
        remote_ids: { myanimelist_id: 900001, shikimori_id: 900002 },
      },
    });
    expect(details.identity).toMatchObject({
      titles: {
        english: "Sample Chronicle EN",
        russian: "Примерная хроника",
        native: "サンプル",
      },
      episodesAired: 12,
      durationMinutes: 24,
      season: "FALL",
      seasonYear: 2024,
      startDate: "2024-10-01",
      endDate: "2024-12-20",
      ageRating: "PG13",
      sourceMaterial: "Manga",
      countryOfOrigin: "JP",
      background: "Production background",
      bannerUrl: "https://img.example/banner.jpg",
      posterUrl: "https://img.example/poster.jpg",
      posterSource: "YummyAnime",
      tags: [{ name: "Found family", category: "Theme" }],
      themes: ["Time travel"],
      demographics: ["Seinen"],
      studios: [{ name: "Studio Example", externalId: "7", role: "studio" }],
      producers: [{ name: "Producer Example", externalId: "8", role: "producer" }],
      providerScores: {
        yummyanime: { averageScore: { value: 8.2, scale: 10, normalizedValue: 82 } },
      },
    });
  });

  it("does not turn an explicit null catalogue rating into a zero score", () => {
    const details = parseYummyDetails({
      response: {
        anime_id: 10002,
        title: "Unrated title",
        rating: null,
      },
    });
    expect(details.rating).toBeUndefined();
    expect(details.identity?.averageScore).toBeNull();
    expect(details.identity?.providerScores?.yummyanime?.averageScore).toBeUndefined();

    const zeroRating = parseYummyDetails({
      response: { anime_id: 10003, title: "Zero rating", rating: 0 },
    });
    expect(zeroRating.rating).toBeUndefined();
    expect(zeroRating.identity?.averageScore).toBeNull();
    expect(zeroRating.identity?.providerScores?.yummyanime?.averageScore).toBeUndefined();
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
      sourceMetadata: { progressKnown: true, scoreKnown: true, favoriteKnown: true },
    });
    expect(snapshot.sourceEntries).toEqual(snapshot.entries);
  });

  it("marks omitted YummyAnime personal fields as unknown instead of importing zero or false as real values", () => {
    const snapshot = parseYummyAccountSnapshot({
      response: [{
        anime_id: 10002,
        title: "Partially populated account row",
        user: { list: { list: { id: 0, title: "Watching" } } },
      }],
    });
    expect(snapshot.sourceEntries[0]).toMatchObject({
      status: "WATCHING",
      progress: 0,
      score: null,
      favorite: false,
      sourceMetadata: { progressKnown: false, scoreKnown: false, favoriteKnown: false, updatedAtKnown: false },
    });
  });


  it("rejects unknown YummyAnime list statuses instead of silently dropping account rows", () => {
    expect(() => parseYummyAccountSnapshot({
      response: [{
        anime_id: 10004,
        title: "Unknown list status",
        user: { list: { list: { id: 4, title: "Unrecognized" }, progress: 3 } },
      }],
    })).toThrow("неизвестный статус списка: 4");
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
    expect(snapshot.entries[0]?.sourceMetadata).toMatchObject({
      statusKnown: false,
      progressKnown: true,
      scoreKnown: false,
      favoriteKnown: false,
      updatedAtKnown: true,
    });
    expect(snapshot.entries[0]?.sourceMetadata?.videoIds).toEqual(["50002", "50005"]);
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
