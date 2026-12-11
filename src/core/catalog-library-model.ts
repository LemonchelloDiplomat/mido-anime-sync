/**
 * Domain contract and safe constructors for the catalog / personal-library split.
 *
 * This module is intentionally storage-agnostic. The legacy IndexedDB stores
 * remain authoritative until a separately tested, additive migration is ready.
 */
import type {
  AnimeIdentity,
  AnimeStatus,
  ServiceId,
  SharedAnimeEntryMetadata,
} from "./types.js";

/** Stable Mido-owned identity, independent from any provider's numeric ID. */
export type CatalogAnimeId = string & { readonly __catalogAnimeId: unique symbol };
export type UserLibraryEntryId = string & { readonly __userLibraryEntryId: unique symbol };
export type ProviderEntryId = string & { readonly __providerEntryId: unique symbol };
export type LibraryOwnerId = string & { readonly __libraryOwnerId: unique symbol };

export interface LocalLibraryProfile {
  id: LibraryOwnerId;
  kind: "local";
  createdAt: string;
  updatedAt: string;
}

/**
 * Canonical title metadata. Provider IDs are identifiers/aliases, not the
 * primary key of the catalog record.
 */
export interface CatalogAnimeRecord {
  id: CatalogAnimeId;
  identity: Omit<AnimeIdentity, "id">;
  createdAt: string;
  updatedAt: string;
  metadataSources: CatalogMetadataSource[];
  /** Per-field source and confidence; optional only for pre-provenance sandbox fixtures. */
  metadataProvenance?: CatalogMetadataProvenanceMap;
  /** Links to separately catalogued seasons, remakes and related works. */
  relationIds: string[];
}

export interface CatalogMetadataSource {
  provider: ServiceId;
  externalId: string;
  fetchedAt: string;
  /** Field names that this source actually supplied, not inferred coverage. */
  suppliedFields: string[];
}

export const CATALOG_METADATA_FIELDS = [
  "titles", "year", "format", "episodes", "episodesAired", "durationMinutes",
  "endDate", "season", "seasonYear", "sourceMaterial", "countryOfOrigin",
  "synopsis", "background", "bannerUrl", "genres", "themes", "demographics",
  "tags", "studios", "producers", "licensors", "staff", "ageRating",
  "posterUrl", "averageScore", "startDate", "startDateParts", "endDateParts",
  "releaseStatus",
] as const satisfies readonly Exclude<
  keyof AnimeIdentity,
  "id" | "externalIds" | "providerScores" | "providerMetadata"
>[];

export type CatalogMetadataField = typeof CATALOG_METADATA_FIELDS[number];

export interface CatalogMetadataProvenance {
  /** Legacy records are explicitly marked unverified instead of inventing a provider. */
  origin: "provider" | "legacy_unknown";
  provider: ServiceId | null;
  externalId: string | null;
  fetchedAt: string | null;
  confidence: "verified" | "inferred" | "unknown";
}

export type CatalogMetadataProvenanceMap = Partial<
  Record<CatalogMetadataField, CatalogMetadataProvenance>
>;

const VALID_METADATA_PROVIDERS: readonly ServiceId[] = [
  "myanimelist", "anilist", "shikimori", "animego", "yummyanime", "anixart",
];

function hasCatalogueValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") {
    return Object.values(value as Record<string, unknown>).some((item) =>
      typeof item === "string" ? item.trim().length > 0 :
        Array.isArray(item) ? item.length > 0 :
          item !== null && item !== undefined
    );
  }
  return true;
}

/**
 * Attribute only fields that are actually present in the provider payload.
 * Call this with the normalized provider record, never with a merged catalog
 * identity, otherwise inherited values could be falsely attributed.
 */
