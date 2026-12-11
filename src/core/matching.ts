import type { AnimeIdentity, ServiceId } from "./types.js";

export type MatchConfidence = "high" | "review";

export interface AnimeMatch {
  anime: AnimeIdentity;
  confidence: MatchConfidence;
  score: number;
  reasons: string[];
}

interface ExternalIdEvidence {
  matchedServices: ServiceId[];
  conflictingServices: ServiceId[];
}

/**
 * Нормализует название для сравнения.
 * Сохраняет значимые числа, включая номера сезонов.
 */
export function normalizeAnimeTitle(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function getTitles(anime: AnimeIdentity): Set<string> {
  const values = [
    anime.titles.english,
    anime.titles.romaji,
    anime.titles.native,
    ...anime.titles.synonyms,
  ];

  return new Set(
    values
      .filter((value): value is string => Boolean(value?.trim()))
      .map(normalizeAnimeTitle)
      .filter(Boolean),
  );
}

function getSeasonlessTitle(title: string): string {
  const value = normalizeAnimeTitle(title);
  if (extractSeasonMarker(title) === null) return value;

  return value
    .replace(/\s+(?:season|saison|сезон)\s*\d{1,2}$/, "")
    .replace(/\s+\d{1,2}(?:st|nd|rd|th)\s+season$/, "")
    .replace(/\s+(?:tv|part|cour|часть)\s*\d{1,2}$/, "")
    .replace(/\s+(?:second|third|fourth)\s+season$/, "")
    .replace(/\s+(?:ii|iii|iv|v)$/, "")
    .replace(/\s+\d{1,2}$/, "")
    .trim();
}

function getTitleSimilarity(first: AnimeIdentity, second: AnimeIdentity): number {
  const firstTitles = [...getTitles(first)];
  const secondTitles = [...getTitles(second)];
  let best = 0;

  for (const left of firstTitles) {
    for (const right of secondTitles) {
      if (left === right) return 1;
      const leftTokens = new Set(left.split(" ").filter((token) => token.length > 1));
      const rightTokens = new Set(right.split(" ").filter((token) => token.length > 1));
      const intersection = [...leftTokens].filter((token) => rightTokens.has(token)).length;
      const tokenDice = leftTokens.size + rightTokens.size === 0
        ? 0
        : (2 * intersection) / (leftTokens.size + rightTokens.size);
      const characterSimilarity = 1 - levenshteinDistance(left, right) /
        Math.max(left.length, right.length, 1);
      best = Math.max(best, tokenDice, characterSimilarity);
    }
  }
  return best;
}

function levenshteinDistance(first: string, second: string): number {
  // Optimal-string-alignment variant also treats one adjacent transposition
  // as a single typo (for example "ntoe" vs "note").
  const matrix = Array.from(
    { length: first.length + 1 },
    () => Array<number>(second.length + 1).fill(0),
  );

  for (let row = 0; row <= first.length; row += 1) {
    matrix[row]![0] = row;
  }
  for (let column = 0; column <= second.length; column += 1) {
    matrix[0]![column] = column;
  }

  for (let row = 1; row <= first.length; row += 1) {
    for (let column = 1; column <= second.length; column += 1) {
      const cost = first[row - 1] === second[column - 1] ? 0 : 1;
      let distance = Math.min(
        matrix[row - 1]![column]! + 1,
        matrix[row]![column - 1]! + 1,
        matrix[row - 1]![column - 1]! + cost,
      );

      if (
        row > 1 &&
        column > 1 &&
        first[row - 1] === second[column - 2] &&
        first[row - 2] === second[column - 1]
      ) {
        distance = Math.min(distance, matrix[row - 2]![column - 2]! + 1);
      }

      matrix[row]![column] = distance;
    }
  }

  return matrix[first.length]![second.length]!;
}

const DESCRIPTION_STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "their", "they",
  "have", "has", "into", "when", "where", "while", "after", "before",
  "about", "there", "which", "will", "are", "was", "were", "his", "her",
  "its", "but", "not", "you", "who", "what", "all", "one", "two",
  "это", "как", "что", "для", "или", "его", "ее", "их", "они", "она",
  "они", "был", "была", "были", "при", "так", "уже", "после", "когда",
  "который", "которая", "которые", "этот", "эта", "эти", "все", "свой",
]);

