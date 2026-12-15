import { createAnimeProviderScore, mergeAnimeMetadata } from "../core/anime-metadata.js";
import { getIdentityExternalIds } from "../core/catalog-identity.js";
import { attachResolvedExternalIds } from "../core/external-id-resolver.js";
import { getAnimeSeasonEvidence, normalizeAnimeTitle } from "../core/matching.js";
import type { AnimeFormat, AnimeIdentity, ServiceId } from "../core/types.js";
import { withCatalogueRateLimit } from "./catalogue-request-queue.js";
import { AnimeGoCatalogProvider } from "./animego.js";
import { getYummyAnimeTitle, searchYummyAnime } from "./yummyanime-api.js";

export interface AnimeMetadataLookupProvider {
  service: ServiceId;
  /** Search a catalog by title. Implementations must return normalized identities. */
  searchByTitle(title: string): Promise<AnimeIdentity[]>;
}

export interface MetadataEnrichmentCandidate {
  provider: ServiceId;
  externalId: string;
  anime: AnimeIdentity;
  score: number;
  reasons: string[];
  status: "suggested" | "review";
  /** Strong enough to apply automatically when this is the only safe provider candidate. */
  automaticEligible: boolean;
}

export interface MetadataEnrichmentReport {
  animeId: string;
  candidates: MetadataEnrichmentCandidate[];
  skippedProviders: ServiceId[];
  errors: Array<{ provider: ServiceId; message: string }>;
}

/** Preserve native bridge errors, which may reject strings or structured objects instead of Error instances. */
export function getCatalogueProviderErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    for (const key of ["message", "error", "reason", "detail"]) {
      if (typeof record[key] === "string" && record[key].trim()) return record[key].trim();
    }
    try {
      return JSON.stringify(error);
    } catch {
      return Object.prototype.toString.call(error);
    }
  }
  return error == null ? "Неизвестная ошибка" : String(error);
}

function titleSet(anime: AnimeIdentity): Set<string> {
  return new Set([
    anime.titles.russian,
    anime.titles.english,
    anime.titles.romaji,
    anime.titles.native,
    ...anime.titles.synonyms,
  ].filter((value): value is string => Boolean(value?.trim()))
    .map(normalizeAnimeTitle).filter(Boolean));
}

/**
 * Reuses provider rows already imported into the local library as a lookup
 * source. This is how Anixart account data can enrich other providers without
 * inventing an unauthenticated public search endpoint.
 */
export function createLocalCatalogueLookupProvider(
  service: ServiceId,
  identities: readonly AnimeIdentity[],
): AnimeMetadataLookupProvider {
  return {
    service,
    async searchByTitle(title) {
      const normalized = normalizeAnimeTitle(title);
      if (!normalized) return [];
      return identities.filter((anime) =>
        Boolean(getIdentityExternalIds(anime)[service]?.trim()) &&
        titleSet(anime).has(normalized)
      );
    },
  };
}

function evaluateCandidate(source: AnimeIdentity, candidate: AnimeIdentity, exactIdService?: ServiceId) {
  const sourceTitles = titleSet(source);
  const candidateTitles = titleSet(candidate);
  const exactTitle = [...sourceTitles].some((title) => candidateTitles.has(title));
  const sourceIds = getIdentityExternalIds(source);
  const candidateIds = getIdentityExternalIds(candidate);
  const sourceMalId = sourceIds.myanimelist?.trim();
  const candidateMalId = candidateIds.myanimelist?.trim();
  // Only the ID of the catalogue currently being queried is an exact bridge.
  // A shared MAL ID across different catalogues remains review-only because
  // MAL can group entries that another provider splits into separate seasons.
  const exactExternalId = Boolean(
    exactIdService &&
    sourceIds[exactIdService]?.trim() &&
    sourceIds[exactIdService]?.trim() === candidateIds[exactIdService]?.trim()
  );
  const sharedMalId = Boolean(sourceMalId && candidateMalId && sourceMalId === candidateMalId);
  const similarity = Math.max(0, ...[...sourceTitles].flatMap((left) =>
    [...candidateTitles].map((right) => titleSimilarity(left, right))));
  const sameKnownYear = source.year != null && candidate.year != null && source.year === candidate.year;
  const sameKnownFormat = Boolean(
    source.format && source.format !== "UNKNOWN" &&
    candidate.format && candidate.format !== "UNKNOWN" &&
    source.format === candidate.format
  );
  // Fuzzy titles are only a review-level bridge when both year and format
  // independently agree. They can never become an automatic suggestion.
  const fuzzyTitle = !exactTitle && similarity >= 0.78 && sameKnownYear && sameKnownFormat;
  const reasons: string[] = [];
  const seasonEvidence = getAnimeSeasonEvidence(source, candidate);
  // A one-sided season/part marker is uncertainty, not a safe catalogue bridge.
  // Do not turn a base-title hit into a candidate for a numbered sequel.
  if (seasonEvidence.conflict || (seasonEvidence.ambiguous && !exactExternalId)) return null;
  for (const service of Object.keys(sourceIds) as ServiceId[]) {
    const sourceId = sourceIds[service]?.trim();
    const candidateId = candidateIds[service]?.trim();
    if (sourceId && candidateId && sourceId !== candidateId) return null;
  }

  // A shared MAL ID can bridge different localized titles, but it is not
  // sufficient by itself: MAL may group seasons that another catalogue splits.
  if (!exactTitle && !sharedMalId && !fuzzyTitle && !exactExternalId) return null;

  let score = 0;
  if (exactExternalId) {
    score += 100;
    reasons.push("Совпадает точный ID в одном и том же сервисе");
  } else if (exactTitle) {
    score += 60;
    reasons.push("Совпадает нормализованное название или синоним");
  } else if (sharedMalId) {
    // MAL IDs are not globally one-to-one with AniList entries; keep this
    // bridge review-only when localized titles do not independently match.
    score += 45;
    reasons.push("Совпадает точный MyAnimeList ID при разных названиях");
    reasons.push("MyAnimeList ID может объединять несколько записей сезонов: нужна ручная проверка");
  } else {
    score += 45;
    reasons.push("Похожие названия при совпадающих годе и формате: требуется ручная проверка");
    reasons.push("Сопоставление требует ручной проверки");
  }

  if (source.year != null && candidate.year != null) {
    if (source.year !== candidate.year) return null;
    score += 25;
    reasons.push("Совпадает год выхода");
  } else {
    reasons.push("Год выхода отсутствует у одной из записей");
  }

  if (source.format && source.format !== "UNKNOWN" && candidate.format && candidate.format !== "UNKNOWN") {
    if (source.format !== candidate.format) return null;
    score += 15;
    reasons.push("Совпадает формат");
  } else {
    reasons.push("Формат не удалось проверить");
  }

  if (seasonEvidence.sourceMarkers.length > 0 && seasonEvidence.candidateMarkers.length > 0) {
    reasons.push("Совпадает номер сезона");
  }

  // Matching episode totals are a small supporting signal only. A mismatch
  // never rejects a candidate because providers may count shorts, recaps and
  // alternate cuts differently.
  if (source.episodes != null && candidate.episodes != null) {
    if (source.episodes === candidate.episodes) {
      score += 5;
      reasons.push("Совпадает количество эпизодов (+5)");
    } else {
      reasons.push("Количество эпизодов различается и не снижает оценку");
    }
  }
  return {
    score: Math.min(100, score),
    reasons,
    // Fuzzy-title and MAL-bridge matches are useful review suggestions, but
    // must never become automatic proof even if another provider adds points.
    automaticEligible: exactExternalId || (
      !seasonEvidence.ambiguous &&
      exactTitle &&
      (source.year == null || candidate.year == null || source.year === candidate.year) &&
      (!source.format || source.format === "UNKNOWN" || !candidate.format ||
        candidate.format === "UNKNOWN" || source.format === candidate.format)
    ),
  };
}