export function createProviderMetadataProvenance(
  providerIdentity: Omit<AnimeIdentity, "id">,
  provider: ServiceId,
  externalId: string,
  fetchedAt: string,
  confidence: "verified" | "inferred" = "verified",
): CatalogMetadataProvenanceMap {
  if (!VALID_METADATA_PROVIDERS.includes(provider)) {
    throw new Error("Unknown metadata provider.");
  }
  if (!externalId.trim()) throw new Error("Provider external ID is required.");
  if (!Number.isFinite(Date.parse(fetchedAt))) {
    throw new Error("Metadata fetch timestamp must be a valid date.");
  }

  const result: CatalogMetadataProvenanceMap = {};
  for (const field of CATALOG_METADATA_FIELDS) {
    const value = providerIdentity[field];
    if (!hasCatalogueValue(value)) continue;
    if (field === "titles") {
      const titles = providerIdentity.titles;
      if (!titles.english?.trim() && !titles.romaji?.trim() &&
          !titles.native?.trim() && titles.synonyms.length === 0) continue;
    }
    result[field] = {
      origin: "provider",
      provider,
      externalId: externalId.trim(),
      fetchedAt,
      confidence,
    };
  }
  return result;
}

/**
 * Merge field provenance conservatively. Unknown legacy attribution can be
 * upgraded by a real provider fetch; inferred data can be upgraded by verified
 * data. Verified attribution is immutable by default, preventing a weaker or
 * merely newer provider response from silently taking ownership of a field.
 * A deliberate review flow may name fields in replaceVerifiedFields.
 */
export function mergeCatalogMetadataProvenance(
  existing: CatalogMetadataProvenanceMap | undefined,
  incoming: CatalogMetadataProvenanceMap,
  options: { replaceVerifiedFields?: readonly CatalogMetadataField[] } = {},
): CatalogMetadataProvenanceMap {
  validateCatalogMetadataProvenance(existing ?? {});
  validateCatalogMetadataProvenance(incoming);
  const result: CatalogMetadataProvenanceMap = structuredClone(existing ?? {});
  const explicitReplacements = new Set(options.replaceVerifiedFields ?? []);

  for (const field of CATALOG_METADATA_FIELDS) {
    const next = incoming[field];
    if (!next) continue;
    const current = result[field];
    if (!current || current.origin === "legacy_unknown") {
      result[field] = structuredClone(next);
      continue;
    }
    if (next.origin === "legacy_unknown") continue;
    if (current.confidence === "inferred" && next.confidence === "verified") {
      result[field] = structuredClone(next);
      continue;
    }
    const sameProviderRecord = current.origin === "provider" && next.origin === "provider" &&
      current.provider === next.provider && current.externalId === next.externalId;
    const currentFetchedAt = current.fetchedAt ? Date.parse(current.fetchedAt) : Number.NEGATIVE_INFINITY;
    const nextFetchedAt = next.fetchedAt ? Date.parse(next.fetchedAt) : Number.NEGATIVE_INFINITY;
    if (sameProviderRecord && nextFetchedAt >= currentFetchedAt) {
      result[field] = structuredClone(next);
      continue;
    }
    if (current.confidence === "verified" && next.confidence === "verified" &&
        explicitReplacements.has(field)) {
      result[field] = structuredClone(next);
    }
  }
  return result;
}

/**
 * Apply a validated provider payload to the shared catalog using the same
 * per-field provenance decision as the audit trail. Personal library state is
 * not part of this record and cannot be changed through this function.
 */
