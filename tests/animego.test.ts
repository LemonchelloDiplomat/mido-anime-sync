import { describe, expect, it, vi } from "vitest";
import {
  handleAnimeGoRequest,
  parseAnimeGoDetail,
  parseAnimeGoPlayer,
  parseAnimeGoSearch,
  parseAnimeGoVoices,
  resolve4Async,
} from "../server/animego-routes.mjs";

function responseCapture(): { status: number; body: string; writeHead(status: number): void; end(body?: string): void; json(): any } {
  return {
    status: 0,
    body: "",
    writeHead(status: number) { this.status = status; },
    end(body = "") { this.body = body; },
    json() { return JSON.parse(this.body); },
  };
}

const searchHtml = `
<nav class="sidebar">
  <a href="/anime/top-250">Топ 250</a>
  <a href="/anime/ongoing">Онгоинг</a>
  <a href="/anime/season-2026">2026</a>
  <a href="/anime/random">Случайное аниме</a>
</nav>
<div class="grid ani-list">
  <div class="ani-grid__item ani-grid__item-picture">
    <a class="ani-grid__item-picture" href="/anime/sample-title-1234"><img class="image__img" src="/uploads/sample.jpg" alt="Sample Anime"></a>
    <div class="ani-grid__item-title"><a href="/anime/sample-title-1234">Sample Anime</a></div>
  </div>
  <div class="ani-grid__item">
    <a title="Another Anime" href="/anime/another-title-5678"><img src="/uploads/another.jpg" alt="Another Anime"></a>
  </div>
</div>`;

const detailHtml = `
<link rel="canonical" href="https://animego.me/anime/sample-title-1234">
<meta property="og:image" content="https://animego.me/poster.jpg">
<meta name="description" content="A sample synopsis">
<h1>Sample Anime</h1>
<script type="application/ld+json">{"datePublished":"2024-01-01","alternateName":"Sample JP","genre":["Action","Drama"],"numberOfEpisodes":12,"aggregateRating":{"ratingValue":8.2}}</script>`;

describe("AnimeGO DNS adapter", () => {
  it("wraps Node Resolver.resolve4 callback in a promise", async () => {
    const resolver = {
      resolve4: vi.fn((_hostname: string, callback: (error: Error | null, addresses?: string[]) => void) => {
        callback(null, ["185.178.208.182"]);
      }),
    };
    await expect(resolve4Async(resolver as any, "animego.me")).resolves.toEqual(["185.178.208.182"]);
    expect(resolver.resolve4).toHaveBeenCalledWith("animego.me", expect.any(Function));
  });

  it("propagates DNS resolver errors", async () => {
    const failure = new Error("DNS unavailable");
    const resolver = {
      resolve4: vi.fn((_hostname: string, callback: (error: Error | null, addresses?: string[]) => void) => {
        callback(failure);
      }),
    };
    await expect(resolve4Async(resolver as any, "animego.me")).rejects.toBe(failure);
  });
});


  it("requests the observed AnimeGO player endpoint by title ID with AJAX headers and title referer", async () => {
    const captured: Array<{ url: string; options: any }> = [];
    const payload = { data: { content: '<button data-player="https://aniboom.one/embed/example" data-translation-title="Оригинал" data-provider-title="Aniboom"></button>' } };
    const response = responseCapture();
    const handled = await handleAnimeGoRequest(
      { method: "GET" } as any,
      response as any,
      new URL("http://localhost/api/animego/episode/16?referer=" + encodeURIComponent("https://animego.me/anime/shingeki-no-kyojin-16")),
      {
        sendJson(target: any, status: number, body: unknown) {
          target.writeHead(status);
          target.end(JSON.stringify(body));
          return true;
        },
        request: async (url: string, options: any) => {
          captured.push({ url, options });
          return { ok: true, status: 200, json: async () => payload };
        },
      } as any,
    );
    expect(handled).toBe(true);
    expect(captured).toHaveLength(1);
    expect(captured[0]!.url).toBe("https://animego.me/player/16");
    expect(captured[0]!.options.headers).toMatchObject({
      Accept: "application/json",
      "X-Requested-With": "XMLHttpRequest",
      Referer: "https://animego.me/anime/shingeki-no-kyojin-16",
    });
    expect(response.json().voices).toMatchObject([
      { name: "Оригинал", playerName: "Aniboom", playerUrl: "https://aniboom.one/embed/example" },
    ]);
  });

