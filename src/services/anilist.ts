import type {
  AnimeFormat,
  AnimeIdentity,
  AnimeReleaseStatus,
} from "../core/types.js";
import type { CatalogMetadataProvider } from "./catalog-provider.js";
import { withCatalogueRateLimit } from "./catalogue-request-queue.js";

const ANILIST_ENDPOINT = "https://graphql.anilist.co";
const BROWSE_QUERY = `
  query BrowseAnime($search: String, $page: Int!, $perPage: Int!, $genres: [String], $format: MediaFormat, $status: MediaStatus, $year: Int, $sort: [MediaSort]!) {
    Page(page: $page, perPage: $perPage) {
      pageInfo { hasNextPage currentPage lastPage total }
      media(search: $search, genre_in: $genres, format: $format, status: $status, seasonYear: $year, type: ANIME, sort: $sort, isAdult: false) {
        id
        idMal
        title { romaji english native }
        synonyms
        format
        status
        episodes
        seasonYear
        startDate { year month day }
        averageScore
        description
        endDate { year month day }
        season
        duration
        countryOfOrigin
        source
        bannerImage
        meanScore
        popularity
        favourites
        tags { name rank isGeneralSpoiler isMediaSpoiler isAdult category }
        studios { nodes { id name isAnimationStudio } }
        staff { edges { role node { id name { full } } } }
        genres
        coverImage { extraLarge large }
      }
    }
  }
`;

const BROWSE_FALLBACK_QUERY = `
  query BrowseAnimeFallback($page: Int!, $perPage: Int!, $sort: [MediaSort]!) {
    Page(page: $page, perPage: $perPage) {
      pageInfo { hasNextPage currentPage lastPage total }
      media(type: ANIME, sort: $sort, isAdult: false) {
        id
        idMal
        title { romaji english native }
        synonyms
        format
        status
        episodes
        seasonYear
        startDate { year month day }
        averageScore
        description
        genres
        coverImage { extraLarge large }
      }
    }
  }
`;

const SEARCH_QUERY = `
  query SearchAnime($search: String!, $page: Int!, $perPage: Int!) {
    Page(page: $page, perPage: $perPage) {
      media(search: $search, type: ANIME, sort: SEARCH_MATCH, isAdult: false) {
        id
        idMal
        title {
          romaji
          english
          native
        }
        synonyms
        format
        status
        episodes
        seasonYear
        startDate {
          year
          month
          day
        }
        averageScore
        description
        endDate { year month day }
        season
        duration
        countryOfOrigin
        source
        bannerImage
        meanScore
        popularity
        favourites
        tags { name rank isGeneralSpoiler isMediaSpoiler isAdult category }
        studios { nodes { id name isAnimationStudio } }
        staff { edges { role node { id name { full } } } }
        genres
        coverImage {
          extraLarge
          large
        }
      }
    }
  }
`;

interface AniListMedia {
  id: number;
  idMal: number | null;
  title: {
    romaji: string | null;
    english: string | null;
    native: string | null;
  };
  synonyms: string[];
  format: string | null;
  status: string | null;
  episodes: number | null;
  seasonYear: number | null;
  startDate: {
    year: number | null;
    month: number | null;
    day: number | null;
  };
  averageScore: number | null;
  meanScore?: number | null;
  popularity?: number | null;
  favourites?: number | null;
  description?: string | null;
  endDate?: { year: number | null; month: number | null; day: number | null };
  season?: string | null;
  duration?: number | null;
  countryOfOrigin?: string | null;
  source?: string | null;
  bannerImage?: string | null;
  tags?: Array<{ name: string; rank: number; isGeneralSpoiler: boolean; isMediaSpoiler: boolean; isAdult: boolean; category: string }>;
  studios?: { nodes?: Array<{ id: number; name: string; isAnimationStudio: boolean }> };
  staff?: { edges?: Array<{ role: string; node: { id: number; name: { full: string } } }> };
  genres: string[];
  coverImage: {
    extraLarge: string | null;
    large: string | null;
  };
}

