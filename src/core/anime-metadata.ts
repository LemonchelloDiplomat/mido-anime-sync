import type { AnimeCharacter, AnimeIdentity, AnimeProviderScore, ServiceId } from "./types.js";
import { getIdentityExternalIds } from "./catalog-identity.js";

function mergeStringArrays(fallback?: string[], preferred?: string[]): string[] {
  return [...new Set([...(fallback ?? []), ...(preferred ?? [])]
    .map((value) => value.trim())
    .filter(Boolean))];
}

export function createAnimeProviderScore(
  value: number,
  scale: number,
  options: Pick<AnimeProviderScore, "kind" | "voteCount" | "updatedAt"> = {},
): AnimeProviderScore {
  if (!Number.isFinite(value) || !Number.isFinite(scale) || scale <= 0 || value < 0 || value > scale) {
    throw new Error("Invalid provider score or score scale.");
  }
  return {
    value,
    scale,
    normalizedValue: Math.round((value / scale) * 10000) / 100,
    ...options,
  };
}

function isPositiveScoreMetric(value: unknown): value is { value: number; normalizedValue: number } {
  if (!value || typeof value !== "object") return false;
  const metric = value as Record<string, unknown>;
  return typeof metric.value === "number" && Number.isFinite(metric.value) && metric.value > 0 &&
    typeof metric.normalizedValue === "number" && Number.isFinite(metric.normalizedValue) && metric.normalizedValue > 0;
}

function mergeTitles(
  fallback: AnimeIdentity["titles"] | undefined,
  preferred: AnimeIdentity["titles"] | undefined,
): AnimeIdentity["titles"] {
  const result: AnimeIdentity["titles"] = {
    ...(fallback ?? { synonyms: [] }),
    ...(preferred ?? {}),
    synonyms: mergeStringArrays(fallback?.synonyms, preferred?.synonyms),
  };
  for (const key of ["romaji", "english", "native", "russian"] as const) {
    const preferredValue = preferred?.[key]?.trim();
    const fallbackValue = fallback?.[key]?.trim();
    if (preferredValue) result[key] = preferredValue;
    else if (fallbackValue) result[key] = fallbackValue;
    else delete result[key];
  }
  return result;
}

function mergeExternalIds(
  fallback: AnimeIdentity["externalIds"] | undefined,
  preferred: AnimeIdentity["externalIds"] | undefined,
): AnimeIdentity["externalIds"] {
  const result: AnimeIdentity["externalIds"] = {};
  for (const service of ["myanimelist", "anilist", "shikimori", "anixart", "animego", "yummyanime"] as const) {
    const preferredId = preferred?.[service]?.trim();
    const fallbackId = fallback?.[service]?.trim();
    if (preferredId) result[service] = preferredId;
    else if (fallbackId) result[service] = fallbackId;
  }
  return result;
}

function mergeProviderScoreMetrics(
  fallback: Record<string, unknown> | undefined,
  preferred: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const result = mergeNonNullRecord(fallback, preferred);
  for (const key of ["averageScore", "meanScore"] as const) {
    const metric = result[key];
    if (metric === null || metric === undefined || isPositiveScoreMetric(metric)) continue;
    const fallbackMetric = fallback?.[key];
    if (isPositiveScoreMetric(fallbackMetric)) result[key] = fallbackMetric;
    else delete result[key];
  }
  return result;
}