/**
 * Read-only discovery stage. It searches every catalogue so existing links can
 * be verified as well as missing IDs discovered. It never writes to the library;
 * the caller must explicitly approve a candidate.
 */
export async function discoverExternalIdEnrichment(
  anime: AnimeIdentity,
  providers: AnimeMetadataLookupProvider[],
  searchText = "",
  options: { session?: CatalogueLookupSession } = {},
): Promise<MetadataEnrichmentReport> {
  const session = options.session ?? createCatalogueLookupSession();
  const manualSearchTerm = searchText.trim();
  const searchIdentity: AnimeIdentity = {
    ...anime,
    externalIds: getIdentityExternalIds(anime),
    ...(manualSearchTerm ? {
      titles: { ...anime.titles, synonyms: [...new Set([...anime.titles.synonyms, manualSearchTerm])] },
    } : {}),
  };
  const candidates: MetadataEnrichmentCandidate[] = [];
  const skippedProviders: ServiceId[] = [];
  const errors: Array<{ provider: ServiceId; message: string }> = [];

  for (const provider of providers) {
    // Search every catalogue, including providers that already have a stored ID.
    // This lets the user verify existing links instead of silently hiding those catalogues.

    const titles = [...new Set([...(manualSearchTerm ? [manualSearchTerm] : []), ...titleSet(anime)])].slice(0, 3);
    const found = new Map<string, AnimeIdentity>();
    for (const title of titles) {
      try {
        const rows = await session.search(provider, title);
        for (const row of rows) {
          const externalId = getIdentityExternalIds(row)[provider.service]?.trim();
          if (externalId) found.set(externalId, row);
        }
        // A unique exact match from the preferred localized title is enough
        // to stop querying aliases. Keep every result from that response so
        // same-title season ambiguity is still detected below.
        const hasStrongMatch = [...found.values()].some((row) =>
          evaluateCandidate(searchIdentity, row, provider.service)?.automaticEligible
        );
        if (hasStrongMatch) break;
      } catch (error) {
        errors.push({
          provider: provider.service,
          message: getCatalogueProviderErrorMessage(error),
        });
        break;
      }
    }

    for (const [externalId, row] of found) {
      const evaluation = evaluateCandidate(searchIdentity, row, provider.service);
      if (!evaluation) continue;
      candidates.push({
        provider: provider.service,
        externalId,
        anime: row,
        score: evaluation.score,
        reasons: evaluation.reasons,
        status: evaluation.automaticEligible ? "suggested" : "review",
        automaticEligible: evaluation.automaticEligible,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return { animeId: anime.id, candidates, skippedProviders, errors };
}

/** Apply one user-approved suggestion, preserving every already-known ID. */
export function applyApprovedMetadataEnrichment(
  target: AnimeIdentity,
  candidate: MetadataEnrichmentCandidate,
  approved: boolean,
): AnimeIdentity {
  if (!approved) throw new Error("Обогащение внешнего ID требует явного подтверждения.");
  if (!evaluateCandidate(target, candidate.anime, candidate.provider)) {
    throw new Error("Кандидат больше не проходит проверку идентичности. Обнови результаты обогащения.");
  }
  const candidateId = getIdentityExternalIds(candidate.anime)[candidate.provider]?.trim();
  if (!candidateId || candidateId !== candidate.externalId) {
    throw new Error("Кандидат не содержит ожидаемый внешний ID провайдера.");
  }
  if (target.externalIds[candidate.provider]?.trim() &&
      target.externalIds[candidate.provider]?.trim() !== candidateId) {
    throw new Error(`Уже существует другой ${candidate.provider} ID. Автоматическая замена запрещена.`);
  }

  const merged = mergeAnimeMetadata(target, candidate.anime, { preferIncoming: false });
  return attachResolvedExternalIds(merged, candidate.anime);
}


/** Built-in title-search adapter. Additional providers can implement the same contract. */
export const aniListTitleLookupProvider: AnimeMetadataLookupProvider = {
  service: "anilist",
  async searchByTitle(title) {
    const payload = await publicCatalogueRequest("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: ANILIST_IDENTITY_SEARCH_QUERY,
        variables: { search: title.slice(0, 100) },
      }),
    }) as { data?: { Page?: { media?: Record<string, unknown>[] } }; errors?: Array<{ message?: string }> };
    if (payload.errors?.length) {
      throw new Error(payload.errors[0]?.message ?? "AniList GraphQL search failed.");
    }
    const rows = payload.data?.Page?.media;
    if (!Array.isArray(rows)) throw new Error("AniList вернул ответ в неожиданном формате.");
    return rows.map(mapAniListLookupRow).filter((row): row is AnimeIdentity => row !== null);
  },
};

function lookupFormat(value: unknown): AnimeFormat {
  const kind = typeof value === "string" ? value.toUpperCase() : "";
  const formats: AnimeFormat[] = ["TV", "TV_SHORT", "TV_SPECIAL", "MOVIE", "OVA", "ONA", "SPECIAL", "MUSIC", "CM", "PV"];
  return formats.includes(kind as AnimeFormat) ? kind as AnimeFormat : "UNKNOWN";
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function readNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === "string" && item.trim()) return [item.trim()];
    const name = readString(readRecord(item).name);
    return name ? [name] : [];
  });
}

function readCompanies(value: unknown): Array<{ name: string; externalId?: string | null }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const record = readRecord(item);
    const name = readString(record.name);
    if (!name) return [];
    const rawId = record.mal_id ?? record.id;
    const externalId = typeof rawId === "number" || typeof rawId === "string" ? String(rawId) : undefined;
    return [{ name, ...(externalId ? { externalId } : {}) }];
  });
}

function readDateParts(value: unknown): { year?: number | null; month?: number | null; day?: number | null } | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const match = value.trim().match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
  if (!match) return undefined;
  return {
    year: Number(match[1]),
    ...(match[2] ? { month: Number(match[2]) } : {}),
    ...(match[3] ? { day: Number(match[3]) } : {}),
  };
}

