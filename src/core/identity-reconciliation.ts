import type { AnimeIdentity, ServiceId } from "./types.js";
import { findAnimeMatches, getAnimeSeasonEvidence, normalizeAnimeTitle, type AnimeMatch } from "./matching.js";

export interface ExactIdentityDuplicatePair {
  first: AnimeIdentity;
  second: AnimeIdentity;
  sharedServices: string[];
}

export type DuplicateCandidateClass = "confirmed" | "likely" | "manual_review";

export interface DuplicateCandidate {
  first: AnimeIdentity;
  second: AnimeIdentity;
  classification: DuplicateCandidateClass;
  confidence: number;
  evidence: string[];
  sharedServices: string[];
  /** Exact provider-native IDs confirmed by catalogue lookup. */
  sharedExternalIds?: Array<{ service: ServiceId; id: string }>;
}

/**
 * Exact provider IDs are strong evidence, but they are not permission to merge
 * records when other identity fields contradict one another.
 */
export function getExactIdentityDuplicateConflicts(
  first: AnimeIdentity,
  second: AnimeIdentity,
): string[] {
  const conflicts: string[] = [];
  const firstTitles = new Set([
    first.titles.english, first.titles.romaji, first.titles.native, ...first.titles.synonyms,
  ].filter((value): value is string => Boolean(value?.trim())).map(normalizeAnimeTitle).filter(Boolean));
  const secondTitles = new Set([
    second.titles.english, second.titles.romaji, second.titles.native, ...second.titles.synonyms,
  ].filter((value): value is string => Boolean(value?.trim())).map(normalizeAnimeTitle).filter(Boolean));

  if (firstTitles.size > 0 && secondTitles.size > 0 &&
      ![...firstTitles].some((title) => secondTitles.has(title))) {
    conflicts.push("Названия различаются");
  }
  if (first.year != null && second.year != null && first.year !== second.year) {
    conflicts.push("Годы выхода различаются");
  }
  if (first.format && first.format !== "UNKNOWN" &&
      second.format && second.format !== "UNKNOWN" && first.format !== second.format) {
    conflicts.push("Форматы различаются");
  }
  const season = getAnimeSeasonEvidence(first, second);
  if (season.conflict) conflicts.push("Номера сезонов различаются");

  const services = new Set([
    ...Object.keys(first.externalIds),
    ...Object.keys(second.externalIds),
  ] as Array<keyof AnimeIdentity["externalIds"]>);
  for (const service of services) {
    const firstId = first.externalIds[service]?.trim();
    const secondId = second.externalIds[service]?.trim();
    if (firstId && secondId && firstId !== secondId) {
      conflicts.push(`Внешние ID различаются: ${service}`);
    }
  }
  return [...new Set(conflicts)];
}

/**
 * Finds pairs that share an exact external identifier from the same service.
 * Similar titles are deliberately ignored: seasons, movies and specials may
 * have similar names while representing different works.
 */
export function findExactIdentityDuplicatePairs(
  anime: AnimeIdentity[],
): ExactIdentityDuplicatePair[] {
  const pairs: ExactIdentityDuplicatePair[] = [];

  for (let firstIndex = 0; firstIndex < anime.length; firstIndex += 1) {
    const first = anime[firstIndex];
    if (!first) continue;

    for (let secondIndex = firstIndex + 1; secondIndex < anime.length; secondIndex += 1) {
      const second = anime[secondIndex];
      if (!second || first.id === second.id) continue;

      const sharedServices = Object.entries(first.externalIds)
        .filter(([service, externalId]) => {
          if (!externalId?.trim()) return false;
          const otherId = second.externalIds[service as keyof AnimeIdentity["externalIds"]];
          return Boolean(otherId?.trim() && otherId.trim() === externalId.trim());
        })
        .map(([service]) => service);

      if (sharedServices.length > 0) {
        pairs.push({ first, second, sharedServices });
      }
    }
  }

  return pairs;
}

/**
 * Builds a read-only duplicate review queue.
 *
 * Exact provider-ID collisions are surfaced first. Title-based candidates are
 * only suggestions and are never marked confirmed. Existing season/format/year
 * contradictions are respected by findAnimeMatches. Episode totals are not
 * used as identity evidence because providers count episodes differently.
 */