export function applyCatalogMetadataEnrichment(
  record: CatalogAnimeRecord,
  incoming: Omit<AnimeIdentity, "id">,
  incomingProvenance: CatalogMetadataProvenanceMap,
  options: {
    now?: string;
    replaceVerifiedFields?: readonly CatalogMetadataField[];
  } = {},
): CatalogAnimeRecord {
  validateCatalogMetadataProvenance(record.metadataProvenance ?? {});
  validateCatalogMetadataProvenance(incomingProvenance);

  const mergedProvenance = mergeCatalogMetadataProvenance(
    record.metadataProvenance,
    incomingProvenance,
    options.replaceVerifiedFields ? { replaceVerifiedFields: options.replaceVerifiedFields } : {},
  );
  const identity = structuredClone(record.identity) as Omit<AnimeIdentity, "id">;
  const acceptedFields: CatalogMetadataField[] = [];

  for (const field of CATALOG_METADATA_FIELDS) {
    const incomingSource = incomingProvenance[field];
    const selectedSource = mergedProvenance[field];
    if (!incomingSource || !selectedSource) continue;

    const nextValue = incoming[field];
    if (!hasCatalogueValue(nextValue)) continue;

    const provenanceSelectedIncoming =
      JSON.stringify(incomingSource) === JSON.stringify(selectedSource);
    const additiveVerifiedArray =
      Array.isArray(nextValue) &&
      incomingSource.origin === "provider" &&
      selectedSource.origin === "provider" &&
      (selectedSource.confidence !== "verified" || incomingSource.confidence === "verified");
    if (!provenanceSelectedIncoming && !additiveVerifiedArray) continue;

    if (field === "titles" && provenanceSelectedIncoming) {
      const previous = identity.titles;
      const next = incoming.titles;
      const primary = { ...previous, ...next };
      const aliases = [
        previous.romaji, previous.english, previous.native,
        ...previous.synonyms, next.romaji, next.english, next.native,
        ...next.synonyms,
      ].filter((value): value is string => Boolean(value?.trim()));
      const primaryKeys = new Set(
        [primary.romaji, primary.english, primary.native]
          .filter((value): value is string => Boolean(value?.trim()))
          .map(value => value.trim().toLocaleLowerCase()),
      );
      primary.synonyms = [...new Set(aliases.map(value => value.trim()))]
        .filter(value => !primaryKeys.has(value.toLocaleLowerCase()));
      identity.titles = primary;
    } else if (Array.isArray(nextValue)) {
      const previous = (identity[field] as unknown[] | undefined) ?? [];
      const keyOf = (value: unknown) => {
        if (value && typeof value === "object" && "name" in value) {
          const item = value as { name: string; externalId?: string | null; role?: string | null };
          return [item.name.trim().toLocaleLowerCase(), item.externalId ?? "", item.role ?? ""].join("|");
        }
        return typeof value === "string" ? value.trim().toLocaleLowerCase() : JSON.stringify(value);
      };
      const values = new Map<string, unknown>();
      for (const value of [...previous, ...nextValue]) values.set(keyOf(value), value);
      Object.assign(identity, { [field]: [...values.values()] });
    } else {
      Object.assign(identity, { [field]: structuredClone(nextValue) });
    }
    acceptedFields.push(field);
  }

  for (const [provider, externalId] of Object.entries(incoming.externalIds)) {
    if (!externalId?.trim()) continue;
    const current = identity.externalIds[provider as ServiceId]?.trim();
    if (current && current !== externalId.trim()) {
      throw new Error(`Conflicting ${provider} ID cannot be overwritten during metadata enrichment.`);
    }
    identity.externalIds[provider as ServiceId] = externalId.trim();
  }

  const sourceGroups = new Map<string, CatalogMetadataSource>();
  for (const field of acceptedFields) {
    const source = incomingProvenance[field]!;
    if (source.origin !== "provider" || !source.provider || !source.externalId || !source.fetchedAt) continue;
    const key = JSON.stringify([source.provider, source.externalId, source.fetchedAt]);
    const group = sourceGroups.get(key) ?? {
      provider: source.provider,
      externalId: source.externalId,
      fetchedAt: source.fetchedAt,
      suppliedFields: [],
    };
    group.suppliedFields.push(field);
    sourceGroups.set(key, group);
  }
  const metadataSources = [...record.metadataSources];
  for (const source of sourceGroups.values()) {
    const existing = metadataSources.find(item =>
      item.provider === source.provider && item.externalId === source.externalId,
    );
    if (existing) {
      existing.fetchedAt = source.fetchedAt;
      existing.suppliedFields = [...new Set([...existing.suppliedFields, ...source.suppliedFields])];
    } else {
      metadataSources.push(source);
    }
  }

  const now = options.now ?? new Date().toISOString();
  return {
    ...structuredClone(record),
    identity,
    metadataProvenance: mergedProvenance,
    metadataSources,
    updatedAt: now,
  };
}