const ARRAY_FIELDS = ["genres", "themes", "demographics"] as const;
const NAMED_FIELDS = ["studios", "producers", "licensors", "staff"] as const;
const STRUCTURED_FIELDS = new Set([
  "id", "titles", "externalIds", ...ARRAY_FIELDS, "tags", ...NAMED_FIELDS,
  "providerScores", "providerMetadata", "posterUrl", "posterSource", "characters",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function mergeNonNullRecord<T extends object>(
  fallback: T | undefined,
  preferred: T | undefined,
): T {
  const fallbackRecord = (fallback ?? {}) as Record<string, unknown>;
  const preferredRecord = (preferred ?? {}) as Record<string, unknown>;
  const result: Record<string, unknown> = { ...fallbackRecord };

  for (const [key, value] of Object.entries(preferredRecord)) {
    const fallbackValue = fallbackRecord[key];
    if (value === null || value === undefined) {
      if (fallbackValue === null || fallbackValue === undefined) result[key] = value;
      continue;
    }
    // Provider payloads can contain nested objects. A partial refresh must not
    // discard sibling fields from the same provider's previously stored data.
    result[key] = isPlainRecord(value) && isPlainRecord(fallbackValue)
      ? mergeNonNullRecord(fallbackValue, value)
      : value;
  }

  return result as T;
}

/**
 * Merge metadata without collapsing provider-native ratings or source payloads.
 * Incoming non-null scalar fields win by default; null/undefined values are
 * treated as missing so incomplete provider responses cannot erase known data.
 * Set preferIncoming=false when the existing library record must remain authoritative.
 */
export function mergeAnimeMetadata(
  existing: AnimeIdentity,
  incoming: AnimeIdentity,
  options: { preferIncoming?: boolean } = {},
): AnimeIdentity {
  const preferIncoming = options.preferIncoming ?? true;
  const preferred = preferIncoming ? incoming : existing;
  const fallback = preferIncoming ? existing : incoming;
  const merged = { ...fallback, ...preferred, id: existing.id };

  // Keep the poster URL and its provenance together. If the preferred record
  // supplies the same URL without provenance, retain provenance from the
  // matching fallback URL rather than attaching a source to a different image.
  const preferredPoster = typeof preferred.posterUrl === "string" && preferred.posterUrl.trim()
    ? preferred.posterUrl
    : null;
  const fallbackPoster = typeof fallback.posterUrl === "string" && fallback.posterUrl.trim()
    ? fallback.posterUrl
    : null;
  const posterOwner = preferredPoster ? preferred : fallbackPoster ? fallback : null;
  const selectedPoster = preferredPoster ?? fallbackPoster;
  const matchingPosterSource = preferredPoster && fallbackPoster === preferredPoster
    ? fallback.posterSource
    : null;
  merged.posterUrl = selectedPoster;
  merged.posterSource = posterOwner?.posterSource?.trim() || matchingPosterSource?.trim() || null;

  // Null is common in partial catalog responses. Preserve a known scalar value
  // rather than interpreting an unavailable field as an explicit deletion.
  const mergedRecord = merged as unknown as Record<string, unknown>;
  const preferredRecord = preferred as unknown as Record<string, unknown>;
  const fallbackRecord = fallback as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(existing), ...Object.keys(incoming)])) {
    if (STRUCTURED_FIELDS.has(key)) continue;
    const value = preferredRecord[key];
    const isMissing = (candidate: unknown): boolean =>
      candidate === null || candidate === undefined ||
      (typeof candidate === "string" && candidate.trim().length === 0) ||
      (key === "format" && candidate === "UNKNOWN") ||
      ((key === "year" || key === "episodes" || key === "durationMinutes" || key === "seasonYear" || key === "averageScore") &&
        typeof candidate === "number" && (!Number.isFinite(candidate) || candidate <= 0));
    if (!isMissing(value)) continue;
    const fallbackValue = fallbackRecord[key];
    if (!isMissing(fallbackValue)) mergedRecord[key] = fallbackValue;
    else if (key === "format") mergedRecord[key] = "UNKNOWN";
    else if (key !== "id") mergedRecord[key] = null;
  }

  // Anime catalog averages are positive when rated. A zero value represents an
  // unavailable/unrated score and must not surface as a real 0/10 rating.
  if (typeof merged.averageScore === "number" && (!Number.isFinite(merged.averageScore) || merged.averageScore <= 0)) {
    merged.averageScore = typeof fallback.averageScore === "number" && Number.isFinite(fallback.averageScore) && fallback.averageScore > 0
      ? fallback.averageScore
      : null;
  }

  for (const field of ARRAY_FIELDS) {
    const values = [...new Set([...(existing[field] ?? []), ...(incoming[field] ?? [])])];
    if (values.length) Object.assign(merged, { [field]: values });
  }

  const preferredOrder = preferIncoming ? [existing, incoming] : [incoming, existing];
  const mergedTags = new Map<string, NonNullable<AnimeIdentity["tags"]>[number]>();
  for (const record of preferredOrder) {
    for (const tag of record.tags ?? []) {
      const key = [tag.name.trim().toLocaleLowerCase(), tag.category ?? ""].join("|");
      mergedTags.set(key, tag);
    }
  }
  if (mergedTags.size) merged.tags = [...mergedTags.values()];

  const mergeNamed = <T extends { name: string; externalId?: string | null; role?: string | null; language?: string | null }>(
    records: Array<T[] | undefined>,
  ): T[] => {
    const values = new Map<string, T>();
    for (const items of records) {
      for (const item of items ?? []) {
        const key = [item.name.trim().toLocaleLowerCase(), item.externalId ?? "", item.role ?? "", item.language ?? ""].join("|");
        values.set(key, item);
      }
    }
    return [...values.values()];
  };
  for (const field of NAMED_FIELDS) {
    const values = mergeNamed(preferredOrder.map((record) => record[field]));
    if (values.length) Object.assign(merged, { [field]: values });
  }

  const mergedCharacters = new Map<string, AnimeCharacter>();
  for (const record of preferredOrder) {
    for (const character of record.characters ?? []) {
      const externalId = character.externalId?.trim();
      const key = externalId
        ? `id:${externalId}`
        : `name:${character.name.trim().toLocaleLowerCase()}`;
      const previous = mergedCharacters.get(key);
      mergedCharacters.set(key, {
        ...(previous ?? {}),
        ...character,
        name: character.name.trim() || previous?.name || "",
        voiceActors: mergeNamed([
          previous?.voiceActors,
          character.voiceActors,
        ]),
      });
    }
  }
  if (mergedCharacters.size) merged.characters = [...mergedCharacters.values()];

  merged.titles = mergeTitles(fallback.titles, preferred.titles);
  merged.externalIds = mergeExternalIds(fallback.externalIds, preferred.externalIds);

  const scoreProviders = new Set<ServiceId>([
    ...Object.keys(existing.providerScores ?? {}) as ServiceId[],
    ...Object.keys(incoming.providerScores ?? {}) as ServiceId[],
  ]);
  if (scoreProviders.size) {
    merged.providerScores = {};
    for (const provider of scoreProviders) {
      const preferredMetrics = preferIncoming ? incoming.providerScores?.[provider] : existing.providerScores?.[provider];
      const fallbackMetrics = preferIncoming ? existing.providerScores?.[provider] : incoming.providerScores?.[provider];
      const mergedMetrics = mergeProviderScoreMetrics(
        fallbackMetrics as Record<string, unknown> | undefined,
        preferredMetrics as Record<string, unknown> | undefined,
      );
      if (Object.keys(mergedMetrics).length > 0) {
        merged.providerScores[provider] = mergedMetrics as NonNullable<NonNullable<AnimeIdentity["providerScores"]>[ServiceId]>;
      } else {
        delete merged.providerScores[provider];
      }
    }
  }

  const metadataProviders = new Set<ServiceId>([
    ...Object.keys(existing.providerMetadata ?? {}) as ServiceId[],
    ...Object.keys(incoming.providerMetadata ?? {}) as ServiceId[],
  ]);
  if (metadataProviders.size) {
    merged.providerMetadata = {};
    for (const provider of metadataProviders) {
      const preferredPayload = preferIncoming ? incoming.providerMetadata?.[provider] : existing.providerMetadata?.[provider];
      const fallbackPayload = preferIncoming ? existing.providerMetadata?.[provider] : incoming.providerMetadata?.[provider];
      merged.providerMetadata[provider] = mergeNonNullRecord(fallbackPayload, preferredPayload);
    }
  }

  return merged;
}

