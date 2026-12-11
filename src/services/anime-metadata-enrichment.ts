import { mergeAnimeMetadata } from "../core/anime-metadata.js";
import { attachResolvedExternalIds } from "../core/external-id-resolver.js";
import { getAnimeIdentityHardConflicts, getAnimeSeasonEvidence, normalizeAnimeTitle } from "../core/matching.js";
import type { AnimeFormat, AnimeIdentity, ServiceId } from "../core/types.js";
import { withCatalogueRateLimit } from "./catalogue-request-queue.js";
import { fetchAniListAnimeByMalId } from "./anilist.js";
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
}

export interface MetadataEnrichmentReport {
  animeId: string;
  candidates: MetadataEnrichmentCandidate[];
  skippedProviders: ServiceId[];
  errors: Array<{ provider: ServiceId; message: string }>;
}

function titleSet(anime: AnimeIdentity): Set<string> {
  return new Set([
    anime.titles.english,
    anime.titles.romaji,
    anime.titles.native,
    ...anime.titles.synonyms,
  ].filter((value): value is string => Boolean(value?.trim()))
    .map(normalizeAnimeTitle).filter(Boolean));
}

function titleScript(value: string): "cyrillic" | "japanese" | "latin" | "other" {
  if (/[\u0400-\u052f]/u.test(value)) return "cyrillic";
  if (/[\u3040-\u30ff\u3400-\u9fff]/u.test(value)) return "japanese";
  if (/[a-z]/i.test(value)) return "latin";
  return "other";
}

function isCrossScriptSearch(query: string, candidate: AnimeIdentity): boolean {
  const queryScript = titleScript(query);
  if (queryScript === "other") return false;
  const titles = [candidate.titles.english, candidate.titles.romaji, candidate.titles.native, ...candidate.titles.synonyms]
    .filter((value): value is string => Boolean(value));
  const scripts = titles.map(titleScript);
  return scripts.length > 0 && !scripts.includes(queryScript);
}

