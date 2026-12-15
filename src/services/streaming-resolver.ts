import type { AnimeIdentity } from "../core/types.js";
import { AnimeGoCatalogProvider } from "./animego.js";
import { getYummyAnimeTitle, searchYummyAnime } from "./yummyanime-api.js";
import type {
  StreamingSearchResult,
  StreamingTitle,
  StreamingTitleDetails,
  StreamingVoice,
} from "./streaming-provider.js";
import { getPlaybackFallbackEnabled, getPlaybackProviderOrder, type PlaybackProviderPreference } from "./catalog-preferences.js";

export type PlaybackSourceId = PlaybackProviderPreference;
export type KnownCrossServiceIds = { mal: string | null; shikimori: string | null };

export type ResolvedStreamingIds = {
  animego: string | null;
  yummyanime: string | null;
  anixart: string | null;
  mal: string | null;
  shikimori: string | null;
};

export type ResolveEpisodePlayerOptions = { signal?: AbortSignal; excludeSources?: PlaybackSourceId[]; excludePlayers?: string[]; animegoExternalId?: string };

export type EpisodePlayerResult = {
  url: string;
  source: PlaybackSourceId;
  episodeNumber: number;
  voices: StreamingVoice[];
  selectedVoice: StreamingVoice;
  playerType: "iframe" | "direct";
  playerProvider: string;
  translation: string;
  embedUrl: string;
  quality: string | null;
  isDirectStream: boolean;
  fallbackReason?: string;
  fallbackFrom?: PlaybackSourceId;
};

const animeGo = new AnimeGoCatalogProvider();
const idCache = new Map<string, Promise<ResolvedStreamingIds>>();
const titleCache = new Map<string, Promise<StreamingTitleDetails>>();
const providerIdCache = new Map<string, Promise<string | null>>();
const lastAnimeGoSearchMatches = new Map<string, ReturnType<typeof explainAnimeGoSearchMatches>>();
const RESOLUTION_TIMEOUT_MS = 18_000;
const ANIXART_UNAVAILABLE = "Anixart playback is not available in this build: its former web/CVH adapter was removed and no supported player API is currently integrated.";

export function normalizeStreamingTitle(value: string): string {
  return value.normalize("NFKC")
    .toLocaleLowerCase("ru")
    .replace(/ё/g, "е")
    .replace(/(?:^|\s)(?:season|сезон|tv)\s*[-:]?\s*\d+\s*$/iu, " ")
    .replace(/(?:^|\s)\d+\s*(?:сезон|season|tv)\s*$/iu, " ")
    .replace(/[\p{P}\p{S}\s]+/gu, "");
}

function normalizedTitle(value: string): string {
  return normalizeStreamingTitle(value);
}

function animeTitles(anime: AnimeIdentity): string[] {
  // AniList may expose the provider's catalog title only as native/Russian text
  // or in synonyms. Preserve full variants in their original priority order.
  return [...new Set([
    anime.titles.romaji,
    anime.titles.english,
    anime.titles.russian,
    anime.titles.native,
    ...anime.titles.synonyms,
  ].filter((value): value is string => Boolean(value?.trim())))];
}

/** Short initialisms such as AoT/SnK are unsafe standalone AnimeGO queries. */
export function getAnimeGoSearchQueries(anime: AnimeIdentity): string[] {
  return animeTitles(anime).filter((title) => {
    const normalized = normalizeStreamingTitle(title);
    return normalized.length >= 4 && !/^[a-z]{2,3}$/iu.test(title.trim());
  });
}

function hasExactMalIdentity(candidate: StreamingTitle, malId: string | null): boolean {
  return Boolean(malId && candidate.identity?.externalIds.myanimelist === malId);
}

