import { describe, expect, it } from "vitest";
import type { AnimeIdentity, AnimeListEntry, AnimeSnapshotV4 } from "../src/core/types.js";
import { reconcileStreamingAccountSnapshot } from "../src/services/streaming-account-import.js";

function identity(id: string, externalIds: AnimeIdentity["externalIds"] = {}): AnimeIdentity {
  return {
    id,
    titles: { romaji: "Same Anime", synonyms: [] },
    externalIds,
    year: 2024,
    episodes: 12,
    genres: [],
    posterUrl: null,
    averageScore: null,
  };
}

function snapshot(anime: AnimeIdentity): AnimeSnapshotV4 {
  const entry: AnimeListEntry = {
    animeId: anime.id,
    status: "WATCHING",
    progress: 4,
    score: null,
    favorite: false,
    updatedAt: "2026-11-20T00:00:00.000Z",
    source: "yummyanime",
  };
  return {
    schemaVersion: 4,
    exportedAt: "2026-11-20T00:00:00.000Z",
    anime: [anime],
    entries: [entry],
    sourceEntries: [entry],
    conflictResolutions: [],
    animeRelations: [],
  };
}

describe("streaming account import reconciliation", () => {
  it("maps a YummyAnime record to an existing title only through an exact MAL ID", () => {
    const incoming = identity("yummyanime:456", { yummyanime: "456", myanimelist: "123" });
    const local = identity("local:1", { myanimelist: "123" });
    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local]);

    expect(result.anime).toHaveLength(1);
    expect(result.anime[0]?.id).toBe("local:1");
    expect(result.anime[0]?.externalIds).toMatchObject({ myanimelist: "123", yummyanime: "456" });
    expect(result.entries[0]?.animeId).toBe("local:1");
    expect(result.sourceEntries[0]?.animeId).toBe("local:1");
  });

  it("reconciles AnimeGO and AnixART snapshots through exact provider IDs", () => {
    for (const [service, externalId] of [["animego", "naruto-123"], ["anixart", "7360"]] as const) {
      const incoming = identity(service + ":" + externalId, { [service]: externalId });
      const local = identity("local:" + service, { [service]: externalId });
      const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local]);
      expect(result.anime).toHaveLength(1);
      expect(result.anime[0]?.id).toBe(local.id);
      expect(result.entries[0]?.animeId).toBe(local.id);
    }
  });

  it("replaces a root-only placeholder poster with a real incoming poster URL", () => {
    const incoming = identity("animego:123", { animego: "123" });
    incoming.posterUrl = "https://img.cdngos.com/posters/123.jpg";
    const local = identity("local:1", { animego: "123" });
    local.posterUrl = "https://cdngos.com";
    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local]);
    expect(result.anime[0]?.posterUrl).toBe("https://img.cdngos.com/posters/123.jpg");
  });

  it("does not merge matching titles when there is no shared external ID", () => {
    const incoming = identity("yummyanime:456", { yummyanime: "456" });
    const local = identity("local:1");
    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local]);

    expect(result.anime.map((anime) => anime.id)).toEqual(["yummyanime:456"]);
    expect(result.entries[0]?.animeId).toBe("yummyanime:456");
  });

  it("matches Anixart records to an existing title by exact alias, year and episode count", () => {
    const incoming = identity("anixart:7360", { anixart: "7360" });
    incoming.titles = { english: "Наруто", romaji: "Naruto", synonyms: ["ナルト"], };
    incoming.year = 2002;
    incoming.episodes = 220;
    const local = identity("mal:20", { myanimelist: "20" });
    local.titles = { english: "Naruto", romaji: "Naruto", synonyms: ["Наруто", "ナルト"] };
    local.year = 2002;
    local.episodes = 220;

    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local], "anixart");

    expect(result.anime).toHaveLength(1);
    expect(result.anime[0]?.id).toBe("mal:20");
    expect(result.anime[0]?.externalIds).toMatchObject({ anixart: "7360", myanimelist: "20" });
    expect(result.entries[0]?.animeId).toBe("mal:20");
    expect(result.sourceEntries[0]?.animeId).toBe("mal:20");
  });

  it("does not merge Anixart title matches when the release years conflict", () => {
    const incoming = identity("anixart:7360", { anixart: "7360" });
    incoming.titles = { english: "Same Anime", synonyms: [] };
    incoming.year = 2024;
    const differentYear = identity("mal:20", { myanimelist: "20" });
    differentYear.year = 2010;

    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [differentYear], "anixart");

    expect(result.anime.map((anime) => anime.id)).toEqual(["anixart:7360"]);
  });

  it("matches Kuroko no Basuke TV-2 with Kuroko's Basketball 2", () => {
    const incoming = identity("anixart:1095", { anixart: "1095" });
    incoming.titles = { romaji: "Kuroko no Basuke TV-2", english: "Баскетбол Куроко ТВ-2", synonyms: ["Kuroko no Basuke TV-2"] };
    incoming.year = 2013;
    incoming.episodes = 25;
    const local = identity("animego:532", { animego: "532" });
    local.titles = { romaji: "Баскетбол Куроко 2", synonyms: ["Kuroko's Basketball 2", "Kuroko no Basket 2nd Season"] };
    local.year = 2013;
    local.episodes = 25;

    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local], "anixart");

    expect(result.anime).toHaveLength(1);
    expect(result.anime[0]?.id).toBe("animego:532");
    expect(result.anime[0]?.externalIds).toMatchObject({ animego: "532", anixart: "1095" });
  });

  it("matches Saiki Kusuo despite provider episode-count conventions (120 short vs 24 standard)", () => {
    const incoming = identity("anixart:1952", { anixart: "1952" });
    incoming.titles = { romaji: "Saiki Kusuo no Psi Nan", english: "Несладкая жизнь псионика Сайки Кусуо", synonyms: ["Saiki Kusuo no Psi Nan"] };
    incoming.year = 2016;
    incoming.episodes = 24;
    incoming.durationMinutes = 24;
    incoming.providerMetadata = { anixart: { category: "Сериал" } };
    const local = identity("animego:214", { animego: "214" });
    local.titles = { romaji: "Ох уж этот экстрасенс Сайки Кусуо!", synonyms: ["The Disastrous Life of Saiki K.", "Saiki Kusuo no Ψ-nan"] };
    local.year = 2016;
    local.episodes = 120;
    local.durationMinutes = 5;

    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local], "anixart");

    expect(result.anime).toHaveLength(1);
    expect(result.anime[0]?.id).toBe("animego:214");

    const secondSeason = identity("anixart:saiki-2", { anixart: "saiki-2" });
    secondSeason.titles = { romaji: "Saiki Kusuo no Sainan", english: "Несладкая жизнь псионика Сайки Кусуо 2", synonyms: ["Saiki Kusuo no Sainan"] };
    secondSeason.year = 2018;
    secondSeason.episodes = 24;
    const localSecondSeason = identity("animego:saiki-2", { animego: "saiki-2" });
    localSecondSeason.titles = { romaji: "Ох уж этот экстрасенс Сайки Кусуо! 2", synonyms: ["Saiki Kusuo no Ψ-nan 2", "The Disastrous Life of Saiki K. 2"] };
    localSecondSeason.year = 2018;
    localSecondSeason.episodes = 24;

    const secondSeasonResult = reconcileStreamingAccountSnapshot(snapshot(secondSeason), [localSecondSeason], "anixart");
    expect(secondSeasonResult.anime).toHaveLength(1);
    expect(secondSeasonResult.anime[0]?.id).toBe("animego:saiki-2");
  });

  it("matches common short titles and alternate spellings such as NouCome and Hyouka", () => {
    const noucome = identity("anixart:noucome", { anixart: "noucome" });
    noucome.titles = { romaji: "NouCome", synonyms: [] };
    noucome.year = 2013;
    noucome.episodes = 10;
    const localNoucome = identity("animego:noucome", { animego: "noucome" });
    localNoucome.titles = { romaji: "Школьной романтической комедии мешают мои мысленные выборы", synonyms: ["My Mental Choices Are Completely Interfering With My School Romantic Comedy", "Ore no Nounai Sentakushi ga, Gakuen Love Comedy wo Zenryoku de Jama Shiteiru"] };
    localNoucome.year = 2013;
    localNoucome.episodes = 10;

    const noucomeResult = reconcileStreamingAccountSnapshot(snapshot(noucome), [localNoucome], "anixart");
    expect(noucomeResult.anime).toHaveLength(1);
    expect(noucomeResult.anime[0]?.id).toBe("animego:noucome");

    const hyouka = identity("anixart:hyouka", { anixart: "hyouka" });
    hyouka.titles = { romaji: "Hyouka: You can't escape", english: "Хëка", synonyms: ["Hyouka: You can't escape"] };
    hyouka.year = 2012;
    hyouka.episodes = 22;
    const localHyouka = identity("animego:hyouka", { animego: "hyouka" });
    localHyouka.titles = { romaji: "Хёка", synonyms: ["Hyouka"] };
    localHyouka.year = 2012;
    localHyouka.episodes = 22;

    const hyoukaResult = reconcileStreamingAccountSnapshot(snapshot(hyouka), [localHyouka], "anixart");
    expect(hyoukaResult.anime).toHaveLength(1);
    expect(hyoukaResult.anime[0]?.id).toBe("animego:hyouka");
  });

  it("does not merge different seasons or an OVA with a movie from the same franchise", () => {
    const incomingSeason = identity("anixart:season-3", { anixart: "season-3" });
    incomingSeason.titles = { romaji: "Kuroko no Basuke TV-3", synonyms: ["Kuroko no Basuke TV-3"] };
    incomingSeason.year = 2015;
    incomingSeason.episodes = 25;
    const localSeason = identity("animego:season-2", { animego: "season-2" });
    localSeason.titles = { romaji: "Kuroko's Basketball 2", synonyms: ["Kuroko no Basket 2nd Season"] };
    localSeason.year = 2015;
    localSeason.episodes = 25;

    const seasonResult = reconcileStreamingAccountSnapshot(snapshot(incomingSeason), [localSeason], "anixart");
    expect(seasonResult.anime.map((anime) => anime.id)).toEqual(["anixart:season-3"]);

    const incomingOva = identity("anixart:kono-ova", { anixart: "kono-ova" });
    incomingOva.titles = { romaji: "Kono Subarashii Sekai ni Shukufuku wo! OVA", synonyms: ["KonoSubarashii Sekai ni Shukufuku o!", "KonoSubarashii Sekai ni Shukufuku wo!"] };
    incomingOva.year = 2016;
    incomingOva.episodes = 1;
    incomingOva.providerMetadata = { anixart: { category: "OVA" } };
    const localMovie = identity("animego:kono-movie", { animego: "kono-movie" });
    localMovie.titles = { romaji: "Этот замечательный мир! Багровая легенда", synonyms: ["Kono Subarashii Sekai ni Shukufuku wo! Movie: Kurenai Densetsu"] };
    localMovie.year = 2019;
    localMovie.episodes = 1;

    const movieResult = reconcileStreamingAccountSnapshot(snapshot(incomingOva), [localMovie], "anixart");
    expect(movieResult.anime.map((anime) => anime.id)).toEqual(["anixart:kono-ova"]);
  });

  it("allows a strong Anixart title match when provider episode totals differ by one", () => {
    const incoming = identity("anixart:chunibyo", { anixart: "chunibyo" });
    incoming.titles = { romaji: "Chuunibyou demo Koi ga Shitai!", synonyms: ["Chuunibyou demo Koi ga Shitai!"] };
    incoming.year = 2012;
    incoming.episodes = 13;
    const local = identity("animego:chunibyo", { animego: "chunibyo" });
    local.titles = { romaji: "Чудачества любви не помеха!", synonyms: ["Chuunibyou demo Koi ga Shitai!"] };
    local.year = 2012;
    local.episodes = 12;

    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [local], "anixart");
    expect(result.anime).toHaveLength(1);
    expect(result.anime[0]?.id).toBe("animego:chunibyo");
  });

  it("chooses the matching KonoSuba OVA, not its sequel OVA or movie", () => {
    const incoming = identity("anixart:kono-ova", { anixart: "kono-ova" });
    incoming.titles = { romaji: "Kono Subarashii Sekai ni Shukufuku wo! OVA", synonyms: ["KonoSubarashii Sekai ni Shukufuku o!"] };
    incoming.year = 2016;
    incoming.episodes = 1;
    incoming.providerMetadata = { anixart: { category: "OVA" } };

    const matchingOva = identity("animego:kono-ova", { animego: "kono-ova" });
    matchingOva.titles = { romaji: "Этот замечательный мир! OVA", synonyms: ["Kono Subarashii Sekai ni Shukufuku wo! OVA"] };
    matchingOva.episodes = 1;

    const sequelOva = identity("animego:kono-ova-2", { animego: "kono-ova-2" });
    sequelOva.titles = { romaji: "Этот замечательный мир! 2 OVA", synonyms: ["Kono Subarashii Sekai ni Shukufuku wo! 2: Kono Subarashii Geijutsu ni Shukufuku wo!"] };
    sequelOva.episodes = 1;

    const movie = identity("animego:kono-movie", { animego: "kono-movie" });
    movie.titles = { romaji: "Этот замечательный мир! Багровая легенда", synonyms: ["Kono Subarashii Sekai ni Shukufuku wo! Movie: Kurenai Densetsu"] };
    movie.year = 2016;
    movie.episodes = 1;

    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [matchingOva, sequelOva, movie], "anixart");

    expect(result.anime).toHaveLength(1);
    expect(result.anime[0]?.id).toBe("animego:kono-ova");
  });

  it("does not confuse a regular series with an OVA, but accepts ONA as a generic series category", () => {
    const incoming = identity("anixart:series", { anixart: "series" });
    incoming.titles = { romaji: "Shinmai Maou no Testament", synonyms: ["Shinmai Maou no Testament"] };
    incoming.year = 2015;
    incoming.episodes = 13;
    incoming.providerMetadata = { anixart: { category: "Сериал" } };

    const ova = identity("animego:ova", { animego: "ova" });
    ova.titles = { romaji: "Shinmai Maou no Testament OVA", synonyms: ["Shinmai Maou no Testament OVA"] };
    ova.year = 2015;
    ova.episodes = 1;
    ova.providerMetadata = { anixart: { category: "OVA" } };

    const series = identity("animego:series", { animego: "series" });
    series.titles = { romaji: "Shinmai Maou no Testament", synonyms: ["Shinmai Maou no Testament"] };
    series.year = 2015;
    series.episodes = 12;

    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [ova, series], "anixart");
    expect(result.anime).toHaveLength(1);
    expect(result.anime[0]?.id).toBe("animego:series");

    const baki = identity("anixart:baki", { anixart: "baki" });
    baki.titles = { romaji: "Baki", synonyms: ["Baki"] };
    baki.year = 2018;
    baki.episodes = 26;
    baki.providerMetadata = { anixart: { category: "Сериал" } };
    const bakiOna = identity("animego:baki", { animego: "baki" });
    bakiOna.titles = { romaji: "Баки", synonyms: ["Baki"] };
    bakiOna.year = 2018;
    bakiOna.episodes = 26;
    bakiOna.format = "ONA";

    const bakiResult = reconcileStreamingAccountSnapshot(snapshot(baki), [bakiOna], "anixart");
    expect(bakiResult.anime).toHaveLength(1);
    expect(bakiResult.anime[0]?.id).toBe("animego:baki");
  });

  it("does not merge TV specials or a later story arc into the main series", () => {
    const special = identity("anixart:no-game-specials", { anixart: "no-game-specials" });
    special.titles = { romaji: "No Game No Life Specials", english: "Нет игры — нет жизни: Спецвыпуски", synonyms: ["No Game No Life Specials"] };
    special.year = 2014;
    special.episodes = 6;
    special.providerMetadata = { anixart: { category: "Сериал" } };
    const mainSeries = identity("animego:no-game", { animego: "no-game" });
    mainSeries.titles = { romaji: "Нет игры — нет жизни", english: "Нет игры — нет жизни", synonyms: ["No Game No Life"] };
    mainSeries.year = 2014;
    mainSeries.episodes = 12;
    mainSeries.providerMetadata = { anixart: { category: "Сериал" } };

    const specialResult = reconcileStreamingAccountSnapshot(snapshot(special), [mainSeries], "anixart");
    expect(specialResult.anime.map((anime) => anime.id)).toEqual(["anixart:no-game-specials"]);

    const arc = identity("anixart:chainsaw-arc", { anixart: "chainsaw-arc" });
    arc.titles = { romaji: "Chainsaw Man: Shikaku-hen", english: "Человек-бензопила 2: Наёмные убийцы", synonyms: ["Chainsaw Man: Assassins Arc"] };
    arc.providerMetadata = { anixart: { category: "Сериал" } };
    const firstSeason = identity("animego:chainsaw", { animego: "chainsaw" });
    firstSeason.titles = { romaji: "Человек-бензопила", english: "Человек-бензопила", synonyms: ["Chainsaw Man"] };
    firstSeason.year = 2022;
    firstSeason.episodes = 12;

    const arcResult = reconcileStreamingAccountSnapshot(snapshot(arc), [firstSeason], "anixart");
    expect(arcResult.anime.map((anime) => anime.id)).toEqual(["anixart:chainsaw-arc"]);
  });

  it("leaves Anixart title matches separate when the exact title is ambiguous", () => {
    const incoming = identity("anixart:7360", { anixart: "7360" });
    const first = identity("mal:20", { myanimelist: "20" });
    const second = identity("anilist:20", { anilist: "20" });
    first.titles = { english: "Same Anime", synonyms: [] };
    second.titles = { english: "Same Anime", synonyms: [] };

    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [first, second], "anixart");

    expect(result.anime.map((anime) => anime.id)).toEqual(["anixart:7360"]);
  });

  it("leaves ambiguous exact-ID matches separate instead of choosing one duplicate", () => {
    const incoming = identity("yummyanime:456", { yummyanime: "456", myanimelist: "123" });
    const localA = identity("local:1", { myanimelist: "123" });
    const localB = identity("local:2", { myanimelist: "123" });
    const result = reconcileStreamingAccountSnapshot(snapshot(incoming), [localA, localB]);

    expect(result.anime.map((anime) => anime.id)).toEqual(["yummyanime:456"]);
    expect(result.entries[0]?.animeId).toBe("yummyanime:456");
  });
});