function getDescriptionTokens(value: string | null | undefined): Set<string> {
  if (!value) return new Set();
  return new Set(
    normalizeAnimeTitle(value)
      .split(" ")
      .filter((token) => token.length >= 4 && !DESCRIPTION_STOP_WORDS.has(token)),
  );
}

/** Synopsis overlap is corroborating evidence only, never an identity key by itself. */
function getSynopsisSimilarity(first: AnimeIdentity, second: AnimeIdentity): number {
  const left = getDescriptionTokens(first.synopsis);
  const right = getDescriptionTokens(second.synopsis);
  if (left.size < 5 || right.size < 5) return 0;
  const intersection = [...left].filter((token) => right.has(token)).length;
  return intersection / Math.min(left.size, right.size);
}

function getSharedContentEvidence(first: AnimeIdentity, second: AnimeIdentity): string[] {
  const evidence: string[] = [];
  const synopsisSimilarity = getSynopsisSimilarity(first, second);
  if (synopsisSimilarity >= 0.35) {
    evidence.push("Похожие описания сюжета");
  }

  const sharedValues = (left: string[] = [], right: string[] = []) =>
    left.map(normalizeAnimeTitle).filter((value) =>
      value && right.map(normalizeAnimeTitle).includes(value),
    );
  if (sharedValues(first.genres, second.genres).length > 0) {
    evidence.push("Совпадают жанры");
  }
  if (sharedValues(first.themes, second.themes).length > 0) {
    evidence.push("Совпадают темы");
  }
  const firstStudios = (first.studios ?? []).map((studio) => studio.name);
  const secondStudios = (second.studios ?? []).map((studio) => studio.name);
  if (sharedValues(firstStudios, secondStudios).length > 0) {
    evidence.push("Совпадает студия");
  }
  return evidence;
}

function getSharedTitles(
  first: AnimeIdentity,
  second: AnimeIdentity,
): string[] {
  const firstTitles = getTitles(first);
  const secondTitles = getTitles(second);
  const shared = [...firstTitles].filter((title) => secondTitles.has(title));

  if (shared.length > 0) return shared;

  // A sequel title may be the base franchise title plus an explicit season
  // suffix. Keep it as a review candidate when only one record has that suffix.
  const firstBaseTitles = new Set(
    [...getTitles(first)].map(getSeasonlessTitle).filter(Boolean),
  );
  const secondBaseTitles = new Set(
    [...getTitles(second)].map(getSeasonlessTitle).filter(Boolean),
  );

  return [...firstBaseTitles].filter((title) => secondBaseTitles.has(title));
}

/**
 * Сравнивает внешние ID только внутри одного сервиса.
 * Пробелы по краям ID игнорируются.
 */
function getExternalIdEvidence(
  first: AnimeIdentity,
  second: AnimeIdentity,
): ExternalIdEvidence {
  const services = new Set([
    ...Object.keys(first.externalIds),
    ...Object.keys(second.externalIds),
  ]) as Set<ServiceId>;

  const matchedServices: ServiceId[] = [];
  const conflictingServices: ServiceId[] = [];

  for (const service of services) {
    const firstId = first.externalIds[service]?.trim();
    const secondId = second.externalIds[service]?.trim();

    if (!firstId || !secondId) {
      continue;
    }

    if (firstId === secondId) {
      matchedServices.push(service);
    } else {
      conflictingServices.push(service);
    }
  }

  return {
    matchedServices,
    conflictingServices,
  };
}

function hasKnownFormat(anime: AnimeIdentity): boolean {
  return anime.format !== undefined && anime.format !== "UNKNOWN";
}