interface AniListSearchResponse {
  data?: {
    Page?: {
      media?: AniListMedia[];
      pageInfo?: { hasNextPage?: boolean; currentPage?: number; lastPage?: number; total?: number };
    };
  };
  errors?: Array<{ message?: string }>;
}

function mapFormat(value: string | null): AnimeFormat | undefined {
  switch (value) {
    case "TV":
      return "TV";
    case "TV_SHORT":
      return "TV_SHORT";
    case "MOVIE":
      return "MOVIE";
    case "SPECIAL":
      return "SPECIAL";
    case "OVA":
      return "OVA";
    case "ONA":
      return "ONA";
    case "MUSIC":
      return "MUSIC";
    default:
      return undefined;
  }
}

function mapReleaseStatus(value: string | null): AnimeReleaseStatus | undefined {
  switch (value) {
    case "RELEASING":
      return "ONGOING";
    case "NOT_YET_RELEASED":
      return "ANNOUNCED";
    case "FINISHED":
      return "RELEASED";
    default:
      return undefined;
  }
}

function mapStartDate(value: AniListMedia["startDate"]): string | null {
  if (value.year == null || value.month == null || value.day == null) {
    return null;
  }

  const month = String(value.month).padStart(2, "0");
  const day = String(value.day).padStart(2, "0");
  return `${value.year}-${month}-${day}`;
}

const GENRE_TRANSLATIONS: Record<string, string> = {
  Action: "Экшен",
  Adventure: "Приключения",
  Comedy: "Комедия",
  Drama: "Драма",
  Ecchi: "Этти",
  Fantasy: "Фэнтези",
  Hentai: "Хентай",
  Horror: "Ужасы",
  Mecha: "Меха",
  Music: "Музыка",
  Mystery: "Тайна",
  Psychological: "Психологическое",
  Romance: "Романтика",
  "Sci-Fi": "Фантастика",
  "Slice of Life": "Повседневность",
  Sports: "Спорт",
  Supernatural: "Сверхъестественное",
  Thriller: "Триллер",
};

function mapFuzzyDate(value: { year: number | null; month: number | null; day: number | null } | undefined): string | null {
  if (!value?.year || !value.month || !value.day) return null;
  const year = String(value.year).padStart(4, "0");
  const month = String(value.month).padStart(2, "0");
  return year + "-" + month + "-" + String(value.day).padStart(2, "0");
}

