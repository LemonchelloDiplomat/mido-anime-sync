/**
 * Target domain contract for the catalog / personal-library separation.
 *
 * IMPORTANT: this module is an architecture boundary only. The current
 * IndexedDB repository still persists AnimeIdentity + AnimeListEntry +
 * AnimeSourceEntry using schemaVersion 4. Do not use these types to write
 * records or start a migration until the migration plan is implemented.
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

/** User-owned state. No provider token, provider entry ID or remote baseline. */
export interface UserLibraryEntry {
  id: UserLibraryEntryId;
  userId: string;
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
  userId: string;
  catalogAnimeId: CatalogAnimeId;
  provider: ServiceId;
  externalId: string;
  providerEntryId?: string | number;
  status: AnimeStatus | null;
  progress: number | null;
  score: number | null;
  favorite: boolean | null;
  updatedAt: string | null;
  fetchedAt: string;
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
  userId: string;
  catalogAnimeId: CatalogAnimeId;
  provider: ServiceId;
  entry: ProviderLibraryEntry;
  capturedAt: string;
}

/**
 * Non-negotiable domain rules for the future repository implementation:
 * - catalog rows can exist without a UserLibraryEntry;
 * - deleting a UserLibraryEntry does not delete CatalogAnimeRecord;
 * - provider rows/baselines are separate from user-owned values;
 * - unknown provider fields never overwrite known user values;
 * - cross-provider identity requires exact IDs or explicit user confirmation;
 * - catalog metadata updates never mutate status/progress/score/favorite.
 */