describe("AnimeGO title detail metadata", () => {
  it("extracts catalog fields from visible AnimeGO detail labels", () => {
    const html = `
      <link rel="canonical" href="https://animego.me/anime/91-den-3642">
      <meta property="og:image" content="https://img.cdngos.com/posters/91-days.jpg">
      <h1>91 день</h1>
      <div class="rating__value">9.0</div>
      <div class="detail-row">Тип <a>Сериал</a></div>
      <div class="detail-row">Эпизоды: 12</div>
      <div class="detail-row">Статус: Вышел</div>
      <div class="detail-row"><div class="label"><span>Жанр:</span></div><div class="value"><a>Экшен</a>, <a>Драма</a>, <a>Триллер</a></div></div>
      <div class="detail-row">Выпуск: с 9 июля 2016 г. по 1 октября 2016 г.</div>
      <div class="detail-row">Рейтинг MPAA: R-17</div>
      <div class="detail-row">Возрастные ограничения: 18+</div>
      <div class="detail-row">Темы: Психология, Триллер</div>
      <div class="detail-row">Первоисточник: Манга</div>
      <div class="detail-row">Сезон: Весна 2024</div>
      <div class="detail-row">Студия: Madhouse</div>
      <div class="detail-row">Длительность: 24 мин.</div>
      <div class="detail-row">Страна: Япония</div>
      <div class="detail-row">Автор оригинала: Автор A</div>
      <div class="detail-row">Режиссёр: Режиссёр B</div>
      <div class="detail-row">Продюсер: Продюсер C</div>
    `;
    const result = parseAnimeGoDetail(html, "https://animego.me/anime/91-den-3642");
    expect(result.identity).toMatchObject({
      year: 2016,
      format: "TV",
      episodes: 12,
      genres: ["Экшен", "Драма", "Триллер"],
      ageRating: "R+",
      averageScore: 9,
      startDate: "2016-07-09",
      releaseStatus: "RELEASED",
      posterUrl: "https://img.cdngos.com/posters/91-days.jpg",
      posterSource: "AnimeGO",
      themes: ["Психология", "Триллер"],
      sourceMaterial: "Манга",
      season: "SPRING",
      seasonYear: 2024,
      studios: [{ name: "Madhouse" }],
      durationMinutes: 24,
      countryOfOrigin: "Япония",
      staff: expect.arrayContaining([
        { name: "Автор A", role: "author" },
        { name: "Режиссёр B", role: "director" },
      ]),
      producers: [{ name: "Продюсер C" }],
    });
  });
});

  it("does not create a zero AnimeGO average score when a title is unrated", () => {
    const html = `
      <link rel="canonical" href="https://animego.me/anime/unrated-9004">
      <h1>Unrated title</h1>
      <script type="application/ld+json">{"aggregateRating":{"ratingValue":0}}</script>
      <div class="rating__value">0</div>
    `;
    const result = parseAnimeGoDetail(html, "https://animego.me/anime/unrated-9004");
    expect(result.identity.averageScore).toBeNull();
    expect(result.identity.providerScores?.animego?.averageScore).toBeUndefined();
  });

  it("rejects invalid calendar dates from AnimeGO JSON-LD", () => {
    const html = `
      <link rel="canonical" href="https://animego.me/anime/invalid-date-9002">
      <h1>Invalid date example</h1>
      <script type="application/ld+json">{"datePublished":"2024-02-31"}</script>
    `;
    expect(parseAnimeGoDetail(html, "https://animego.me/anime/invalid-date-9002").identity.startDate).toBeNull();
  });