export function findDuplicateCandidates(
  anime: AnimeIdentity[],
): DuplicateCandidate[] {
  const exactPairs = findExactIdentityDuplicatePairs(anime);
  const exactKeys = new Set(
    exactPairs.map(({ first, second }) => pairKey(first.id, second.id)),
  );
  const candidates: DuplicateCandidate[] = exactPairs.map((pair) => {
    const conflicts = getExactIdentityDuplicateConflicts(pair.first, pair.second);
    return {
      first: pair.first,
      second: pair.second,
      classification: conflicts.length > 0 ? "manual_review" : "confirmed",
      confidence: conflicts.length > 0 ? 70 : 100,
      sharedServices: pair.sharedServices,
      evidence: [
        `Совпадает внешний ID: ${pair.sharedServices.join(", ")}`,
        ...conflicts,
        ...(conflicts.length > 0
          ? ["Автоматическое объединение запрещено до ручной проверки"]
          : ["Совпадение ID не имеет известных противоречий"]),
      ],
    };
  });

  for (let index = 0; index < anime.length; index += 1) {
    const first = anime[index];
    if (!first) continue;

    const matches: AnimeMatch[] = findAnimeMatches(
      first,
      anime.slice(index + 1),
    );

    for (const match of matches) {
      const second = match.anime;
      const key = pairKey(first.id, second.id);
      if (exactKeys.has(key)) continue;

      const classification: DuplicateCandidateClass =
        match.confidence === "high" && match.score >= 90
          ? "likely"
          : "manual_review";

      candidates.push({
        first,
        second,
        classification,
        confidence: match.score,
        sharedServices: [],
        evidence: match.reasons,
      });
    }
  }

  const rank: Record<DuplicateCandidateClass, number> = {
    confirmed: 0,
    likely: 1,
    manual_review: 2,
  };

  // Keep exact-ID collisions visible for explicit human review. Title-only
  // suggestions must pass the same conservative identity gate in every scan
  // mode, not only the Anixart-only queue.
  return candidates
    .filter((candidate) =>
      candidate.sharedServices.length > 0 || isSafeTitleSuggestion(candidate),
    )
    .sort((a, b) =>
      rank[a.classification] - rank[b.classification] ||
      b.confidence - a.confidence ||
      a.first.id.localeCompare(b.first.id) ||
      a.second.id.localeCompare(b.second.id),
    );
}


/**
 * Finds suggestions specifically for Anixart-only records: an anime has an
 * Anixart ID but no ID from MAL, AniList, Shikimori, AnimeGO or YummyAnime.
 * It is compared only with records that are not themselves Anixart-only.
 * Results remain suggestions and are never merged automatically.
 */
export function findAnixartOnlyDuplicateCandidates(
  anime: AnimeIdentity[],
): DuplicateCandidate[] {
  const isAnixartOnly = (item: AnimeIdentity) =>
    Boolean(item.externalIds.anixart?.trim()) &&
    !(["myanimelist", "anilist", "shikimori", "animego", "yummyanime"] as const)
      .some((service) => Boolean(item.externalIds[service]?.trim()));

  const anixartOnlyIds = new Set(anime.filter(isAnixartOnly).map((item) => item.id));
  if (anixartOnlyIds.size === 0) return [];

  return findDuplicateCandidates(anime).filter((candidate) => {
    const crossesAnixartBoundary =
      anixartOnlyIds.has(candidate.first.id) !== anixartOnlyIds.has(candidate.second.id);
    if (!crossesAnixartBoundary) return false;

    // A title-only match is not useful enough for a migration review queue.
    // Require corroboration from both release year and format (score >= 90).
    // Exact provider-ID collisions are retained even when metadata conflicts,
    // because they need explicit human investigation rather than silent hiding.
    // Keep exact-ID collisions visible even when contradictory metadata
    // downgrades them to manual review.
    if (candidate.sharedServices.length > 0) return true;
    if (candidate.confidence < 90) return false;

    const firstYear = candidate.first.year;
    const secondYear = candidate.second.year;
    if (firstYear == null || secondYear == null || firstYear !== secondYear) {
      return false;
    }

    const firstFormat = candidate.first.format;
    const secondFormat = candidate.second.format;
    if (
      !firstFormat || firstFormat === "UNKNOWN" ||
      !secondFormat || secondFormat === "UNKNOWN" ||
      firstFormat !== secondFormat
    ) {
      return false;
    }

    // Never suggest different numbered seasons or ambiguous season mappings.
    const { conflict, ambiguous } = getAnimeSeasonEvidence(candidate.first, candidate.second);
    return !conflict && !ambiguous;
  });
}

function isSafeTitleSuggestion(candidate: DuplicateCandidate): boolean {
  const { first, second } = candidate;

  // Missing metadata is uncertainty, not proof that two records are different.
  // Keep reasonably strong candidates for manual review, while rejecting
  // explicit contradictions and clearly different numbered seasons.
  if (candidate.confidence < 75) return false;

  if (first.year != null && second.year != null && first.year !== second.year) {
    return false;
  }
  if (
    first.format && first.format !== "UNKNOWN" &&
    second.format && second.format !== "UNKNOWN" &&
    first.format !== second.format
  ) {
    return false;
  }

  const { conflict } = getAnimeSeasonEvidence(first, second);
  return !conflict;
}

function pairKey(firstId: string, secondId: string): string {
  return [firstId, secondId].sort().join("\u0000");
}