export function mapCatalogueMetadataLookupRow(service: "myanimelist" | "shikimori", row: Record<string, unknown>): AnimeIdentity | null {
  const rawId = row[service === "myanimelist" ? "mal_id" : "id"];
  const rawIdValue = typeof rawId === "number" || typeof rawId === "string" ? String(rawId).trim() : "";
  const id = service === "shikimori" ? rawIdValue.replace(/^z(?=\d+$)/i, "") : rawIdValue;
  if (!id || !/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) return null;

  const romaji = readString(row.title ?? row.name);
  const english = readString(row.english ?? row.title_english);
  const native = readString(row.title_japanese ?? row.japanese);
  const russian = service === "shikimori" ? readString(row.russian) : undefined;
  if (!romaji && !english && !native && !russian) return null;

  const aired = readRecord(row.aired);
  const startDate = readString(aired.from ?? row.aired_on ?? row.start_date);
  const endDate = readString(aired.to ?? row.released_on ?? row.end_date);
  const year = readNumber(row.year) ?? readDateParts(startDate)?.year ?? null;
  const synonymValues = [
    ...(Array.isArray(row.synonyms) ? row.synonyms : []),
    ...(Array.isArray(row.title_synonyms) ? row.title_synonyms : []),
    ...(typeof row.russian === "string" ? [row.russian] : []),
  ];
  const synonyms = [...new Set(synonymValues.filter((value): value is string => typeof value === "string" && Boolean(value.trim())).map(value => value.trim()))];

  const rawMalId = row.mal_id ?? row.malId ?? row.myanimelist_id;
  const malIdValue = typeof rawMalId === "number" || typeof rawMalId === "string" ? String(rawMalId).trim() : "";
  const malId = /^\d+$/.test(malIdValue) && Number.isSafeInteger(Number(malIdValue)) && Number(malIdValue) > 0 ? malIdValue : undefined;

  const images = readRecord(row.images);
  const webp = readRecord(images.webp);
  const jpg = readRecord(images.jpg);
  const poster = readRecord(row.poster);
  const posterUrl = readString(
    webp.large_image_url ?? jpg.large_image_url ??
    webp.image_url ?? jpg.image_url ?? jpg.small_image_url ??
    poster.original ?? poster.main ?? row.image_url ?? row.poster_url
  );
  const posterSource = posterUrl ? (service === "myanimelist" ? "MyAnimeList" : "Shikimori") : null;
  const rawScore = readNumber(row.score);
  const score = rawScore !== undefined && rawScore > 0 && rawScore <= 10 ? rawScore : undefined;
  const voteCount = readNumber(row.scored_by ?? row.rates_count ?? row.votes);
  const episodesAired = readNumber(row.episodes_aired);
  const genres = readNames(row.genres);
  const themes = readNames(row.themes);
  const demographics = readNames(row.demographics);
  const studios = readCompanies(row.studios);
  const producers = readCompanies(row.producers);
  const licensors = readCompanies(row.licensors);

  const durationRaw = row.duration;
  const durationText = typeof durationRaw === "string" ? durationRaw : "";
  const durationMinutes = readNumber(durationRaw) ?? (durationText.match(/(\d+)\s*min/i) ? Number(durationText.match(/(\d+)\s*min/i)?.[1]) : undefined);
  const ratingText = (readString(row.rating) ?? "").toLowerCase();
  const ageRating = ratingText.includes("rx") ? "RX"
    : ratingText.includes("r - 17") || ratingText.includes("r17") ? "R17"
      : ratingText.includes("r+") || ratingText.includes("r -") ? "R+"
        : ratingText.includes("pg-13") || ratingText.includes("pg13") ? "PG13"
          : ratingText.includes("pg") ? "PG"
            : ratingText === "g" || ratingText.includes("g -") ? "G"
              : undefined;
  const statusText = (readString(row.status) ?? "").toLowerCase();
  const releaseStatus = /finished|released|complete/.test(statusText) ? "RELEASED"
    : /not yet aired|upcoming|announced/.test(statusText) ? "ANNOUNCED"
      : /airing|ongoing|currently airing/.test(statusText) ? "ONGOING"
        : undefined;
  const rawSeason = (readString(readRecord(row.season).name) ?? readString(row.season) ?? "").toLowerCase();
  const seasonYear = readNumber(readRecord(row.season).year) ?? (rawSeason.match(/(?:19|20)\d{2}/)?.[0] ? Number(rawSeason.match(/(?:19|20)\d{2}/)![0]) : undefined);
  const season = rawSeason.startsWith("winter") ? "WINTER"
    : rawSeason.startsWith("spring") ? "SPRING"
      : rawSeason.startsWith("summer") ? "SUMMER"
        : rawSeason.startsWith("fall") || rawSeason.startsWith("autumn") ? "FALL"
          : undefined;

  return {
    id: "metadata:" + service + ":" + id,
    titles: { ...(romaji ? { romaji } : {}), ...(english ? { english } : {}), ...(native ? { native } : {}), ...(russian ? { russian } : {}), synonyms },
    externalIds: { [service]: id, ...(service === "shikimori" && malId ? { myanimelist: malId } : {}) },
    year,
    format: lookupFormat(row.type ?? row.kind),
    episodes: readNumber(row.episodes) ?? null,
    ...(episodesAired != null ? { episodesAired } : {}),
    ...(durationMinutes != null ? { durationMinutes } : {}),
    ...(startDate ? { startDate } : {}),
    ...(endDate ? { endDate } : {}),
    ...(readDateParts(startDate) ? { startDateParts: readDateParts(startDate)! } : {}),
    ...(readDateParts(endDate) ? { endDateParts: readDateParts(endDate)! } : {}),
    ...(posterUrl ? { posterUrl, posterSource } : {}),
    ...(readString(row.banner_image) ? { bannerUrl: readString(row.banner_image)! } : {}),
    ...(readString(row.synopsis ?? row.description) ? { synopsis: readString(row.synopsis ?? row.description)! } : {}),
    ...(readString(row.background) ? { background: readString(row.background)! } : {}),
    ...(readString(row.source) ? { sourceMaterial: readString(row.source)! } : {}),
    ...(typeof row.country === "string" && row.country.trim() ? { countryOfOrigin: row.country.trim() } : {}),
    ...(score != null ? {
      averageScore: score,
      providerScores: { [service]: { averageScore: createAnimeProviderScore(score, 10, { kind: "average", voteCount: voteCount ?? null }) } },
    } : {}),
    ...(genres.length ? { genres } : {}),
    ...(themes.length ? { themes } : {}),
    ...(demographics.length ? { demographics } : {}),
    ...(studios.length ? { studios } : {}),
    ...(producers.length ? { producers } : {}),
    ...(licensors.length ? { licensors } : {}),
    ...(ageRating ? { ageRating } : {}),
    ...(releaseStatus ? { releaseStatus } : {}),
    ...(season ? { season } : {}),
    ...(seasonYear != null ? { seasonYear } : {}),
  };
}

type CatalogueNativeInvoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

interface CatalogueNativeResponse {
  status: number;
  headers?: Record<string, string>;
  data: unknown;
  url?: string;
}

