import type {
  AnimeIdentity,
  AnimeListEntry,
  AnimeRelation,
  AnimeSourceEntry,
  ConflictResolution,
  ServiceId,
  SyncDeletionIntent,
} from "../core/types.js";
import {
  analyzeLegacyMigration,
  type LegacyMigrationInput,
} from "./legacy-migration-preflight.js";
import {
  createLegacyMetadataProvenance,
  type CatalogAnimeRecord,
  CatalogAnimeId,
  LibraryOwnerId,
  ProviderLibraryEntry,
  ProviderEntryId,
  UserLibraryEntry,
  UserLibraryEntryId,
} from "../core/catalog-library-model.js";

const ID_NAMESPACE = "mido-anime-sync:legacy-v4:migration-1";

async function stableUuid(kind: string, legacyKey: string): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Web Crypto is required to create stable migration IDs.");
  }
  const bytes = new TextEncoder().encode(`${ID_NAMESPACE}:${kind}:${legacyKey}`);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(digest.slice(0, 16), (value) => value.toString(16).padStart(2, "0")).join("");
  const uuidChars = hex.split("");
  uuidChars[12] = "8";
  uuidChars[16] = ((parseInt(uuidChars[16]!, 16) & 0x3) | 0x8).toString(16);
  const finalHex = uuidChars.join("");
  return `${finalHex.slice(0, 8)}-${finalHex.slice(8, 12)}-${finalHex.slice(12, 16)}-${finalHex.slice(16, 20)}-${finalHex.slice(20)}`;
}

function identityWithoutId(anime: AnimeIdentity): Omit<AnimeIdentity, "id"> {
  const { id: _legacyId, ...identity } = anime;
  return structuredClone(identity);
}

function known(entry: AnimeSourceEntry, field: "status" | "progress" | "score" | "favorite"): boolean {
  // Migration is conservative: a field is known only when the legacy row explicitly says so.
  return entry.sourceMetadata?.[`${field}Known`] === true;
}

export interface LegacyMigrationPlan {
  schemaVersion: 1;
  migrationNamespace: string;
  migratedAt: string;
  ownerId: LibraryOwnerId;
  catalog: CatalogAnimeRecord[];
  libraryEntries: UserLibraryEntry[];
  providerEntries: ProviderLibraryEntry[];
  relations: Array<Omit<AnimeRelation, "sourceAnimeId" | "targetAnimeId"> & {
    sourceCatalogAnimeId: CatalogAnimeId;
    targetCatalogAnimeId: CatalogAnimeId;
  }>;
  conflictResolutions: Array<Omit<ConflictResolution, "animeId"> & { catalogAnimeId: CatalogAnimeId }>;
  /** Rows without a provider identity and legacy local source rows are retained verbatim for audit/manual handling. */
  preserved: {
    localSourceEntries: AnimeSourceEntry[];
    unresolvedProviderEntries: AnimeSourceEntry[];
    deletionIntents: SyncDeletionIntent[];
    otherStores: Record<string, unknown[]>;
  };
  counts: {
    legacyAnime: number;
    catalog: number;
    legacyAggregateEntries: number;
    libraryEntries: number;
    legacyProviderEntries: number;
    providerEntries: number;
    localSourceEntriesPreserved: number;
    unresolvedProviderEntriesPreserved: number;
    relations: number;
    conflictResolutions: number;
    deletionIntentsPreserved: number;
  };
}

export interface BuildLegacyMigrationPlanInput extends LegacyMigrationInput {
  migratedAt: string;
  preservedStores?: Record<string, unknown[]>;
}

/**
 * Pure, deterministic transformation. It only builds an in-memory plan.
 * It never opens IndexedDB and never writes to any store.
 */