/**
 * Return a poster-friendly score on the app's 0-10 scale.
 * Prefer the shared catalog score; if absent, use a provider average converted
 * from its native scale through normalizedValue (0-100).
 */
export function getAnimePosterScore(anime: AnimeIdentity): number | null {
  if (typeof anime.averageScore === "number" && Number.isFinite(anime.averageScore) && anime.averageScore > 0) {
    return Math.max(0, Math.min(10, anime.averageScore));
  }

  const priority: ServiceId[] = [
    "anilist", "myanimelist", "shikimori", "anixart", "animego", "yummyanime",
  ];
  for (const provider of priority) {
    const metric = anime.providerScores?.[provider]?.averageScore;
    if (metric && Number.isFinite(metric.normalizedValue) && metric.normalizedValue > 0 && metric.value > 0) {
      return Math.max(0, Math.min(10, metric.normalizedValue / 10));
    }
  }
  return null;
}


/** Select the best canonical display title for the active interface language. */
export function getAnimeTitleForLocale(
  anime: AnimeIdentity,
  locale: "ru" | "en" | "ja",
): string {
  const titles = anime.titles;
  const preferred = locale === "ru"
    ? [titles.russian, titles.english, titles.romaji, titles.native]
    : locale === "ja"
      ? [titles.native, titles.romaji, titles.english, titles.russian]
      : [titles.english, titles.romaji, titles.russian, titles.native];
  const available = [...preferred, ...titles.synonyms];
  return available.find((value) => typeof value === "string" && value.trim())?.trim() ??
    (locale === "ja" ? "タイトルなし" : locale === "en" ? "Untitled" : "Без названия");
}

/**
 * Merges a legacy/provider-only duplicate into a canonical Mido identity.
 * The primary record always keeps its ID and known values; secondary metadata
 * only fills gaps. Conflicting IDs are rejected instead of silently overwritten.
 */
export function mergeDuplicateAnime(
  primary: AnimeIdentity,
  secondary: AnimeIdentity,
): AnimeIdentity {
  if (!primary.id.startsWith("mido:")) {
    throw new Error("Primary anime record must use a canonical mido: ID.");
  }
  if (primary.id === secondary.id) {
    throw new Error("Cannot merge an anime record into itself.");
  }

  const primaryIds = getIdentityExternalIds(primary);
  const secondaryIds = getIdentityExternalIds(secondary);
  for (const service of new Set([
    ...Object.keys(primaryIds),
    ...Object.keys(secondaryIds),
  ] as ServiceId[])) {
    const primaryId = primaryIds[service]?.trim();
    const secondaryId = secondaryIds[service]?.trim();
    if (primaryId && secondaryId && primaryId !== secondaryId) {
      throw new Error(`External ID conflict for ${service}: ${primaryId} vs ${secondaryId}`);
    }
  }

  const secondaryWithLegacyId: AnimeIdentity = {
    ...secondary,
    externalIds: { ...secondary.externalIds },
  };
  for (const [service, externalId] of Object.entries(secondaryIds)) {
    if (!secondaryWithLegacyId.externalIds[service as ServiceId]) {
      secondaryWithLegacyId.externalIds[service as ServiceId] = externalId;
    }
  }

  return mergeAnimeMetadata(primary, secondaryWithLegacyId, { preferIncoming: false });
}

