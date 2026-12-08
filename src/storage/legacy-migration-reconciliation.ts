import type {
  AnimeIdentity,
  AnimeListEntry,
  AnimeRelation,
  AnimeSourceEntry,
  ConflictResolution,
} from "../core/types.js";
import type { LegacyMigrationInput } from "./legacy-migration-preflight.js";
import type { LegacyMigrationPlan } from "./legacy-migration-mapper.js";

export interface LegacyMigrationReconciliationIssue {
  code: string;
  message: string;
  records: string[];
}

export interface LegacyMigrationReconciliationReport {
  valid: boolean;
  issueCount: number;
  issues: LegacyMigrationReconciliationIssue[];
  checked: {
    catalogIdentities: number;
    libraryValues: number;
    aggregateSourceMetadata: number;
    providerValues: number;
    preservedLocalRows: number;
    preservedUnresolvedProviderRows: number;
    preservedOtherStores: number;
    preservedOtherStoreRecords: number;
    relations: number;
    conflictResolutions: number;
    deletionIntents: number;
  };
}

export interface ReconcileLegacyMigrationInput {
  source: LegacyMigrationInput;
  plan: LegacyMigrationPlan;
  preservedStores?: Record<string, unknown[]>;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function identityWithoutId(anime: AnimeIdentity): Omit<AnimeIdentity, "id"> {
  const { id: _legacyId, ...identity } = anime;
  return identity;
}

function providerExternalId(entry: AnimeSourceEntry, animeById: Map<string, AnimeIdentity>): string | undefined {
  const provider = entry.source;
  if (provider === "local") return undefined;
  const value = animeById.get(entry.animeId)?.externalIds[provider] ?? entry.sourceMetadata?.externalId;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function fieldKnown(entry: AnimeSourceEntry, field: "status" | "progress" | "score" | "favorite"): boolean {
  return entry.sourceMetadata?.[`${field}Known`] === true;
}

/**
 * Compares every semantic source value with its mapped destination.
 * This is an in-memory audit only: it does not access IndexedDB or mutate data.
 */
export function reconcileLegacyMigrationSource({
  source,
  plan,
  preservedStores = {},
}: ReconcileLegacyMigrationInput): LegacyMigrationReconciliationReport {
  const issues: LegacyMigrationReconciliationIssue[] = [];
  const add = (code: string, message: string, records: string[] = []) =>
    issues.push({ code, message, records });
  const compare = (code: string, label: string, expected: unknown, actual: unknown, records: string[] = []) => {
    if (stableStringify(expected) !== stableStringify(actual)) {
      add(code, `Source-to-target mismatch: ${label}.`, records);
    }
  };

  const catalogIdByLegacyId = new Map<string, string>();
  if (source.anime.length !== plan.catalog.length) {
    add("catalog_count_mismatch", "Catalog record count differs from source anime count.");
  }
  for (let index = 0; index < source.anime.length; index += 1) {
    const legacy = source.anime[index]!;
    const target = plan.catalog[index];
    if (!target) continue;
    catalogIdByLegacyId.set(legacy.id, target.id);
    compare(
      "catalog_identity_mismatch",
      "catalog identity",
      identityWithoutId(legacy),
      target.identity,
      [legacy.id, target.id],
    );
  }

  if (source.entries.length !== plan.libraryEntries.length) {
    add("library_count_mismatch", "Library entry count differs from source aggregate entry count.");
  }
  for (let index = 0; index < source.entries.length; index += 1) {
    const legacy: AnimeListEntry = source.entries[index]!;
    const target = plan.libraryEntries[index];
    if (!target) continue;
    compare("library_value_mismatch", "user library values", {
      status: legacy.status,
      progress: legacy.progress,
      score: legacy.score,
      favorite: legacy.favorite,
      sharedMetadata: legacy.sharedMetadata,
      updatedAt: legacy.updatedAt,
    }, {
      status: target.status,
      progress: target.progress,
      score: target.score,
      favorite: target.favorite,
      sharedMetadata: target.sharedMetadata,
      updatedAt: target.updatedAt,
    }, [legacy.animeId]);
    if (target.catalogAnimeId !== catalogIdByLegacyId.get(legacy.animeId)) {
      add("library_catalog_link_mismatch", "Library entry points to the wrong catalog identity.", [legacy.animeId, target.id]);
    }
  }

  const sourceRowsByIdentity = new Map<string, AnimeSourceEntry>();
  for (const row of source.sourceEntries) {
    sourceRowsByIdentity.set(JSON.stringify([row.animeId, row.source]), row);
  }
  let aggregateSourceMetadata = 0;
  for (const legacy of source.entries) {
    if (legacy.sourceMetadata === undefined) continue;
    aggregateSourceMetadata += 1;
    const sourceRow = sourceRowsByIdentity.get(JSON.stringify([legacy.animeId, legacy.source]));
    if (!sourceRow) {
      add("aggregate_source_metadata_missing", "Aggregate source metadata has no matching legacy source row.", [legacy.animeId, legacy.source]);
      continue;
    }
    compare(
      "aggregate_source_metadata_mismatch",
      "aggregate source metadata represented by provider metadata or local sidecar",
      legacy.sourceMetadata,
      sourceRow.sourceMetadata,
      [legacy.animeId, legacy.source],
    );
  }

  const animeById = new Map(source.anime.map((anime) => [anime.id, anime]));
  const expectedMappedProviders = source.sourceEntries.filter((entry) =>
    entry.source !== "local" && providerExternalId(entry, animeById) !== undefined,
  );
  const expectedUnresolvedProviders = source.sourceEntries.filter((entry) =>
    entry.source !== "local" && providerExternalId(entry, animeById) === undefined,
  );
  const expectedLocal = source.sourceEntries.filter((entry) => entry.source === "local");

  if (expectedMappedProviders.length !== plan.providerEntries.length) {
    add("provider_count_mismatch", "Mapped provider row count differs from source rows with external IDs.");
  }
  for (let index = 0; index < expectedMappedProviders.length; index += 1) {
    const legacy = expectedMappedProviders[index]!;
    const target = plan.providerEntries[index];
    if (!target) continue;
    const externalId = providerExternalId(legacy, animeById)!;
    const knowledge = {
      status: fieldKnown(legacy, "status"),
      progress: fieldKnown(legacy, "progress"),
      score: fieldKnown(legacy, "score"),
      favorite: fieldKnown(legacy, "favorite"),
    };
    const rawProviderEntryId = legacy.sourceMetadata?.providerEntryId;
    const expectedProviderEntryId = typeof rawProviderEntryId === "string" || typeof rawProviderEntryId === "number"
      ? rawProviderEntryId
      : undefined;
    compare("provider_value_mismatch", "provider row values and metadata", {
      provider: legacy.source,
      externalId,
      providerEntryId: expectedProviderEntryId,
      status: knowledge.status ? legacy.status : null,
      progress: knowledge.progress ? legacy.progress : null,
      score: knowledge.score ? legacy.score : null,
      favorite: knowledge.favorite ? legacy.favorite : null,
      updatedAt: legacy.updatedAt || null,
      fetchedAt: null,
      fieldKnowledge: knowledge,
      providerMetadata: legacy.sourceMetadata ?? {},
    }, {
      provider: target.provider,
      externalId: target.externalId,
      providerEntryId: target.providerEntryId,
      status: target.status,
      progress: target.progress,
      score: target.score,
      favorite: target.favorite,
      updatedAt: target.updatedAt,
      fetchedAt: target.fetchedAt,
      fieldKnowledge: target.fieldKnowledge,
      providerMetadata: target.providerMetadata,
    }, [legacy.animeId, legacy.source]);
    if (target.catalogAnimeId !== catalogIdByLegacyId.get(legacy.animeId)) {
      add("provider_catalog_link_mismatch", "Provider row points to the wrong catalog identity.", [legacy.animeId, legacy.source]);
    }
  }

  compare(
    "local_source_rows_mismatch",
    "preserved local source rows",
    expectedLocal,
    plan.preserved.localSourceEntries,
  );
  compare(
    "unresolved_provider_rows_mismatch",
    "preserved provider rows without external IDs",
    expectedUnresolvedProviders,
    plan.preserved.unresolvedProviderEntries,
  );
  compare(
    "preserved_store_mismatch",
    "preserved legacy stores",
    preservedStores,
    plan.preserved.otherStores,
  );
  compare(
    "deletion_intents_mismatch",
    "preserved deletion intents",
    source.deletionIntents ?? [],
    plan.preserved.deletionIntents,
  );

  const expectedRelations = (source.animeRelations ?? []).map((relation: AnimeRelation) => {
    const { sourceAnimeId, targetAnimeId, ...rest } = relation;
    return {
      ...rest,
      sourceCatalogAnimeId: catalogIdByLegacyId.get(sourceAnimeId),
      targetCatalogAnimeId: catalogIdByLegacyId.get(targetAnimeId),
    };
  });
  compare("relations_mismatch", "anime relations", expectedRelations, plan.relations);

  const expectedConflicts = (source.conflictResolutions ?? []).map((resolution: ConflictResolution) => {
    const { animeId, ...rest } = resolution;
    return { ...rest, catalogAnimeId: catalogIdByLegacyId.get(animeId) };
  });
  compare("conflict_resolutions_mismatch", "conflict resolutions", expectedConflicts, plan.conflictResolutions);

  const otherStoreRecords = Object.values(plan.preserved.otherStores).reduce((sum, records) => sum + records.length, 0);
  return {
    valid: issues.length === 0,
    issueCount: issues.length,
    issues,
    checked: {
      catalogIdentities: Math.min(source.anime.length, plan.catalog.length),
      libraryValues: Math.min(source.entries.length, plan.libraryEntries.length),
      aggregateSourceMetadata,
      providerValues: Math.min(expectedMappedProviders.length, plan.providerEntries.length),
      preservedLocalRows: plan.preserved.localSourceEntries.length,
      preservedUnresolvedProviderRows: plan.preserved.unresolvedProviderEntries.length,
      preservedOtherStores: Object.keys(plan.preserved.otherStores).length,
      preservedOtherStoreRecords: otherStoreRecords,
      relations: plan.relations.length,
      conflictResolutions: plan.conflictResolutions.length,
      deletionIntents: plan.preserved.deletionIntents.length,
    },
  };
}