interface CatalogueTextResponse {
  status: number;
  headers: Record<string, string>;
  data: string;
  url: string;
}

async function publicCatalogueRequest(
  url: string,
  options: { method?: "GET" | "POST"; body?: string; headers?: Record<string, string>; responseType?: "json" | "text" } = {},
): Promise<unknown> {
  const method = options.method ?? "GET";
  const headers = { Accept: "application/json", ...(options.headers ?? {}) };
  const nativeInvoke = typeof window !== "undefined"
    ? (window as Window & {
        __TAURI__?: { core?: { invoke?: CatalogueNativeInvoke } };
      }).__TAURI__?.core?.invoke
    : undefined;

  if (nativeInvoke) {
    const provider = url.includes("graphql.anilist.co")
      ? "anilist" as const
      : url.includes("shikimori.io") || url.includes("shikimori.one")
        ? "shikimori" as const
        : "myanimelist" as const;
    const response = await withCatalogueRateLimit(
      provider,
      () => nativeInvoke<CatalogueNativeResponse>("streaming_http_request", {
        request: {
          provider: "catalogue",
          url,
          method,
          headers,
          ...(options.body !== undefined ? { body: options.body } : {}),
          responseType: options.responseType ?? "json",
        },
      }),
      (result) => result.status,
      (result) => Object.entries(result.headers ?? {}).find(([key]) => key.toLowerCase() === "retry-after")?.[1],
    );
    if (response.status < 200 || response.status >= 300) {
      const detail = typeof response.data === "string"
        ? response.data
        : JSON.stringify(response.data ?? {});
      const contentType = response.headers?.["content-type"] ?? "unknown";
      const finalUrl = response.url ?? url;
      throw new Error(`HTTP ${response.status}; content-type=${contentType}; final-url=${finalUrl}${detail ? `; body-preview=${detail.replaceAll("\n", " ").replaceAll("\r", " ").replaceAll("\t", " ").slice(0, 180)}` : ""}`);
    }
    if (options.responseType === "text") {
      return {
        status: response.status,
        headers: response.headers ?? {},
        data: typeof response.data === "string" ? response.data : String(response.data ?? ""),
        url: response.url ?? url,
      } satisfies CatalogueTextResponse;
    }
    return response.data;
  }

  const provider = url.includes("graphql.anilist.co")
    ? "anilist" as const
    : url.includes("shikimori.io") || url.includes("shikimori.one")
      ? "shikimori" as const
      : "myanimelist" as const;
  const response = await withCatalogueRateLimit(
    provider,
    () => fetch(url, {
      method,
      headers,
      ...(options.body !== undefined ? { body: options.body } : {}),
    }),
    (result) => result.status,
    (result) => result.headers.get("Retry-After"),
  );
  if (!response.ok) {
    const detail = (await response.text()).split(String.fromCharCode(10)).join(" ").split(String.fromCharCode(13)).join(" ").split(String.fromCharCode(9)).join(" ").slice(0, 180);
    const contentType = response.headers.get("content-type") ?? "unknown";
    throw new Error(`HTTP ${response.status}; content-type=${contentType}; final-url=${response.url || url}${detail ? `; body-preview=${detail}` : ""}`);
  }
  if (options.responseType === "text") {
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      data: await response.text(),
      url: response.url || url,
    } satisfies CatalogueTextResponse;
  }
  return response.json();
}

const ANILIST_IDENTITY_SEARCH_QUERY = `
  query SearchAnimeIdentity($search: String!) {
    Page(page: 1, perPage: 10) {
      media(search: $search, type: ANIME, sort: SEARCH_MATCH, isAdult: false) {
        id
        idMal
        title { romaji english native }
        synonyms
        format
        status
        episodes
        seasonYear
        startDate { year month day }
        endDate { year month day }
        averageScore
        meanScore
        description
        season
        duration
        countryOfOrigin
        source
        bannerImage
        favourites
        popularity
        genres
        tags { name category rank isGeneralSpoiler isMediaSpoiler isAdult }
        studios { nodes { id name isAnimationStudio } }
        staff { edges { role node { id name { full } } } }
        characters(sort: ROLE, perPage: 25) {
          edges {
            role
            node {
              id
              name { full native }
              image { large }
              voiceActors { id name { full } languageV2 }
            }
          }
        }
        coverImage { extraLarge large }
      }
    }
  }
`;

