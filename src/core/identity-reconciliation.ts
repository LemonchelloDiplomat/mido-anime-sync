import type { AnimeIdentity, AnimeSourceEntry, ServiceId } from "./types.js";
import { getIdentityExternalIds } from "./catalog-identity.js";
import { findAnimeMatches, getAnimeSeasonEvidence, getAnimeTitleSimilarity, normalizeAnimeTitle, type AnimeMatch } from "./matching.js";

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
  const firstYear = first.year ?? first.seasonYear ?? null;
  const secondYear = second.year ?? second.seasonYear ?? null;
  if (firstYear != null && secondYear != null && firstYear !== secondYear) {
    conflicts.push("Годы выхода различаются");
  }
  if (first.format && first.format !== "UNKNOWN" &&
      second.format && second.format !== "UNKNOWN" && first.format !== second.format) {
    conflicts.push("Форматы различаются");
  }
  const season = getAnimeSeasonEvidence(first, second);
  if (season.partConflict) conflicts.push("Номера частей различаются");
  else if (season.conflict) conflicts.push("Номера сезонов различаются");

  const firstIds = getIdentityExternalIds(first);
  const secondIds = getIdentityExternalIds(second);
  const services = new Set([
    ...Object.keys(firstIds),
    ...Object.keys(secondIds),
  ] as Array<keyof AnimeIdentity["externalIds"]>);
  for (const service of services) {
    const firstId = firstIds[service]?.trim();
    const secondId = secondIds[service]?.trim();
    if (firstId && secondId && firstId !== secondId) {
      conflicts.push(`Внешние ID различаются: ${service}`);
    }
  }
  return [...new Set(conflicts)];
}

/**
 * Safe automatic identity gate shared by streaming imports and legacy
 * duplicate reconciliation. Missing metadata is UNKNOWN, not a conflict;
 * exact title overlap must have matching known year and format. Episode totals are not identity evidence.
 */
export function isSafeAutomaticExactTitleMatch(
  first: AnimeIdentity,
  second: AnimeIdentity,
): boolean {
  if (first.id === second.id) return false;

  const titles = (anime: AnimeIdentity) => new Set([
    anime.titles.english,
    anime.titles.romaji,
    anime.titles.native,
    ...anime.titles.synonyms,
  ].filter((value): value is string => Boolean(value?.trim()))
    .map(normalizeAnimeTitle)
    .filter(Boolean));
  const firstTitles = titles(first);
  if (![...titles(second)].some((title) => firstTitles.has(title))) return false;

  const firstYear = first.year ?? first.seasonYear ?? null;
  const secondYear = second.year ?? second.seasonYear ?? null;
  if (firstYear != null && secondYear != null && firstYear !== secondYear) return false;

  const firstKnownFormat = Boolean(first.format && first.format !== "UNKNOWN");
  const secondKnownFormat = Boolean(second.format && second.format !== "UNKNOWN");
  if (firstKnownFormat && secondKnownFormat && first.format !== second.format) return false;

  const season = getAnimeSeasonEvidence(first, second);
  if (season.conflict || season.ambiguous) return false;

  const services = new Set([
    ...Object.keys(first.externalIds),
    ...Object.keys(second.externalIds),
  ] as ServiceId[]);
  for (const service of services) {
    const firstId = first.externalIds[service]?.trim();
    const secondId = second.externalIds[service]?.trim();
    if (firstId && secondId && firstId !== secondId) return false;
  }

  const sameKnownYearAndFormat = firstYear != null &&
    secondYear != null &&
    firstYear === secondYear &&
    firstKnownFormat &&
    secondKnownFormat &&
    first.format === second.format;
  // Episode totals vary across providers (shorts, recaps, split cours and
  // alternate cuts). Equal positive totals may support manual review, but
  // must never authorize an automatic identity merge.
  return sameKnownYearAndFormat;
}

/**
 * Automatic title-based merge gate. An exact normalized title overlap must be
 * corroborated by either the same known year and format or an equal
 * positive episode total. Known contradictions and season/part ambiguity
 * always block the merge.
 */
