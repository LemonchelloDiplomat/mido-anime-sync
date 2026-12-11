import type { AnimeIdentity, AnimeProviderScore, ServiceId } from "./types.js";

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

const ARRAY_FIELDS = ["genres", "themes", "demographics"] as const;
const NAMED_FIELDS = ["studios", "producers", "licensors", "staff"] as const;
const STRUCTURED_FIELDS = new Set([
  "id", "titles", "externalIds", ...ARRAY_FIELDS, "tags", ...NAMED_FIELDS,
  "providerScores", "providerMetadata",
]);

function mergeNonNullRecord<T extends object>(
  fallback: T | undefined,
  preferred: T | undefined,
): T {
  const fallbackRecord = (fallback ?? {}) as Record<string, unknown>;
  const result: Record<string, unknown> = { ...fallbackRecord, ...((preferred ?? {}) as Record<string, unknown>) };
  for (const [key, value] of Object.entries(result)) {
    if (value === null || value === undefined) {
      const fallbackValue = fallbackRecord[key];
      if (fallbackValue !== null && fallbackValue !== undefined) result[key] = fallbackValue;
    }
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

  // Null is common in partial catalog responses. Preserve a known scalar value
  // rather than interpreting an unavailable field as an explicit deletion.
  const mergedRecord = merged as unknown as Record<string, unknown>;
  const preferredRecord = preferred as unknown as Record<string, unknown>;
  const fallbackRecord = fallback as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(existing), ...Object.keys(incoming)])) {
    if (STRUCTURED_FIELDS.has(key)) continue;
    const value = preferredRecord[key];
    if ((value === null || value === undefined) &&
      fallbackRecord[key] !== null && fallbackRecord[key] !== undefined) {
      mergedRecord[key] = fallbackRecord[key];
    }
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

  const preferredTitles = preferIncoming ? incoming.titles : existing.titles;
  const fallbackTitles = preferIncoming ? existing.titles : incoming.titles;
  const primaryTitles = {
    ...fallbackTitles,
    ...preferredTitles,
  };
  // Do not lose translated title variants when a provider fills a primary
  // title slot already occupied by a local-language title. Keep every primary
  // title from both records in the alias set so later imports/searches can use
  // Russian, romaji, English and native-script names interchangeably.
  const titleAliases = [
    existing.titles.romaji,
    existing.titles.english,
    existing.titles.native,
    incoming.titles.romaji,
    incoming.titles.english,
    incoming.titles.native,
    ...(existing.titles.synonyms ?? []),
    ...(incoming.titles.synonyms ?? []),
  ].map((value) => value?.trim()).filter((value): value is string => Boolean(value));
  const aliasKeys = new Set<string>();
  const synonyms = titleAliases.filter((value) => {
    const key = value.normalize("NFKC").toLocaleLowerCase().replace(/\\s+/gu, " ").trim();
    if (!key || [primaryTitles.romaji, primaryTitles.english, primaryTitles.native]
      .some((primary) => primary?.normalize("NFKC").toLocaleLowerCase().replace(/\\s+/gu, " ").trim() === key) ||
      aliasKeys.has(key)) return false;
    aliasKeys.add(key);
    return true;
  });
  merged.titles = { ...primaryTitles, synonyms };
  merged.externalIds = { ...incoming.externalIds, ...existing.externalIds };

  const scoreProviders = new Set<ServiceId>([
    ...Object.keys(existing.providerScores ?? {}) as ServiceId[],
    ...Object.keys(incoming.providerScores ?? {}) as ServiceId[],
  ]);
  if (scoreProviders.size) {
    merged.providerScores = {};
    for (const provider of scoreProviders) {
      const preferredMetrics = preferIncoming ? incoming.providerScores?.[provider] : existing.providerScores?.[provider];
      const fallbackMetrics = preferIncoming ? existing.providerScores?.[provider] : incoming.providerScores?.[provider];
      merged.providerScores[provider] = mergeNonNullRecord(fallbackMetrics, preferredMetrics);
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
  if (typeof anime.averageScore === "number" && Number.isFinite(anime.averageScore)) {
    return Math.max(0, Math.min(10, anime.averageScore));
  }

  const priority: ServiceId[] = [
    "anilist", "myanimelist", "shikimori", "anixart", "animego", "yummyanime",
  ];
  for (const provider of priority) {
    const metric = anime.providerScores?.[provider]?.averageScore;
    if (metric && Number.isFinite(metric.normalizedValue)) {
      return Math.max(0, Math.min(10, metric.normalizedValue / 10));
    }
  }
  return null;
}
