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

export type CatalogMetadataField = Exclude<
  keyof AnimeIdentity,
  "id" | "externalIds" | "providerScores" | "providerMetadata"
>;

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

/** Fields present in the legacy row, with unknown source retained explicitly. */
export function createLegacyMetadataProvenance(
  identity: Omit<AnimeIdentity, "id">,
): CatalogMetadataProvenanceMap {
  const fields: CatalogMetadataField[] = [
    "titles", "year", "format", "episodes", "episodesAired", "durationMinutes",
    "endDate", "season", "seasonYear", "sourceMaterial", "countryOfOrigin",
    "synopsis", "background", "bannerUrl", "genres", "themes", "demographics",
    "tags", "studios", "producers", "licensors", "staff", "ageRating",
    "posterUrl", "averageScore", "startDate", "startDateParts", "endDateParts",
    "releaseStatus",
  ];
  const provenance: CatalogMetadataProvenanceMap = {};
  for (const field of fields) {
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
    relationIds?: string[];
  } = {},
): CatalogAnimeRecord {
  const now = options.now ?? new Date().toISOString();
  return {
    id: options.id ?? createCatalogAnimeId(),
    identity: structuredClone(identity),
    createdAt: now,
    updatedAt: now,
    metadataSources: structuredClone(options.metadataSources ?? []),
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