function mapAniListLookupRow(row: Record<string, unknown>): AnimeIdentity | null {
  const rawId = row.id;
  const id = typeof rawId === "number" || typeof rawId === "string" ? String(rawId).trim() : "";
  if (!/^\d+$/.test(id) || Number(id) <= 0) return null;
  const title = readRecord(row.title);
  const romaji = readString(title.romaji);
  const english = readString(title.english);
  const native = readString(title.native);
  const synonyms = Array.isArray(row.synonyms)
    ? row.synonyms.filter((value): value is string => typeof value === "string" && Boolean(value.trim())).map((value) => value.trim())
    : [];
  if (!romaji && !english && !native) return null;

  const startDate = readRecord(row.startDate);
  const endDate = readRecord(row.endDate);
  const startDateParts = readNumber(startDate.year) !== undefined
    ? {
        year: readNumber(startDate.year)!,
        ...(readNumber(startDate.month) !== undefined ? { month: readNumber(startDate.month)! } : {}),
        ...(readNumber(startDate.day) !== undefined ? { day: readNumber(startDate.day)! } : {}),
      }
    : undefined;
  const endDateParts = readNumber(endDate.year) !== undefined
    ? {
        year: readNumber(endDate.year)!,
        ...(readNumber(endDate.month) !== undefined ? { month: readNumber(endDate.month)! } : {}),
        ...(readNumber(endDate.day) !== undefined ? { day: readNumber(endDate.day)! } : {}),
      }
    : undefined;
  const format = lookupFormat(row.format);
  const releaseStatusText = (readString(row.status) ?? "").toLowerCase();
  const releaseStatus = /finished|released|complete/.test(releaseStatusText) ? "RELEASED"
    : /not yet|upcoming|announced/.test(releaseStatusText) ? "ANNOUNCED"
      : /airing|ongoing/.test(releaseStatusText) ? "ONGOING"
        : undefined;
  const seasonText = (readString(row.season) ?? "").toUpperCase();
  const season = ["WINTER", "SPRING", "SUMMER", "FALL"].includes(seasonText)
    ? seasonText as "WINTER" | "SPRING" | "SUMMER" | "FALL"
    : undefined;
  const seasonYear = readNumber(row.seasonYear);
  const rawMalId = row.idMal;
  const malId = typeof rawMalId === "number" && Number.isSafeInteger(rawMalId) && rawMalId > 0
    ? String(rawMalId)
    : undefined;
  const rawAverageScore = readNumber(row.averageScore);
  const rawMeanScore = readNumber(row.meanScore);
  const averageScore = rawAverageScore !== undefined && rawAverageScore > 0 && rawAverageScore <= 100 ? rawAverageScore : undefined;
  const meanScore = rawMeanScore !== undefined && rawMeanScore > 0 && rawMeanScore <= 100 ? rawMeanScore : undefined;
  const studios = readCompanies(readRecord(row.studios).nodes);
  const staffEdges = Array.isArray(readRecord(row.staff).edges) ? readRecord(row.staff).edges as unknown[] : [];
  const staff = staffEdges.flatMap((edge) => {
    const record = readRecord(edge);
    const person = readRecord(record.node);
    const name = readString(readRecord(person.name).full);
    if (!name) return [];
    const personId = readNumber(person.id);
    return [{
      name,
      ...(personId !== undefined ? { externalId: String(personId) } : {}),
      ...(readString(record.role) ? { role: readString(record.role)! } : {}),
    }];
  });
  const characterEdges = Array.isArray(readRecord(row.characters).edges)
    ? readRecord(row.characters).edges as unknown[]
    : [];
  const characters = characterEdges.flatMap((edge) => {
    const characterEdge = readRecord(edge);
    const character = readRecord(characterEdge.node);
    const name = readString(readRecord(character.name).full);
    if (!name) return [];
    const characterId = readNumber(character.id);
    const nativeName = readString(readRecord(character.name).native);
    const imageUrl = readString(readRecord(character.image).large);
    const voiceActors = (Array.isArray(character.voiceActors) ? character.voiceActors : []).flatMap((value) => {
      const voiceActor = readRecord(value);
      const actorName = readString(readRecord(voiceActor.name).full);
      if (!actorName) return [];
      const actorId = readNumber(voiceActor.id);
      return [{
        name: actorName,
        ...(actorId !== undefined ? { externalId: String(actorId) } : {}),
        ...(readString(voiceActor.languageV2) ? { language: readString(voiceActor.languageV2)! } : {}),
        role: "Voice Actor",
      }];
    });
    return [{
      name,
      ...(nativeName ? { nativeName } : {}),
      ...(characterId !== undefined ? { externalId: String(characterId) } : {}),
      ...(readString(characterEdge.role) ? { role: readString(characterEdge.role)! } : {}),
      ...(imageUrl ? { imageUrl } : {}),
      ...(voiceActors.length ? { voiceActors } : {}),
    }];
  });
  const rawTags = Array.isArray(row.tags) ? row.tags : [];
  const tags = rawTags.flatMap((value) => {
    const tag = readRecord(value);
    const name = readString(tag.name);
    if (!name) return [];
    return [{
      name,
      ...(readString(tag.category) ? { category: readString(tag.category)! } : {}),
      ...(readNumber(tag.rank) !== undefined ? { rank: readNumber(tag.rank)! } : {}),
      ...(typeof tag.isGeneralSpoiler === "boolean" || typeof tag.isMediaSpoiler === "boolean"
        ? { isSpoiler: Boolean(tag.isGeneralSpoiler || tag.isMediaSpoiler) }
        : {}),
      ...(typeof tag.isAdult === "boolean" ? { isAdult: tag.isAdult } : {}),
    }];
  });
  const genres = readNames(row.genres);
  const themes = tags.filter((tag) => /theme/i.test(tag.category ?? "")).map((tag) => tag.name);
  const demographics = tags.filter((tag) => /demographic/i.test(tag.category ?? "")).map((tag) => tag.name);
  const cover = readRecord(row.coverImage);
  const posterUrl = readString(cover.extraLarge ?? cover.large);
  const bannerUrl = readString(row.bannerImage);
  const durationMinutes = readNumber(row.duration);
  const countryOfOrigin = readString(row.countryOfOrigin);
  const sourceMaterial = readString(row.source);
  const synopsis = readString(row.description);
  const popularity = readNumber(row.popularity);
  const favorites = readNumber(row.favourites);
  const startDateString = startDateParts?.year && startDateParts.month && startDateParts.day
    ? `${startDateParts.year}-${String(startDateParts.month).padStart(2, "0")}-${String(startDateParts.day).padStart(2, "0")}`
    : undefined;
  const endDateString = endDateParts?.year && endDateParts.month && endDateParts.day
    ? `${endDateParts.year}-${String(endDateParts.month).padStart(2, "0")}-${String(endDateParts.day).padStart(2, "0")}`
    : undefined;

  return {
    id: `metadata:anilist:${id}`,
    titles: { ...(romaji ? { romaji } : {}), ...(english ? { english } : {}), ...(native ? { native } : {}), synonyms },
    externalIds: { anilist: id, ...(malId ? { myanimelist: malId } : {}) },
    year: startDateParts?.year ?? seasonYear ?? null,
    ...(format !== "UNKNOWN" ? { format } : {}),
    episodes: readNumber(row.episodes) ?? null,
    ...(startDateString ? { startDate: startDateString } : {}),
    ...(endDateString ? { endDate: endDateString } : {}),
    ...(startDateParts ? { startDateParts } : {}),
    ...(endDateParts ? { endDateParts } : {}),
    ...(releaseStatus ? { releaseStatus } : {}),
    ...(season ? { season } : {}),
    ...(seasonYear !== undefined ? { seasonYear } : {}),
    ...(durationMinutes !== undefined ? { durationMinutes } : {}),
    ...(countryOfOrigin ? { countryOfOrigin } : {}),
    ...(sourceMaterial ? { sourceMaterial } : {}),
    ...(synopsis ? { synopsis } : {}),
    ...(posterUrl ? { posterUrl, posterSource: "AniList" } : {}),
    ...(bannerUrl ? { bannerUrl } : {}),
    genres,
    ...(themes.length ? { themes } : {}),
    ...(demographics.length ? { demographics } : {}),
    ...(tags.length ? { tags } : {}),
    ...(studios.length ? { studios } : {}),
    ...(staff.length ? { staff } : {}),
    ...(characters.length ? { characters } : {}),
    ...(averageScore !== undefined ? { averageScore: averageScore / 10 } : {}),
    ...(averageScore !== undefined || meanScore !== undefined || popularity !== undefined || favorites !== undefined
      ? { providerScores: { anilist: {
          ...(averageScore !== undefined ? { averageScore: createAnimeProviderScore(averageScore, 100, { kind: "average" }) } : {}),
          ...(meanScore !== undefined ? { meanScore: createAnimeProviderScore(meanScore, 100, { kind: "mean" }) } : {}),
          ...(popularity !== undefined ? { popularity } : {}),
          ...(favorites !== undefined ? { favorites } : {}),
        } } }
      : {}),
  };
}

export const myAnimeListTitleLookupProvider: AnimeMetadataLookupProvider = {
  service: "myanimelist",
  async searchByTitle(title) {
    const payload = await publicCatalogueRequest("https://api.tenrai.org/v1/anime?q=" + encodeURIComponent(title) + "&limit=10") as { data?: unknown };
    if (!payload || typeof payload !== "object" || !Array.isArray(payload.data)) {
      throw new Error("Catalogue parse error: MyAnimeList response data must be an array.");
    }
    return payload.data.map((row) => mapCatalogueMetadataLookupRow("myanimelist", row as Record<string, unknown>)).filter((row): row is AnimeIdentity => row !== null);
  },
};