/**
 * Extracts an explicit sequel/season marker from a title. A missing marker is
 * unknown, not season one. Episode totals are never used for this purpose.
 */
function extractSeasonMarker(title: string): number | null {
  const value = normalizeAnimeTitle(title);
  if (!value) return null;

  const patterns: Array<{ pattern: RegExp; map?: (match: RegExpMatchArray) => number; allowOne?: boolean }> = [
    { pattern: /(?:^|\s)(?:season|saison|сезон)\s*[-:#]?\s*(\d{1,2})(?:$|\s)/, allowOne: true },
    { pattern: /(?:^|\s)(\d{1,2})(?:st|nd|rd|th)\s+season(?:$|\s)/, allowOne: true },
    { pattern: /(?:^|\s)(?:tv|part|cour)\s*[-:#]?\s*(\d{1,2})(?:$|\s)/, allowOne: true },
    // Some catalogues append the season number before a release suffix ("Series 2 OVA").
    { pattern: /(?:^|\s)(\d{1,2})\s+(?:ova|ona|special|спецвыпуск|спешл|ова|она)(?:$|\s)/, allowOne: true },
    { pattern: /(?:^|\s)(?:second|2nd)\s+season(?:$|\s)/, map: () => 2 },
    { pattern: /(?:^|\s)(?:third|3rd)\s+season(?:$|\s)/, map: () => 3 },
    { pattern: /(?:^|\s)(?:fourth|4th)\s+season(?:$|\s)/, map: () => 4 },
    { pattern: /(?:^|[\s:.-])(ii|iii|iv|v)$/ },
    { pattern: /(?:^|[\s:.-])(\d{1,2})$/ },
  ];

  for (const item of patterns) {
    const match = value.match(item.pattern);
    if (!match) continue;
    if (item.map) return item.map(match);
    const token = match[1] ?? "";
    const roman: Record<string, number> = { ii: 2, iii: 3, iv: 4, v: 5 };
    if (roman[token]) return roman[token];
    const number = Number(token);
    // A lone one is too common in titles to be treated as a season marker.
    if (Number.isInteger(number) && number >= (item.allowOne ? 1 : 2) && number <= 20) return number;
  }
  return null;
}

export interface AnimeSeasonEvidence {
  sourceMarkers: number[];
  candidateMarkers: number[];
  conflict: boolean;
  ambiguous: boolean;
  partConflict: boolean;
}

function getPartMarkers(anime: AnimeIdentity): number[] {
  const titles = [
    anime.titles.english,
    anime.titles.romaji,
    anime.titles.native,
    ...anime.titles.synonyms,
  ].filter((value): value is string => Boolean(value?.trim()));

  const markers = new Set<number>();
  const patterns = [
    /(?:^|\s)(?:part|cour|часть)\s*[-:#]?\s*(\d{1,2})(?=$|\s)/iu,
    /(?:^|\s)(\d{1,2})(?:st|nd|rd|th)\s*(?:part|cour|часть)(?=$|\s)/iu,
  ];

  for (const title of titles) {
    for (const pattern of patterns) {
      for (const match of title.matchAll(new RegExp(pattern.source, pattern.flags.replace("g", "") + "g"))) {
        const marker = Number(match[1]);
        if (Number.isInteger(marker) && marker >= 1 && marker <= 20) markers.add(marker);
      }
    }
  }
  return [...markers].sort((a, b) => a - b);
}

/** Returns explicit season and part evidence across every known title and synonym. */
export function getAnimeSeasonEvidence(
  first: AnimeIdentity,
  second: AnimeIdentity,
): AnimeSeasonEvidence {
  const collect = (anime: AnimeIdentity) => [...new Set([
    anime.titles.english,
    anime.titles.romaji,
    anime.titles.native,
    ...anime.titles.synonyms,
  ].filter((value): value is string => Boolean(value?.trim()))
    .map(extractSeasonMarker)
    .filter((value): value is number => value !== null))].sort((a, b) => a - b);

  let sourceMarkers = collect(first);
  let candidateMarkers = collect(second);

  // When an unnumbered base title is paired with an explicitly numbered
  // sequel title (for example "Kuroko's Basketball" vs "... 2"), treat the
  // base title as season one. This is deliberately limited to matching
  // seasonless title variants; episode totals are never considered.
  const seasonlessTitles = (anime: AnimeIdentity) => new Set([
    anime.titles.english,
    anime.titles.romaji,
    anime.titles.native,
    ...anime.titles.synonyms,
  ].filter((value): value is string => Boolean(value?.trim()))
    .map(getSeasonlessTitle)
    .filter(Boolean));
  const sharesBaseTitle = [...seasonlessTitles(first)]
    .some((title) => seasonlessTitles(second).has(title));

  if (sharesBaseTitle && sourceMarkers.length === 0 && candidateMarkers.length > 0) {
    sourceMarkers = [1];
  } else if (sharesBaseTitle && candidateMarkers.length === 0 && sourceMarkers.length > 0) {
    candidateMarkers = [1];
  }

  const seasonConflict = sourceMarkers.length > 0 && candidateMarkers.length > 0 &&
    !sourceMarkers.some((marker) => candidateMarkers.includes(marker));
  const sourceParts = getPartMarkers(first);
  const candidateParts = getPartMarkers(second);
  const partConflict = sourceParts.length > 0 && candidateParts.length > 0 &&
    !sourceParts.some((marker) => candidateParts.includes(marker));
  const partAmbiguous = !partConflict && (
    sourceParts.length > 1 ||
    candidateParts.length > 1 ||
    (sourceParts.length === 0) !== (candidateParts.length === 0)
  );
  const conflict = seasonConflict || partConflict;
  const ambiguous = !seasonConflict && (
    sourceMarkers.length > 1 ||
    candidateMarkers.length > 1 ||
    (sourceMarkers.length === 0) !== (candidateMarkers.length === 0) ||
    partAmbiguous
  );

  return { sourceMarkers, candidateMarkers, conflict, ambiguous, partConflict };
}


/**
 * Проверяет противоречия между характеристиками двух аниме.
 */
type ExplicitWorkFormat = "TV" | "OVA" | "ONA" | "MOVIE" | "SPECIAL" | "EPISODE";

const FORMAT_TITLE_PATTERNS: Array<{ format: ExplicitWorkFormat; pattern: RegExp }> = [
  { format: "OVA", pattern: /(?:^|\s)(?:ova|o\\.v\\.a\\.|ова)(?:$|\s)/iu },
  { format: "ONA", pattern: /(?:^|\s)(?:ona|o\\.n\\.a\\.|она)(?:$|\s)/iu },
  { format: "MOVIE", pattern: /(?:^|\s)(?:movie|film|gekijouban|gekijoban|theatrical|фильм|кинофильм)(?:$|\s)/iu },
  { format: "SPECIAL", pattern: /(?:^|\s)(?:special|specials|sp\\.|спешл|спецвыпуск|спецэпизод)(?:$|\s)/iu },
  { format: "EPISODE", pattern: /(?:^|\s)(?:episode|ep)\s*\d{1,3}(?:$|\s)|(?:^|\s)эпизод\s*\d{1,3}(?:$|\s)/iu },
  { format: "TV", pattern: /(?:^|\s)(?:tv\s+series|телесериал)(?:$|\s)/iu },
];

const NON_DISTINCTIVE_TITLE_TOKENS = new Set([
  "tv", "series", "season", "saison", "сезон", "part", "cour", "часть",
  "ova", "ona", "special", "specials", "sp", "movie", "film", "gekijouban",
  "gekijoban", "theatrical", "episode", "ep", "эпизод", "ова", "она",
  "фильм", "кинофильм", "спешл", "спецвыпуск", "спецэпизод",
]);

function getTitleVariants(anime: AnimeIdentity): string[] {
  return [
    anime.titles.english, anime.titles.romaji, anime.titles.native, ...anime.titles.synonyms,
  ].filter((value): value is string => Boolean(value?.trim()));
}

function getTitleWorkFormats(anime: AnimeIdentity): Set<ExplicitWorkFormat> {
  const formats = new Set<ExplicitWorkFormat>();
  for (const title of getTitleVariants(anime)) {
    const normalized = normalizeAnimeTitle(title);
    for (const item of FORMAT_TITLE_PATTERNS) {
      if (item.pattern.test(normalized)) formats.add(item.format);
    }
  }
  return formats;
}

function getExplicitWorkFormats(anime: AnimeIdentity): Set<ExplicitWorkFormat> {
  const formats = new Set<ExplicitWorkFormat>();
  if (anime.format && anime.format !== "UNKNOWN") {
    if (anime.format === "TV" || anime.format === "TV_SHORT") formats.add("TV");
    else if (anime.format === "OVA") formats.add("OVA");
    else if (anime.format === "ONA") formats.add("ONA");
    else if (anime.format === "MOVIE") formats.add("MOVIE");
    else if (anime.format === "SPECIAL" || anime.format === "TV_SPECIAL") formats.add("SPECIAL");
  }
  for (const format of getTitleWorkFormats(anime)) formats.add(format);
  return formats;
}

const NUMBER_WORD_TITLE_TOKENS = new Set([
  "один", "одна", "одно", "одни", "два", "две", "три", "четыре", "пять",
  "шесть", "семь", "восемь", "девять", "десять", "сто",
]);

function getDistinctiveTitleTokens(title: string): Set<string> {
  return new Set(normalizeAnimeTitle(title).split(" ").filter((token) =>
    token.length >= 2 &&
    !NON_DISTINCTIVE_TITLE_TOKENS.has(token) &&
    !NUMBER_WORD_TITLE_TOKENS.has(token) &&
    !/^\d+(?:st|nd|rd|th)?$/.test(token)
  ));
}

function hasDistinctiveSubtitleConflict(first: AnimeIdentity, second: AnimeIdentity): boolean {
  for (const firstTitle of getTitleVariants(first)) {
    const firstNormalized = normalizeAnimeTitle(firstTitle);
    const firstTokens = getDistinctiveTitleTokens(firstTitle);
    for (const secondTitle of getTitleVariants(second)) {
      const secondNormalized = normalizeAnimeTitle(secondTitle);
      if (!firstNormalized || firstNormalized === secondNormalized) continue;
      const secondTokens = getDistinctiveTitleTokens(secondTitle);
      const common = [...firstTokens].filter((token) => secondTokens.has(token));
      const firstOnly = [...firstTokens].filter((token) => !secondTokens.has(token));
      const secondOnly = [...secondTokens].filter((token) => !firstTokens.has(token));
      const overlapRatio = common.length / Math.max(1, Math.min(firstTokens.size, secondTokens.size));
      if (common.length < 2 || overlapRatio < 0.6 || firstOnly.length + secondOnly.length === 0) continue;

      // A one-token spelling variation (e.g. Brotherhood/Broterhood) is not
      // a subtitle. Distinctive suffixes such as Explosion, Born or Crimson
      // Legend remain hard boundaries.
      const unmatched = [...firstOnly, ...secondOnly];
      const typoLike = firstOnly.length === 1 && secondOnly.length === 1 &&
        levenshteinDistance(firstOnly[0]!, secondOnly[0]!) <=
          Math.max(1, Math.floor(Math.max(firstOnly[0]!.length, secondOnly[0]!.length) * 0.25));
      if (typoLike) continue;

      const shortAddedSubtitle = (firstOnly.length === 0 || secondOnly.length === 0) &&
        unmatched.length <= 3;
      if ((firstOnly.length > 0 && secondOnly.length > 0) || shortAddedSubtitle) return true;
    }
  }
  return false;
}

export function getAnimeWorkTypeConflicts(first: AnimeIdentity, second: AnimeIdentity): string[] {
  const conflicts: string[] = [];
  const firstFormats = getExplicitWorkFormats(first);
  const secondFormats = getExplicitWorkFormats(second);
  const hasExplicitTitleFormat = getTitleWorkFormats(first).size > 0 || getTitleWorkFormats(second).size > 0;
  if (hasExplicitTitleFormat && firstFormats.size > 0 && secondFormats.size > 0 &&
      ![...firstFormats].some((format) => secondFormats.has(format))) {
    conflicts.push("Тип произведения различается");
  }
  if (hasDistinctiveSubtitleConflict(first, second)) {
    conflicts.push("Различаются подзаголовки произведений");
  }
  return [...new Set(conflicts)];
}

/** Hard conflicts used to keep incompatible records out of the same merge group. */
export function getAnimeIdentityHardConflicts(first: AnimeIdentity, second: AnimeIdentity): string[] {
  const conflicts = getAnimeWorkTypeConflicts(first, second);
  const firstKnownFormat = Boolean(first.format && first.format !== "UNKNOWN");
  const secondKnownFormat = Boolean(second.format && second.format !== "UNKNOWN");
  if (firstKnownFormat && secondKnownFormat && first.format !== second.format) {
    conflicts.push("Форматы различаются");
  }
  const firstYear = first.year ?? first.seasonYear ?? null;
  const secondYear = second.year ?? second.seasonYear ?? null;
  if (firstYear != null && secondYear != null && firstYear !== secondYear) {
    conflicts.push("Годы выхода различаются");
  }
  const services = new Set([
    ...Object.keys(first.externalIds),
    ...Object.keys(second.externalIds),
  ] as ServiceId[]);
  for (const service of services) {
    const firstId = first.externalIds[service]?.trim();
    const secondId = second.externalIds[service]?.trim();
    if (firstId && secondId && firstId !== secondId) {
      conflicts.push(`Внешние ID различаются: ${service}`);
    }
  }

  const season = getAnimeSeasonEvidence(first, second);
  if (season.partConflict) conflicts.push("Номера частей различаются");
  else if (season.conflict) conflicts.push("Номера сезонов различаются");
  return [...new Set(conflicts)];
}

function getIdentityConflicts(
  first: AnimeIdentity,
  second: AnimeIdentity,
): string[] {
  const conflicts: string[] = [];

  const firstTitles = getTitles(first);
  const secondTitles = getTitles(second);

  if (
    firstTitles.size > 0 &&
    secondTitles.size > 0 &&
    ![...firstTitles].some((title) => secondTitles.has(title))
  ) {
    conflicts.push("Названия различаются");
  }

  if (first.year != null && second.year != null && first.year !== second.year) {
    conflicts.push("Годы выхода различаются");
  }

  if (
    hasKnownFormat(first) &&
    hasKnownFormat(second) &&
    first.format !== second.format
  ) {
    conflicts.push("Форматы различаются");
  }

  conflicts.push(...getAnimeIdentityHardConflicts(first, second));

  // Episode counts are provider-dependent (shorts, recaps, split episodes,
  // alternate cuts). They are metadata, not identity evidence.
  return conflicts;
}

function compareAnime(
  source: AnimeIdentity,
  candidate: AnimeIdentity,
): AnimeMatch | null {
  if (source.id === candidate.id) {
    return null;
  }

  const externalIds = getExternalIdEvidence(source, candidate);
  const identityConflicts = getIdentityConflicts(source, candidate);

  const externalIdConflict = externalIds.conflictingServices.length > 0;

  // Совпавший внешний ID является сильным доказательством,
  // но противоречия в других данных не должны игнорироваться.
  if (externalIds.matchedServices.length > 0) {
    const reasons = [
      `Совпадает внешний ID: ${externalIds.matchedServices.join(", ")}`,
      ...identityConflicts,
    ];

    if (externalIdConflict) {
      reasons.push(
        `Внешние ID различаются: ${externalIds.conflictingServices.join(", ")}`,
      );
    }

    const hasConflicts = identityConflicts.length > 0 || externalIdConflict;

    return {
      anime: candidate,
      confidence: hasConflicts ? "review" : "high",
      score: externalIdConflict ? 60 : hasConflicts ? 70 : 100,
      reasons,
    };
  }

  const sharedTitles = getSharedTitles(source, candidate);
  const titleSimilarity = sharedTitles.length > 0 ? 1 : getTitleSimilarity(source, candidate);

  // Explicit format, season, part or subtitle contradictions are franchise
  // relationships, not duplicate identities.
  if (getAnimeWorkTypeConflicts(source, candidate).length > 0 ||
      getAnimeSeasonEvidence(source, candidate).conflict) return null;

  // Fuzzy title comparison is intentionally narrow. Synopsis and catalogue
  // metadata can strengthen a near-title match, but cannot create one alone.
  if (sharedTitles.length === 0 && titleSimilarity < 0.82) {
    return null;
  }

  let score = sharedTitles.length > 0 ? 65 : 52 + Math.round(titleSimilarity * 20);
  const reasons = sharedTitles.length > 0
    ? ["Совпадает название"]
    : ["Похожие названия", `Сходство названий: ${Math.round(titleSimilarity * 100)}%`];

  const contentEvidence = getSharedContentEvidence(source, candidate);
  if (contentEvidence.length > 0) {
    score += Math.min(10, contentEvidence.length * 4);
    reasons.push(...contentEvidence);
  }

  const yearConflict =
    source.year != null &&
    candidate.year != null &&
    source.year !== candidate.year;

  if (source.year != null && candidate.year != null) {
    if (yearConflict) {
      score -= 30;
      reasons.push("Годы выхода различаются");
    } else {
      score += 15;
      reasons.push("Совпадает год выхода");
    }
  }

  const formatsComparable = hasKnownFormat(source) && hasKnownFormat(candidate);

  const formatConflict =
    formatsComparable && source.format !== candidate.format;

  if (formatsComparable) {
    if (formatConflict) {
      score -= 30;
      reasons.push("Форматы различаются");
    } else {
      score += 10;
      reasons.push("Совпадает формат");
    }
  }

  const seasonEvidence = getAnimeSeasonEvidence(source, candidate);
  if (seasonEvidence.ambiguous) {
    score -= 15;
    reasons.push("Номер сезона подтверждён не для обеих записей");
  } else if (seasonEvidence.sourceMarkers.length > 0 && seasonEvidence.candidateMarkers.length > 0) {
    // Matching season markers compensate for missing year/format metadata,
    // but do not inflate already well-described records.
    if (source.year == null || candidate.year == null || !formatsComparable) {
      score += 15;
      reasons.push("Совпадает номер сезона (+15)");
    } else {
      reasons.push("Совпадает номер сезона");
    }
  }

  if (externalIdConflict) {
    score -= 25;
    reasons.push(
      `Внешние ID различаются: ${externalIds.conflictingServices.join(", ")}`,
    );
  }

  score = Math.max(0, Math.min(99, score));

  const hasConflicts =
    yearConflict || formatConflict || externalIdConflict;

  const hasMissingIdentityEvidence =
    source.year == null ||
    candidate.year == null ||
    !formatsComparable ||
    seasonEvidence.ambiguous;
  const confidence: MatchConfidence =
    !hasConflicts && !hasMissingIdentityEvidence && score >= 90 ? "high" : "review";

  return {
    anime: candidate,
    confidence,
    score,
    reasons,
  };
}

/**
 * Ищет возможные совпадения.
 * Ничего не записывает и не изменяет в базе.
 */
export function findAnimeMatches(
  source: AnimeIdentity,
  candidates: AnimeIdentity[],
): AnimeMatch[] {
  return candidates
    .map((candidate) => compareAnime(source, candidate))
    .filter((match): match is AnimeMatch => match !== null)
    .sort((a, b) => b.score - a.score);
}