function evaluateCandidate(source: AnimeIdentity, candidate: AnimeIdentity, searchQuery = "", allowVerifiedCrossLanguage = false) {
  const sourceTitles = titleSet(source);
  const candidateTitles = titleSet(candidate);
  const exactTitle = [...sourceTitles].some((title) => candidateTitles.has(title));
  const sourceMalId = source.externalIds.myanimelist?.trim();
  const candidateMalId = candidate.externalIds.myanimelist?.trim();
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
  // AniList can return a valid cross-language result for a Russian/Japanese
  // query even when that localized title is absent from its returned aliases.
  // Trust the search hit only when the exact local alias was queried and
  // year, format, episode count and any explicit season markers corroborate it.
  const queriedLocalAlias = Boolean(searchQuery.trim()) &&
    sourceTitles.has(normalizeAnimeTitle(searchQuery));
  const alignedSeasonMarkers = seasonEvidence.sourceMarkers.length === 0 &&
    seasonEvidence.candidateMarkers.length === 0
    ? true
    : seasonEvidence.sourceMarkers.length > 0 &&
      seasonEvidence.candidateMarkers.length > 0 &&
      !seasonEvidence.conflict && !seasonEvidence.ambiguous;
  const sameEpisodeCount = source.episodes != null &&
    candidate.episodes === source.episodes;
  const sameExplicitSeason = seasonEvidence.sourceMarkers.length > 0 &&
    seasonEvidence.candidateMarkers.length > 0 && alignedSeasonMarkers;
  const catalogueSearchConfirmed = queriedLocalAlias &&
    allowVerifiedCrossLanguage &&
    !fuzzyTitle &&
    sameKnownFormat && sameEpisodeCount &&
    (sameKnownYear || sameExplicitSeason) &&
    alignedSeasonMarkers;
  // A one-sided season/part marker is uncertainty, not a safe catalogue bridge.
  // Do not turn a base-title hit into a candidate for a numbered sequel.
  if (seasonEvidence.conflict || seasonEvidence.ambiguous) return null;
  // Franchise-related works (spin-offs, OVAs, movies, specials and episodes)
  // must not pass merely because a catalogue reuses a title alias or MAL ID.
  if (getAnimeIdentityHardConflicts(source, candidate).length > 0) return null;
  for (const service of Object.keys(source.externalIds) as ServiceId[]) {
    const sourceId = source.externalIds[service]?.trim();
    const candidateId = candidate.externalIds[service]?.trim();
    if (sourceId && candidateId && sourceId !== candidateId) return null;
  }

  // A shared MAL ID is corroborating evidence only. MAL may group seasons
  // or related entries that another catalogue splits, so an ID alone must
  // never turn unrelated titles into a candidate.
  if (!exactTitle && !fuzzyTitle && !catalogueSearchConfirmed) return null;

  let score = 0;
  if (exactTitle) {
    score += 60;
    reasons.push("Совпадает нормализованное название или синоним");
  } else if (catalogueSearchConfirmed) {
    score += 60;
    reasons.push("AniList вернул результат по точному локальному названию; год, формат, сезон и число эпизодов подтверждают совпадение");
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
    automaticEligible: (exactTitle || catalogueSearchConfirmed) && !seasonEvidence.ambiguous,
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
  options: {
    onlyMissingIds?: boolean;
    maxQueries?: number;
    stopAfterStrongMatch?: boolean;
    /** Called after each provider has been evaluated, before the next provider starts. */
    onProviderCandidates?: (provider: ServiceId, candidates: MetadataEnrichmentCandidate[]) => void | Promise<void>;
    shouldStop?: () => boolean;
  } = {},
): Promise<MetadataEnrichmentReport> {
  const manualSearchTerm = searchText.trim();
  const searchIdentity: AnimeIdentity = manualSearchTerm ? {
    ...anime,
    titles: { ...anime.titles, synonyms: [...new Set([...anime.titles.synonyms, manualSearchTerm])] },
  } : anime;
  const candidates: MetadataEnrichmentCandidate[] = [];
  const skippedProviders: ServiceId[] = [];
  const errors: Array<{ provider: ServiceId; message: string }> = [];
  for (const provider of providers) {
    if (options.shouldStop?.()) break;
    if (options.onlyMissingIds && anime.externalIds[provider.service]?.trim()) {
      skippedProviders.push(provider.service);
      continue;
    }
    const titles = [...new Set([...(manualSearchTerm ? [manualSearchTerm] : []), ...buildCatalogueSearchQueries(searchIdentity)])]
      .slice(0, Math.max(1, Math.min(8, options.maxQueries ?? 8)));
    const found = new Map<string, { anime: AnimeIdentity; query: string }>();
    for (const title of titles) {
      if (options.shouldStop?.()) break;
      try {
        const rows = await provider.searchByTitle(title);
        for (const row of rows) {
          const externalId = row.externalIds[provider.service]?.trim();
          if (!externalId) continue;
          const previous = found.get(externalId);
          if (!previous) found.set(externalId, { anime: row, query: title });
          else {
            const previousEvaluation = evaluateCandidate(searchIdentity, previous.anime, previous.query, provider.service === "shikimori");
            const nextEvaluation = evaluateCandidate(searchIdentity, row, title, provider.service === "shikimori");
            if (nextEvaluation && (!previousEvaluation || nextEvaluation.score > previousEvaluation.score)) {
              found.set(externalId, { anime: row, query: title });
            }
          }
        }
        if (options.stopAfterStrongMatch && [...found.values()].some(({ anime: row, query }) => {
          const evaluation = evaluateCandidate(searchIdentity, row, query, provider.service === "shikimori");
          return Boolean(evaluation?.automaticEligible && evaluation.score >= 75);
        })) break;
      } catch (error) {
        errors.push({ provider: provider.service, message: error instanceof Error ? error.message : "Неизвестная ошибка поиска" });
        break;
      }
    }
    const providerCandidates: MetadataEnrichmentCandidate[] = [];
    for (const [externalId, item] of found) {
      const evaluation = evaluateCandidate(searchIdentity, item.anime, item.query, provider.service === "shikimori");
      if (!evaluation) continue;
      providerCandidates.push({
        provider: provider.service, externalId, anime: item.anime, score: evaluation.score,
        reasons: evaluation.reasons, status: evaluation.automaticEligible ? "suggested" : "review",
      });
    }
    providerCandidates.sort((x, y) => y.score - x.score);
    if (providerCandidates.length > 1 && providerCandidates[1]!.score >= providerCandidates[0]!.score - 3) {
      for (const candidate of providerCandidates) {
        if (candidate.score >= providerCandidates[0]!.score - 3) candidate.status = "review";
      }
    }
    candidates.push(...providerCandidates);
    await options.onProviderCandidates?.(provider.service, providerCandidates);
  }
  candidates.sort((x, y) => y.score - x.score);
  return { animeId: anime.id, candidates, skippedProviders, errors };
}
/** Exact, unambiguous AniList title lookup for filling missing catalogue fields. */
export async function findAniListMetadataMatch(
  anime: AnimeIdentity,
): Promise<{ metadata: AnimeIdentity; score: number; reasons: string[] } | null> {
  const queries = buildCatalogueSearchQueries(anime).slice(0, 4);
  const found = new Map<string, { anime: AnimeIdentity; score: number; reasons: string[] }>();
  for (const query of queries) {
    const rows = await aniListTitleLookupProvider.searchByTitle(query);
    for (const row of rows) {
      const evaluation = evaluateCandidate(anime, row, query, isCrossScriptSearch(query, row));
      if (!evaluation?.automaticEligible || evaluation.score < 60) continue;
      const id = row.externalIds.anilist;
      if (!id) continue;
      const current = found.get(id);
      if (!current || current.score < evaluation.score) {
        found.set(id, { anime: row, score: evaluation.score, reasons: evaluation.reasons });
      }
    }
    // Search every primary alias. Localized aliases may resolve to different
    // result sets, and early exit can hide a better or ambiguous candidate.
  }

  // AniList search is weak for some localized Russian titles. Shikimori's
  // Russian-title index can provide a verified MAL bridge; resolve that ID
  // through AniList's exact idMal lookup rather than guessing by translation.
  if (found.size === 0) {
    for (const query of queries) {
      if (!titleSet(anime).has(normalizeAnimeTitle(query))) continue;
      const shikimoriRows = await shikimoriTitleLookupProvider.searchByTitle(query);
      for (const shikimoriRow of shikimoriRows) {
        const shikimoriMatch = evaluateCandidate(anime, shikimoriRow, query, true);
        if (!shikimoriMatch?.automaticEligible || shikimoriMatch.score < 60) continue;
        const malId = shikimoriRow.externalIds.myanimelist;
        if (!malId) continue;
        const aniListRecord = await fetchAniListAnimeByMalId(malId);
        if (!aniListRecord) continue;
        const shikimoriLinkedSource = mergeAnimeMetadata(anime, shikimoriRow, { preferIncoming: false });
        const canonicalMatch = evaluateCandidate(shikimoriLinkedSource, aniListRecord, query, true);
        if (!canonicalMatch?.automaticEligible || canonicalMatch.score < 60) continue;
        const id = aniListRecord.externalIds.anilist;
        if (!id) continue;
        const current = found.get(id);
        if (!current || current.score < canonicalMatch.score) {
          found.set(id, {
            anime: aniListRecord,
            score: canonicalMatch.score,
            reasons: [
              ...canonicalMatch.reasons,
              "Русское название подтверждено каталогом Shikimori, AniList найден по точному MAL ID",
            ],
          });
        }
      }
      if (found.size > 0) break;
    }
  }

  const ranked = [...found.values()].sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (!best || (ranked[1] && ranked[1].score >= best.score - 3)) return null;
  return {
    metadata: mergeAnimeMetadata(anime, best.anime, { preferIncoming: false }),
    score: best.score,
    reasons: best.reasons,
  };
}


/** Validate a catalogue result against local aliases and structural identity evidence. */
export function validateCatalogueIdentity(source: AnimeIdentity, candidate: AnimeIdentity, allowVerifiedCrossLanguage = false): { score: number; reasons: string[] } | null {
  let best: { score: number; reasons: string[] } | null = null;
  for (const query of buildCatalogueSearchQueries(source)) {
    const evaluation = evaluateCandidate(source, candidate, query, allowVerifiedCrossLanguage);
    if (evaluation?.automaticEligible && evaluation.score >= 60 && (!best || evaluation.score > best.score)) {
      best = { score: evaluation.score, reasons: evaluation.reasons };
    }
  }
  return best;
}

/** Resolve AniList through a newly discovered exact MAL ID, with identity validation. */
export async function findAniListMetadataByMalId(anime: AnimeIdentity): Promise<{ metadata: AnimeIdentity; score: number; reasons: string[] } | null> {
  const malId = anime.externalIds.myanimelist?.trim();
  if (!malId) return null;
  const metadata = await fetchAniListAnimeByMalId(malId);
  if (!metadata) return null;
  const evaluation = validateCatalogueIdentity(anime, metadata, Boolean(anime.externalIds.shikimori));
  if (!evaluation) return null;
  return {
    metadata: mergeAnimeMetadata(anime, metadata, { preferIncoming: false }),
    score: evaluation.score,
    reasons: [...evaluation.reasons, "AniList разрешён по точному MAL ID после проверки идентичности локального произведения"],
  };
}

/** Apply one user-approved suggestion, preserving every already-known ID. */
export function applyApprovedMetadataEnrichment(
  target: AnimeIdentity,
  candidate: MetadataEnrichmentCandidate,
  approved: boolean,
): AnimeIdentity {
  if (!approved) throw new Error("Обогащение внешнего ID требует явного подтверждения.");
  if (!evaluateCandidate(target, candidate.anime)) {
    throw new Error("Кандидат больше не проходит проверку идентичности. Обнови результаты обогащения.");
  }
  const candidateId = candidate.anime.externalIds[candidate.provider]?.trim();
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

function lookupText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
function lookupNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === "string") return [item.trim()].filter(Boolean);
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    return [lookupText(record.russian), lookupText(record.name), lookupText(record.title)].filter((entry): entry is string => Boolean(entry));
  });
}
function lookupDate(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}
function mapLookupRow(service: "myanimelist" | "shikimori", row: Record<string, unknown>): AnimeIdentity | null {
  const rawId = row[service === "myanimelist" ? "mal_id" : "id"];
  const rawIdValue = typeof rawId === "number" || typeof rawId === "string" ? String(rawId).trim() : "";
  const id = service === "shikimori" ? rawIdValue.replace(/^z(?=\d+$)/i, "") : rawIdValue;
  if (!id || !/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) return null;
  const romaji = lookupText(row.title ?? row.name);
  const english = lookupText(row.english ?? row.title_english);
  const native = lookupText(row.title_japanese ?? row.japanese);
  if (!romaji && !english && !native) return null;
  const aired = row.aired && typeof row.aired === "object" ? (row.aired as Record<string, unknown>).from : row.aired_on ?? row.start_date;
  const airedText = typeof aired === "string" ? aired : "";
  const year = typeof row.year === "number" ? row.year : airedText.length >= 4 ? Number(airedText.slice(0, 4)) || null : null;
  const synonyms = [...new Set([...lookupNames(row.synonyms), ...lookupNames(row.title_synonyms), ...[lookupText(row.russian)].filter((value): value is string => Boolean(value))])];
  const rawMalId = row.mal_id ?? row.malId ?? row.myanimelist_id;
  const malIdValue = typeof rawMalId === "number" || typeof rawMalId === "string" ? String(rawMalId).trim() : "";
  const malId = /^\d+$/.test(malIdValue) && Number.isSafeInteger(Number(malIdValue)) && Number(malIdValue) > 0 ? malIdValue : undefined;
  const score = typeof row.score === "number" && Number.isFinite(row.score) && row.score > 0 ? row.score : null;
  const genres = lookupNames(row.genres);
  const studios = lookupNames(row.studios).map((name) => ({ name }));
  const producers = lookupNames(row.producers).map((name) => ({ name }));
  const synopsis = lookupText(row.synopsis ?? row.description);
  const images = row.images && typeof row.images === "object" ? row.images as Record<string, unknown> : null;
  const jpg = images?.jpg && typeof images.jpg === "object" ? images.jpg as Record<string, unknown> : null;
  const poster = lookupText(jpg?.large_image_url ?? jpg?.image_url ?? row.image_url ?? row.poster_url);
  const duration = typeof row.duration === "number" ? row.duration : null;
  const startDate = lookupDate(airedText);
  const endDate = lookupDate(typeof row.aired === "object" && row.aired ? (row.aired as Record<string, unknown>).to : row.released_on ?? row.end_date);
  const statusText = String(row.status ?? "").toLowerCase();
  const releaseStatus = /currently airing|ongoing/.test(statusText) ? "ONGOING"
    : /not yet aired|announced|upcoming/.test(statusText) ? "ANNOUNCED"
    : /finished airing|released|finished/.test(statusText) ? "RELEASED" : undefined;
  const format = lookupFormat(row.type ?? row.kind);
  const rawRating = lookupText(row.rating);
  const ageRating = rawRating === "G" || rawRating === "PG" || rawRating === "PG13" || rawRating === "R17" || rawRating === "R+" || rawRating === "RX" ? rawRating : null;
  return {
    id: "metadata:" + service + ":" + id,
    titles: { ...(romaji ? { romaji } : {}), ...(english ? { english } : {}), ...(native ? { native } : {}), synonyms },
    externalIds: { [service]: id, ...(service === "shikimori" && malId ? { myanimelist: malId } : {}) },
    year,
    ...(format !== "UNKNOWN" ? { format } : {}),
    episodes: typeof row.episodes === "number" ? row.episodes : null,
    ...(duration !== null ? { durationMinutes: duration } : {}),
    ...(startDate ? { startDate } : {}),
    ...(endDate ? { endDate } : {}),
    ...(synopsis ? { synopsis } : {}),
    ...(genres.length ? { genres } : {}),
    ...(studios.length ? { studios } : {}),
    ...(producers.length ? { producers } : {}),
    ...(poster ? { posterUrl: poster } : {}),
    ...(ageRating ? { ageRating } : {}),
    ...(releaseStatus ? { releaseStatus } : {}),
    averageScore: score,
    ...(score !== null ? { providerScores: { [service]: { averageScore: { value: score, scale: 10, normalizedValue: score * 10, kind: "average" as const } } } } : {}),
    providerMetadata: { [service]: { status: row.status ?? null, source: row.source ?? null, rating: row.rating ?? null, rank: row.rank ?? null, popularity: row.popularity ?? null, members: row.members ?? null, favorites: row.favorites ?? row.favorites_count ?? null } },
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
        season
        source
        duration
        averageScore
        meanScore
        popularity
        favourites
        description(asHtml: false)
        bannerImage
        countryOfOrigin
        genres
        tags { name rank isGeneralSpoiler isAdultSpoiler category }
        studios(isMain: true) { nodes { id name } }
        coverImage { extraLarge large }
      }
    }
  }
