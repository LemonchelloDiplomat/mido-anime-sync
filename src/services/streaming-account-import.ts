import type { AnimeIdentity, AnimeListEntry, AnimeSnapshotV4 } from "../core/types.js";
import { mergeAnimeMetadata } from "../core/anime-metadata.js";

const EXACT_EXTERNAL_KEYS: Array<keyof AnimeIdentity["externalIds"]> = [
  "myanimelist",
  "anilist",
  "shikimori",
  "yummyanime",
  "animego",
  "anixart",
];

const ABBREVIATION_ALIASES: Record<string, string> = {
  noucome: "ore no nounai sentakushi ga gakuen love comedy wo zenryoku de jama shiteiru",
  sainan: "psi nan",
};

type TitleVariant = { value: string; season: number | null; format: string | null };

function isUsablePosterUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.pathname.length > 1;
  } catch {
    return false;
  }
}

function normalizeTitle(value: string): string {
  return value.normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[ёë]/g, "е")
    .replace(/ψ/g, "psi")
    .replace(/∞/g, "8")
    .replace(/['’‘]s\b/g, " ")
    .replace(/goku\s+dolls?/g, "gokudols")
    .replace(/\b(?:basuke|basket)\b/g, "basketball")
    .replace(/\bsk\s*8\b/g, "sk8")
    .replace(/\bsainan\b/g, "psi nan")
    .replace(/[’‘'"“”.,!?()[\]{}:;_+\\/-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractSeasonNumber(value: string): number | null {
  const title = normalizeTitle(value);
  const contextual = title.match(/\b(?:tv|season|s)\s*(\d{1,2})\b/) ??
    title.match(/\b(\d{1,2})(?:st|nd|rd|th)\s+season\b/);
  if (contextual?.[1]) return Number(contextual[1]);
  if (/\bzoku\b/.test(title)) return 2;
  if (/\b(?:oregairu|yahari)\b/.test(title) && /\bkan\b/.test(title)) return 3;
  if (/\bhigh school dxd\b/.test(title) && /\bhero\b/.test(title)) return 4;
  if (/\bkono subarashii\b/.test(title) && /\b2\b/.test(title)) return 2;
  if (/\bchainsaw man\b/.test(title) && /\b(?:assassins arc|shikaku hen)\b/.test(title)) return 2;
  const trailing = title.match(/\b(\d{1,2})\s*$/);
  return trailing?.[1] ? Number(trailing[1]) : null;
}

function inferFormat(anime: AnimeIdentity, title: string): string | null {
  if (anime.format && anime.format !== "UNKNOWN") {
    if (anime.format === "TV_SHORT") return "TV";
    if (anime.format === "TV_SPECIAL") return "SPECIAL";
    return anime.format;
  }
  const category = String(anime.providerMetadata?.anixart?.category ?? "").toLocaleLowerCase();
  const normalized = normalizeTitle(title);
  const allTitles = [
    anime.titles.english, anime.titles.romaji, anime.titles.native, ...anime.titles.synonyms,
  ].filter((value): value is string => typeof value === "string").map(normalizeTitle);
  const hasSpecialTitle = allTitles.some((value) =>
    /\bspecials?\b/.test(value) || /спешл|спец/.test(value),
  );
  if (/\bova\b/.test(normalized) || /\bova\b/.test(category)) return "OVA";
  if (/\bmovie\b|\bfilm\b/.test(normalized) || /фильм|movie|film/.test(category)) return "MOVIE";
  if (/\bona\b/.test(normalized) || /\bona\b/.test(category)) return "ONA";
  if (hasSpecialTitle || /спешл|спец|special/.test(category)) return "SPECIAL";
  if (/сериал|series/.test(category)) return "SERIES";
  return null;
}

function getTitleVariants(anime: AnimeIdentity): TitleVariant[] {
  const values = [
    anime.titles.english,
    anime.titles.romaji,
    anime.titles.native,
    ...anime.titles.synonyms,
  ].filter((value): value is string => typeof value === "string" && value.trim().length > 0);
  const variants: TitleVariant[] = [];
  for (const original of values) {
    const expanded = [original];
    const normalizedOriginal = normalizeTitle(original);
    const abbreviation = Object.keys(ABBREVIATION_ALIASES).find((key) =>
      normalizedOriginal === key || normalizedOriginal.startsWith(key + " "),
    );
    if (abbreviation) expanded.push(ABBREVIATION_ALIASES[abbreviation]);

    for (const value of expanded) {
      const normalized = normalizeTitle(value);
      if (!normalized) continue;
      const season = extractSeasonNumber(value);
      const format = inferFormat(anime, value);
      variants.push({ value: normalized, season, format });
    }
  }
  return variants.filter((variant, index, all) =>
    all.findIndex((candidate) =>
      candidate.value === variant.value && candidate.season === variant.season &&
      candidate.format === variant.format,
    ) === index,
  );
}

function comparableTitle(value: string): string {
  return value
    .replace(/\b(?:tv|season|1st|2nd|3rd|4th|5th|first|second|third|fourth|fifth|ova|movie|film|ona|special|specials)\b/g, " ")
    .replace(/\b(\d{1,2})\s*$/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function titleSimilarity(first: string, second: string): number {
  if (first === second) return 110;
  const a = comparableTitle(first);
  const b = comparableTitle(second);
  if (a && b && a === b) return 105;

  const tokensA = new Set(a.split(" ").filter((token) => token.length > 1));
  const tokensB = new Set(b.split(" ").filter((token) => token.length > 1));
  if (tokensA.size < 2 || tokensB.size < 2) return 0;
  const intersection = [...tokensA].filter((token) => tokensB.has(token)).length;
  const smaller = Math.min(tokensA.size, tokensB.size);
  const larger = Math.max(tokensA.size, tokensB.size);
  const containment = intersection / smaller;
  const jaccard = intersection / (tokensA.size + tokensB.size - intersection);

  if (containment >= 0.9 && smaller >= 2) return 90 + Math.round(containment * 5);
  if (jaccard >= 0.72 && intersection >= 4) return 82 + Math.round(jaccard * 10);
  return 0;
}

function getAnixartMatchScore(incoming: AnimeIdentity, local: AnimeIdentity): number | null {
  if (incoming.year != null && local.year != null && incoming.year !== local.year) return null;

  const incomingTitles = getTitleVariants(incoming);
  const localTitles = getTitleVariants(local);
  const incomingSeasons = new Set(incomingTitles.map((title) => title.season).filter((value): value is number => value != null));
  const localSeasons = new Set(localTitles.map((title) => title.season).filter((value): value is number => value != null));
  if (incomingSeasons.size > 0 && localSeasons.size > 0 &&
      ![...incomingSeasons].some((season) => localSeasons.has(season))) return null;
  const seasonScore = incomingSeasons.size > 0 && localSeasons.size > 0
    ? 20
    : incomingSeasons.size > 0 || localSeasons.size > 0 ? -30 : 0;

  let bestTitleScore = 0;
  let bestFormatScore = 0;

  for (const incomingTitle of incomingTitles) {
    for (const localTitle of localTitles) {
      if (incomingTitle.season != null && localTitle.season != null &&
          incomingTitle.season !== localTitle.season) continue;

      const incomingFormat = incomingTitle.format;
      const localFormat = localTitle.format;
      if (incomingFormat && localFormat && incomingFormat !== localFormat) {
        const otherFormat = incomingFormat === "SERIES" ? localFormat : localFormat === "SERIES" ? incomingFormat : null;
        if (!otherFormat || ["OVA", "MOVIE", "SPECIAL"].includes(otherFormat)) continue;
      }

      const similarity = titleSimilarity(incomingTitle.value, localTitle.value);
      if (similarity === 0) continue;
      const formatScore = incomingFormat && localFormat ? 12 : 0;
      if (similarity + formatScore > bestTitleScore + bestFormatScore) {
        bestTitleScore = similarity;
        bestFormatScore = formatScore;
      }
    }
  }

  if (bestTitleScore === 0) return null;

  // Episode totals are provider-dependent (e.g. 120 short episodes vs 24
  // standard episodes). They contribute confidence but never veto a strong
  // title/year/format match by themselves.
  let score = bestTitleScore + bestFormatScore + seasonScore;
  if (incoming.year != null && local.year != null) score += 12;
  if (incoming.episodes != null && local.episodes != null) {
    if (incoming.episodes === local.episodes) {
      score += 8;
    } else {
      const hasShortVsStandardRuntime = incoming.durationMinutes != null &&
        local.durationMinutes != null &&
        ((incoming.durationMinutes <= 10 && local.durationMinutes >= 15) ||
          (local.durationMinutes <= 10 && incoming.durationMinutes >= 15));
      score += hasShortVsStandardRuntime ? 2 : -4;
    }
  }
  return score;
}

function findAnixartTitleMatches(
  incoming: AnimeIdentity,
  existingAnime: AnimeIdentity[],
): Array<{ anime: AnimeIdentity; score: number }> {
  return existingAnime.flatMap((local) => {
    const score = getAnixartMatchScore(incoming, local);
    return score == null ? [] : [{ anime: local, score }];
  }).sort((a, b) => b.score - a.score);
}

/**
 * Reconcile a streaming-site account snapshot against the current library.
 * Exact shared external IDs always take priority. Anixart can additionally
 * match normalized aliases and high-confidence title variants. Year, format
 * and installment markers protect sequels/OVAs/movies; episode totals are
 * only a confidence signal because providers count episodes differently.
 */
export function reconcileStreamingAccountSnapshot(
  snapshot: AnimeSnapshotV4,
  existingAnime: AnimeIdentity[],
  provider?: "animego" | "yummyanime" | "anixart",
): AnimeSnapshotV4 {
  const candidates = new Map<string, string[]>();
  for (const incoming of snapshot.anime) {
    const exactMatches = existingAnime.filter((local) =>
      EXACT_EXTERNAL_KEYS.some((key) => {
        const externalId = incoming.externalIds[key];
        return externalId != null && local.externalIds[key] === externalId;
      }),
    );

    if (exactMatches.length > 0) {
      candidates.set(incoming.id, exactMatches.length === 1 ? [exactMatches[0]!.id] : []);
      continue;
    }

    if (provider !== "anixart") {
      candidates.set(incoming.id, []);
      continue;
    }

    const ranked = findAnixartTitleMatches(incoming, existingAnime);
    const best = ranked[0];
    const second = ranked[1];
    // Require a clear winner. A tie or near-tie remains separate for manual review.
    candidates.set(
      incoming.id,
      best && (!second || best.score - second.score >= 8) && best.score >= 90
        ? [best.anime.id]
        : [],
    );
  }

  const targetUseCount = new Map<string, number>();
  for (const targets of candidates.values()) {
    if (targets[0]) targetUseCount.set(targets[0], (targetUseCount.get(targets[0]) ?? 0) + 1);
  }

  const remappedIds = new Map<string, string>();
  for (const [sourceId, targets] of candidates) {
    const targetId = targets[0];
    if (targetId && targetUseCount.get(targetId) === 1) remappedIds.set(sourceId, targetId);
  }

  const localById = new Map(existingAnime.map((anime) => [anime.id, anime]));
  const animeById = new Map<string, AnimeIdentity>();
  for (const incoming of snapshot.anime) {
    const targetId = remappedIds.get(incoming.id) ?? incoming.id;
    const existing = localById.get(targetId);
    const genres = existing?.genres?.length ? existing.genres : incoming.genres;
    const format = existing?.format ?? incoming.format;
    const releaseStatus = existing?.releaseStatus ?? incoming.releaseStatus;
    const merged: AnimeIdentity = existing ? {
      ...mergeAnimeMetadata(incoming, existing),
      id: targetId,
      titles: {
        ...incoming.titles,
        ...existing.titles,
        synonyms: [...new Set([...incoming.titles.synonyms, ...existing.titles.synonyms])],
      },
      externalIds: { ...incoming.externalIds, ...existing.externalIds },
      year: existing.year ?? incoming.year ?? null,
      episodes: existing.episodes ?? incoming.episodes ?? null,
      ...(format ? { format } : {}),
      ...(genres ? { genres } : {}),
      ageRating: existing.ageRating ?? incoming.ageRating ?? null,
      posterUrl: isUsablePosterUrl(existing.posterUrl) ? existing.posterUrl : (incoming.posterUrl ?? null),
      averageScore: existing.averageScore ?? incoming.averageScore ?? null,
      startDate: existing.startDate ?? incoming.startDate ?? null,
      ...(releaseStatus ? { releaseStatus } : {}),
    } : { ...incoming, id: targetId };
    const previous = animeById.get(targetId);
    if (previous) {
      animeById.set(targetId, {
        ...previous,
        externalIds: { ...merged.externalIds, ...previous.externalIds },
        titles: {
          ...merged.titles,
          ...previous.titles,
          synonyms: [...new Set([...merged.titles.synonyms, ...previous.titles.synonyms])],
        },
      });
    } else animeById.set(targetId, merged);
  }

  const remapEntry = (entry: AnimeListEntry): AnimeListEntry => ({
    ...entry,
    animeId: remappedIds.get(entry.animeId) ?? entry.animeId,
  });

  return {
    ...snapshot,
    anime: [...animeById.values()],
    entries: snapshot.entries.map(remapEntry),
    sourceEntries: snapshot.sourceEntries.map(remapEntry),
  };
}