const VALID_SERVICE_IDS: readonly ServiceId[] = [
  "myanimelist", "anilist", "shikimori", "animego", "yummyanime", "anixart",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Reject provenance that could falsely attribute or timestamp catalogue data. */
export function validateCatalogMetadataProvenance(value: unknown): asserts value is CatalogMetadataProvenanceMap {
  if (!isRecord(value)) throw new Error("Catalogue metadata provenance must be an object.");
  for (const [field, raw] of Object.entries(value)) {
    if (!(CATALOG_METADATA_FIELDS as readonly string[]).includes(field) || !isRecord(raw)) {
      throw new Error("Catalogue metadata provenance contains an unknown field or invalid record.");
    }
    if (raw.origin === "legacy_unknown") {
      if (raw.provider !== null || raw.externalId !== null || raw.fetchedAt !== null || raw.confidence !== "unknown") {
        throw new Error("Legacy metadata provenance must remain explicitly unknown.");
      }
      continue;
    }
    if (raw.origin !== "provider" ||
      !VALID_SERVICE_IDS.includes(raw.provider as ServiceId) ||
      typeof raw.externalId !== "string" || !raw.externalId.trim() ||
      (raw.fetchedAt !== null && (typeof raw.fetchedAt !== "string" || !Number.isFinite(Date.parse(raw.fetchedAt)))) ||
      (raw.confidence !== "verified" && raw.confidence !== "inferred")
    ) {
      throw new Error("Provider metadata provenance is incomplete or invalid.");
    }
  }
}

/** Fields present in the legacy row, with unknown source retained explicitly. */
export function createLegacyMetadataProvenance(
  identity: Omit<AnimeIdentity, "id">,
): CatalogMetadataProvenanceMap {
  const provenance: CatalogMetadataProvenanceMap = {};
  for (const field of CATALOG_METADATA_FIELDS) {
    const value = identity[field];
    if (value === undefined || value === null) continue;
    if (typeof value === "string" && value.trim() === "") continue;
    if (Array.isArray(value) && value.length === 0) continue;
    if (field === "titles") {
      const titles = value as AnimeIdentity["titles"];
      if (!titles.english?.trim() && !titles.romaji?.trim() &&
          !titles.native?.trim() && titles.synonyms.length === 0) continue;
    }
    provenance[field] = {
      origin: "legacy_unknown",
      provider: null,
      externalId: null,
      fetchedAt: null,
      confidence: "unknown",
    };
  }
  return provenance;
}

/** User-owned state. No provider token, provider entry ID or remote baseline. */
export interface UserLibraryEntry {
  id: UserLibraryEntryId;
  userId: LibraryOwnerId;
  catalogAnimeId: CatalogAnimeId;
  status: AnimeStatus;
  progress: number;
  score: number | null;
  favorite: boolean;
  sharedMetadata?: SharedAnimeEntryMetadata;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * A provider's own list row. It is not the user's canonical state and must
 * retain source-specific scale, list IDs, timestamps and known/unknown flags.
 */
export interface ProviderLibraryEntry {
  id: ProviderEntryId;
  userId: LibraryOwnerId;
  catalogAnimeId: CatalogAnimeId;
  provider: ServiceId;
  externalId: string;
  providerEntryId?: string | number;
  status: AnimeStatus | null;
  progress: number | null;
  score: number | null;
  favorite: boolean | null;
  updatedAt: string | null;
  fetchedAt: string | null;
  fieldKnowledge: {
    status: boolean;
    progress: boolean;
    score: boolean;
    favorite: boolean;
  };
  providerMetadata: Record<string, unknown>;
}

/** Pending remote removal created when a user removes a title from their Mido library. */
export interface ProviderLibraryDeletionIntent {
  id: string;
  userId: LibraryOwnerId;
  catalogAnimeId: CatalogAnimeId;
  provider: ServiceId;
  externalId: string;
  providerEntryRecordId: ProviderEntryId;
  providerEntryId?: string | number;
  requestedAt: string;
}

/** Last fully reconciled provider state used for three-way synchronization. */
export interface ProviderSyncBaseline {
  userId: LibraryOwnerId;
  catalogAnimeId: CatalogAnimeId;
  provider: ServiceId;
  entry: ProviderLibraryEntry;
  capturedAt: string;
}

function createId(prefix: string): string {
  if (!globalThis.crypto?.randomUUID) {
    throw new Error("Secure random UUID generation is unavailable.");
  }
  return `${prefix}:${globalThis.crypto.randomUUID()}`;
}

/** Create once and persist in app metadata. Do not call for every operation. */
export function createLocalLibraryProfile(now = new Date().toISOString()): LocalLibraryProfile {
  return {
    id: createId("local-user") as LibraryOwnerId,
    kind: "local",
    createdAt: now,
    updatedAt: now,
  };
}

/** Catalog IDs are generated by Mido and never copied from a provider ID. */
export function createCatalogAnimeId(): CatalogAnimeId {
  return createId("mido") as CatalogAnimeId;
}

export function createUserLibraryEntryId(): UserLibraryEntryId {
  return createId("library-entry") as UserLibraryEntryId;
}

export function createProviderEntryId(): ProviderEntryId {
  return createId("provider-entry") as ProviderEntryId;
}

export function createCatalogAnimeRecord(
  identity: Omit<AnimeIdentity, "id">,
  options: {
    id?: CatalogAnimeId;
    now?: string;
    metadataSources?: CatalogMetadataSource[];
    metadataProvenance?: CatalogMetadataProvenanceMap;
    relationIds?: string[];
  } = {},
): CatalogAnimeRecord {
  const now = options.now ?? new Date().toISOString();
  if (options.metadataProvenance) validateCatalogMetadataProvenance(options.metadataProvenance);
  return {
    id: options.id ?? createCatalogAnimeId(),
    identity: structuredClone(identity),
    createdAt: now,
    updatedAt: now,
    metadataSources: structuredClone(options.metadataSources ?? []),
    ...(options.metadataProvenance ? { metadataProvenance: structuredClone(options.metadataProvenance) } : {}),
    relationIds: [...new Set(options.relationIds ?? [])],
  };
}

export interface CreateUserLibraryEntryInput {
  userId: LibraryOwnerId;
  catalogAnimeId: CatalogAnimeId;
  status: AnimeStatus;
  progress?: number;
  score?: number | null;
  favorite?: boolean;
  sharedMetadata?: SharedAnimeEntryMetadata;
  notes?: string;
  id?: UserLibraryEntryId;
  now?: string;
}

export function createUserLibraryEntry(input: CreateUserLibraryEntryInput): UserLibraryEntry {
  const progress = input.progress ?? 0;
  const score = input.score ?? null;
  if (!Number.isInteger(progress) || progress < 0) {
    throw new Error("Library progress must be a non-negative whole number.");
  }
  if (score !== null && (!Number.isFinite(score) || score < 0 || score > 100)) {
    throw new Error("Library score must be between 0 and 100, or null.");
  }
  const now = input.now ?? new Date().toISOString();
  return {
    id: input.id ?? createUserLibraryEntryId(),
    userId: input.userId,
    catalogAnimeId: input.catalogAnimeId,
    status: input.status,
    progress,
    score,
    favorite: input.favorite ?? false,
    ...(input.sharedMetadata ? { sharedMetadata: structuredClone(input.sharedMetadata) } : {}),
    ...(input.notes !== undefined ? { notes: input.notes } : {}),
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Provider rows retain unknowns explicitly. A missing value must be null with
 * fieldKnowledge=false, never silently coerced to zero/false.
 */
export function createProviderLibraryEntry(
  input: ProviderLibraryEntry,
): ProviderLibraryEntry {
  for (const field of ["status", "progress", "score", "favorite"] as const) {
    if (typeof input.fieldKnowledge[field] !== "boolean") {
      throw new Error(`Provider field knowledge is required for ${field}.`);
    }
    if (!input.fieldKnowledge[field] && input[field] !== null) {
      throw new Error(`Unknown provider field ${field} must be null.`);
    }
  }
  return structuredClone(input);
}

/**
 * Non-negotiable domain rules:
 * - catalog rows can exist without a UserLibraryEntry;
 * - deleting a UserLibraryEntry does not delete CatalogAnimeRecord;
 * - provider rows/baselines are separate from user-owned values;
 * - unknown provider fields never overwrite known user values;
 * - cross-provider identity requires exact IDs or explicit user confirmation;
 * - catalog metadata updates never mutate status/progress/score/favorite.
 */