export async function buildLegacyMigrationPlan(
  input: BuildLegacyMigrationPlanInput,
): Promise<LegacyMigrationPlan> {
  const preflight = analyzeLegacyMigration(input);
  if (preflight.status !== "ready_for_mapping") {
    const details = preflight.issues
      .filter(issue => issue.severity === "blocking")
      .map(issue => `${issue.code}: ${issue.message}`)
      .join("; ");
    throw new Error(
      `Migration mapping blocked by ${preflight.blockingIssueCount} blocking preflight issue(s): ${details}`,
    );
  }
  if (!Number.isFinite(Date.parse(input.migratedAt))) {
    throw new Error("A valid migration timestamp is required.");
  }

  const ownerId = `local-user:${await stableUuid("owner", "primary")}` as LibraryOwnerId;
  const catalogIdByLegacyId = new Map<string, CatalogAnimeId>();
  for (const anime of input.anime) {
    catalogIdByLegacyId.set(
      anime.id,
      `mido:${await stableUuid("catalog", anime.id)}` as CatalogAnimeId,
    );
  }

  // The legacy aggregate may hold a provider ID only on its source row.
  // Promote that exact identity alias into the catalog record so the new
  // catalog can resolve the provider entry without relying on row-local data.
  // Never overwrite a conflicting alias: that is an ambiguous migration.
  const catalogIdentities = new Map<string, Omit<AnimeIdentity, "id">>();
  for (const anime of input.anime) {
    const identity = identityWithoutId(anime);
    for (const entry of input.sourceEntries) {
      if (entry.animeId !== anime.id || entry.source === "local") continue;
      const provider = entry.source as ServiceId;
      const rowExternalId = entry.sourceMetadata?.externalId;
      if (typeof rowExternalId !== "string" || !rowExternalId.trim()) continue;
      const normalizedRowId = rowExternalId.trim();
      const existingId = identity.externalIds[provider]?.trim();
      if (existingId && existingId !== normalizedRowId) {
        throw new Error(
          `Migration has conflicting ${provider} IDs for legacy anime "${anime.id}": "${existingId}" vs "${normalizedRowId}".`,
        );
      }
      if (!existingId) identity.externalIds[provider] = normalizedRowId;
    }
    catalogIdentities.set(anime.id, identity);
  }

  const catalog: CatalogAnimeRecord[] = input.anime.map((anime) => {
    const identity = catalogIdentities.get(anime.id)!;
    return {
      id: catalogIdByLegacyId.get(anime.id)!,
      identity,
      createdAt: input.migratedAt,
      updatedAt: input.migratedAt,
      metadataSources: [],
      // IDs recovered from source rows are identity aliases, not evidence
      // that those rows supplied catalogue metadata.
      metadataProvenance: createLegacyMetadataProvenance(identity),
      relationIds: (input.animeRelations ?? [])
        .filter((relation) => relation.sourceAnimeId === anime.id || relation.targetAnimeId === anime.id)
        .map((relation) => relation.id),
    };
  });

  // Legacy entries are the canonical aggregate, not a subset of sourceEntries.
  const libraryEntries: UserLibraryEntry[] = await Promise.all(input.entries.map(async (entry) => ({
    id: `library-entry:${await stableUuid("library-entry", entry.animeId)}` as UserLibraryEntryId,
    userId: ownerId,
    catalogAnimeId: catalogIdByLegacyId.get(entry.animeId)!,
    status: entry.status,
    progress: entry.progress,
    score: entry.score,
    favorite: entry.favorite,
    ...(entry.sharedMetadata ? { sharedMetadata: structuredClone(entry.sharedMetadata) } : {}),
    createdAt: input.migratedAt,
    updatedAt: entry.updatedAt,
  })));

  const localSourceEntries = input.sourceEntries.filter((entry) => entry.source === "local");
  const unresolvedProviderEntries: AnimeSourceEntry[] = [];
  const providerRows = input.sourceEntries.filter((entry) => entry.source !== "local");
  const providerEntries: ProviderLibraryEntry[] = [];

  for (const entry of providerRows) {
    const provider = entry.source as ServiceId;
    const identity = input.anime.find((anime) => anime.id === entry.animeId)!;
    const externalIdValue = identity.externalIds[provider] ?? entry.sourceMetadata?.externalId;
    if (typeof externalIdValue !== "string" || !externalIdValue.trim()) {
      unresolvedProviderEntries.push(structuredClone(entry));
      continue;
    }
    const fieldKnowledge = {
      status: known(entry, "status"),
      progress: known(entry, "progress"),
      score: known(entry, "score"),
      favorite: known(entry, "favorite"),
    };
    const rawProviderEntryId = entry.sourceMetadata?.providerEntryId;
    const providerEntryId = typeof rawProviderEntryId === "string" || typeof rawProviderEntryId === "number"
      ? rawProviderEntryId
      : undefined;
    providerEntries.push({
      ...(providerEntryId !== undefined ? { providerEntryId } : {}),
      id: `provider-entry:${await stableUuid("provider-entry", JSON.stringify([entry.animeId, entry.source]))}` as ProviderEntryId,
      userId: ownerId,
      catalogAnimeId: catalogIdByLegacyId.get(entry.animeId)!,
      provider,
      externalId: externalIdValue.trim(),
      status: fieldKnowledge.status ? entry.status : null,
      progress: fieldKnowledge.progress ? entry.progress : null,
      score: fieldKnowledge.score ? entry.score : null,
      favorite: fieldKnowledge.favorite ? entry.favorite : null,
      updatedAt: entry.updatedAt || null,
      // Legacy updatedAt is not a fetch timestamp. Unknown stays unknown.
      fetchedAt: null,
      fieldKnowledge,
      providerMetadata: structuredClone(entry.sourceMetadata ?? {}),
    });
  }

  const relations = (input.animeRelations ?? [])
    .filter((relation) => catalogIdByLegacyId.has(relation.sourceAnimeId) && catalogIdByLegacyId.has(relation.targetAnimeId))
    .map(({ sourceAnimeId, targetAnimeId, ...relation }) => ({
      ...structuredClone(relation),
      sourceCatalogAnimeId: catalogIdByLegacyId.get(sourceAnimeId)!,
      targetCatalogAnimeId: catalogIdByLegacyId.get(targetAnimeId)!,
    }));

  const conflictResolutions = (input.conflictResolutions ?? [])
    .filter((resolution) => catalogIdByLegacyId.has(resolution.animeId))
    .map(({ animeId, ...resolution }) => ({
      ...structuredClone(resolution),
      catalogAnimeId: catalogIdByLegacyId.get(animeId)!,
    }));

  return {
    schemaVersion: 1,
    migrationNamespace: ID_NAMESPACE,
    migratedAt: input.migratedAt,
    ownerId,
    catalog,
    libraryEntries,
    providerEntries,
    relations,
    conflictResolutions,
    preserved: {
      localSourceEntries: structuredClone(localSourceEntries),
      unresolvedProviderEntries,
      deletionIntents: structuredClone(input.deletionIntents ?? []),
      otherStores: structuredClone(input.preservedStores ?? {}),
    },
    counts: {
      legacyAnime: input.anime.length,
      catalog: catalog.length,
      legacyAggregateEntries: input.entries.length,
      libraryEntries: libraryEntries.length,
      legacyProviderEntries: providerRows.length,
      providerEntries: providerEntries.length,
      localSourceEntriesPreserved: localSourceEntries.length,
      unresolvedProviderEntriesPreserved: unresolvedProviderEntries.length,
      relations: relations.length,
      conflictResolutions: conflictResolutions.length,
      deletionIntentsPreserved: (input.deletionIntents ?? []).length,
    },
  };
}
