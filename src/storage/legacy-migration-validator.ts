import type { LegacyMigrationPlan } from "./legacy-migration-mapper.js";

export interface LegacyMigrationValidationIssue {
  code: string;
  message: string;
  records: string[];
}

export interface LegacyMigrationValidationReport {
  valid: boolean;
  issueCount: number;
  issues: LegacyMigrationValidationIssue[];
  checked: {
    catalog: number;
    libraryEntries: number;
    providerEntries: number;
    preservedLocalEntries: number;
    preservedUnresolvedProviderEntries: number;
    preservedStores: number;
    preservedStoreRecords: number;
  };
}

/** Validates the generated plan in memory. It never accesses IndexedDB. */
export function validateLegacyMigrationPlan(plan: LegacyMigrationPlan): LegacyMigrationValidationReport {
  const issues: LegacyMigrationValidationIssue[] = [];
  const add = (code: string, message: string, records: string[] = []) => issues.push({ code, message, records });
  const uniqueIds = (kind: string, records: Array<{ id: string }>) => {
    const seen = new Set<string>();
    for (const record of records) {
      if (seen.has(record.id)) add("duplicate_target_id", `Duplicate ${kind} ID "${record.id}".`, [record.id]);
      seen.add(record.id);
    }
  };

  if (plan.schemaVersion !== 1) add("unsupported_plan_version", "Unsupported migration plan schema version.");
  if (!plan.migrationNamespace) add("missing_namespace", "Migration namespace is missing.");
  if (!Number.isFinite(Date.parse(plan.migratedAt))) add("invalid_migration_timestamp", "Migration timestamp is invalid.");

  uniqueIds("catalog", plan.catalog);
  uniqueIds("library", plan.libraryEntries);
  uniqueIds("provider", plan.providerEntries);
  uniqueIds("relation", plan.relations);

  const catalogIds = new Set(plan.catalog.map(record => record.id));
  const catalogById = new Map(plan.catalog.map(record => [record.id, record]));
  const relationIds = new Set(plan.relations.map(relation => relation.id));
  const resolutionCatalogIds = new Set<string>();
  const providerIdentities = new Set<string>();

  for (const record of plan.catalog) {
    const seenRelationIds = new Set<string>();
    for (const relationId of record.relationIds) {
      if (!relationIds.has(relationId)) {
        add("orphan_catalog_relation_ref", "Catalog record references a missing relation.", [record.id, relationId]);
      }
      if (seenRelationIds.has(relationId)) {
        add("duplicate_catalog_relation_ref", "Catalog record contains the same relation reference more than once.", [record.id, relationId]);
      }
      seenRelationIds.add(relationId);
    }
  }

  for (const entry of plan.libraryEntries) {
    if (!catalogIds.has(entry.catalogAnimeId)) add("orphan_library_catalog_ref", "Library entry references a missing catalog record.", [entry.id, entry.catalogAnimeId]);
    if (entry.userId !== plan.ownerId) add("inconsistent_library_owner", "Library entry has a different owner ID.", [entry.id]);
    if (!Number.isInteger(entry.progress) || entry.progress < 0) add("invalid_library_progress", "Library progress must be a non-negative integer.", [entry.id]);
  }

  for (const entry of plan.providerEntries) {
    if (!catalogIds.has(entry.catalogAnimeId)) add("orphan_provider_catalog_ref", "Provider entry references a missing catalog record.", [entry.id, entry.catalogAnimeId]);
    if (entry.userId !== plan.ownerId) add("inconsistent_provider_owner", "Provider entry has a different owner ID.", [entry.id]);
    if (!entry.externalId?.trim()) add("missing_provider_external_id", "Mapped provider entry has no external ID.", [entry.id]);
    const catalogRecord = catalogById.get(entry.catalogAnimeId);
    if (catalogRecord && entry.externalId?.trim()) {
      const catalogExternalId = catalogRecord.identity.externalIds[entry.provider]?.trim();
      if (!catalogExternalId) {
        add(
          "missing_catalog_provider_alias",
          "Mapped provider entry is not represented by an external ID on its catalog record.",
          [entry.id, entry.catalogAnimeId, entry.provider, entry.externalId],
        );
      } else if (catalogExternalId !== entry.externalId.trim()) {
        add(
          "catalog_provider_identity_mismatch",
          "Provider entry external ID differs from the catalog record's provider alias.",
          [entry.id, entry.catalogAnimeId, entry.provider, entry.externalId, catalogExternalId],
        );
      }
    }
    const identity = JSON.stringify([entry.provider, entry.externalId]);
    if (providerIdentities.has(identity)) add("duplicate_provider_identity", "Provider external identity appears more than once.", [entry.id, entry.provider, entry.externalId]);
    providerIdentities.add(identity);

    for (const field of ["status", "progress", "score", "favorite"] as const) {
      const known = entry.fieldKnowledge?.[field];
      if (typeof known !== "boolean") {
        add("missing_field_knowledge", `Provider field "${field}" has no explicit knowledge flag.`, [entry.id]);
      } else if (!known && entry[field] !== null) {
        add("unknown_field_has_value", `Unknown provider field "${field}" must be null.`, [entry.id]);
      }
    }
    if (entry.fetchedAt !== null && !Number.isFinite(Date.parse(entry.fetchedAt))) {
      add("invalid_fetched_at", "Provider fetchedAt must be null or a valid timestamp.", [entry.id]);
    }
  }

  for (const relation of plan.relations) {
    if (!catalogIds.has(relation.sourceCatalogAnimeId)) add("orphan_relation_source", "Relation source is missing from catalog.", [relation.id]);
    if (!catalogIds.has(relation.targetCatalogAnimeId)) add("orphan_relation_target", "Relation target is missing from catalog.", [relation.id]);
  }
  for (const resolution of plan.conflictResolutions) {
    if (!catalogIds.has(resolution.catalogAnimeId)) {
      add("orphan_conflict_catalog_ref", "Conflict resolution references a missing catalog record.", [resolution.catalogAnimeId]);
    }
    if (resolutionCatalogIds.has(resolution.catalogAnimeId)) {
      add("duplicate_conflict_resolution", "More than one conflict resolution targets the same catalog record.", [resolution.catalogAnimeId]);
    }
    resolutionCatalogIds.add(resolution.catalogAnimeId);
  }

  const storeRecords = Object.values(plan.preserved.otherStores).reduce((sum, records) => sum + records.length, 0);
  const countChecks: Array<[string, number, number]> = [
    ["catalog", plan.counts.catalog, plan.catalog.length],
    ["libraryEntries", plan.counts.libraryEntries, plan.libraryEntries.length],
    ["providerEntries", plan.counts.providerEntries, plan.providerEntries.length],
    ["localSourceEntriesPreserved", plan.counts.localSourceEntriesPreserved, plan.preserved.localSourceEntries.length],
    ["unresolvedProviderEntriesPreserved", plan.counts.unresolvedProviderEntriesPreserved, plan.preserved.unresolvedProviderEntries.length],
    ["relations", plan.counts.relations, plan.relations.length],
    ["conflictResolutions", plan.counts.conflictResolutions, plan.conflictResolutions.length],
    ["deletionIntentsPreserved", plan.counts.deletionIntentsPreserved, plan.preserved.deletionIntents.length],
  ];
  for (const [name, expected, actual] of countChecks) {
    if (expected !== actual) add("count_mismatch", `Plan count "${name}" is ${expected}, but actual array length is ${actual}.`);
  }
  if (plan.counts.legacyAnime !== plan.catalog.length) add("catalog_source_count_mismatch", "Catalog count differs from legacy anime count.");
  if (plan.counts.legacyAggregateEntries !== plan.libraryEntries.length) add("library_source_count_mismatch", "Library count differs from legacy aggregate entry count.");
  if (plan.counts.legacyProviderEntries !== plan.providerEntries.length + plan.preserved.unresolvedProviderEntries.length) {
    add("provider_source_count_mismatch", "Provider source count differs from mapped plus preserved unresolved rows.");
  }

  return {
    valid: issues.length === 0,
    issueCount: issues.length,
    issues,
    checked: {
      catalog: plan.catalog.length,
      libraryEntries: plan.libraryEntries.length,
      providerEntries: plan.providerEntries.length,
      preservedLocalEntries: plan.preserved.localSourceEntries.length,
      preservedUnresolvedProviderEntries: plan.preserved.unresolvedProviderEntries.length,
      preservedStores: Object.keys(plan.preserved.otherStores).length,
      preservedStoreRecords: storeRecords,
    },
  };
}
