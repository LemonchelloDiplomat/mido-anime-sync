import type {
  AnimeIdentity,
  AnimeListEntry,
  AnimeRelation,
  AnimeSourceEntry,
  ConflictResolution,
  SyncDeletionIntent,
} from "../core/types.js";

export interface LegacyMigrationInput {
  anime: AnimeIdentity[];
  entries: AnimeListEntry[];
  sourceEntries: AnimeSourceEntry[];
  conflictResolutions?: ConflictResolution[];
  animeRelations?: AnimeRelation[];
  deletionIntents?: SyncDeletionIntent[];
}

export type LegacyMigrationIssueCode =
  | "duplicate_anime_id"
  | "duplicate_source_entry"
  | "orphan_source_entry"
  | "orphan_aggregate_entry"
  | "orphan_conflict_resolution"
  | "orphan_relation"
  | "self_relation"
  | "orphan_deletion_intent"
  | "duplicate_provider_external_id"
  | "missing_provider_external_id"
  | "conflicting_provider_external_id";

export interface LegacyMigrationIssue {
  code: LegacyMigrationIssueCode;
  severity: "blocking" | "warning";
  message: string;
  records: string[];
}

export interface LegacyMigrationReport {
  status: "ready_for_mapping" | "blocked";
  sourceCounts: {
    anime: number;
    aggregateEntries: number;
    sourceEntries: number;
    localEntries: number;
    providerEntries: number;
    conflictResolutions: number;
    animeRelations: number;
    deletionIntents: number;
  };
  uniqueCounts: {
    anime: number;
    sourceEntryKeys: number;
  };
  issues: LegacyMigrationIssue[];
  blockingIssueCount: number;
  warningCount: number;
}

/**
 * Read-only preflight for the legacy v4 library model.
 *
 * This function never mutates its input and never assigns target IDs. It
 * identifies records that must be reconciled before a catalog/library
 * migration can be applied. Legacy stores remain authoritative.
 */