function mapMedia(media: AniListMedia): AnimeIdentity {
  const averageScore = typeof media.averageScore === "number" && Number.isFinite(media.averageScore) && media.averageScore > 0 && media.averageScore <= 100 ? media.averageScore : null;
  const meanScore = typeof media.meanScore === "number" && Number.isFinite(media.meanScore) && media.meanScore > 0 && media.meanScore <= 100 ? media.meanScore : null;
  const startDate = mapStartDate(media.startDate);
  const endDate = mapFuzzyDate(media.endDate);
  const startDateParts = media.startDate?.year ? {
    year: media.startDate.year,
    ...(media.startDate.month ? { month: media.startDate.month } : {}),
    ...(media.startDate.day ? { day: media.startDate.day } : {}),
  } : null;
  const endDateParts = media.endDate?.year ? {
    year: media.endDate.year,
    ...(media.endDate.month ? { month: media.endDate.month } : {}),
    ...(media.endDate.day ? { day: media.endDate.day } : {}),
  } : null;
  const synonyms = [...new Set(
    (media.synonyms ?? [])
      .map((title) => title.trim())
      .filter(Boolean),
  )];

  return {
    id: `anilist:${media.id}`,
    titles: {
      ...(media.title.romaji ? { romaji: media.title.romaji } : {}),
      ...(media.title.english ? { english: media.title.english } : {}),
      ...(media.title.native ? { native: media.title.native } : {}),
      synonyms,
    },
    externalIds: {
      anilist: String(media.id),
      ...(media.idMal != null ? { myanimelist: String(media.idMal) } : {}),
    },
    year: startDate
      ? media.startDate.year
      : media.startDate.year ?? media.seasonYear,
    ...(mapFormat(media.format) ? { format: mapFormat(media.format)! } : {}),
    episodes: media.episodes,
    genres: [...new Set((media.genres ?? []).map((genre) => GENRE_TRANSLATIONS[genre] ?? genre))],
    posterUrl: media.coverImage.extraLarge ?? media.coverImage.large,
    posterSource: media.coverImage.extraLarge || media.coverImage.large ? "AniList" : null,
    averageScore: averageScore === null ? null : averageScore / 10,
    ...(endDate ? { endDate } : {}),
    ...(startDateParts ? { startDateParts } : {}),
    ...(endDateParts ? { endDateParts } : {}),
    ...(media.season ? { season: media.season as "WINTER" | "SPRING" | "SUMMER" | "FALL" } : {}),
    ...(media.seasonYear ? { seasonYear: media.seasonYear } : {}),
    ...(media.duration != null ? { durationMinutes: media.duration } : {}),
    ...(media.countryOfOrigin ? { countryOfOrigin: media.countryOfOrigin } : {}),
    ...(media.source ? { sourceMaterial: media.source } : {}),
    ...(media.description ? { synopsis: media.description.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() } : {}),
    ...(media.bannerImage ? { bannerUrl: media.bannerImage } : {}),
    tags: (media.tags ?? []).map((tag) => ({
      name: tag.name,
      category: tag.category,
      rank: tag.rank,
      isSpoiler: Boolean(tag.isGeneralSpoiler || tag.isMediaSpoiler),
      isAdult: Boolean(tag.isAdult),
    })),
    studios: (media.studios?.nodes ?? []).map((studio) => ({
      name: studio.name,
      externalId: String(studio.id),
      role: studio.isAnimationStudio ? "animation" : "production",
    })),
    staff: (media.staff?.edges ?? []).map((edge) => ({
      name: edge.node.name.full,
      externalId: String(edge.node.id),
      role: edge.role,
    })),
    providerScores: {
      anilist: {
        ...(averageScore !== null ? { averageScore: {
          value: averageScore, scale: 100, normalizedValue: averageScore, kind: "average" as const,
        } } : {}),
        ...(meanScore !== null ? { meanScore: {
          value: meanScore, scale: 100, normalizedValue: meanScore, kind: "mean" as const,
        } } : {}),
        ...(media.popularity != null ? { popularity: media.popularity } : {}),
        ...(media.favourites != null ? { favorites: media.favourites } : {}),
      },
    },
    providerMetadata: {
      anilist: {
        popularity: media.popularity ?? null,
        favourites: media.favourites ?? null,
        meanScore,
      },
    },
    startDate,
    ...(mapReleaseStatus(media.status)
      ? { releaseStatus: mapReleaseStatus(media.status)! }
      : {}),
  };
}

export async function searchAniListAnime(
  rawQuery: string,
  signal?: AbortSignal,
): Promise<AnimeIdentity[]> {
  const search = rawQuery.trim();
  if (search.length < 2) return [];

  const response = await withCatalogueRateLimit(
    "anilist",
    () => fetch(ANILIST_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        query: SEARCH_QUERY,
        variables: {
          search: search.slice(0, 100),
          page: 1,
          perPage: 20,
        },
      }),
      ...(signal ? { signal } : {}),
    }),
    (result) => result.status,
    (result) => result.headers.get("Retry-After"),
    signal,
  );

  if (response.status === 429) {
    throw new Error("AniList временно ограничил частоту запросов. Попробуй через минуту.");
  }

  if (!response.ok) {
    throw new Error(`AniList вернул ошибку HTTP ${response.status}.`);
  }

  const payload = (await response.json()) as AniListSearchResponse;
  if (payload.errors?.length) {
    throw new Error(payload.errors[0]?.message ?? "AniList не смог выполнить поиск.");
  }

  const media = payload.data?.Page?.media;
  if (!Array.isArray(media)) {
    throw new Error("AniList вернул ответ в неожиданном формате.");
  }

  return media.map(mapMedia);
}


const MAL_METADATA_BATCH_SIZE = 20;
const ANILIST_METADATA_MIN_INTERVAL_MS = 2_200;
let lastAniListMetadataRequestAt = 0;