`;

function mapAniListLookupRow(row: Record<string, unknown>): AnimeIdentity | null {
  const rawId = row.id;
  const id = typeof rawId === "number" || typeof rawId === "string" ? String(rawId).trim() : "";
  if (!/^\d+$/.test(id) || Number(id) <= 0) return null;
  const title = row.title && typeof row.title === "object" ? row.title as Record<string, unknown> : {};
  const romaji = typeof title.romaji === "string" ? title.romaji : undefined;
  const english = typeof title.english === "string" ? title.english : undefined;
  const native = typeof title.native === "string" ? title.native : undefined;
  const synonyms = Array.isArray(row.synonyms) ? row.synonyms.filter((value): value is string => typeof value === "string") : [];
  if (!romaji && !english && !native) return null;

  const startDate = row.startDate && typeof row.startDate === "object" ? row.startDate as Record<string, unknown> : {};
  const endDate = row.endDate && typeof row.endDate === "object" ? row.endDate as Record<string, unknown> : {};
  const toDateParts = (value: Record<string, unknown>) => ({
    ...(typeof value.year === "number" ? { year: value.year } : {}),
    ...(typeof value.month === "number" ? { month: value.month } : {}),
    ...(typeof value.day === "number" ? { day: value.day } : {}),
  });
  const dateString = (value: Record<string, unknown>) => {
    if (typeof value.year !== "number") return null;
    const year = String(value.year).padStart(4, "0");
    if (typeof value.month !== "number") return year;
    const month = String(value.month).padStart(2, "0");
    return typeof value.day === "number" ? `${year}-${month}-${String(value.day).padStart(2, "0")}` : `${year}-${month}`;
  };
  const malId = typeof row.idMal === "number" && Number.isSafeInteger(row.idMal) && row.idMal > 0 ? String(row.idMal) : undefined;
  const status = typeof row.status === "string" ? row.status : "";
  const releaseStatus = status === "RELEASING" ? "ONGOING"
    : status === "NOT_YET_RELEASED" ? "ANNOUNCED"
      : ["FINISHED", "CANCELLED", "HIATUS"].includes(status) ? "RELEASED" : undefined;
  const season = typeof row.season === "string" && ["WINTER", "SPRING", "SUMMER", "FALL"].includes(row.season)
    ? row.season as "WINTER" | "SPRING" | "SUMMER" | "FALL" : null;
  const tags = Array.isArray(row.tags) ? row.tags.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const tag = item as Record<string, unknown>;
    if (typeof tag.name !== "string" || !tag.name.trim()) return [];
    return [{
      name: tag.name,
      ...(typeof tag.category === "string" ? { category: tag.category } : {}),
      ...(typeof tag.rank === "number" ? { rank: tag.rank } : {}),
      ...(typeof tag.isGeneralSpoiler === "boolean" ? { isSpoiler: tag.isGeneralSpoiler } : {}),
      ...(typeof tag.isAdultSpoiler === "boolean" ? { isAdult: tag.isAdultSpoiler } : {}),
    }];
  }) : [];
  const studioNodes = row.studios && typeof row.studios === "object" && Array.isArray((row.studios as Record<string, unknown>).nodes)
    ? (row.studios as { nodes: Array<Record<string, unknown>> }).nodes : [];
  const studios = studioNodes.flatMap((studio) => typeof studio.name === "string" && studio.name.trim()
    ? [{ name: studio.name, ...(studio.id != null ? { externalId: String(studio.id) } : {}), role: "MAIN" }]
    : []);
  const cover = row.coverImage && typeof row.coverImage === "object" ? row.coverImage as Record<string, unknown> : {};
  const averageScore = typeof row.averageScore === "number" ? row.averageScore / 10 : null;
  const meanScore = typeof row.meanScore === "number" ? row.meanScore / 10 : null;
  const popularity = typeof row.popularity === "number" ? row.popularity : null;
  const favorites = typeof row.favourites === "number" ? row.favourites : null;

  return {
    id: `metadata:anilist:${id}`,
    titles: { ...(romaji ? { romaji } : {}), ...(english ? { english } : {}), ...(native ? { native } : {}), synonyms },
    externalIds: { anilist: id, ...(malId ? { myanimelist: malId } : {}) },
    year: typeof startDate.year === "number" ? startDate.year : typeof row.seasonYear === "number" ? row.seasonYear : null,
    format: lookupFormat(row.format),
    episodes: typeof row.episodes === "number" ? row.episodes : null,
    startDate: dateString(startDate),
    startDateParts: toDateParts(startDate),
    endDate: dateString(endDate),
    endDateParts: toDateParts(endDate),
    season,
    seasonYear: typeof row.seasonYear === "number" ? row.seasonYear : null,
    durationMinutes: typeof row.duration === "number" ? row.duration : null,
    sourceMaterial: typeof row.source === "string" ? row.source : null,
    countryOfOrigin: typeof row.countryOfOrigin === "string" ? row.countryOfOrigin : null,
    synopsis: typeof row.description === "string" ? row.description.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() : null,
    bannerUrl: typeof row.bannerImage === "string" ? row.bannerImage : null,
    posterUrl: typeof cover.extraLarge === "string" ? cover.extraLarge : typeof cover.large === "string" ? cover.large : null,
    genres: Array.isArray(row.genres) ? row.genres.filter((value): value is string => typeof value === "string") : [],
    tags,
    studios,
    averageScore,
    providerScores: { anilist: {
      ...(typeof row.averageScore === "number" ? { averageScore: { value: row.averageScore, scale: 100, normalizedValue: row.averageScore, kind: "average" as const } } : {}),
      ...(typeof row.meanScore === "number" ? { meanScore: { value: row.meanScore, scale: 100, normalizedValue: row.meanScore, kind: "mean" as const } } : {}),
      ...(popularity != null ? { popularity } : {}),
      ...(favorites != null ? { favorites } : {}),
    } },
    ...(releaseStatus ? { releaseStatus } : {}),
  };
}

export const myAnimeListTitleLookupProvider: AnimeMetadataLookupProvider = {
  service: "myanimelist",
  async searchByTitle(title) {
    const payload = await publicCatalogueRequest("https://api.tenrai.org/v1/anime?q=" + encodeURIComponent(title) + "&limit=10") as { data?: unknown };
    if (!payload || typeof payload !== "object" || !Array.isArray(payload.data)) {
      throw new Error("Catalogue parse error: MyAnimeList response data must be an array.");
    }
    return payload.data.map((row) => mapLookupRow("myanimelist", row as Record<string, unknown>)).filter((row): row is AnimeIdentity => row !== null);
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
    return payload.map((row) => mapLookupRow("shikimori", row as Record<string, unknown>)).filter((row): row is AnimeIdentity => row !== null);
  },
};

/** Public streaming catalogue adapters. Details are fetched only for bounded search results. */
export const animeGoTitleLookupProvider: AnimeMetadataLookupProvider = {
  service: "animego",
  async searchByTitle(title) {
    const catalog = new AnimeGoCatalogProvider();
    const result = await catalog.search({ query: title, page: 1 });
    const identities: AnimeIdentity[] = [];
    for (const item of result.items.slice(0, 5)) {
      if (item.identity) identities.push(item.identity);
      else {
        try { identities.push((await catalog.getMetadata(item.externalId)).identity); }
        catch { /* One unavailable detail page must not hide other search hits. */ }
      }
    }
    return identities;
  },
};

export const yummyAnimeTitleLookupProvider: AnimeMetadataLookupProvider = {
  service: "yummyanime",
  async searchByTitle(title) {
    const result = await searchYummyAnime(title, 1);
    const identities: AnimeIdentity[] = [];
    for (const item of result.items.slice(0, 5)) {
      if (item.identity) identities.push(item.identity);
      else {
        try {
          const details = await getYummyAnimeTitle(item.externalId);
          if (details.identity) identities.push(details.identity);
        } catch { /* Keep the rest of the catalogue results usable. */ }
      }
    }
    return identities;
  },
};

/** Search the user's imported/connected Anixart list, not an unsupported public mobile catalogue endpoint. */
export function createStaticMetadataLookupProvider(service: ServiceId, identities: readonly AnimeIdentity[]): AnimeMetadataLookupProvider {
  return {
    service,
    async searchByTitle(title) {
      const query = normalizeAnimeTitle(title);
      if (!query) return [];
      return identities.filter((anime) => [
        anime.titles.english, anime.titles.romaji, anime.titles.native, ...anime.titles.synonyms,
      ].some((value) => {
        const normalized = normalizeAnimeTitle(value ?? "");
        return normalized === query || (normalized.length >= 5 && (normalized.includes(query) || query.includes(normalized)));
      })).slice(0, 20);
    },
  };
}

/** Search all supported public catalogues; account-only providers are injected by the caller. */
export function createDefaultMetadataLookupProviders(
  additional: AnimeMetadataLookupProvider[] = [],
  excluded: ServiceId[] = [],
): AnimeMetadataLookupProvider[] {
  const defaults = [
    aniListTitleLookupProvider, myAnimeListTitleLookupProvider, shikimoriTitleLookupProvider,
    animeGoTitleLookupProvider, yummyAnimeTitleLookupProvider,
  ].filter((provider) => !excluded.includes(provider.service));
  return [...defaults.filter((provider) => !additional.some((item) => item.service === provider.service)), ...additional];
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

function catalogueIdentityTitleSimilarity(first: string, second: string): number {
  const stripIdentityMarkers = (value: string) => normalizeAnimeTitle(value)
    .replace(/\b(?:season|saison|сезон)\s*\d{1,2}\b/gu, " ")
    .replace(/\b(?:tv|part|cour|часть)\s*[-:#]?\s*\d{1,2}\b/gu, " ")
    .replace(/\b\d{1,2}(?:st|nd|rd|th)?\b/gu, " ")
    .replace(/\b(?:ova|ona|special|specials|movie|film|спешл|спецвыпуск|ова|она|фильм)\b/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return titleSimilarity(stripIdentityMarkers(first), stripIdentityMarkers(second));
}

function catalogueTitles(anime: AnimeIdentity): string[] {
  const seen = new Set<string>();
  const titles: string[] = [];
  for (const value of [anime.titles.english, anime.titles.romaji, anime.titles.native, ...anime.titles.synonyms]) {
    const title = value?.trim();
    if (!title) continue;
    const normalized = normalizeAnimeTitle(title);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    titles.push(title);
    // Preserve all primary localized titles and a wider, bounded synonym
    // window. Search coverage improves without allowing unbounded API fan-out.
    if (titles.length >= 8) break;
  }
  return titles;
}

/**
 * Produces bounded catalogue queries from every useful title alias.
 * Derived franchise-root / seasonless queries are discovery-only: all returned
 * rows are still evaluated against the original identity, including season,
 * part, year, format and external-ID conflicts.
 */
export function buildCatalogueSearchQueries(anime: AnimeIdentity): string[] {
  const primary = catalogueTitles(anime);
  const queries: string[] = [];
  const seen = new Set<string>();
  const add = (value: string | undefined) => {
    const title = value?.trim().replace(/\s+/g, " ");
    const normalized = title ? normalizeAnimeTitle(title) : "";
    if (!title || normalized.length < 3 || seen.has(normalized) || queries.length >= 8) return;
    seen.add(normalized);
    queries.push(title);
  };

  for (const title of primary) add(title);

  // Search the franchise root as a lower-priority query when a subtitle is
  // present. The original title remains first and the evaluator rejects
  // unrelated seasons / movies / OVAs returned for the broader query.
  for (const title of primary) {
    const root = title.split(/\s*[:：]\s*|\s+[–—-]\s+/u)[0]?.trim();
    if (root && normalizeAnimeTitle(root).length >= 4 && root !== title) add(root);
  }

  // A seasonless query can surface catalogues that index the season number
  // separately from the title. It never removes the marker from identity
  // evaluation, so a parent work cannot be accepted as its sequel.
  for (const title of primary) {
    const seasonless = title
      .replace(/\s+(?:season|saison|сезон)\s*[-:#]?\s*\d{1,2}\s*$/iu, "")
      .replace(/\s+(?:tv|part|cour)\s*[-:#]?\s*\d{1,2}\s*$/iu, "")
      .replace(/\s+\d{1,2}(?:st|nd|rd|th)\s+season\s*$/iu, "")
      .replace(/\s+(?:ii|iii|iv|v|\d{1,2})\s*$/iu, "")
      .trim();
    if (seasonless !== title && normalizeAnimeTitle(seasonless).length >= 4) add(seasonless);
  }
  return queries;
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
  const sourceTitles = buildCatalogueSearchQueries(source);
  if (sourceTitles.length === 0 || providers.length === 0) return [];

  const compatibleIdentities = (first: AnimeIdentity, second: AnimeIdentity) => {
    if (first.year != null && second.year != null && Math.abs(first.year - second.year) > 1) return false;
    if (first.format && second.format && first.format !== "UNKNOWN" &&
        second.format !== "UNKNOWN" && first.format !== second.format) return false;
    const seasonEvidence = getAnimeSeasonEvidence(first, second);
    // A missing season/part marker on one side must not silently pair a
    // numbered sequel, split cour, OVA or special with its parent work.
    if (seasonEvidence.conflict || seasonEvidence.ambiguous) return false;
    return getAnimeIdentityHardConflicts(first, second).length === 0;
  };

  // Provider ranking is useful for discovery, but not enough to establish
  // identity. Cross-language bridges below also require title overlap, a
  // compatible year and an equal known format.
  const evaluateSourceSearchHit = (candidate: AnimeIdentity) => {
    if (!compatibleIdentities(source, candidate)) return null;
    const strict = evaluateCandidate(source, candidate);
    if (strict) return strict;

    // Do not add a second, weaker acceptance path here. The strict evaluator
    // already permits review-only fuzzy matches when title similarity, exact
    // known year and known format all agree. Search ranking, a one-year window,
    // or a shared MAL ID must not manufacture identity evidence.
    return null;
  };

  const canonicalServices: ServiceId[] = ["anilist", "myanimelist", "shikimori"];
  const searchableCandidates = localCandidates
    .filter(candidate => candidate.id !== source.id && compatibleIdentities(source, candidate))
    .map(candidate => ({
      candidate,
      similarity: Math.max(0, ...sourceTitles.flatMap(left =>
        catalogueTitles(candidate).map(right => catalogueIdentityTitleSimilarity(left, right)))),
      hasCanonicalId: canonicalServices.some(service => Boolean(candidate.externalIds[service]?.trim())),
    }))
    // A known catalogue ID is not permission to compare unrelated titles.
    // Keep a small discovery floor for cross-language aliases such as Kuroko,
    // but reject franchise-root overlap such as Blue Box vs Grand Blue.
    .filter(item => item.similarity >= 0.58)
    .sort((a, b) => Number(b.hasCanonicalId) - Number(a.hasCanonicalId) || b.similarity - a.similarity);

  // If no local record independently resembles the source work, a catalogue
  // lookup cannot make it a duplicate. Avoid unnecessary network requests.
  if (searchableCandidates.length === 0) return [];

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
        const message = error instanceof Error ? error.message : "Неизвестная ошибка поиска";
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
      // Try the best-aligned candidate aliases first. A single primary alias
      // may be a localized title unsupported by the catalogue search endpoint.
      const reverseQueries = buildCatalogueSearchQueries(candidate)
        .map(title => ({
          title,
          similarity: Math.max(0, ...sourceTitles.map(sourceTitle => titleSimilarity(sourceTitle, title))),
        }))
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, 2)
        .map(item => item.title);
      for (const title of reverseQueries) {
        for (const row of await search(title)) {
          const id = row.externalIds[provider.service]?.trim();
          const evaluation = evaluateCandidate(candidate, row);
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