/** Accept only a confirmed MAL identity or a safe normalized title match with a compatible year. */
export function explainAnimeGoSearchMatches(
  anime: AnimeIdentity,
  candidates: StreamingTitle[],
): Array<{ title: string; externalId: string; url: string; score: number; reason: string; accepted: boolean }> {
  const expected = animeTitles(anime).map((title) => ({ title, normalized: normalizedTitle(title) })).filter((item) => item.normalized);
  return candidates.map((candidate) => {
    const actual = [candidate.title, ...candidate.alternativeTitles]
      .map((title) => ({ title, normalized: normalizedTitle(title) }))
      .filter((item) => item.normalized);
    const exact = actual.some((item) => expected.some((wanted) => item.normalized === wanted.normalized));
    const phrase = actual.some((item) => expected.some((wanted) =>
      wanted.normalized.length >= 10 && item.normalized.includes(wanted.normalized),
    ));
    const tokens = (value: string) => value.normalize("NFKC").toLocaleLowerCase("ru")
      .replace(/ё/g, "е")
      .replace(/(?:^|\s)(?:season|сезон|tv)\s*[-:]?\s*\d+\s*$/iu, " ")
      .replace(/(?:^|\s)\d+\s*(?:сезон|season|tv)\s*$/iu, " ")
      .match(/[\p{L}\p{N}]{2,}/gu) || [];
    const score = exact ? 1 : phrase ? 0.96 : actual.reduce((best, item) => {
      const candidateTokens = tokens(item.title);
      const candidateScore = expected.reduce((variantBest, wanted) => {
        const wantedTokens = tokens(wanted.title);
        const overlap = wantedTokens.filter((token) => candidateTokens.some((other) =>
          other === token || (token.length >= 5 && other.length >= 5 && (token.startsWith(other) || other.startsWith(token))),
        )).length;
        return Math.max(variantBest, wantedTokens.length ? overlap / wantedTokens.length : 0);
      }, 0);
      return Math.max(best, candidateScore);
    }, 0);
    const yearConflict = Boolean(anime.year && candidate.year && anime.year !== candidate.year);
    const accepted = !yearConflict && (exact || phrase);
    const reason = yearConflict ? `year mismatch: AniList ${anime.year}, AnimeGO ${candidate.year}`
      : exact ? "exact normalized title"
      : phrase ? "complete title phrase found"
      : score >= 0.6 ? "close candidate, confirmation required"
      : "no safe title match";
    return { title: candidate.title, externalId: candidate.externalId, url: candidate.url,
      score: Number(score.toFixed(3)), reason, accepted };
  }).sort((left, right) => right.score - left.score);
}

export function matchStreamingSearchTitle(
  anime: AnimeIdentity,
  candidates: StreamingTitle[],
): StreamingTitle | null {
  const malId = anime.externalIds.myanimelist ?? null;
  const exactMal = candidates.find((candidate) => hasExactMalIdentity(candidate, malId));
  if (exactMal) return exactMal;

  const expectedTitles = animeTitles(anime).map(normalizedTitle).filter(Boolean);
  if (!expectedTitles.length) return null;
  return candidates.find((candidate) => {
    if (anime.year && candidate.year && anime.year !== candidate.year) return false;
    const candidateTitles = [candidate.title, ...candidate.alternativeTitles]
      .map(normalizedTitle)
      .filter(Boolean);
    return candidateTitles.some((candidateTitle) => expectedTitles.some((expected) =>
      candidateTitle === expected ||
      // Search cards often append season/format text to the displayed title.
      // Accept the complete requested title as a phrase, never a loose token hit.
      expected.length >= 10 && candidateTitle.includes(expected),
    ));
  }) ?? null;
}

function createRequestSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(RESOLUTION_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function getKnownCrossServiceIds(anime: AnimeIdentity): KnownCrossServiceIds {
  return {
    mal: anime.externalIds.myanimelist ?? null,
    shikimori: anime.externalIds.shikimori ?? null,
  };
}

function identityKey(anime: AnimeIdentity): string {
  return anime.externalIds.anilist
    ? "anilist:" + anime.externalIds.anilist
    : anime.id;
}

export async function debugAnimeGoSearch(input: string | AnimeIdentity) {
  const anime: AnimeIdentity = typeof input === "string"
    ? { id: "debug:animego", titles: { romaji: input, synonyms: [] }, externalIds: {} }
    : input;
  const queries = getAnimeGoSearchQueries(anime);
  const attempts: Array<{ query: string; candidates: StreamingTitle[]; matches: ReturnType<typeof explainAnimeGoSearchMatches> }> = [];
  for (const query of queries) {
    if (query.trim().length < 2) continue;
    try {
      const result = await animeGo.search({ query, page: 1 });
      attempts.push({ query, candidates: result.items, matches: explainAnimeGoSearchMatches(anime, result.items) });
    } catch (error) {
      attempts.push({ query, candidates: [], matches: [] });
      console.warn("[AnimeGO debug] request failed", { query, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const report = {
    titlesUsed: { ...anime.titles, externalIds: anime.externalIds, year: anime.year ?? null },
    attempts: attempts.map(({ query, candidates, matches }) => ({
      query, resultCount: candidates.length, matches,
    })),
  };
  if (import.meta.env.DEV) {
    console.groupCollapsed("[AnimeGO debug] " + (anime.titles.english || anime.titles.russian || anime.titles.romaji || "search"));
    console.info("Title variants", report.titlesUsed);
    console.table(attempts.flatMap((attempt) => attempt.matches.map((match) => ({ query: attempt.query, ...match }))));
    console.info("Full report", report);
    console.groupEnd();
  }
  return report;
}

if (import.meta.env.DEV && typeof window !== "undefined") {
  (window as Window & { debugAnimeGoSearch?: typeof debugAnimeGoSearch }).debugAnimeGoSearch = debugAnimeGoSearch;
}

async function searchProviderId(
  source: "animego" | "yummyanime",
  anime: AnimeIdentity,
  signal: AbortSignal,
): Promise<string | null> {
  const names = source === "animego" ? getAnimeGoSearchQueries(anime) : animeTitles(anime);
  for (const query of names) {
    if (query.trim().length < 2) continue;
    const result: StreamingSearchResult = source === "animego"
      ? await animeGo.search({ query, page: 1, signal })
      : await searchYummyAnime(query, 1, signal);
    const match = matchStreamingSearchTitle(anime, result.items);
    if (source === "animego") {
      const explanations = explainAnimeGoSearchMatches(anime, result.items);
      const key = identityKey(anime);
      const previous = lastAnimeGoSearchMatches.get(key) ?? [];
      lastAnimeGoSearchMatches.set(key, [...previous, ...explanations]
        .filter((item, index, all) => all.findIndex((other) => other.externalId === item.externalId) === index)
        .sort((left, right) => right.score - left.score));
      if (import.meta.env.DEV) {
        console.groupCollapsed("[AnimeGO resolver] " + query);
        console.info("Full AniList title variants", names);
        console.table(explanations);
        console.groupEnd();
      }
    }
    if (match) return match.externalId;
  }
  return null;
}

async function resolveProviderId(
  source: "animego" | "yummyanime",
  anime: AnimeIdentity,
  signal?: AbortSignal,
): Promise<string | null> {
  const cacheKey = identityKey(anime) + ":" + source;
  const cached = providerIdCache.get(cacheKey);
  if (cached) return cached;
  const task = (async () => {
    const existing = anime.externalIds[source]?.trim();
    if (existing) {
      try {
        await getProviderDetails(source, existing, signal ?? createRequestSignal());
        return existing;
      } catch {
        // A stale stored provider ID must not prevent title-based recovery.
      }
    }
    return searchProviderId(source, anime, createRequestSignal(signal));
  })();
  providerIdCache.set(cacheKey, task);
  void task.then((value) => { if (!value) providerIdCache.delete(cacheKey); }).catch(() => providerIdCache.delete(cacheKey));
  return task;
}

/**
 * Resolve provider-native IDs lazily and cache the result for this app session.
 * MAL is the cross-service identity bridge; a Shikimori ID is copied only when
 * it is already present. AniList idMal is not assumed to equal a Shikimori ID.
 */
export function resolveStreamingIds(
  anime: AnimeIdentity,
  signal?: AbortSignal,
): Promise<ResolvedStreamingIds> {
  const key = identityKey(anime);
  const cached = idCache.get(key);
  if (cached) return cached;

  const task = (async (): Promise<ResolvedStreamingIds> => {
    // Keep network pressure low on older machines: resolve one provider at a time.
    let animego: string | null = null;
    let yummyanime: string | null = null;
    try { animego = await resolveProviderId("animego", anime, signal); } catch (error) { if (signal?.aborted) throw error; /* Continue to the next source. */ }
    try { yummyanime = await resolveProviderId("yummyanime", anime, signal); } catch (error) { if (signal?.aborted) throw error; /* Preserve any successful AnimeGO resolution. */ }
    return {
      animego,
      yummyanime,
      anixart: anime.externalIds.anixart ?? null,
      ...getKnownCrossServiceIds(anime),
    };
  })();
  idCache.set(key, task);
  void task.then((value) => {
    // A missing provider ID may be a transient website/network failure. Do not
    // pin a negative result for the whole app session; allow the next attempt
    // to retry AnimeGO instead of silently falling back to YummyAnime forever.
    if (!value.animego || !value.yummyanime) idCache.delete(key);
  }).catch(() => idCache.delete(key));
  return task;
}

async function getProviderDetails(
  source: "animego" | "yummyanime",
  externalId: string,
  signal: AbortSignal,
): Promise<StreamingTitleDetails> {
  const key = source + ":" + externalId;
  const cached = titleCache.get(key);
  if (cached) return cached;
  const task = source === "animego"
    ? animeGo.getTitle(externalId, signal)
    : getYummyAnimeTitle(externalId, signal);
  titleCache.set(key, task);
  void task.catch(() => titleCache.delete(key));
  return task;
}

export function isDirectMediaUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    return /\.(mp4|m4v|webm|m3u8)(?:$|[?#])/i.test(url.href);
  } catch {
    return false;
  }
}

function getPlayerProviderName(voice: StreamingVoice): string {
  const label = voice.playerName?.trim() || "";
  if (label) return label;
  try {
    const hostname = new URL(voice.playerUrl || "").hostname.toLowerCase();
    if (hostname.includes("kodik")) return "Kodik";
    if (hostname.includes("aniboom")) return "Aniboom";
    if (hostname.includes("cvh")) return "CVH";
    if (hostname.includes("alloha")) return "Alloha";
  } catch { /* fall through to generic label */ }
  return "Сайт";
}

/** Stable provider/translation ordering; never depend on upstream response order. */
export function sortStreamingVoices(voices: readonly StreamingVoice[]): StreamingVoice[] {
  return voices
    .filter((voice) => Boolean(voice.playerUrl))
    .slice()
    .sort((left, right) =>
      (left.playerName ?? "").localeCompare(right.playerName ?? "", "ru", { numeric: true, sensitivity: "base" }) ||
      left.name.localeCompare(right.name, "ru", { numeric: true, sensitivity: "base" }) ||
      left.externalId.localeCompare(right.externalId),
    );
}

async function resolveFromProvider(
  source: "animego" | "yummyanime",
  anime: AnimeIdentity,
  episodeNumber: number,
  signal: AbortSignal,
  excludePlayers: string[] = [],
  animegoExternalId?: string,
): Promise<EpisodePlayerResult | null> {
  const externalId = source === "animego" && animegoExternalId
    ? animegoExternalId
    : await resolveProviderId(source, anime, signal);
  if (!externalId) {
    throw new Error("тайтл не найден: поиск по названию не дал точного совпадения в каталоге.");
  }

  const details = await getProviderDetails(source, externalId, signal);
  const allEpisodes = details.seasons.flatMap((season) => season.episodes);
  const episode = allEpisodes.find((item) => item.number === episodeNumber);
  if (!episode) {
    const available = allEpisodes.map((item) => item.number).filter(Number.isFinite);
    throw new Error(available.length
      ? `серия ${episodeNumber} не найдена; источник вернул серии: ${available.slice(0, 12).join(", ")}${available.length > 12 ? "…" : ""}.`
      : "тайтл найден, но AnimeGO не вернул список серий.");
  }

  let voices = episode.voiceTracks ?? [];
  if (!voices.some((voice) => Boolean(voice.playerUrl))) {
    // The title-details request already reads AnimeGO's /player/{animeId}
    // response. Reuse those tracks first instead of immediately requesting
    // the exact same endpoint a second time for every selected episode.
    const titleVoices = details.voices.filter((voice) => {
      if (voice.episodeIds?.length) return voice.episodeIds.includes(episode.externalId);
      // AnimeGO's /player/{animeId} HTML lists embeds for the active episode.
      // When the markup has no active marker, do not assume those embeds work
      // for every later episode. YummyAnime's title-level tracks keep legacy behavior.
      return source !== "animego" || episode.number === 1;
    });
    if (titleVoices.some((voice) => Boolean(voice.playerUrl))) voices = titleVoices;
  }
  // Retry the player endpoint only when the title-details response had no
  // usable voice URLs. This preserves recovery from a transient first failure.
  if (!voices.some((voice) => Boolean(voice.playerUrl)) && source === "animego") {
    const episodeVoices = await animeGo.getEpisodeVoices(
      details.externalId, signal, details.url, episode.number, episode.externalId,
    );
    const matchingEpisodeVoices = episodeVoices.filter((voice) =>
      voice.episodeIds?.length
        ? voice.episodeIds.includes(episode.externalId)
        : episode.number === 1,
    );
    if (matchingEpisodeVoices.some((voice) => Boolean(voice.playerUrl))) voices = matchingEpisodeVoices;
  }
  const stableVoices = sortStreamingVoices(voices).filter((voice) =>
    !excludePlayers.includes(source + ":" + getPlayerProviderName(voice)),
  );
  if (!stableVoices.length) {
    throw new Error(voices.length
      ? `серия ${episodeNumber} найдена, но дорожки не содержат доступных URL плеера (получено дорожек: ${voices.length}).`
      : `серия ${episodeNumber} найдена, но AnimeGO не вернул ни одной дорожки плеера.`);
  }
  voices = stableVoices;
  const selectedVoice = stableVoices[0];
  if (!selectedVoice?.playerUrl) return null;

  const isDirectStream = isDirectMediaUrl(selectedVoice.playerUrl);
  const playerProvider = getPlayerProviderName(selectedVoice);
  return {
    url: selectedVoice.playerUrl,
    source,
    episodeNumber,
    voices,
    selectedVoice,
    playerType: isDirectStream ? "direct" : "iframe",
    playerProvider,
    translation: selectedVoice.name,
    embedUrl: selectedVoice.playerUrl,
    quality: null,
    isDirectStream,
  };
}

export function getAnimeGoSearchSuggestions(anime: AnimeIdentity) {
  return (lastAnimeGoSearchMatches.get(identityKey(anime)) ?? [])
    .filter((item) => !item.accepted && item.score >= 0.6 && !item.reason.startsWith("year mismatch"))
    .slice(0, 3);
}

/**
 * Tries the preferred source first, then the canonical fallback order.
 * Anixart is explicitly skipped until a supported playback adapter exists.
 * Each provider is requested only when reached; no full provider catalogs or
 * season lists are fetched up front.
 */
export function getPlaybackAttemptOrder(
  preferredSource: PlaybackSourceId,
  fallbackEnabled: boolean,
): PlaybackSourceId[] {
  // An AnimeGO miss is never allowed to silently switch the user to another site.
  // YummyAnime remains available through its explicit source button; configured
  // fallback continues to work when another provider is the preferred source.
  if (preferredSource === "animego") return ["animego"];
  const fallbackOrder = getPlaybackProviderOrder();
  return fallbackEnabled
    ? [preferredSource, ...fallbackOrder.filter((source) => source !== preferredSource)]
    : [preferredSource];
}

export async function resolveEpisodePlayer(
  anime: AnimeIdentity,
  episodeNumber: number,
  preferredSource: PlaybackSourceId,
  options: ResolveEpisodePlayerOptions = {},
): Promise<EpisodePlayerResult> {
  const { signal, excludeSources = [], excludePlayers = [], animegoExternalId } = options;
  if (!Number.isSafeInteger(episodeNumber) || episodeNumber < 1) {
    throw new Error("Укажи корректный номер серии.");
  }
  const order = getPlaybackAttemptOrder(preferredSource, getPlaybackFallbackEnabled());
  const errors: string[] = [];

  for (const source of order) {
    if (excludeSources.includes(source)) continue;
    if (signal?.aborted) throw new DOMException("Запрос отменён.", "AbortError");
    if (source === "anixart") {
      errors.push(ANIXART_UNAVAILABLE);
      continue;
    }
    try {
      const result = await resolveFromProvider(source, anime, episodeNumber, createRequestSignal(signal), excludePlayers, animegoExternalId);
      if (result) return source === preferredSource ? result : { ...result, fallbackReason: errors.join(" "), fallbackFrom: preferredSource };
      errors.push(source === "animego"
        ? "AnimeGO: тайтл, серия или дорожка плеера не найдены."
        : "YummyAnime: тайтл, серия или дорожка плеера не найдены.");
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError" && signal?.aborted) throw error;
      errors.push((source === "animego" ? "AnimeGO: " : "YummyAnime: ") +
        (error instanceof Error ? error.message : "ошибка источника"));
    }
  }
  throw new Error("Не удалось найти плеер для этой серии. " + errors.join(" "));
}

/** Test/session utility; never clears persisted library or account data. */
export function clearStreamingResolverSessionCache(): void {
  idCache.clear();
  titleCache.clear();
  providerIdCache.clear();
  lastAnimeGoSearchMatches.clear();
}

export const streamingResolverCapabilities = {
  animego: true,
  yummyanime: true,
  anixart: false,
  anixartReason: ANIXART_UNAVAILABLE,
} as const;