/** Returns only MAL entries that have not already been resolved to AniList. */
export function getAniListMetadataCandidates(
  identities: AnimeIdentity[],
): AnimeIdentity[] {
  return identities.filter((anime) => {
    const malId = anime.externalIds.myanimelist;
    return Boolean(
      malId &&
      /^\d+$/.test(malId) &&
      Number.isSafeInteger(Number(malId)) &&
      Number(malId) > 0 &&
      !anime.externalIds.anilist,
    );
  });
}

const MAL_METADATA_FRAGMENT = `
  fragment AnimeMetadata on Media {
    id
    idMal
    title { romaji english native }
    synonyms
    format
    status
    episodes
    seasonYear
    startDate { year month day }
    averageScore
    description
    endDate { year month day }
    season
    duration
    countryOfOrigin
    source
    bannerImage
    meanScore
    popularity
    favourites
    tags { name rank isGeneralSpoiler isMediaSpoiler isAdult category }
    studios { nodes { id name isAnimationStudio } }
    staff { edges { role node { id name { full } } } }
    genres
    coverImage { extraLarge large }
  }
`;

interface AniListMetadataResponse {
  data?: Record<string, AniListMedia | null>;
  errors?: Array<{ message?: string }>;
}

interface AniListMetadataMatch {
  malId: string;
  anime: AnimeIdentity;
}

function createMalMetadataQuery(malIds: string[]) {
  const variableDefinitions = malIds
    .map((_, index) => `$malId${index}: Int!`)
    .join(", ");
  const fields = malIds
    .map((_, index) =>
      `anime${index}: Media(idMal: $malId${index}, type: ANIME) { ...AnimeMetadata }`,
    )
    .join("\n");

  return {
    query: `query EnrichAnimeByMalIds(${variableDefinitions}) {
      ${fields}
    }
    ${MAL_METADATA_FRAGMENT}`,
    variables: Object.fromEntries(
      malIds.map((malId, index) => [`malId${index}`, Number(malId)]),
    ),
  };
}

function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("The operation was aborted.", "AbortError"));
      return;
    }

    const timeoutId = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);

    const abort = () => {
      clearTimeout(timeoutId);
      reject(new DOMException("The operation was aborted.", "AbortError"));
    };

    signal?.addEventListener("abort", abort, { once: true });
  });
}

class AniListMetadataHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "AniListMetadataHttpError";
  }
}

async function fetchAniListMetadataQuery(
  malIds: string[],
  signal?: AbortSignal,
): Promise<AniListMetadataResponse> {
  const request = createMalMetadataQuery(malIds);
  const waitMs = Math.max(
    0,
    ANILIST_METADATA_MIN_INTERVAL_MS - (Date.now() - lastAniListMetadataRequestAt),
  );
  if (waitMs > 0) await waitForRetry(waitMs, signal);
  lastAniListMetadataRequestAt = Date.now();

  const response = await withCatalogueRateLimit(
    "anilist",
    () => fetch(ANILIST_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(request),
      ...(signal ? { signal } : {}),
    }),
    (result) => result.status,
    (result) => result.headers.get("Retry-After"),
    signal,
  );

  if (response.status === 429) {
    const responseBody = (await response.text()).slice(0, 500).trim();
    throw new Error(
      `AniList временно ограничил частоту запросов для MAL ID ${malIds[0]}–${malIds[malIds.length - 1]}. Повтори позже.${responseBody ? ` Ответ сервера: ${responseBody.replace(/\\s+/g, " ")}` : ""}`,
    );
  }
  if (!response.ok) {
    const responseBody = (await response.text()).slice(0, 500).trim();
    const detail = responseBody
      ? ` Ответ сервера: ${responseBody.replace(/\\s+/g, " ")}`
      : "";
    throw new AniListMetadataHttpError(
      response.status,
      `AniList вернул HTTP ${response.status} для пакета MAL ID ${malIds[0]}–${malIds[malIds.length - 1]}.${detail}`,
    );
  }

  const payload = (await response.json()) as AniListMetadataResponse;
  if (payload.errors?.length && !payload.data) {
    throw new Error(payload.errors[0]?.message ?? "AniList не смог обогатить библиотеку.");
  }
  if (!payload.data) {
    throw new Error("AniList вернул ответ в неожиданном формате.");
  }
  return payload;
}