export const shikimoriTitleLookupProvider: AnimeMetadataLookupProvider = {
  service: "shikimori",
  async searchByTitle(title) {
    const response = await publicCatalogueRequest("https://shikimori.io/api/animes?search=" + encodeURIComponent(title) + "&limit=10", {
      headers: { "User-Agent": "MidoAnimeSync/0.5 (catalogue identity lookup)" },
      // Read the body as text first. The native Tauri bridge otherwise turns
      // JSON parse failures into a generic error and discards status/headers.
      responseType: "text",
    }) as CatalogueTextResponse;
    let payload: unknown;
    try {
      payload = JSON.parse(response.data);
    } catch {
      const contentType = response.headers["content-type"] ?? response.headers["Content-Type"] ?? "unknown";
      const preview = response.data.replaceAll("\n", " ").replaceAll("\r", " ").replaceAll("\t", " ").slice(0, 240);
      throw new Error(
        `Catalogue parse error: Shikimori returned non-JSON content; HTTP ${response.status}; content-type=${contentType}; final-url=${response.url}; body-preview=${preview || "[empty]"}`,
      );
    }
    if (!Array.isArray(payload)) {
      throw new Error("Catalogue parse error: Shikimori response JSON must be an array.");
    }
    return payload.map((row) => mapCatalogueMetadataLookupRow("shikimori", row as Record<string, unknown>)).filter((row): row is AnimeIdentity => row !== null);
  },
};

/** Search the public AnimeGO catalog and normalize its dedicated metadata endpoint. */
export const animeGoTitleLookupProvider: AnimeMetadataLookupProvider = {
  service: "animego",
  async searchByTitle(title) {
    const provider = new AnimeGoCatalogProvider();
    const results = await provider.search({ query: title, page: 1 });
    const candidates = results.items.slice(0, 3);
    const resolved = await Promise.all(candidates.map(async (item) => {
      if (item.identity) return item.identity;
      try {
        return (await provider.getMetadata(item.externalId)).identity;
      } catch {
        return null;
      }
    }));
    return resolved.filter((item): item is AnimeIdentity => item !== null);
  },
};

/** YummyAnime's normalized title details already expose a canonical identity when available. */
export const yummyAnimeTitleLookupProvider: AnimeMetadataLookupProvider = {
  service: "yummyanime",
  async searchByTitle(title) {
    const results = await searchYummyAnime(title, 1);
    const candidates = results.items.slice(0, 3);
    const resolved = await Promise.all(candidates.map(async (item) => {
      if (item.identity) return item.identity;
      try {
        const details = await getYummyAnimeTitle(item.externalId);
        return details.identity ?? null;
      } catch {
        return null;
      }
    }));
    return resolved.filter((item): item is AnimeIdentity => item !== null);
  },
};

/** Search all supported catalogue sources; injected providers override defaults. */
export function createDefaultMetadataLookupProviders(additional: AnimeMetadataLookupProvider[] = []): AnimeMetadataLookupProvider[] {
  const defaults = [
    aniListTitleLookupProvider,
    myAnimeListTitleLookupProvider,
    shikimoriTitleLookupProvider,
    animeGoTitleLookupProvider,
    yummyAnimeTitleLookupProvider,
  ];
  return [...defaults.filter((provider) => !additional.some((item) => item.service === provider.service)), ...additional];
}

export interface AutomaticMetadataEnrichmentResult {
  anime: AnimeIdentity;
  changed: boolean;
  linkedProviders: ServiceId[];
  ambiguousProviders: ServiceId[];
  errors: Array<{ provider: ServiceId; message: string }>;
}

/**
 * Enriches one existing library identity from every supported catalogue.
 * Only an exact same-provider ID or a unique, title-compatible candidate can
 * be applied automatically. Fuzzy titles and cross-season matches remain
 * review-only. Personal list state is never part of this operation.
 */
export async function autoEnrichAnimeMetadata(
  anime: AnimeIdentity,
  providers: AnimeMetadataLookupProvider[] = createDefaultMetadataLookupProviders(),
  session?: CatalogueLookupSession,
): Promise<AutomaticMetadataEnrichmentResult> {
  let current: AnimeIdentity = {
    ...anime,
    externalIds: getIdentityExternalIds(anime),
  };
  const linkedProviders: ServiceId[] = [];
  const ambiguousProviders: ServiceId[] = [];
  const errors: Array<{ provider: ServiceId; message: string }> = [];

  for (const provider of providers) {
    // Search even when an ID is already known: the provider's title result can
    // refresh missing metadata, while the exact same-provider ID is required
    // before that result is trusted as the existing link.
    const report = await discoverExternalIdEnrichment(current, [provider], "", session ? { session } : {});
    errors.push(...report.errors);
    const safeCandidates = report.candidates.filter((candidate) => candidate.automaticEligible);
    if (safeCandidates.length > 1) {
      ambiguousProviders.push(provider.service);
      continue;
    }
    const candidate = safeCandidates[0];
    if (!candidate) continue;

    const existingId = getIdentityExternalIds(current)[provider.service]?.trim();
    if (existingId && existingId !== candidate.externalId) continue;

    const beforeId = existingId;
    current = applyApprovedMetadataEnrichment(current, candidate, true);
    if (!beforeId && getIdentityExternalIds(current)[provider.service]) {
      linkedProviders.push(provider.service);
    }
  }

  return {
    anime: current,
    changed: JSON.stringify(current) !== JSON.stringify(anime),
    linkedProviders,
    ambiguousProviders,
    errors,
  };
}

export interface CatalogueIdentityMatch {
  anime: AnimeIdentity;
  score: number;
  providers: ServiceId[];
  /** Providers where source and target titles matched exactly in the catalogue result. */
  strongEvidenceProviders: ServiceId[];
  /** Exact provider-native IDs shared by the source and candidate via this catalogue record. */
  sharedExternalIds: Array<{ service: ServiceId; id: string }>;
  reasons: string[];
}

function titleSimilarity(first: string, second: string): number {
  const a = normalizeAnimeTitle(first);
  const b = normalizeAnimeTitle(second);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const grams = (value: string) => new Set(Array.from({ length: Math.max(0, value.length - 1) }, (_, index) => value.slice(index, index + 2)));
  const left = grams(" " + a + " ");
  const right = grams(" " + b + " ");
  let overlap = 0;
  for (const gram of left) if (right.has(gram)) overlap += 1;
  return left.size + right.size ? 2 * overlap / (left.size + right.size) : 0;
}

function catalogueTitles(anime: AnimeIdentity): string[] {
  const seen = new Set<string>();
  const titles: string[] = [];
  for (const value of [anime.titles.english, anime.titles.romaji, anime.titles.native, anime.titles.russian, ...anime.titles.synonyms]) {
    const title = value?.trim();
    if (!title) continue;
    const normalized = normalizeAnimeTitle(title);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    titles.push(title);
    // Include localized aliases and the first useful synonyms without
    // allowing a long synonym list to multiply catalogue traffic.
    if (titles.length >= 5) break;
  }
  return titles;
}