export function analyzeLegacyMigration(input: LegacyMigrationInput): LegacyMigrationReport {
  const issues: LegacyMigrationIssue[] = [];
  const animeIds = new Set<string>();
  const animeById = new Map<string, AnimeIdentity>();
  const duplicateAnimeIds = new Set<string>();

  for (const anime of input.anime) {
    if (animeIds.has(anime.id)) duplicateAnimeIds.add(anime.id);
    animeIds.add(anime.id);
    animeById.set(anime.id, anime);
  }
  for (const id of duplicateAnimeIds) {
    issues.push({
      code: "duplicate_anime_id",
      severity: "blocking",
      message: `More than one legacy anime record uses ID "${id}".`,
      records: [id],
    });
  }

  const sourceKeys = new Set<string>();
  const duplicateSourceKeys = new Set<string>();
  const providerExternalIds = new Map<string, string[]>();
  let localEntries = 0;
  let providerEntries = 0;

  for (const entry of input.sourceEntries) {
    const key = JSON.stringify([entry.animeId, entry.source]);
    if (sourceKeys.has(key)) duplicateSourceKeys.add(key);
    sourceKeys.add(key);

    if (!animeIds.has(entry.animeId)) {
      issues.push({
        code: "orphan_source_entry",
        severity: "blocking",
        message: `Source entry references missing anime "${entry.animeId}".`,
        records: [entry.animeId, entry.source],
      });
    }

    if (entry.source === "local") {
      localEntries += 1;
      continue;
    }

    providerEntries += 1;
    const aggregateExternalId = animeById.get(entry.animeId)?.externalIds[entry.source]?.trim();
    const rowExternalId = typeof entry.sourceMetadata?.externalId === "string"
      ? entry.sourceMetadata.externalId.trim()
      : "";
    if (aggregateExternalId && rowExternalId && aggregateExternalId !== rowExternalId) {
      issues.push({
        code: "conflicting_provider_external_id",
        severity: "blocking",
        message: `Provider ID "${rowExternalId}" in source row conflicts with aggregate ID "${aggregateExternalId}" for "${entry.animeId}" from "${entry.source}".`,
        records: [entry.animeId, entry.source, aggregateExternalId, rowExternalId],
      });
    }
    const externalId = aggregateExternalId || rowExternalId;
    if (typeof externalId !== "string" || !externalId.trim()) {
      issues.push({
        code: "missing_provider_external_id",
        severity: "warning",
        message: `Provider entry "${entry.animeId}" from "${entry.source}" has no explicit sourceMetadata.externalId.`,
        records: [entry.animeId, entry.source],
      });
      continue;
    }
    const externalKey = JSON.stringify([entry.source, externalId.trim()]);
    const owners = providerExternalIds.get(externalKey) ?? [];
    owners.push(entry.animeId);
    providerExternalIds.set(externalKey, owners);
  }

  for (const key of duplicateSourceKeys) {
    const [animeId, source] = JSON.parse(key) as [string, string];
    issues.push({
      code: "duplicate_source_entry",
      severity: "blocking",
      message: `More than one source entry uses the composite key "${animeId}" + "${source}".`,
      records: [animeId, source],
    });
  }

  for (const [key, owners] of providerExternalIds) {
    const uniqueOwners = [...new Set(owners)];
    if (uniqueOwners.length < 2) continue;
    const [provider, externalId] = JSON.parse(key) as [string, string];
    issues.push({
      code: "duplicate_provider_external_id",
      severity: "blocking",
      message: `Provider ID "${externalId}" for "${provider}" is assigned to multiple anime records.`,
      records: uniqueOwners,
    });
  }

  for (const entry of input.entries) {
    if (!animeIds.has(entry.animeId)) {
      issues.push({
        code: "orphan_aggregate_entry",
        severity: "blocking",
        message: `Aggregate library entry references missing anime "${entry.animeId}".`,
        records: [entry.animeId],
      });
    }
  }

  for (const resolution of input.conflictResolutions ?? []) {
    if (!animeIds.has(resolution.animeId)) {
      issues.push({
        code: "orphan_conflict_resolution",
        severity: "warning",
        message: `Conflict resolution references missing anime "${resolution.animeId}".`,
        records: [resolution.animeId],
      });
    }
  }

  for (const relation of input.animeRelations ?? []) {
    if (relation.sourceAnimeId === relation.targetAnimeId) {
      issues.push({
        code: "self_relation",
        severity: "warning",
        message: `Anime relation "${relation.id}" points to itself.`,
        records: [relation.id, relation.sourceAnimeId],
      });
    }
    const missing = [relation.sourceAnimeId, relation.targetAnimeId].filter((id) => !animeIds.has(id));
    if (missing.length) {
      issues.push({
        code: "orphan_relation",
        severity: "blocking",
        message: `Anime relation "${relation.id}" references missing anime records.`,
        records: [relation.id, ...missing],
      });
    }
  }

  for (const intent of input.deletionIntents ?? []) {
    if (!animeIds.has(intent.animeId)) {
      issues.push({
        code: "orphan_deletion_intent",
        severity: "warning",
        message: `Deletion intent "${intent.id}" references missing anime "${intent.animeId}".`,
        records: [intent.id, intent.animeId],
      });
    }
  }

  const blockingIssueCount = issues.filter((issue) => issue.severity === "blocking").length;
  const warningCount = issues.length - blockingIssueCount;

  return {
    status: blockingIssueCount === 0 ? "ready_for_mapping" : "blocked",
    sourceCounts: {
      anime: input.anime.length,
      aggregateEntries: input.entries.length,
      sourceEntries: input.sourceEntries.length,
      localEntries,
      providerEntries,
      conflictResolutions: input.conflictResolutions?.length ?? 0,
      animeRelations: input.animeRelations?.length ?? 0,
      deletionIntents: input.deletionIntents?.length ?? 0,
    },
    uniqueCounts: {
      anime: animeIds.size,
      sourceEntryKeys: sourceKeys.size,
    },
    issues,
    blockingIssueCount,
    warningCount,
  };
}
