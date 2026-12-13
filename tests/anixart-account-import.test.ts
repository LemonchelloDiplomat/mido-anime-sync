import { describe, expect, it } from "vitest";
import { normalizeAnixartAccountList, anixartStatusToAnimeStatus } from "../src/services/anixart-account-import.js";
import type { AnixartAccountListSnapshot } from "../src/services/anixart-mobile-api.js";

function payload(): AnixartAccountListSnapshot {
  return {
    provider: "anixart", profileId: 10, accountLabel: "$Mido",
    fetchedAt: "2026-12-03T00:00:00.000Z", total: 3,
    lists: [
      { status: 1, pages: 1, items: [{ id: 20069, title_ru: "Звёздное дитя 3", title_original: "Oshi no Ko 3rd Season", title_alt: "[Oshi No Ko] Season 3\nРебёнок идола 3", year: "2026", episodes_total: 11, episodes_released: 11, duration: 23, genres: "драма, сэйнэн", studio: "Doga Kobo", image: "https://s.anixmirai.com/posters/a.jpg", grade: 4.8, vote_count: 100, your_vote: 0, is_favorite: false, is_viewed: false, last_view_episode: null }] },
      { status: 2, pages: 1, items: [{ id: 18075, title_ru: "Алый Нексус", title_original: "Scarlet Nexus", year: "2021", episodes_total: 26, grade: 4, your_vote: 0 }] },
      { status: 3, pages: 24, items: [{ id: 296, title_ru: "Князь тьмы с задней парты", title_original: "Ichiban Ushiro no Daimaou", year: "2010", episodes_total: 12 }] },
      { status: 4, pages: 0, items: [] }, { status: 5, pages: 0, items: [] },
    ],
  };
}
describe("Anixart account import", () => {
  it("maps all five confirmed list buckets", () => {
    expect([1,2,3,4,5].map((n) => anixartStatusToAnimeStatus(n as 1|2|3|4|5)))
      .toEqual(["WATCHING","PLANNING","COMPLETED","ON_HOLD","DROPPED"]);
  });
  it("normalizes IDs, titles, poster and catalog metadata", () => {
    const result = normalizeAnixartAccountList(payload());
    expect(result.snapshot.anime).toHaveLength(3);
    expect(result.snapshot.anime[0]?.id).toBe("anixart:20069");
    expect(result.snapshot.anime[0]?.externalIds.anixart).toBe("20069");
    expect(result.snapshot.anime[0]?.titles.romaji).toBe("Oshi no Ko 3rd Season");
    expect(result.snapshot.anime[0]?.titles.russian).toBe("Звёздное дитя 3");
    expect(result.snapshot.anime[0]?.posterUrl).toBe("https://s.anixmirai.com/posters/a.jpg");
    expect(result.snapshot.anime[0]?.posterSource).toBe("Anixart");
    expect(result.snapshot.anime[0]?.episodes).toBe(11);
  });
  it("maps verified common catalog fields while retaining provider-native metadata", () => {
    const data = payload();
    data.lists[0]!.items[0] = {
      ...(data.lists[0]!.items[0] as object),
      category: { name: "Сериал" },
      release_date: "2026-01-10",
      age_rating: "16+",
      status: { id: 2 },
    };
    const anime = normalizeAnixartAccountList(data).snapshot.anime[0]!;
    expect(anime.format).toBe("TV");
    expect(anime.startDate).toBe("2026-01-10");
    expect(anime.startDateParts).toEqual({ year: 2026, month: 1, day: 10 });
    expect(anime.ageRating).toBe("R17");
    expect(anime.providerMetadata?.anixart).toMatchObject({
      category: "Сериал",
      rawAgeRating: "16+",
      releaseDate: "2026-01-10",
      statusId: 2,
    });
  });
  it("does not guess unknown formats, ratings or malformed dates", () => {
    const data = payload();
    data.lists[0]!.items[0] = {
      ...(data.lists[0]!.items[0] as object),
      category: { name: "Неизвестный тип" },
      release_date: "2026-19-45",
      age_rating: "неизвестно",
    };
    const anime = normalizeAnixartAccountList(data).snapshot.anime[0]!;
    expect(anime.format).toBeUndefined();
    expect(anime.startDate).toBeUndefined();
    expect(anime.ageRating).toBeUndefined();
  });
  it("does not create an Anixart average score from an explicit zero grade", () => {
    const data = payload();
    data.lists[0]!.items[0] = {
      ...(data.lists[0]!.items[0] as object),
      grade: 0,
      your_vote: 0,
    };
    const anime = normalizeAnixartAccountList(data).snapshot.anime[0]!;
    expect(anime.averageScore).toBeUndefined();
    expect(anime.providerScores?.anixart?.averageScore).toBeUndefined();
  });

  it("imports list status but does not invent personal progress or score", () => {
    const entries = normalizeAnixartAccountList(payload()).snapshot.sourceEntries;
    expect(entries.map((entry) => entry.status)).toEqual(["WATCHING","PLANNING","COMPLETED"]);
    expect(entries[0]?.progress).toBe(0);
    expect(entries[0]?.sourceMetadata?.progressKnown).toBe(false);
    expect(entries[0]?.score).toBeNull();
    expect(entries[0]?.sourceMetadata?.scoreKnown).toBe(false);
  });
  it("preserves the personal favorite flag only when supplied", () => {
    const data = payload();
    data.lists[0]!.items[0] = { ...(data.lists[0]!.items[0] as object), is_favorite: true };
    const entry = normalizeAnixartAccountList(data).snapshot.sourceEntries[0];
    expect(entry?.favorite).toBe(true);
    expect(entry?.sourceMetadata?.favoriteKnown).toBe(true);
  });
  it("merges same-status duplicate IDs instead of dropping richer metadata", () => {
    const data = payload();
    const minimal = { id: 20069, title_ru: "Звёздное дитя 3", title_original: "Oshi no Ko 3rd Season" };
    const richer = {
      id: 20069, title_ru: "Звёздное дитя 3", title_original: "Oshi no Ko 3rd Season",
      title_alt: "[Oshi No Ko] Season 3", year: "2026", episodes_total: 11,
      episodes_released: 8, duration: 23, genres: "драма, сэйнэн", studio: "Doga Kobo",
      image: "https://s.anixmirai.com/posters/a.jpg", grade: 4.8, vote_count: 100,
      your_vote: 4, is_favorite: true, last_view_episode: 8,
    };
    data.lists[0]!.items = [minimal, richer];

    const result = normalizeAnixartAccountList(data);
    expect(result.snapshot.anime).toHaveLength(3);
    const anime = result.snapshot.anime.find((item) => item.id === "anixart:20069")!;
    const entry = result.snapshot.sourceEntries.find((item) => item.animeId === "anixart:20069")!;
    expect(anime.year).toBe(2026);
    expect(anime.episodes).toBe(11);
    expect(anime.genres).toEqual(["драма", "сэйнэн"]);
    expect(anime.studios).toEqual([{ name: "Doga Kobo" }]);
    expect(anime.providerScores?.anixart?.averageScore?.value).toBe(4.8);
    expect(entry.score).toBe(8);
    expect(entry.favorite).toBe(true);
    expect(entry.progress).toBe(0);
    expect(entry.sourceMetadata?.progressKnown).toBe(false);
    expect(entry.sourceMetadata?.scoreKnown).toBe(true);
    expect(entry.sourceMetadata?.favoriteKnown).toBe(true);
  });

  it("skips malformed records and rejects duplicate IDs across conflicting lists", () => {
    const data = payload();
    data.lists[0]!.items.push({ title_ru: "No ID" });
    expect(normalizeAnixartAccountList(data).skipped).toBe(1);
    data.lists[1]!.items.push(data.lists[0]!.items[0]);
    expect(() => normalizeAnixartAccountList(data)).toThrow(/multiple status lists/i);
  });
});