/** Resolves differently named records only through a shared external catalogue ID. */
function addCatalogueProviderEvidence(
  existing: CatalogueIdentityMatch,
  provider: ServiceId,
  sharedExternalIds: Array<{ service: ServiceId; id: string }>,
  evidenceScore: number,
  strongEvidence: boolean,
): void {
  const isAdditionalProvider = !existing.providers.includes(provider);
  if (isAdditionalProvider) existing.providers.push(provider);
  if (strongEvidence && !existing.strongEvidenceProviders.includes(provider)) {
    existing.strongEvidenceProviders.push(provider);
  }
  for (const sharedId of sharedExternalIds) {
    if (!existing.sharedExternalIds.some(item => item.service === sharedId.service && item.id === sharedId.id)) {
      existing.sharedExternalIds.push(sharedId);
    }
  }
  existing.score = Math.min(95, Math.max(existing.score, evidenceScore) + (isAdditionalProvider ? 15 : 0));
  if (isAdditionalProvider && !existing.reasons.includes("Совпадение дополнительно подтверждено другим каталогом (+15)")) {
    existing.reasons.push("Совпадение дополнительно подтверждено другим каталогом (+15)");
  }
}

function episodeMatchReason(first: AnimeIdentity, second: AnimeIdentity): string {
  if (first.episodes == null || second.episodes == null) {
    return "Количество эпизодов не учитывалось: данные отсутствуют или неполные";
  }
  return first.episodes === second.episodes
    ? "Количество эпизодов совпадает и служит дополнительным слабым подтверждением"
    : "Количество эпизодов различается, но это не опровергает совпадение: сервисы могут считать серии по-разному";
}

export interface CatalogueLookupSession {
  search(provider: AnimeMetadataLookupProvider, title: string): Promise<AnimeIdentity[]>;
}

const PERSISTENT_CATALOGUE_CACHE_PREFIX = "mido-catalogue-title-cache-v2:";
const PERSISTENT_CATALOGUE_CACHE_TTL_MS = 12 * 60 * 60 * 1_000;
const PERSISTENT_CATALOGUE_CACHE_LIMIT = 300;

function persistentCatalogueCacheKey(provider: ServiceId, normalizedTitle: string): string {
  return PERSISTENT_CATALOGUE_CACHE_PREFIX + provider + ":" + encodeURIComponent(normalizedTitle);
}

function readPersistentCatalogueCache(provider: ServiceId, normalizedTitle: string): AnimeIdentity[] | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(persistentCatalogueCacheKey(provider, normalizedTitle));
    if (!raw) return null;
    const value = JSON.parse(raw) as { expiresAt?: number; rows?: AnimeIdentity[] };
    if (!Number.isFinite(value.expiresAt) || (value.expiresAt ?? 0) <= Date.now() || !Array.isArray(value.rows)) {
      window.localStorage.removeItem(persistentCatalogueCacheKey(provider, normalizedTitle));
      return null;
    }
    return value.rows;
  } catch {
    return null;
  }
}

function writePersistentCatalogueCache(provider: ServiceId, normalizedTitle: string, rows: AnimeIdentity[]): void {
  if (typeof window === "undefined") return;
  try {
    const key = persistentCatalogueCacheKey(provider, normalizedTitle);
    window.localStorage.setItem(key, JSON.stringify({
      expiresAt: Date.now() + PERSISTENT_CATALOGUE_CACHE_TTL_MS,
      rows,
    }));
    const keys: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const candidate = window.localStorage.key(index);
      if (candidate?.startsWith(PERSISTENT_CATALOGUE_CACHE_PREFIX)) keys.push(candidate);
    }
    if (keys.length > PERSISTENT_CATALOGUE_CACHE_LIMIT) {
      for (const staleKey of keys.slice(0, keys.length - PERSISTENT_CATALOGUE_CACHE_LIMIT)) {
        window.localStorage.removeItem(staleKey);
      }
    }
  } catch {
    // The in-memory scan cache remains available when storage is full/disabled.
  }
}

/**
 * A scan-scoped cache is backed by a bounded 12-hour persistent title cache.
 * Only successful responses, including empty results, are cached. Failed
 * requests are never cached, so rate-limited titles remain retryable.
 */
export function createCatalogueLookupSession(): CatalogueLookupSession {
  const cache = new Map<string, Promise<AnimeIdentity[]>>();
  return {
    search(provider, title) {
      const normalized = normalizeAnimeTitle(title);
      const key = `${provider.service}: ${normalized}`;
      const cached = cache.get(key);
      if (cached) return cached;
      const persisted = readPersistentCatalogueCache(provider.service, normalized);
      if (persisted !== null) {
        const resolved = Promise.resolve(persisted);
        cache.set(key, resolved);
        return resolved;
      }
      const request = provider.searchByTitle(title).then((rows) => {
        writePersistentCatalogueCache(provider.service, normalized, rows);
        return rows;
      }).catch((error) => {
        cache.delete(key);
        throw error;
      });
      cache.set(key, request);
      return request;
    },
  };
}