/**
 * A single unknown MAL ID can make AniList return HTTP 404 for the whole
 * aliased GraphQL operation. Split only those failed batches until the
 * missing ID is isolated, so valid IDs in the same batch are still enriched.
 */
async function fetchAniListMetadataBatch(
  malIds: string[],
  signal?: AbortSignal,
): Promise<Map<string, AniListMedia | null>> {
  try {
    const payload = await fetchAniListMetadataQuery(malIds, signal);
    return new Map(
      malIds.map((malId, index) => [
        malId,
        payload.data?.[`anime${index}`] ?? null,
      ]),
    );
  } catch (error) {
    if (!(error instanceof AniListMetadataHttpError) || error.status !== 404) {
      throw error;
    }

    if (malIds.length === 1) {
      return new Map([[malIds[0]!, null]]);
    }

    const midpoint = Math.floor(malIds.length / 2);
    const firstHalf = await fetchAniListMetadataBatch(malIds.slice(0, midpoint), signal);
    const secondHalf = await fetchAniListMetadataBatch(malIds.slice(midpoint), signal);
    return new Map([...firstHalf, ...secondHalf]);
  }
}

/**
 * AniList provider. It resolves MAL records by exact MAL ID, never by title.
 * Several IDs are queried in one GraphQL request to avoid one request per anime.
 */
export const aniListMetadataProvider: CatalogMetadataProvider = {
  id: "anilist",
  name: "AniList",

  async enrich(identities, options = {}) {
    const candidates = getAniListMetadataCandidates(identities);
    const pendingByMalId = new Map<string, AnimeIdentity[]>();
    for (const anime of candidates) {
      const malId = anime.externalIds.myanimelist;
      if (!malId) continue;
      const group = pendingByMalId.get(malId) ?? [];
      group.push(anime);
      pendingByMalId.set(malId, group);
    }

    const malIds = [...pendingByMalId.keys()];
    for (let offset = 0; offset < malIds.length; offset += MAL_METADATA_BATCH_SIZE) {
      if (options.signal?.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError");
      }

      const batchIds = malIds.slice(offset, offset + MAL_METADATA_BATCH_SIZE);
      const metadataByMalId = await fetchAniListMetadataBatch(batchIds, options.signal);
      const matches: Array<{ animeId: string; metadata: AnimeIdentity }> = [];
      const missingIds: string[] = [];

      batchIds.forEach((malId) => {
        const media = metadataByMalId.get(malId);
        if (!media || String(media.idMal ?? "") !== malId) {
          missingIds.push(malId);
          return;
        }

        const metadata = mapMedia(media);
        for (const localAnime of pendingByMalId.get(malId) ?? []) {
          matches.push({ animeId: localAnime.id, metadata });
        }
      });

      await options.onBatch?.({
        completed: offset + batchIds.length,
        total: malIds.length,
        matched: batchIds.length - missingIds.length,
        missing: missingIds.length,
        matches,
      });
    }
  },
};


export interface AniListAnimeDetails {
  anime: AnimeIdentity;
  description: string;
  bannerImage: string | null;
  season: string | null;
  seasonYear: number | null;
  source: string | null;
  duration: number | null;
  studios: string[];
  relations: Array<{
    relationType: string;
    anime: AnimeIdentity;
  }>;
}

const DETAILS_QUERY = `
  query AnimeDetails($id: Int!) {
    Media(id: $id, type: ANIME) {
      id
      idMal
      title { romaji english native }
      synonyms
      format
      status
      episodes
      seasonYear
      startDate { year month day }
      averageScore
      genres
      description(asHtml: false)
      bannerImage
      season
      source
      duration
      coverImage { extraLarge large }
      studios(isMain: true) {
        nodes { name }
      }
      relations {
        edges {
          relationType
          node {
            id
            idMal
            type
            title { romaji english native }
            synonyms
            format
            status
            episodes
            seasonYear
            startDate { year month day }
            averageScore
            genres
            coverImage { extraLarge large }
          }
        }
      }
    }
  }
`;