export function isSafeAutomaticExactTitleOrEpisodeMatch(
  first: AnimeIdentity,
  second: AnimeIdentity,
): boolean {
  if (first.id === second.id) return false;
  const titleSet = (anime: AnimeIdentity) => new Set([
    anime.titles.english,
    anime.titles.romaji,
    anime.titles.native,
    anime.titles.russian,
    ...anime.titles.synonyms,
  ].filter((value): value is string => Boolean(value?.trim()))
    .map(normalizeAnimeTitle)
    .filter(Boolean));
  const firstTitles = titleSet(first);
  if (![...titleSet(second)].some((title) => firstTitles.has(title))) return false;
  if (getExactIdentityDuplicateConflicts(first, second).length > 0) return false;
  const season = getAnimeSeasonEvidence(first, second);
  if (season.conflict || season.ambiguous) return false;

  const firstYear = first.year ?? first.seasonYear ?? null;
  const secondYear = second.year ?? second.seasonYear ?? null;
  const firstKnownFormat = Boolean(first.format && first.format !== "UNKNOWN");
  const secondKnownFormat = Boolean(second.format && second.format !== "UNKNOWN");
  const sameKnownYearAndFormat = firstYear !== null &&
    secondYear !== null &&
    firstYear === secondYear &&
    firstKnownFormat &&
    secondKnownFormat &&
    first.format === second.format;
  const samePositiveEpisodeTotal = first.episodes != null &&
    first.episodes > 0 &&
    second.episodes === first.episodes;
  return sameKnownYearAndFormat || samePositiveEpisodeTotal;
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

      const firstIds = getIdentityExternalIds(first);
      const secondIds = getIdentityExternalIds(second);
      const sharedServices = Object.entries(firstIds)
        .filter(([service, externalId]) => {
          if (!externalId?.trim()) return false;
          const otherId = secondIds[service as keyof AnimeIdentity["externalIds"]];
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
 * Strict duplicate discovery API for data cleanup and import preflight.
 * Exact provider IDs are accepted even when they are encoded only in a legacy
 * primary key such as "animego:162". Title-only candidates require >=95%
 * normalized similarity and the same known release year. This function never
 * performs a merge.
 */
export function findPotentialDuplicates(
  animeList: AnimeIdentity[],
): DuplicateCandidate[] {
  const candidates: DuplicateCandidate[] = [];
  const exactPairs = findExactIdentityDuplicatePairs(animeList);
  const exactKeys = new Set(exactPairs.map(({ first, second }) => pairKey(first.id, second.id)));

  for (const pair of exactPairs) {
    const conflicts = getExactIdentityDuplicateConflicts(pair.first, pair.second);
    const [primary, secondary] = pair.second.id.startsWith("mido:") && !pair.first.id.startsWith("mido:")
      ? [pair.second, pair.first]
      : [pair.first, pair.second];
    candidates.push({
      first: primary,
      second: secondary,
      classification: conflicts.length > 0 ? "manual_review" : "confirmed",
      confidence: conflicts.length > 0 ? 70 : 100,
      sharedServices: pair.sharedServices,
      evidence: [
        `Совпадает внешний ID: ${pair.sharedServices.join(", ")}`,
        ...conflicts,
        "Требуется подтверждение перед объединением",
      ],
    });
  }

  for (let firstIndex = 0; firstIndex < animeList.length; firstIndex += 1) {
    const first = animeList[firstIndex];
    if (!first) continue;

    for (let secondIndex = firstIndex + 1; secondIndex < animeList.length; secondIndex += 1) {
      const second = animeList[secondIndex];
      if (!second || exactKeys.has(pairKey(first.id, second.id))) continue;

      const firstYear = first.year ?? first.seasonYear ?? null;
      const secondYear = second.year ?? second.seasonYear ?? null;
      if (firstYear === null || secondYear === null || firstYear !== secondYear) continue;

      const firstIds = getIdentityExternalIds(first);
      const secondIds = getIdentityExternalIds(second);
      const conflictingIds = Object.keys({ ...firstIds, ...secondIds }).some((service) => {
        const left = firstIds[service as ServiceId]?.trim();
        const right = secondIds[service as ServiceId]?.trim();
        return Boolean(left && right && left !== right);
      });
      if (conflictingIds) continue;

      if (
        first.format && first.format !== "UNKNOWN" &&
        second.format && second.format !== "UNKNOWN" &&
        first.format !== second.format
      ) continue;

      const season = getAnimeSeasonEvidence(first, second);
      if (season.conflict || season.ambiguous) continue;

      const similarity = getAnimeTitleSimilarity(first, second);
      if (similarity < 0.95) continue;

      const midoFirst = first.id.startsWith("mido:");
      const midoSecond = second.id.startsWith("mido:");
      const [primary, secondary] = midoSecond && !midoFirst
        ? [second, first]
        : [first, second];

      candidates.push({
        first: primary,
        second: secondary,
        classification: "manual_review",
        confidence: Math.round(similarity * 100),
        sharedServices: [],
        evidence: [
          `Сходство названий: ${Math.round(similarity * 100)}%`,
          `Совпадает год выхода: ${firstYear}`,
          "Внешний ID не найден у обеих записей",
          "Требуется ручная проверка перед объединением",
        ],
      });
    }
  }

  const rank: Record<DuplicateCandidateClass, number> = {
    confirmed: 0,
    likely: 1,
    manual_review: 2,
  };
  return candidates.sort((a, b) =>
    rank[a.classification] - rank[b.classification] ||
    b.confidence - a.confidence ||
    a.first.id.localeCompare(b.first.id) ||
    a.second.id.localeCompare(b.second.id),
  );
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

    // This is a review queue, not an automatic merge gate. Missing year or
    // format is uncertainty, so keep plausible title matches visible for the
    // user. Explicit known mismatches and numbered-season/part conflicts remain
    // hard blockers. Fuzzy and metadata-incomplete candidates stay review-only.
    if (candidate.sharedServices.length > 0) return true;
    if (candidate.confidence < 65) return false;

    const firstYear = candidate.first.year ?? candidate.first.seasonYear ?? null;
    const secondYear = candidate.second.year ?? candidate.second.seasonYear ?? null;
    if (firstYear != null && secondYear != null && firstYear !== secondYear) {
      return false;
    }

    const firstFormat = candidate.first.format;
    const secondFormat = candidate.second.format;
    if (
      firstFormat && firstFormat !== "UNKNOWN" &&
      secondFormat && secondFormat !== "UNKNOWN" &&
      firstFormat !== secondFormat
    ) {
      return false;
    }

    // Never suggest explicitly different numbered seasons or parts.
    const { conflict } = getAnimeSeasonEvidence(candidate.first, candidate.second);
    return !conflict;
  });
}

export interface VerifiedCatalogueMergeEvidence {
  score: number;
  providers: ServiceId[];
  sharedExternalIds: Array<{ service: ServiceId; id: string }>;
  /** At least one provider must have returned an exact title match, not fuzzy/year-only evidence. */
  strongEvidenceProviders: ServiceId[];
}

/**
 * A single exact shared ID from a canonical catalogue is sufficient identity
 * evidence for the Anixart migration, provided the candidate is unique and
 * there are no year, format, season or external-ID contradictions.
 * The caller still requires a unique top candidate and a backup/merge preview.
 */
export function isSafeAutomaticAnixartMergeMatch(
  source: AnimeIdentity,
  candidate: AnimeIdentity,
  match: VerifiedCatalogueMergeEvidence,
): boolean {
  const canonicalServices = new Set<ServiceId>(["anilist", "myanimelist", "shikimori"]);
  const confirmedEvidence = match.sharedExternalIds.filter((item) =>
    canonicalServices.has(item.service) &&
    match.providers.includes(item.service) &&
    Boolean(item.id.trim()),
  );

  if (match.score < 75 || confirmedEvidence.length === 0) return false;
  // Cross-provider score bonuses cannot turn fuzzy-title results into proof.
  const strongEvidenceProviders = match.strongEvidenceProviders ?? [];
  if (!strongEvidenceProviders.some((service) =>
    canonicalServices.has(service) &&
    match.providers.includes(service) &&
    confirmedEvidence.some((item) => item.service === service)
  )) return false;

  // Prefer the explicit release year, but fall back to seasonYear when
  // the normalized identity has no primary year field.
  const sourceYear = source.year ?? source.seasonYear ?? null;
  const candidateYear = candidate.year ?? candidate.seasonYear ?? null;
  if (sourceYear != null && candidateYear != null &&
      sourceYear !== candidateYear) return false;
  if (source.format && source.format !== "UNKNOWN" && candidate.format &&
      candidate.format !== "UNKNOWN" && source.format !== candidate.format) return false;

  const season = getAnimeSeasonEvidence(source, candidate);
  if (season.conflict || season.ambiguous) return false;

  const services = new Set([
    ...Object.keys(source.externalIds),
    ...Object.keys(candidate.externalIds),
  ] as ServiceId[]);
  for (const service of services) {
    const sourceId = source.externalIds[service]?.trim();
    const candidateId = candidate.externalIds[service]?.trim();
    if (sourceId && candidateId && sourceId !== candidateId) return false;
  }

  return true;
}

/**
 * Generic catalogue-backed automatic merge gate for all supported providers.
 * It requires an exact shared provider ID and strong title evidence from that
 * same provider, plus compatible release metadata and no conflicting IDs.
 */
export function isSafeAutomaticCatalogueMergeMatch(
  source: AnimeIdentity,
  candidate: AnimeIdentity,
  match: VerifiedCatalogueMergeEvidence,
): boolean {
  const confirmedEvidence = match.sharedExternalIds.filter((item) =>
    match.providers.includes(item.service) && Boolean(item.id.trim()),
  );
  if (match.score < 75 || confirmedEvidence.length === 0) return false;
  const strongEvidenceProviders = match.strongEvidenceProviders ?? [];
  if (!confirmedEvidence.some((item) => strongEvidenceProviders.includes(item.service))) return false;

  const sourceYear = source.year ?? source.seasonYear ?? null;
  const candidateYear = candidate.year ?? candidate.seasonYear ?? null;
  if (sourceYear != null && candidateYear != null && sourceYear !== candidateYear) return false;
  if (source.format && source.format !== "UNKNOWN" && candidate.format &&
      candidate.format !== "UNKNOWN" && source.format !== candidate.format) return false;

  const season = getAnimeSeasonEvidence(source, candidate);
  if (season.conflict || season.ambiguous) return false;

  const sourceIds = getIdentityExternalIds(source);
  const candidateIds = getIdentityExternalIds(candidate);
  const services = new Set([...Object.keys(sourceIds), ...Object.keys(candidateIds)] as ServiceId[]);
  for (const service of services) {
    const sourceId = sourceIds[service]?.trim();
    const candidateId = candidateIds[service]?.trim();
    if (sourceId && candidateId && sourceId !== candidateId) return false;
  }
  return true;
}

export type AutomaticLocalMergeChoice = "source" | "target" | "none" | "conflict";

/**
 * Choose which local list record survives an automatic duplicate merge.
 * A source-only local record must be carried to the canonical target. If both
 * cards contain different local values, require a manual choice instead of
 * silently discarding either record.
 */
export function chooseSafeAutomaticLocalMergeEntry(
  sourceEntries: readonly AnimeSourceEntry[],
  targetEntries: readonly AnimeSourceEntry[],
): AutomaticLocalMergeChoice {
  const sourceLocal = sourceEntries.filter((entry) => entry.source === "local");
  const targetLocal = targetEntries.filter((entry) => entry.source === "local");

  if (sourceLocal.length > 1 || targetLocal.length > 1) return "conflict";
  const source = sourceLocal[0];
  const target = targetLocal[0];

  if (source && target) {
    const sameValues =
      source.status === target.status &&
      source.progress === target.progress &&
      source.score === target.score &&
      source.favorite === target.favorite &&
      source.updatedAt === target.updatedAt &&
      JSON.stringify(source.sharedMetadata ?? null) === JSON.stringify(target.sharedMetadata ?? null) &&
      JSON.stringify(source.sourceMetadata ?? null) === JSON.stringify(target.sourceMetadata ?? null);
    return sameValues ? "target" : "conflict";
  }
  if (source) return "source";
  if (target) return "target";
  return "none";
}

function isSafeTitleSuggestion(candidate: DuplicateCandidate): boolean {
  const { first, second } = candidate;

  // Missing metadata is uncertainty, not proof that two records are different.
  // Keep exact-title and plausible fuzzy candidates for manual review; this
  // function never authorizes automatic merging.
  if (candidate.confidence < 65) return false;

  const firstYear = first.year ?? first.seasonYear ?? null;
  const secondYear = second.year ?? second.seasonYear ?? null;
  if (firstYear != null && secondYear != null && firstYear !== secondYear) {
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