export async function discoverSharedCatalogueMatches(
  source: AnimeIdentity,
  localCandidates: readonly AnimeIdentity[],
  providers: AnimeMetadataLookupProvider[],
  options: {
    limit?: number;
    candidateLimit?: number;
    session?: CatalogueLookupSession;
    onProviderError?: (provider: ServiceId, message: string) => void;
  } = {},
): Promise<CatalogueIdentityMatch[]> {
  const sourceTitles = catalogueTitles(source);
  if (sourceTitles.length === 0 || providers.length === 0) return [];

  const compatibleIdentities = (first: AnimeIdentity, second: AnimeIdentity) => {
    if (first.year != null && second.year != null && Math.abs(first.year - second.year) > 1) return false;
    if (first.format && second.format && first.format !== "UNKNOWN" &&
        second.format !== "UNKNOWN" && first.format !== second.format) return false;
    const seasonEvidence = getAnimeSeasonEvidence(first, second);
    // A missing season/part marker on one side must not silently pair a
    // numbered sequel, split cour, OVA or special with its parent work.
    return !seasonEvidence.conflict && !seasonEvidence.ambiguous;
  };

  // Provider ranking is useful for discovery, but not enough to establish
  // identity. Cross-language bridges below also require title overlap, a
  // compatible year and an equal known format.
  const evaluateSourceSearchHit = (candidate: AnimeIdentity) => {
    if (!compatibleIdentities(source, candidate)) return null;
    const strict = evaluateCandidate(source, candidate);
    if (strict) return strict;

    // A catalogue's search ranking alone is not identity evidence. Previously
    // any hit within one release year could enter the candidate pool, even if
    // its title was unrelated (for example Volleyball vs Kuroko's Basketball).
    // Keep only review-level cross-language/variant bridges with measurable
    // title overlap and independently matching known year and format.
    const similarity = Math.max(0, ...sourceTitles.flatMap((left) =>
      catalogueTitles(candidate).map((right) => titleSimilarity(left, right))));
    const sameKnownYear = source.year != null && candidate.year != null &&
      Math.abs(source.year - candidate.year) <= 1;
    const sameKnownFormat = Boolean(
      source.format && source.format !== "UNKNOWN" &&
      candidate.format && candidate.format !== "UNKNOWN" &&
      source.format === candidate.format
    );
    if (similarity < 0.52 || !sameKnownYear || !sameKnownFormat) return null;

    return {
      score: 65,
      reasons: [
        "Названия частично совпадают, но не являются точным совпадением",
        "Год выхода совпадает или отличается не более чем на год",
        "Формат совпадает",
        "Требуется ручная проверка; автоматическое объединение запрещено",
      ],
      automaticEligible: false,
    };
  };

  const canonicalServices: ServiceId[] = ["anilist", "myanimelist", "shikimori"];
  const searchableCandidates = localCandidates
    .filter(candidate => candidate.id !== source.id && compatibleIdentities(source, candidate))
    .map(candidate => ({
      candidate,
      similarity: Math.max(0, ...sourceTitles.flatMap(left =>
        catalogueTitles(candidate).map(right => titleSimilarity(left, right)))),
      hasCanonicalId: canonicalServices.some(service => Boolean(candidate.externalIds[service]?.trim())),
    }))
    .filter(item => item.hasCanonicalId || item.similarity >= 0.2)
    .sort((a, b) => Number(b.hasCanonicalId) - Number(a.hasCanonicalId) || b.similarity - a.similarity);

  const results: CatalogueIdentityMatch[] = [];
  const providerErrors: Array<{ provider: ServiceId; message: string }> = [];
  let successfulProviderQueries = 0;
  const session = options.session ?? createCatalogueLookupSession();

  for (const provider of providers) {
    const search = async (title: string) => {
      try {
        const rows = await session.search(provider, title);
        successfulProviderQueries += 1;
        return rows;
      } catch (error) {
        const message = getCatalogueProviderErrorMessage(error);
        providerErrors.push({ provider: provider.service, message });
        options.onProviderError?.(provider.service, message);
        return [];
      }
    };

    const sourceIds = new Map<string, number>();
    const sourceStrongIds = new Set<string>();
    for (const title of sourceTitles) {
      for (const row of await search(title)) {
        const id = row.externalIds[provider.service]?.trim();
        const evaluation = evaluateSourceSearchHit(row);
        if (id && evaluation) {
          sourceIds.set(id, Math.max(sourceIds.get(id) ?? 0, evaluation.score));
          if (evaluation.automaticEligible) sourceStrongIds.add(id);
        }
      }
    }
    if (sourceIds.size === 0) continue;

    const fallbackCandidates = searchableCandidates
      .filter(item => !item.candidate.externalIds[provider.service]?.trim())
      .slice(0, options.candidateLimit ?? 12);

    for (const { candidate } of searchableCandidates) {
      if (!compatibleIdentities(source, candidate)) continue;
      const knownId = candidate.externalIds[provider.service]?.trim();
      if (knownId) {
        if (!sourceIds.has(knownId)) continue;
        const existing = results.find(result => result.anime.id === candidate.id);
        const sharedExternalId = { service: provider.service, id: knownId };
        if (existing) {
          addCatalogueProviderEvidence(
            existing,
            provider.service,
            [sharedExternalId],
            Math.min(95, sourceIds.get(knownId) ?? 70),
            sourceStrongIds.has(knownId),
          );
        } else {
          const reasons = [
            "Совпадает точный ID записи в общем каталоге",
            "Год, формат и номер сезона не содержат явных противоречий",
            episodeMatchReason(source, candidate),
            "Объединение требует ручного подтверждения",
          ];
          results.push({
            anime: candidate,
            score: Math.min(95, sourceIds.get(knownId) ?? 70),
            providers: [provider.service],
            strongEvidenceProviders: sourceStrongIds.has(knownId) ? [provider.service] : [],
            sharedExternalIds: [sharedExternalId],
            reasons,
          });
        }
        continue;
      }

      if (!fallbackCandidates.some(item => item.candidate.id === candidate.id)) continue;
      const candidateIds = new Map<string, number>();
      const candidateStrongIds = new Set<string>();
      // One representative title is enough for the reverse lookup. The full
      // source-title search above and exact shared IDs remain the primary path.
      for (const title of catalogueTitles(candidate).slice(0, 1)) {
        for (const row of await search(title)) {
          const id = row.externalIds[provider.service]?.trim();
          const evaluation = evaluateCandidate(candidate, row, provider.service);
          if (id && evaluation) {
            candidateIds.set(id, Math.max(candidateIds.get(id) ?? 0, evaluation.score));
            if (evaluation.automaticEligible) candidateStrongIds.add(id);
          }
        }
      }
      const sharedCatalogueIds = [...sourceIds.keys()].filter(id => candidateIds.has(id));
      if (sharedCatalogueIds.length === 0) continue;
      const evidenceScore = Math.min(...sharedCatalogueIds.map(id =>
        Math.min(sourceIds.get(id) ?? 0, candidateIds.get(id) ?? 0)));
      const matchScore = Math.min(95, evidenceScore);
      const sharedExternalIds = sharedCatalogueIds.map(id => ({ service: provider.service, id }));
      const strongEvidence = sharedCatalogueIds.some(id => sourceStrongIds.has(id) && candidateStrongIds.has(id));
      const existing = results.find(result => result.anime.id === candidate.id);
      if (existing) {
        addCatalogueProviderEvidence(existing, provider.service, sharedExternalIds, matchScore, strongEvidence);
        continue;
      }
      const reasons = [
        "Обе записи связаны с одной записью внешнего каталога",
        "Сопоставление требует ручной проверки",
      ];
      if (source.year != null && candidate.year != null) reasons.push("Год выхода совместим");
      if (source.format && candidate.format && source.format !== "UNKNOWN" && candidate.format !== "UNKNOWN") reasons.push("Формат совпадает");
      reasons.push(episodeMatchReason(source, candidate));
      results.push({
        anime: candidate,
        score: matchScore,
        providers: [provider.service],
        strongEvidenceProviders: strongEvidence ? [provider.service] : [],
        sharedExternalIds,
        reasons,
      });
    }
  }

  if (results.length === 0 && successfulProviderQueries === 0 && providerErrors.length > 0) {
    const details = [...new Set(providerErrors.map(error => `${error.provider}: ${error.message}`))].join("; ");
    throw new Error("Не удалось связаться с каталогами AniList, MAL и Shikimori. " + details);
  }
  // Partial provider failures must not erase useful results from healthy
  // catalogues. The caller receives diagnostics through onProviderError.
  return results.sort((a, b) => b.score - a.score).slice(0, options.limit ?? 5);
}