interface AniListDetailsResponse {
  data?: {
    Media?: AniListMedia & {
      description: string | null;
      bannerImage: string | null;
      season: string | null;
      source: string | null;
      duration: number | null;
      studios: { nodes: Array<{ name: string }> };
      relations: {
        edges: Array<{
          relationType: string;
          node: AniListMedia & { type: string };
        }>;
      };
    } | null;
  };
  errors?: Array<{ message?: string }>;
}

/** Compare image resources without CDN resizing/query parameters. */
export function isDistinctHeroImage(candidate: string | null | undefined, poster: string | null | undefined): candidate is string {
  if (!candidate) return false;
  if (!poster) return true;
  const normalize = (value: string) => {
    try {
      const url = new URL(value);
      return `${url.hostname.toLocaleLowerCase()}${url.pathname.replace(/\/+$/u, "")}`;
    } catch {
      return value.split(/[?#]/u, 1)[0]?.replace(/\/+$/u, "") ?? value;
    }
  };
  return normalize(candidate) !== normalize(poster);
}

/** Find dedicated landscape artwork from Kitsu; never substitute a poster. */
export async function fetchKitsuAnimeHeroImage(
  anime: AnimeIdentity,
  signal?: AbortSignal,
): Promise<string | null> {
  const titles = [
    anime.titles.english,
    anime.titles.romaji,
    anime.titles.russian,
    anime.titles.native,
    ...(anime.titles.synonyms ?? []),
  ].filter((value): value is string => typeof value === "string" && Boolean(value.trim()));
  const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const wanted = new Set(titles.map(normalize).filter(Boolean));
  const queries = [...new Set(titles.map((value) => value.trim()).filter(Boolean))].slice(0, 3);

  for (const title of queries) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      const url = new URL("https://kitsu.io/api/edge/anime");
      url.searchParams.set("filter[text]", title);
      url.searchParams.set("page[limit]", "10");
      const response = await withCatalogueRateLimit(
        "kitsu",
        () => fetch(url, {
          headers: { Accept: "application/vnd.api+json" },
          ...(signal ? { signal } : {}),
        }),
        (result) => result.status,
        (result) => result.headers.get("Retry-After"),
        signal,
      );
      if (!response.ok) continue;
      const payload = await response.json() as {
        data?: Array<{ attributes?: {
          canonicalTitle?: string;
          titles?: Record<string, string | undefined>;
          abbreviatedTitles?: string[];
          coverImage?: { original?: string; large?: string };
          posterImage?: { original?: string; large?: string };
        } }>;
      };
      for (const candidate of payload.data ?? []) {
        const attributes = candidate.attributes;
        if (!attributes) continue;
        const candidateTitles = [
          attributes.canonicalTitle,
          ...Object.values(attributes.titles ?? {}),
          ...(attributes.abbreviatedTitles ?? []),
        ].filter((value): value is string => typeof value === "string" && Boolean(value.trim()));
        if (!candidateTitles.some((value) => wanted.has(normalize(value)))) continue;
        const cover = attributes.coverImage?.original ?? attributes.coverImage?.large;
        const poster = attributes.posterImage?.original ?? attributes.posterImage?.large;
        if (isDistinctHeroImage(cover, poster) && isDistinctHeroImage(cover, anime.posterUrl)) return cover;
      }
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") throw error;
    }
  }
  return null;
}