describe("AnimeGO public catalog adapter", () => {
  it("parses only actual search cards and ignores AnimeGO navigation links", () => {
    const items = parseAnimeGoSearch(searchHtml);
    expect(items).toHaveLength(2);
    expect(items.map((item) => item.title)).toEqual(["Sample Anime", "Another Anime"]);
    expect(items.map((item) => item.externalId)).toEqual(["sample-title-1234", "another-title-5678"]);
    expect(items[0]).toMatchObject({
      provider: "animego",
      externalId: "sample-title-1234",
      title: "Sample Anime",
      url: "https://animego.me/anime/sample-title-1234",
      posterUrl: "https://animego.me/uploads/sample.jpg",
    });
  });

  it("parses the observed AnimeGO navbar AJAX HTML fragment", () => {
    const html = `
      <div class="d-grid gap-2">
        <div class="mw-0">
          <h4>Аниме <span class="badge">2</span></h4>
          <div class="navbar_search-list list-group py-3">
            <a href="/anime/shingeki-no-kyojin-16" class="ajax-search__item d-flex list-group-item">
              <div class="me-3 position-relative">
                <div class="rating-badge positive">9.2</div>
                <span class="ajax-search__item-picture"><img src="https://img.animego.me/v/250x350/anime/60/poster" alt="Атака титанов"></span>
              </div>
              <div class="ajax-search__item-body">
                <div class="ajax-search__item-title h5">Атака титанов</div>
                <div class="fw-lighter small">Shingeki no Kyojin</div>
                <div class="ajax-search__item-genres"><span>Сериал</span> / <span>2013</span></div>
              </div>
            </a>
            <a href="/anime/ataka-titanov-final-1613" class="ajax-search__item d-flex">
              <div class="rating-badge positive">9.0</div>
              <img src="https://img.animego.me/final.jpg" alt="Атака титанов: Финал">
              <div class="ajax-search__item-title">Атака титанов: Финал</div>
              <div class="fw-lighter small">Shingeki no Kyojin: The Final Season</div>
              <div class="ajax-search__item-genres"><span>Сериал</span> / <span>2020</span></div>
            </a>
          </div>
        </div>
        <a href="/person/19269-yukiya-ataka" class="ajax-search__item"><div class="ajax-search__item-title">Юкия Атака</div></a>
      </div>`;
    const items = parseAnimeGoSearch(html);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      externalId: "shingeki-no-kyojin-16",
      title: "Атака титанов",
      alternativeTitles: ["Shingeki no Kyojin"],
      year: 2013,
      format: "TV",
      rating: 9.2,
      posterUrl: "https://img.animego.me/v/250x350/anime/60/poster",
    });
    expect(items[1]).toMatchObject({
      externalId: "ataka-titanov-final-1613",
      title: "Атака титанов: Финал",
      alternativeTitles: ["Shingeki no Kyojin: The Final Season"],
      year: 2020,
      format: "TV",
      rating: 9,
    });
  });

  it("parses AnimeGO results when the card class changes and links have no numeric suffix", () => {
    const html = `
      <article class="catalog-result">
        <a href="/anime/shingeki-no-kyojin" title="Атака титанов">
          <img alt="Attack on Titan" src="/attack-on-titan.jpg">
        </a>
        <span>TV · 2013</span>
      </article>`;
    const items = parseAnimeGoSearch(html);
    expect(items).toMatchObject([{
      title: "Атака титанов",
      externalId: "shingeki-no-kyojin",
      year: 2013,
      alternativeTitles: ["Attack on Titan"],
    }]);
  });

  it("does not treat arbitrary anime links outside result containers as search results", () => {
    const html = `
      <nav><a href="/anime/shingeki-no-kyojin">Атака титанов</a></nav>
      <footer><a href="/anime/random">Случайное</a></footer>
    `;
    expect(parseAnimeGoSearch(html)).toEqual([]);
  });

  it("extracts an explicit catalog rating without inventing one when absent", () => {
    const html = `
      <div class="ani-grid__item">
        <a href="/anime/rated-title-3001"><img src="/rated.jpg" alt="Rated title"></a>
        <span class="rating__value">8.7</span>
      </div>
      <div class="ani-grid__item">
        <a href="/anime/data-rated-title-3002"><img src="/data-rated.jpg" alt="Data rated title"></a>
        <div data-rating="7.4" class="catalog-score"></div>
      </div>
      <div class="ani-grid__item">
        <a href="/anime/unrated-title-3003"><img src="/unrated.jpg" alt="Unrated title"></a>
        <span class="episode-count">12</span>
      </div>`;
    const items = parseAnimeGoSearch(html);
    expect(items.map((item) => item.rating ?? null)).toEqual([8.7, 7.4, null]);
  });

  it("upgrades trusted AnimeGO HTTP poster CDN URLs for the HTTPS-only proxy", () => {
    const html = `
      <div class="ani-grid__item">
        <a href="/anime/http-poster-3004">
          <img data-original="http://img.cdngos.com/posters/title.jpg" alt="HTTP poster">
        </a>
      </div>`;
    expect(parseAnimeGoSearch(html)[0]?.posterUrl).toBe("https://img.cdngos.com/posters/title.jpg");
  });

  it("extracts posters from lazy-loaded attributes, srcset, and CSS backgrounds", () => {
    const html = `
      <div class="ani-grid__item">
        <div class="ani-grid__item-picture">
          <a href="/anime/nested-poster-1000"><img alt="" loading="lazy" src="https://img.cdngos.com/v/250x350/anime/69/69d16a4ca28d1312818966"></a>
        </div>
        <div class="ani-grid__item-title"><a title="Nested poster" href="/anime/nested-poster-1000">Nested poster</a></div>
      </div>
      <div class="ani-grid__item">
        <a title="Lazy poster" href="/anime/lazy-poster-1001">
          <img data-original="//cdn.example/lazy.jpg" src="data:image/gif;base64,placeholder" alt="Lazy poster">
        </a>
      </div>
      <div class="ani-grid__item">
        <a title="Srcset poster" href="/anime/srcset-poster-1002">
          <picture><source srcset="/small.jpg 320w, /large.jpg 900w"><img alt="Srcset poster"></picture>
        </a>
      </div>
      <div class="ani-grid__item">
        <a title="Background poster" href="/anime/background-poster-1003">
          <div style="background-image: url('/background.jpg')"></div>
        </a>
      </div>`;
    expect(parseAnimeGoSearch(html).map((item) => item.posterUrl)).toEqual([
      "https://img.cdngos.com/v/250x350/anime/69/69d16a4ca28d1312818966",
      "https://cdn.example/lazy.jpg",
      "https://animego.me/large.jpg",
      "https://animego.me/background.jpg",
    ]);
  });

  it("prefers a larger AnimeGO poster variant when the card exposes srcset", () => {
    const html = `
      <div class="ani-grid__item">
        <a title="Higher resolution poster" href="/anime/higher-resolution-2004">
          <img src="https://img.cdngos.com/v/250x350/anime/67/small">
          <picture>
            <source srcset="https://img.cdngos.com/v/250x350/anime/67/small 250w, https://img.cdngos.com/v/600x840/anime/67/large 600w">
          </picture>
        </a>
      </div>`;
    expect(parseAnimeGoSearch(html)[0]?.posterUrl).toBe(
      "https://img.cdngos.com/v/600x840/anime/67/large",
    );
  });

  it("extracts poster URLs from unquoted lazy attributes and non-image background wrappers", () => {
    const html = `
      <div class="ani-grid__item">
        <a href="/anime/unquoted-lazy-2001"><div class="ani-grid__item-picture"><img data-src=https://img.cdngos.com/posters/unquoted.jpg alt="Unquoted"></div></a>
      </div>
      <div class="ani-grid__item">
        <a href="/anime/background-data-2002"><div class="poster" data-bg="https://img.cdngos.com/posters/background.jpg"></div></a>
      </div>
      <div class="ani-grid__item">
        <a href="/anime/style-background-2003"><div class="poster" style="background-image:url(https://img.cdngos.com/posters/style.jpg)"></div></a>
      </div>
    `;
    expect(parseAnimeGoSearch(html).map((item) => item.posterUrl)).toEqual([
      "https://img.cdngos.com/posters/unquoted.jpg",
      "https://img.cdngos.com/posters/background.jpg",
      "https://img.cdngos.com/posters/style.jpg",
    ]);
  });

  it("keeps Japanese search text intact when ranking AnimeGO results", async () => {
    const html = '<div class="ani-grid__item"><a title="葬送のフリーレン" href="/anime/sousou-no-frieren-9003"><img alt="葬送のフリーレン" src="/frieren.jpg"></a></div>';
    const fetcher = vi.fn(async () => ({ ok: true, status: 200, async json() { return { status: "success", data: { content: html } }; }, async text() { return ""; } }));
    const response = responseCapture();
    await handleAnimeGoRequest(
      { method: "GET" }, response,
      new URL("http://127.0.0.1/api/animego/search?q=" + encodeURIComponent("葬送のフリーレン")),
      { request: fetcher, sendJson(res: any, status: number, body: unknown) { res.writeHead(status); res.end(JSON.stringify(body)); } },
    );
    expect(response.status).toBe(200);
    expect(response.json().items).toHaveLength(1);
    expect(response.json().items[0].title).toBe("葬送のフリーレン");
  });

  it("applies a bounded abort signal to poster CDN requests", async () => {
    const fetcher = vi.fn(async (_url: RequestInfo | URL, options?: RequestInit) => {
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
        status: 200, headers: { "Content-Type": "image/jpeg" },
      });
    });
    const response = responseCapture();
    await handleAnimeGoRequest(
      { method: "GET" }, response,
      new URL("http://127.0.0.1/api/animego/poster?url=" + encodeURIComponent("https://img.cdngos.com/test.jpg")),
      { fetch: fetcher, sendJson(res: any, status: number, body: unknown) { res.writeHead(status); res.end(JSON.stringify(body)); } },
    );
    expect(response.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("ranks the matching romanized title above unrelated AnimeGO results", async () => {
    const relevantHtml = '<div class="ani-grid__item"><a title="Shunkashuutou Daikousha: Haru no Mai" href="/anime/shunkashuutou-daikousha-haru-no-mai-9001"><img alt="Agents of the Four Seasons: Dance of Spring" src="/spring.jpg"></a></div><div class="ani-grid__item"><a title="K-On!" href="/anime/k-on-9002"><img alt="K-On!" src="/kon.jpg"></a></div>';
    const fetcher = vi.fn(async () => ({ ok: true, status: 200, async json() { return { status: "success", data: { content: relevantHtml } }; }, async text() { return ""; } }));
    const deps = { request: fetcher, sendJson(res: ReturnType<typeof responseCapture>, status: number, body: unknown) { res.writeHead(status); res.end(JSON.stringify(body)); } };
    const response = responseCapture();
    await handleAnimeGoRequest({ method: "GET" }, response, new URL("http://127.0.0.1/api/animego/search?q=Shunkashuutou+Daikousha%3A+Haru+no+Mai"), deps);
    expect(response.status).toBe(200);
    expect(response.json().items).toHaveLength(1);
    expect(response.json().items[0].title).toBe("Shunkashuutou Daikousha: Haru no Mai");
  });
  it("does not accept a CDN root URL as a poster fallback", () => {
    const html = `
      <link rel="canonical" href="https://animego.me/anime/root-poster-9000">
      <meta property="og:image" content="https://cdngos.com">
      <h1>Root poster placeholder</h1>
      <img src="https://cdngos.com" alt="placeholder">
    `;
    expect(parseAnimeGoDetail(html, "https://animego.me/anime/root-poster-9000").identity.posterUrl).toBeNull();
  });

  it("recognizes age-rating labels rendered in a separate sibling column", () => {
    const html = `
      <link rel="canonical" href="https://animego.me/anime/age-rating-9001">
      <h1>Age rating example</h1>
      <div class="detail-row">
        <div class="label"><span>Возрастной рейтинг:</span></div>
        <div class="value"><span>18+</span></div>
      </div>
    `;
    expect(parseAnimeGoDetail(html, "https://animego.me/anime/age-rating-9001").identity.ageRating).toBe("R+");
  });

  it("parses public title metadata and exact AnimeGO identity", () => {
    const title = parseAnimeGoDetail(detailHtml, "https://animego.me/anime/sample-title-1234");
    expect(title).toMatchObject({
      provider: "animego",
      externalId: "1234",
      title: "Sample Anime",
      year: 2024,
      episodeCount: 12,
    });
    expect(title.identity.externalIds.animego).toBe("1234");
    expect(title.identity.genres).toEqual(["Action", "Drama"]);
    expect(title.identity.synopsis).toBe("A sample synopsis");
    expect(title.identity.startDate).toBe("2024-01-01");
    expect(title.identity.startDateParts).toEqual({ year: 2024, month: 1, day: 1 });
  });

  it("serves cached title metadata without requesting the player endpoint", async () => {
    const calls = vi.fn(async (_url: string) => ({
      ok: true,
      status: 200,
      async text() { return detailHtml; },
    }));
    const deps = { request: calls, sendJson(res: any, status: number, body: unknown) { res.writeHead(status); res.end(JSON.stringify(body)); } };
    const first = responseCapture();
    await handleAnimeGoRequest(
      { method: "GET" }, first,
      new URL("http://127.0.0.1/api/animego/anime/sample-title-1234/metadata"), deps,
    );
    const second = responseCapture();
    await handleAnimeGoRequest(
      { method: "GET" }, second,
      new URL("http://127.0.0.1/api/animego/anime/sample-title-1234/metadata"), deps,
    );
    expect(first.status).toBe(200);
    expect(first.json()).toMatchObject({ title: "Sample Anime", identity: { year: 2024 } });
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it("keeps the title card when AnimeGO has no player endpoint", async () => {
    const calls = vi.fn(async (url: string) => {
      if (url.includes("/anime/")) return { ok: true, status: 200, async text() { return detailHtml; } };
      throw new Error("player endpoint unavailable");
    });
    const response = responseCapture();
    await handleAnimeGoRequest(
      { method: "GET" }, response,
      new URL("http://127.0.0.1/api/animego/anime/sample-title-1234"),
      { request: calls, sendJson(res: any, status: number, body: unknown) { res.writeHead(status); res.end(JSON.stringify(body)); } },
    );
    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ title: "Sample Anime", seasons: [], url: "https://animego.me/anime/sample-title-1234" });
  });

  it("parses episode IDs and provider-specific player embeds", () => {
    const payload = {
      data: {
        content: `
          <div class="player-video-bar__item" data-episode-number="1" data-episode-title="First" data-episode="555"></div>
          <div class="player-video-bar__item" data-episode="556" data-episode-number="2" data-episode-title="Second"></div>
          <button data-player="//kodikplayer.com/seria/123/hash/720p" data-translation-title="Studio Example" data-provider-title="Kodik" data-ptranslation="22">Play</button>
          <button data-player="https://aniboom.one/embed/abc?episode=1" data-translation-title="Dub Two (ошибка)" data-provider-title="AniBoom" data-ptranslation="23">Play</button>
          <button data-translation-title="Not a player" data-provider-title="Unknown">Skip</button>
        `,
      },
    };
    const parsed = parseAnimeGoPlayer(payload, "https://animego.me/anime/sample-title-1234");
    expect(parsed.episodes.map((episode) => episode.number)).toEqual([1, 2]);
    expect(parsed.episodes.map((episode) => episode.externalId)).toEqual(["555", "556"]);
    expect(parsed.voices).toHaveLength(2);
    expect(parsed.voices[0]).toMatchObject({
      name: "Studio Example",
      playerName: "Kodik",
      playerUrl: "https://kodikplayer.com/seria/123/hash/720p",
    });
    expect(parsed.voices[1]).toMatchObject({ name: "Dub Two", playerName: "AniBoom" });
    expect(parseAnimeGoVoices(payload)).toEqual(parsed.voices);
  });

  it("associates the provider embeds in the real /player/{animeId} layout with its active episode only", () => {
    const payload = {
      status: "success",
      data: {
        content: `
          <div class="scroll-snap-slide player-video-bar__item active"
               data-episode-number="1" data-episode="31"
               data-anime-player-episodes-target="episode"></div>
          <div class="scroll-snap-slide player-video-bar__item"
               data-episode-number="2" data-episode="32"
               data-anime-player-episodes-target="episode"></div>
          <button data-player="//aniboom.one/embed/PQmM3xGXDlG?episode=1&amp;translation=1&amp;episodes=1"
                  data-provider="24" data-provider-slug="aniboom"
                  data-ptranslation="6" data-translation-id="6"
                  data-provider-title="AniBoom" data-translation-title="Студийная Банда">AniBoom</button>
          <button data-player="//kodikplayer.com/seria/9902/hash/720p"
                  data-provider="19" data-provider-slug="kodik"
                  data-ptranslation="2" data-translation-id="2"
                  data-provider-title="Kodik" data-translation-title="AniLibria">Kodik</button>
        `,
      },
    };
    const parsed = parseAnimeGoPlayer(payload, "https://animego.me/anime/shingeki-no-kyojin-16");
    expect(parsed.episodes).toMatchObject([
      { externalId: "31", number: 1 },
      { externalId: "32", number: 2 },
    ]);
    expect(parsed.voices).toHaveLength(2);
    expect(parsed.voices.map((voice) => voice.episodeIds)).toEqual([["31"], ["31"]]);
    expect(parsed.voices[0]).toMatchObject({
      name: "Студийная Банда",
      playerName: "AniBoom",
      playerUrl: "https://aniboom.one/embed/PQmM3xGXDlG?episode=1&translation=1&episodes=1",
    });
  });

  it("extracts episode and player metadata from data attributes without depending on element classes or button tags", () => {
    const payload = {
      data: {
        content: `
          <li data-episode="901" data-episode-number="1" data-episode-title="Episode one"></li>
          <button data-player="https://kodikplayer.com/seria/one" data-translation-title="AniDUB" data-provider-title="Kodik"></button>
          <div data-player="https://aniboom.one/embed/two" data-translation-title="AniLibria" data-provider-title="Aniboom"></div>
        `,
      },
    };
    const parsed = parseAnimeGoPlayer(payload, "https://animego.me/anime/test-123");
    expect(parsed.episodes).toMatchObject([{ externalId: "901", number: 1, title: "Episode one" }]);
    expect(parsed.voices.map((voice) => voice.playerName)).toEqual(["Kodik", "Aniboom"]);
  });

  it("proxies catalog search through the local server and declares account sync unsupported", async () => {
    const fetcher = vi.fn(async () => ({
      ok: true,
      status: 200,
      async text() { return searchHtml; },
    }));
    const deps = { request: fetcher, sendJson(res: ReturnType<typeof responseCapture>, status: number, body: unknown) { res.writeHead(status); res.end(JSON.stringify(body)); } };
    const searchResponse = responseCapture();
    await handleAnimeGoRequest(
      { method: "GET" },
      searchResponse,
      new URL("http://127.0.0.1/api/animego/search?q=sample"),
      deps,
    );
    expect(searchResponse.status).toBe(200);
    expect(searchResponse.json().items[0].title).toBe("Sample Anime");

    const statusResponse = responseCapture();
    await handleAnimeGoRequest(
      { method: "GET" },
      statusResponse,
      new URL("http://127.0.0.1/api/animego/status"),
      deps,
    );
    expect(statusResponse.json()).toMatchObject({
      catalogSearch: true,
      accountConnection: false,
      listImport: false,
      watchProgressRead: "browser-extension",
    });
  });
  it("serves AnimeGO poster images through a same-origin local proxy", async () => {
    const imageBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const fetcher = vi.fn(async () => new Response(imageBytes, {
      status: 200,
      headers: { "Content-Type": "image/jpeg" },
    }));
    const response = {
      status: 0,
      headers: {} as Record<string, string>,
      body: Buffer.alloc(0) as Buffer<ArrayBufferLike>,
      writeHead(status: number, headers: Record<string, string> = {}) { this.status = status; this.headers = headers; },
      end(body: Buffer | string = "") { this.body = Buffer.isBuffer(body) ? body : Buffer.from(body); },
    };
    await handleAnimeGoRequest(
      { method: "GET" }, response,
      new URL("http://127.0.0.1/api/animego/poster?url=" + encodeURIComponent("https://img.cdngos.com/v/250x350/anime/test")),
      {
        fetch: fetcher,
        sendJson(res: any, status: number, body: unknown) { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); },
      },
    );
    expect(response.status).toBe(200);
    expect(response.headers["Content-Type"]).toBe("image/jpeg");
    expect(response.body).toEqual(Buffer.from(imageBytes));
    expect(fetcher).toHaveBeenCalledWith(
      "https://img.cdngos.com/v/250x350/anime/test",
      expect.objectContaining({ headers: expect.objectContaining({ Referer: "https://animego.me/" }) }),
    );
  });

  it("rejects poster proxy URLs outside the trusted AnimeGO image hosts", async () => {
    const response = responseCapture();
    const fetcher = vi.fn();
    await handleAnimeGoRequest(
      { method: "GET" }, response,
      new URL("http://127.0.0.1/api/animego/poster?url=" + encodeURIComponent("https://evil.example/image.jpg")),
      {
        fetch: fetcher,
        sendJson(res: ReturnType<typeof responseCapture>, status: number, body: unknown) { res.writeHead(status); res.end(JSON.stringify(body)); },
      },
    );
    expect(response.status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("retries AnimeGO search on the compatibility route when the current route returns 404", async () => {
    const fallbackSearchHtml = `
      <div class="ani-grid__item">
        <a title="Shunkashuutou Daikousha: Haru no Mai" href="/anime/shunkashuutou-haru-9001"><img alt="Agents of the Four Seasons" src="/spring.jpg"></a>
      </div>
      <div class="ani-grid__item">
        <a title="Shunkashuutou Daikousha" href="/anime/shunkashuutou-9002"><img alt="Four Seasons" src="/seasons.jpg"></a>
      </div>`;
    const fetcher = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 404, async text() { return ""; } })
      .mockResolvedValueOnce({ ok: true, status: 200, async text() { return fallbackSearchHtml; } });
    const deps = { request: fetcher, sendJson(res: ReturnType<typeof responseCapture>, status: number, body: unknown) { res.writeHead(status); res.end(JSON.stringify(body)); } };
    const response = responseCapture();
    await handleAnimeGoRequest(
      { method: "GET" },
      response,
      new URL("http://127.0.0.1/api/animego/search?q=Shunkashuutou+Daikousha%3A+Haru+no+Mai"),
      deps,
    );
    expect(response.status).toBe(200);
    expect(response.json().items).toHaveLength(2);
    expect(fetcher).toHaveBeenNthCalledWith(
      1,
      "https://animego.me/search/all?q=Shunkashuutou+Daikousha%3A+Haru+no+Mai&navbar=true",
      expect.objectContaining({ headers: expect.objectContaining({
        Accept: "application/json",
        "X-Requested-With": "XMLHttpRequest",
      }) }),
    );
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      "https://animego.me/search/anime?q=Shunkashuutou+Daikousha%3A+Haru+no+Mai",
      expect.anything(),
    );
  });

  it("retries the compatibility AnimeGO route when the current route returns HTTP 200 without matching cards", async () => {
    const alternateHtml = `
      <div class="ani-grid__item">
        <a title="Атака титанов" href="/anime/shingeki-no-kyojin-2013-16498">
          <img alt="Атака титанов" src="/attack-on-titan.jpg">
        </a>
      </div>`;
    const fetcher = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, async text() { return "<html><body>Пустая выдача</body></html>"; } })
      .mockResolvedValueOnce({ ok: true, status: 200, async text() { return alternateHtml; } });
    const response = responseCapture();
    await handleAnimeGoRequest(
      { method: "GET" }, response,
      new URL("http://127.0.0.1/api/animego/search?q=" + encodeURIComponent("Атака титанов")),
      { request: fetcher, sendJson(res: any, status: number, body: unknown) { res.writeHead(status); res.end(JSON.stringify(body)); } },
    );
    expect(response.status).toBe(200);
    expect(response.json().items).toMatchObject([{ title: "Атака титанов", externalId: "shingeki-no-kyojin-2013-16498" }]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[1]?.[0])).toContain("/search/anime?");
  });

  it("exposes AnimeGO movie player variants as a synthetic film episode", async () => {
    const filmHtml = '<link rel="canonical" href="https://animego.me/anime/naruto-posledniy-film-387"><h1>Наруто: Последний фильм</h1>';
    const playerPayload = { data: { content: '<button data-player="https://kodikplayer.com/seria/film387" data-translation-title="AniDUB" data-provider-title="Kodik" data-ptranslation="77">Play</button>' } };
    const fetcher = vi.fn(async (url: string) => url.includes("/player/")
      ? { ok: true, status: 200, async json() { return playerPayload; }, async text() { return ""; } }
      : { ok: true, status: 200, async text() { return filmHtml; }, async json() { return {}; } });
    const deps = { request: fetcher, sendJson(res: ReturnType<typeof responseCapture>, status: number, body: unknown) { res.writeHead(status); res.end(JSON.stringify(body)); } };
    const response = responseCapture();
    await handleAnimeGoRequest({ method: "GET" }, response, new URL("http://127.0.0.1/api/animego/anime/naruto-posledniy-film-387"), deps);
    expect(response.status).toBe(200);
    expect(response.json().seasons[0].episodes).toHaveLength(1);
    expect(response.json().seasons[0].episodes[0]).toMatchObject({
      externalId: "387", number: 1, title: "Фильм",
      voiceTracks: [{ name: "AniDUB", playerName: "Kodik", playerUrl: "https://kodikplayer.com/seria/film387" }],
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("loads continuation player embeds for the selected AnimeGO episode", async () => {
    const continuationPayload = {
      status: "success",
      data: {
        numVideos: 6,
        isWatched: true,
        bookmarks: false,
        content: `
          <button data-player="//aniboom.one/embed/PQmM3xGXDlG?episode=2&amp;translation=1&amp;episodes=1"
                  data-provider="24" data-provider-slug="aniboom"
                  data-ptranslation="6" data-translation-id="6"
                  data-provider-title="AniBoom" data-translation-title="Студийная Банда">AniBoom</button>
          <button data-player="//kodikplayer.com/seria/9903/hash/720p?translations=false&amp;min_age=18"
                  data-provider="19" data-provider-slug="kodik"
                  data-ptranslation="2" data-translation-id="2"
                  data-provider-title="Kodik" data-translation-title="AniLibria">Kodik</button>
        `,
      },
    };
    const fetcher = vi.fn(async () => ({
      ok: true,
      status: 200,
      async json() { return continuationPayload; },
      async text() { return ""; },
    }));
    const deps = { request: fetcher, sendJson(res: ReturnType<typeof responseCapture>, status: number, body: unknown) { res.writeHead(status); res.end(JSON.stringify(body)); } };
    const response = responseCapture();
    await handleAnimeGoRequest(
      { method: "GET" },
      response,
      new URL("http://127.0.0.1/api/animego/episode/16?episode=2&episodeId=32&referer=https%3A%2F%2Fanimego.me%2Fanime%2Fshingeki-no-kyojin-16"),
      deps,
    );
    expect(response.status).toBe(200);
    expect(response.json().voices).toMatchObject([
      {
        name: "Студийная Банда",
        playerName: "AniBoom",
        playerUrl: "https://aniboom.one/embed/PQmM3xGXDlG?episode=2&translation=1&episodes=1",
        episodeIds: ["32"],
      },
      {
        name: "AniLibria",
        playerName: "Kodik",
        episodeIds: ["32"],
      },
    ]);
    expect(fetcher).toHaveBeenCalledWith(
      "https://animego.me/player/16/continuation/2",
      expect.objectContaining({ headers: expect.objectContaining({
        Accept: "application/json",
        "X-Requested-With": "XMLHttpRequest",
        Referer: "https://animego.me/anime/shingeki-no-kyojin-16",
      }) }),
    );
  });

  it("loads player embeds for an individual episode through the local proxy", async () => {
    const payload = {
      data: {
        content: '<button data-player="https://kodikplayer.com/seria/123/hash/720p" data-translation-title="Studio" data-provider-title="Kodik" data-ptranslation="7">Play</button>',
      },
    };
    const fetcher = vi.fn(async (_url: string, options?: RequestInit) => ({
      ok: true,
      status: 200,
      async json() { return payload; },
      async text() { return ""; },
      options,
    }));
    const deps = { request: fetcher, sendJson(res: ReturnType<typeof responseCapture>, status: number, body: unknown) { res.writeHead(status); res.end(JSON.stringify(body)); } };
    const response = responseCapture();
    await handleAnimeGoRequest(
      { method: "GET" },
      response,
      new URL("http://127.0.0.1/api/animego/episode/555"),
      deps,
    );
    expect(response.status).toBe(200);
    expect(response.json().voices[0]).toMatchObject({
      name: "Studio",
      playerName: "Kodik",
      playerUrl: "https://kodikplayer.com/seria/123/hash/720p",
    });
    expect(fetcher).toHaveBeenCalledWith(
      "https://animego.me/player/555",
      expect.objectContaining({ headers: expect.objectContaining({ "X-Requested-With": "XMLHttpRequest" }) }),
    );
  });

});