export async function fetchAniListAnimeDetails(
  id: number,
  signal?: AbortSignal,
): Promise<AniListAnimeDetails> {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error("Некорректный ID аниме в AniList.");
  }

  const response = await withCatalogueRateLimit(
    "anilist",
    () => fetch(ANILIST_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        query: DETAILS_QUERY,
        variables: { id },
      }),
      ...(signal ? { signal } : {}),
    }),
    (result) => result.status,
    (result) => result.headers.get("Retry-After"),
    signal,
  );

  if (response.status === 429) {
    throw new Error("AniList временно ограничил частоту запросов. Попробуй через минуту.");
  }
  if (!response.ok) {
    throw new Error(`AniList вернул ошибку HTTP ${response.status}.`);
  }

  const payload = (await response.json()) as AniListDetailsResponse;
  if (payload.errors?.length) {
    throw new Error(payload.errors[0]?.message ?? "Не удалось загрузить страницу аниме.");
  }

  const media = payload.data?.Media;
  if (!media) {
    throw new Error("AniList не нашёл это аниме.");
  }

  const anime = mapMedia(media);
  return {
    anime,
    description: (media.description ?? "").replace(/<[^>]*>/g, " ").replace(/\\s+/g, " ").trim(),
    bannerImage: media.bannerImage,
    season: media.season,
    seasonYear: media.seasonYear,
    source: media.source,
    duration: media.duration,
    studios: (media.studios?.nodes ?? []).map((studio) => studio.name).filter(Boolean),
    relations: (media.relations?.edges ?? [])
      .filter((edge) => edge.node.type === "ANIME")
      .map((edge) => ({
        relationType: edge.relationType,
        anime: mapMedia(edge.node),
      })),
  };
}

export interface AniListBrowseFilters {
  query?: string;
  page?: number;
  perPage?: number;
  genres?: string[];
  format?: "TV" | "TV_SHORT" | "MOVIE" | "SPECIAL" | "OVA" | "ONA" | "MUSIC";
  status?: "RELEASING" | "FINISHED" | "NOT_YET_RELEASED" | "HIATUS" | "CANCELLED";
  year?: number;
  sort?: "POPULARITY_DESC" | "SCORE_DESC" | "START_DATE_DESC" | "FAVOURITES_DESC" | "TRENDING_DESC" | "TITLE_ROMAJI";
}

export interface AniListBrowseResult {
  items: AnimeIdentity[];
  page: number;
  hasNextPage: boolean;
  total: number;
}

const BROWSE_CACHE_TTL_MS = 3 * 60 * 1000;
const browseCache = new Map<string, { expiresAt: number; result: AniListBrowseResult }>();

export function clearAniListBrowseCache(): void {
  browseCache.clear();
}

/** Public discovery feed. It is independent from the user's personal library. */
export async function browseAniListAnime(
  filters: AniListBrowseFilters = {},
  signal?: AbortSignal,
): Promise<AniListBrowseResult> {
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const perPage = Math.max(12, Math.min(30, Math.floor(filters.perPage ?? 24)));
  const cacheKey = JSON.stringify({
    query: filters.query?.trim() ?? "",
    page,
    perPage,
    genres: [...(filters.genres ?? [])].sort(),
    format: filters.format ?? null,
    status: filters.status ?? null,
    year: filters.year ?? null,
    sort: filters.sort ?? "POPULARITY_DESC",
  });
  const cached = browseCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return structuredClone(cached.result);
  if (cached) browseCache.delete(cacheKey);
  let response: Response;
  const timeoutSignal = AbortSignal.timeout(20_000);
  const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  try {
    response = await withCatalogueRateLimit(
      "anilist",
      () => fetch(ANILIST_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          query: BROWSE_QUERY,
          variables: {
            search: filters.query?.trim().length ? filters.query.trim().slice(0, 100) : null,
            page,
            perPage,
            genres: filters.genres?.length ? filters.genres : null,
            format: filters.format ?? null,
            status: filters.status ?? null,
            year: filters.year ?? null,
            sort: [filters.sort ?? "POPULARITY_DESC"],
          },
        }),
        signal: requestSignal,
      }),
      (result) => result.status,
      (result) => result.headers.get("Retry-After"),
      requestSignal,
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    if (timeoutSignal.aborted) {
      throw new Error("AniList не ответил за 20 секунд. Проверь соединение и повтори загрузку каталога.");
    }
    const detail = error instanceof Error ? error.message : "неизвестная сетевая ошибка";
    throw new Error(
      `Не удалось подключиться к AniList GraphQL. Проверь интернет, доступ WebView2 к graphql.anilist.co и настройки сети/CORS. Подробности: ${detail}`,
    );
  }
  if (response.status === 429) throw new Error("AniList временно ограничил частоту запросов. Попробуй через минуту.");
  if (!response.ok) throw new Error(`AniList вернул ошибку HTTP ${response.status}.`);

  let payload: AniListSearchResponse;
  try {
    payload = (await response.json()) as AniListSearchResponse;
  } catch {
    throw new Error("AniList вернул некорректный JSON вместо ответа каталога.");
  }
  if (payload.errors?.length) {
    throw new Error(payload.errors.map((item) => item.message || "GraphQL error").join("; "));
  }
  const pageData = payload.data?.Page;
  if (!pageData || !Array.isArray(pageData.media) || !pageData.pageInfo) {
    throw new Error("AniList вернул неполный ответ: отсутствуют Page.media или Page.pageInfo. Проверь GraphQL-запрос.");
  }
  // The full discovery query requests rich staff/tag/studio metadata. If
  // AniList unexpectedly answers an unfiltered first-page request with an
  // empty catalogue, retry once with a minimal schema-safe query before
  // presenting an empty catalogue to the user.
  let resolvedMedia = pageData.media;
  let resolvedPageInfo = pageData.pageInfo;
  const isUnfilteredFirstPage = page === 1 &&
    !filters.query?.trim() &&
    !(filters.genres?.length) &&
    !filters.format && !filters.status && !filters.year;
  if (isUnfilteredFirstPage && pageData.media.length === 0 && Number(pageData.pageInfo.total) === 0) {
    const fallbackResponse = await withCatalogueRateLimit(
      "anilist",
      () => fetch(ANILIST_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          query: BROWSE_FALLBACK_QUERY,
          variables: { page, perPage, sort: [filters.sort ?? "POPULARITY_DESC"] },
        }),
        signal: requestSignal,
      }),
      (result) => result.status,
      (result) => result.headers.get("Retry-After"),
      requestSignal,
    );
    if (fallbackResponse.status === 429) {
      throw new Error("AniList временно ограничил частоту запросов. Попробуй через минуту.");
    }
    if (!fallbackResponse.ok) {
      throw new Error(`AniList вернул HTTP ${fallbackResponse.status} при повторном запросе каталога.`);
    }
    let fallbackPayload: AniListSearchResponse;
    try {
      fallbackPayload = await fallbackResponse.json() as AniListSearchResponse;
    } catch {
      throw new Error("AniList вернул некорректный JSON при повторном запросе каталога.");
    }
    if (fallbackPayload.errors?.length) {
      throw new Error("Повторный запрос AniList завершился ошибкой: " +
        fallbackPayload.errors.map((item) => item.message || "GraphQL error").join("; "));
    }
    const fallbackPage = fallbackPayload.data?.Page;
    if (!fallbackPage || !Array.isArray(fallbackPage.media) || !fallbackPage.pageInfo) {
      throw new Error("AniList вернул пустой ответ даже на упрощённый запрос каталога.");
    }
    resolvedMedia = fallbackPage.media;
    resolvedPageInfo = fallbackPage.pageInfo;
  }
  const result: AniListBrowseResult = {
    items: resolvedMedia.map(mapMedia),
    page: Number(resolvedPageInfo.currentPage) || page,
    hasNextPage: Boolean(resolvedPageInfo.hasNextPage),
    total: Number(resolvedPageInfo.total) || 0,
  };
  if (isUnfilteredFirstPage && result.items.length === 0 && result.total === 0) {
    throw new Error("AniList дважды вернул пустой список для популярного каталога. Это не похоже на отсутствие аниме: проверь доступ к AniList и открой диагностику сети.");
  }
  if (browseCache.size >= 12) {
    const oldestKey = browseCache.keys().next().value;
    if (oldestKey) browseCache.delete(oldestKey);
  }
  browseCache.set(cacheKey, { expiresAt: Date.now() + BROWSE_CACHE_TTL_MS, result });
  return structuredClone(result);
}
