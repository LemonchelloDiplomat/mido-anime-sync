import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { detectMaxProgressStatusConflicts } from "../core/conflicts.js";
import { getProviderServiceId } from "../core/provider-capabilities.js";
import { findExactIdentityDuplicatePairs, getExactIdentityDuplicateConflicts, isSafeAutomaticExactTitleMatch } from "../core/identity-reconciliation.js";
import { mergeAnimeMetadata } from "../core/anime-metadata.js";
import { mergeLocalAnimeEntries, type LocalEntryFieldChoices, type LocalEntryMergeResult } from "../core/local-entry-merge.js";

import type {
  AnimeIdentity,
  AnimeListEntry,
  AnimeRelation,
  AnimeSnapshotV4,
  AnimeSourceEntry,
  AnimeStatus,
  ConflictResolution,
  SyncConflict,
  SyncOperation,
  SyncSession,
  SyncDeletionIntent,
  ServiceId,
} from "../core/types.js";

import { validateSnapshot, validateEntry } from "./snapshot-validation.js";
import { validateAnimeFullBackup, type AccountImportHistoryRecord, type AnimeFullBackupV1 } from "./full-backup.js";

interface AnimeSyncDB extends DBSchema {
  anime: {
    key: string;
    value: AnimeIdentity;
  };

  entries: {
    key: string;
    value: AnimeListEntry;
  };

  sourceEntries: {
    key: [string, string];
    value: AnimeSourceEntry;
  };

  conflictResolutions: {
    key: string;
    value: ConflictResolution;
  };

  animeRelations: {
    key: string;
    value: AnimeRelation;
  };

  syncOperations: {
    key: string;
    value: SyncOperation;
    indexes: { "by-session": string; "by-status": string; "by-provider": string };
  };

  syncSessions: {
    key: string;
    value: SyncSession;
    indexes: { "by-started-at": string; "by-provider": string; "by-status": string };
  };
  deletionIntents: {
    key: string;
    value: SyncDeletionIntent;
    indexes: { "by-provider": string; "by-created-at": string };
  };
  appMetadata: {
    key: string;
    value: { key: string; value: number | string; updatedAt: string };
  };
  importHistory: {
    key: string;
    value: AccountImportHistoryRecord;
    indexes: { "by-started-at": string; "by-provider": string };
  };
  libraryMembership: {
    key: string;
    value: { animeId: string; [key: string]: unknown };
  };
}

export interface AnimeMergePreview {
  sourceId: string;
  targetId: string;
  sourceAnime: AnimeIdentity;
  targetAnime: AnimeIdentity;
  mergedAnime?: AnimeIdentity;
  sourceEntries: AnimeSourceEntry[];
  targetEntries: AnimeSourceEntry[];
  sourceLocalEntry?: AnimeListEntry;
  targetLocalEntry?: AnimeListEntry;
  conflicts: string[];
  affectedRelations: number;
  affectedSyncOperations: number;
  affectedDeletionIntents: number;
  fingerprint: string;
  /** Legacy whole-record choice retained for older callers. */
  localEntryChoice?: "target" | "source" | "none";
  /** Lossless field-level local record merge plan. */
  localEntryMerge?: LocalEntryMergeResult;
  /** Catalogue IDs explicitly confirmed by the match review. */
  externalIdsToAdd?: Partial<Record<ServiceId, string>>;
  canMerge: boolean;
}

type AnimeMergeSnapshot = {
  anime: AnimeIdentity[];
  entries: AnimeListEntry[];
  sourceEntries: AnimeSourceEntry[];
  resolutions: ConflictResolution[];
  relations: AnimeRelation[];
  operations: SyncOperation[];
  deletionIntents: SyncDeletionIntent[];
};

function createAnimeMergeFingerprint(snapshot: AnimeMergeSnapshot): string {
  const stable = <T>(items: T[]) =>
    [...items].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return JSON.stringify({
    anime: stable(snapshot.anime),
    entries: stable(snapshot.entries),
    sourceEntries: stable(snapshot.sourceEntries),
    resolutions: stable(snapshot.resolutions),
    relations: stable(snapshot.relations),
    operations: stable(snapshot.operations),
    deletionIntents: stable(snapshot.deletionIntents),
  });
}

function getTimestamp(value: string): number {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

/**
 * Создаёт отпечаток исходных записей.
 * Если статусы, прогресс или даты изменятся,
 * отпечаток станет другим.
 */
function createFingerprint(entries: AnimeSourceEntry[]): string {
  const normalized = [...entries]
    .sort((a, b) => a.source.localeCompare(b.source))
    .map((entry) => ({
      source: entry.source,
      status: entry.status,
      progress: entry.progress,
      updatedAt: entry.updatedAt,
      progressKnown: entry.sourceMetadata?.progressKnown !== false,
      statusKnown: entry.sourceMetadata?.statusKnown !== false,
      scoreKnown: entry.sourceMetadata?.scoreKnown !== false,
      favoriteKnown: entry.sourceMetadata?.favoriteKnown !== false,
    }));

  return JSON.stringify(normalized);
}

function mergeAnimeIdentity(
  existing: AnimeIdentity,
  incoming: AnimeIdentity,
): AnimeIdentity {
  const episodes =
    incoming.episodes != null ? incoming.episodes : existing.episodes;

  const year =
    incoming.year !== undefined && incoming.year !== null
      ? incoming.year
      : existing.year;

  const format =
    incoming.format !== undefined ? incoming.format : existing.format;
  const genres = [...new Set([...(existing.genres ?? []), ...(incoming.genres ?? [])])];
  const ageRating = incoming.ageRating ?? existing.ageRating;
  const posterUrl = incoming.posterUrl ?? existing.posterUrl;
  const averageScore = incoming.averageScore ?? existing.averageScore;
  const startDate = incoming.startDate ?? existing.startDate;
  const releaseStatus = incoming.releaseStatus ?? existing.releaseStatus;

  return {
    ...mergeAnimeMetadata(existing, incoming),
    id: existing.id,

    externalIds: {
      ...existing.externalIds,
      ...incoming.externalIds,
    },

    ...(episodes !== undefined ? { episodes } : {}),
    ...(year !== undefined ? { year } : {}),
    ...(format !== undefined ? { format } : {}),
    ...(genres.length > 0 ? { genres } : {}),
    ...(ageRating !== undefined ? { ageRating } : {}),
    ...(posterUrl !== undefined ? { posterUrl } : {}),
    ...(averageScore !== undefined ? { averageScore } : {}),
    ...(startDate !== undefined ? { startDate } : {}),
    ...(releaseStatus !== undefined ? { releaseStatus } : {}),
  };
}

/**
 * Объединяет две идентичности аниме под ID целевой записи.
 * При конфликте внешних ID объединение запрещается.
 */
function mergeAnimeForReconciliation(
  target: AnimeIdentity,
  source: AnimeIdentity,
  externalIdsToAdd: Partial<Record<ServiceId, string>> = {},
): AnimeIdentity {
  for (const [service, sourceId] of Object.entries(source.externalIds)) {
    const targetId =
      target.externalIds[service as keyof typeof target.externalIds];

    if (targetId && sourceId && targetId !== sourceId) {
      throw new Error(
        `External ID conflict for ${service}: ${targetId} vs ${sourceId}`,
      );
    }
  }

  for (const [service, rawId] of Object.entries(externalIdsToAdd)) {
    const externalId = rawId?.trim();
    if (!externalId) continue;
    const targetId = target.externalIds[service as ServiceId]?.trim();
    const sourceId = source.externalIds[service as ServiceId]?.trim();
    if ((targetId && targetId !== externalId) || (sourceId && sourceId !== externalId)) {
      throw new Error(
        `External ID conflict for ${service}: proposed ${externalId} conflicts with an existing identity`,
      );
    }
  }

  const year = target.year ?? source.year;
  const format = target.format ?? source.format;
  const episodes = target.episodes ?? source.episodes;
  const genres = [...new Set([...(target.genres ?? []), ...(source.genres ?? [])])];
  const ageRating = target.ageRating ?? source.ageRating;
  const posterUrl = target.posterUrl ?? source.posterUrl;
  const averageScore = target.averageScore ?? source.averageScore;
  const startDate = target.startDate ?? source.startDate;
  const releaseStatus = target.releaseStatus ?? source.releaseStatus;

  return {
    ...mergeAnimeMetadata(target, source, { preferIncoming: false }),
    id: target.id,

    externalIds: {
      ...source.externalIds,
      ...target.externalIds,
      ...Object.fromEntries(
        Object.entries(externalIdsToAdd).filter(([, value]) => Boolean(value?.trim())),
      ),
    },

    ...(year !== undefined ? { year } : {}),
    ...(format !== undefined ? { format } : {}),
    ...(episodes !== undefined ? { episodes } : {}),
    ...(genres.length > 0 ? { genres } : {}),
    ...(ageRating !== undefined ? { ageRating } : {}),
    ...(posterUrl !== undefined ? { posterUrl } : {}),
    ...(averageScore !== undefined ? { averageScore } : {}),
    ...(startDate !== undefined ? { startDate } : {}),
    ...(releaseStatus !== undefined ? { releaseStatus } : {}),
  };
}

function mergeSourceEntries(
  existing: AnimeSourceEntry[],
  incoming: AnimeSourceEntry[],
): AnimeSourceEntry[] {
  const merged = new Map<string, AnimeSourceEntry>();

  for (const entry of existing) {
    merged.set(`${entry.animeId}:${entry.source}`, structuredClone(entry));
  }

  for (const entry of incoming) {
    const key = `${entry.animeId}:${entry.source}`;
    const previous = merged.get(key);

    if (
      !previous ||
      getTimestamp(entry.updatedAt) >= getTimestamp(previous.updatedAt)
    ) {
      merged.set(key, structuredClone(entry));
    }
  }

  return [...merged.values()];
}

/**
 * Возвращает ключ смысловой связи.
 * ID связи не участвует в сравнении: две связи с разными ID,
 * но одинаковыми концами и типом считаются дубликатами.
 */
function getAnimeRelationKey(relation: AnimeRelation): string {
  const endpoints = relation.type === "SAME_WORK"
    ? [relation.sourceAnimeId, relation.targetAnimeId].sort()
    : [relation.sourceAnimeId, relation.targetAnimeId];
  return JSON.stringify([
    ...endpoints,
    relation.type,
    relation.seasonNumber ?? null,
    relation.partNumber ?? null,
  ]);
}

/**
 * Объединяет наборы связей.
 *
 * - Смысловые дубликаты объединяются.
 * - При одинаковом ID и разных связях выбрасывается ошибка.
 * - Направление связи сохраняется.
 */
function mergeAnimeRelations(...groups: AnimeRelation[][]): AnimeRelation[] {
  const bySemanticKey = new Map<string, AnimeRelation>();
  const byId = new Map<string, string>();

  for (const group of groups) {
    for (const relation of group) {
      const semanticKey = getAnimeRelationKey(relation);
      const previousSemanticKey = byId.get(relation.id);

      if (
        previousSemanticKey !== undefined &&
        previousSemanticKey !== semanticKey
      ) {
        throw new Error(`Anime relation ID conflict: ${relation.id}`);
      }

      byId.set(relation.id, semanticKey);

      const existing = bySemanticKey.get(semanticKey);
      if (!existing) {
        bySemanticKey.set(semanticKey, structuredClone(relation));
      } else if (relation.type === "SAME_WORK") {
        const evidence = [
          ...(existing.identityEvidence ?? []),
          ...(relation.identityEvidence ?? []),
        ];
        const uniqueEvidence = new Map(
          evidence.map((item) => [
            JSON.stringify([item.provider, item.externalId]),
            structuredClone(item),
          ]),
        );
        existing.identityEvidence = [...uniqueEvidence.values()];
      }
    }
  }

  return [...bySemanticKey.values()];
}

/**
 * Переназначает ID аниме в обоих концах связей.
 * Связи, превратившиеся в ссылку аниме на само себя,
 * удаляются. Повторяющиеся связи объединяются.
 */
function remapAnimeRelations(
  relations: AnimeRelation[],
  mappings: Record<string, string>,
): AnimeRelation[] {
  const remapped = relations
    .map((relation) => ({
      ...structuredClone(relation),
      sourceAnimeId: mappings[relation.sourceAnimeId] ?? relation.sourceAnimeId,
      targetAnimeId: mappings[relation.targetAnimeId] ?? relation.targetAnimeId,
    }))
    .filter((relation) => relation.sourceAnimeId !== relation.targetAnimeId);

  return mergeAnimeRelations(remapped);
}

/**
 * Оставляет только решения, соответствующие актуальным
 * исходным записям. При наличии нескольких решений
 * выбирает самое позднее.
 */
function mergeConflictResolutions(
  sourceEntries: AnimeSourceEntry[],
  ...resolutionGroups: ConflictResolution[][]
): ConflictResolution[] {
  const entriesByAnimeId = new Map<string, AnimeSourceEntry[]>();

  for (const entry of sourceEntries) {
    const group = entriesByAnimeId.get(entry.animeId) ?? [];
    group.push(entry);
    entriesByAnimeId.set(entry.animeId, group);
  }

  const candidates = new Map<string, ConflictResolution>();

  for (const group of resolutionGroups) {
    for (const resolution of group) {
      const entries = entriesByAnimeId.get(resolution.animeId);

      if (!entries || entries.length === 0) continue;

      if (resolution.fingerprint !== createFingerprint(entries)) {
        continue;
      }

      const previous = candidates.get(resolution.animeId);

      if (
        !previous ||
        getTimestamp(resolution.resolvedAt) >= getTimestamp(previous.resolvedAt)
      ) {
        candidates.set(resolution.animeId, structuredClone(resolution));
      }
    }
  }

  return [...candidates.values()];
}

/**
 * Older Anixart imports may persist a local aggregate that is an exact copy
 * of the provider's unknown-progress placeholder. It is derived data, not an
 * independent local edit. Keep known-provider local baselines untouched.
 */
function filterMirroredLocalEntries(entries: AnimeSourceEntry[]): AnimeSourceEntry[] {
  return entries.filter((entry) => {
    if (entry.source !== "local") return true;
    if (Object.keys(entry.sharedMetadata ?? {}).length > 0 ||
        Object.keys(entry.sourceMetadata ?? {}).length > 0) return true;

    const hasMatchingProviderBaseline = entries.some((providerEntry) =>
      providerEntry.animeId === entry.animeId &&
      providerEntry.source === "anixart" &&
      providerEntry.sourceMetadata?.progressKnown === false &&
      providerEntry.updatedAt === entry.updatedAt &&
      providerEntry.status === entry.status &&
      providerEntry.progress === entry.progress &&
      providerEntry.score === entry.score &&
      providerEntry.favorite === entry.favorite
    );
    return !hasMatchingProviderBaseline;
  });
}

function buildMergedEntries(
  sourceEntries: AnimeSourceEntry[],
  resolutions: ConflictResolution[] = [],
): AnimeListEntry[] {
  const grouped = new Map<string, AnimeSourceEntry[]>();

  for (const entry of sourceEntries) {
    const group = grouped.get(entry.animeId) ?? [];
    group.push(entry);
    grouped.set(entry.animeId, group);
  }

  const resolutionsByAnimeId = new Map(
    resolutions.map((resolution) => [resolution.animeId, resolution]),
  );

  const result: AnimeListEntry[] = [];

  for (const [animeId, records] of grouped) {
    if (records.length === 0) continue;

    // A provider may expose list status without exposing watch progress.
    // In that case progress=0 is a placeholder, not a real observation.
    const knownProgressRecords = records.filter(
      (entry) => entry.sourceMetadata?.progressKnown !== false,
    );
    const maxProgress = knownProgressRecords.length
      ? Math.max(...knownProgressRecords.map((entry) => entry.progress))
      : 0;

    const progressRecords = knownProgressRecords
      .filter((entry) => entry.progress === maxProgress)
      .sort((a, b) => getTimestamp(b.updatedAt) - getTimestamp(a.updatedAt));

    const knownStatusRecords = records
      .filter((entry) => entry.sourceMetadata?.statusKnown !== false)
      .sort((a, b) => getTimestamp(b.updatedAt) - getTimestamp(a.updatedAt));
    const statusCandidates = progressRecords.filter(
      (entry) => entry.sourceMetadata?.statusKnown !== false,
    );
    const statusRecord = statusCandidates[0] ?? knownStatusRecords[0] ?? progressRecords[0];

    const scoreRecords = records
      .filter((entry) => entry.score !== null && entry.sourceMetadata?.scoreKnown !== false)
      .sort((a, b) => getTimestamp(b.updatedAt) - getTimestamp(a.updatedAt));

    const latestRecord = [...records].sort(
      (a, b) => getTimestamp(b.updatedAt) - getTimestamp(a.updatedAt),
    )[0];

    if (!statusRecord || !latestRecord) continue;

    const resolution = resolutionsByAnimeId.get(animeId);

    const resolutionIsCurrent =
      resolution?.fingerprint === createFingerprint(records);

    result.push({
      ...statusRecord,
      animeId,
      progress: maxProgress,
      status: resolutionIsCurrent ? resolution.status : statusRecord.status,
      score: scoreRecords[0]?.score ?? null,
      favorite: records.some((entry) =>
        entry.favorite && entry.sourceMetadata?.favoriteKnown !== false,
      ),
      updatedAt: latestRecord.updatedAt,
      source: statusRecord.source,
    });
  }

  return result;
}

function assertRelationsReferenceExistingAnime(
  relations: AnimeRelation[],
  animeIds: Set<string>,
): void {
  for (const relation of relations) {
    if (!animeIds.has(relation.sourceAnimeId)) {
      throw new Error(
        `Anime relation references missing source anime: ${relation.sourceAnimeId}`,
      );
    }

    if (!animeIds.has(relation.targetAnimeId)) {
      throw new Error(
        `Anime relation references missing target anime: ${relation.targetAnimeId}`,
      );
    }
  }
}

/**
 * Гарантирует, что внешний ID одного сервиса принадлежит только одной
 * локальной записи. Локальную запись с тем же anime.id можно обновлять.
 */
function assertExternalIdsDoNotConflict(
  anime: AnimeIdentity,
  existingAnime: AnimeIdentity[],
): void {
  for (const [service, rawExternalId] of Object.entries(anime.externalIds)) {
    const externalId = rawExternalId?.trim();
    if (!externalId) continue;

    const conflict = existingAnime.find((candidate) => {
      if (candidate.id === anime.id) return false;
      const candidateId =
        candidate.externalIds[service as ServiceId]?.trim();
      return candidateId === externalId;
    });

    if (conflict) {
      throw new Error(
        `External ID conflict for ${service}: "${externalId}" is already assigned to anime "${conflict.id}"`,
      );
    }
  }
}

export class BrowserAnimeRepository {
  private constructor(private readonly db: IDBPDatabase<AnimeSyncDB>) {}

  static async open(
    databaseName = "midahoshi-anime-sync",
  ): Promise<BrowserAnimeRepository> {
    const db = await openDB<AnimeSyncDB>(databaseName, 11, {
      upgrade(database, oldVersion, _newVersion, transaction) {
        if (oldVersion < 1) {
          database.createObjectStore("anime", {
            keyPath: "id",
          });

          database.createObjectStore("entries", {
            keyPath: "animeId",
          });
        }

        if (oldVersion < 2) {
          const sourceEntries = database.createObjectStore("sourceEntries", {
            keyPath: ["animeId", "source"],
          });

          const oldEntries = transaction.objectStore("entries");

          void oldEntries.getAll().then((entries) => {
            for (const entry of entries) {
              sourceEntries.put(structuredClone(entry));
            }
          });
        }

        if (oldVersion < 3) {
          database.createObjectStore("conflictResolutions", {
            keyPath: "animeId",
          });
        }

        if (oldVersion < 4) {
          database.createObjectStore("animeRelations", {
            keyPath: "id",
          });
        }

        if (oldVersion < 5) {
          const operations = database.createObjectStore("syncOperations", {
            keyPath: "id",
          });
          operations.createIndex("by-session", "sessionId");
          operations.createIndex("by-status", "status");
          operations.createIndex("by-provider", "provider");
        }

        if (oldVersion < 6) {
          const sessions = database.createObjectStore("syncSessions", {
            keyPath: "sessionId",
          });
          sessions.createIndex("by-started-at", "startedAt");
          sessions.createIndex("by-provider", "provider");
          sessions.createIndex("by-status", "status");
        }

        if (oldVersion < 7) {
          const deletions = database.createObjectStore("deletionIntents", { keyPath: "id" });
          deletions.createIndex("by-provider", "provider");
          deletions.createIndex("by-created-at", "createdAt");
        }

        // Keep this branch compatible with databases upgraded by newer builds.
        // Create missing stores only; never recreate or clear existing user data.
        const metadata = database.objectStoreNames.contains("appMetadata")
          ? transaction.objectStore("appMetadata")
          : database.createObjectStore("appMetadata", { keyPath: "key" });
        metadata.put({
          key: "schemaVersion",
          value: 11,
          updatedAt: new Date().toISOString(),
        });

        const imports = database.objectStoreNames.contains("importHistory")
          ? transaction.objectStore("importHistory")
          : database.createObjectStore("importHistory", { keyPath: "id" });
        if (!imports.indexNames.contains("by-started-at")) {
          imports.createIndex("by-started-at", "startedAt");
        }
        if (!imports.indexNames.contains("by-provider")) {
          imports.createIndex("by-provider", "provider");
        }

        if (!database.objectStoreNames.contains("libraryMembership")) {
          database.createObjectStore("libraryMembership", { keyPath: "animeId" });
        }
      },
    });

    const repository = new BrowserAnimeRepository(db);
    await repository.initializeLibraryMembership();
    return repository;
  }

  /**
   * One-time compatibility backfill. Existing aggregate entries represented
   * the user's library before membership was stored separately. If the new
   * store is already populated, preserve its explicit membership decisions.
   */
  private async initializeLibraryMembership(): Promise<void> {
    const transaction = this.db.transaction(
      ["appMetadata", "entries", "libraryMembership"],
      "readwrite",
    );
    const metadataStore = transaction.objectStore("appMetadata");
    const entriesStore = transaction.objectStore("entries");
    const membershipStore = transaction.objectStore("libraryMembership");
    const marker = await metadataStore.get("libraryMembershipInitializedV1");
    if (marker) {
      await transaction.done;
      return;
    }

    const [entries, existingMemberships] = await Promise.all([
      entriesStore.getAll(),
      membershipStore.getAll(),
    ]);
    if (existingMemberships.length === 0) {
      for (const entry of entries) {
        await membershipStore.put({
          animeId: entry.animeId,
          inLibrary: true,
          addedAt: entry.updatedAt,
          origin: "legacy-backfill",
        });
      }
    }
    await metadataStore.put({
      key: "libraryMembershipInitializedV1",
      value: 1,
      updatedAt: new Date().toISOString(),
    });
    await transaction.done;
  }


  /**
   * Persists a complete sync plan before any local or remote writes begin.
   * This is an operation journal, not a distributed transaction.
   */
  async saveSyncOperations(operations: SyncOperation[]): Promise<void> {
    if (operations.length === 0) return;
    const transaction = this.db.transaction("syncOperations", "readwrite");
    const store = transaction.objectStore("syncOperations");
    for (const operation of operations) {
      await store.put(structuredClone(operation));
    }
    await transaction.done;
  }

  async updateSyncOperation(
    id: string,
    changes: Partial<Pick<SyncOperation, "status" | "attempts" | "error">>,
  ): Promise<void> {
    const transaction = this.db.transaction("syncOperations", "readwrite");
    const store = transaction.objectStore("syncOperations");
    const existing = await store.get(id);
    if (!existing) {
      await transaction.done;
      throw new Error(`Unknown sync operation: ${id}`);
    }
    const updated: SyncOperation = {
      ...existing,
      ...changes,
      updatedAt: new Date().toISOString(),
    };
    if (changes.error === undefined && changes.status !== "failed") {
      delete updated.error;
    }
    await store.put(updated);
    await transaction.done;
  }

  async getSyncOperations(): Promise<SyncOperation[]> {
    const operations = await this.db.getAll("syncOperations");
    return operations
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((operation) => structuredClone(operation));
  }

  async saveSyncSession(session: SyncSession): Promise<void> {
    await this.db.put("syncSessions", structuredClone(session));
  }

  async updateSyncSession(
    sessionId: string,
    changes: Partial<Omit<SyncSession, "sessionId" | "provider" | "startedAt">>,
  ): Promise<void> {
    const transaction = this.db.transaction("syncSessions", "readwrite");
    const store = transaction.objectStore("syncSessions");
    const existing = await store.get(sessionId);
    if (!existing) {
      await transaction.done;
      throw new Error(`Unknown sync session: ${sessionId}`);
    }
    await store.put({
      ...existing,
      ...changes,
    });
    await transaction.done;
  }

  async getSyncSessions(): Promise<SyncSession[]> {
    const sessions = await this.db.getAll("syncSessions");
    return sessions
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map((session) => structuredClone(session));
  }

  async getUnfinishedSyncOperations(provider?: SyncOperation["provider"]): Promise<SyncOperation[]> {
    const operations = await this.getSyncOperations();
    return operations.filter((operation) =>
      operation.status !== "succeeded" &&
      operation.status !== "cancelled" &&
      (provider === undefined || operation.provider === provider),
    );
  }

  /**
   * Atomically creates an anime and its first provider entry.
   * Prevents interrupted syncs from leaving an anime without its list entry.
   */
  async saveAnimeWithEntry(
    anime: AnimeIdentity,
    entry: AnimeSourceEntry,
  ): Promise<void> {
    validateEntry(entry);
    if (anime.id !== entry.animeId) {
      throw new Error("Anime and entry IDs must match");
    }

    const transaction = this.db.transaction(
      ["anime", "entries", "sourceEntries", "conflictResolutions", "deletionIntents", "libraryMembership"],
      "readwrite",
    );
    const transactionDone = transaction.done;
    void transactionDone.catch(() => undefined);

    try {
      const animeStore = transaction.objectStore("anime");
      const entriesStore = transaction.objectStore("entries");
      const sourceStore = transaction.objectStore("sourceEntries");
      const resolutionStore = transaction.objectStore("conflictResolutions");
      const deletionStore = transaction.objectStore("deletionIntents");
      const membershipStore = transaction.objectStore("libraryMembership");

      const currentAnime = await animeStore.getAll();
      const exactMatches = currentAnime.filter((candidate) =>
        candidate.id === anime.id ||
        Object.entries(anime.externalIds).some(([service, externalId]) => {
          if (!externalId?.trim()) return false;
          const candidateId = candidate.externalIds[service as keyof AnimeIdentity["externalIds"]];
          return Boolean(candidateId?.trim() && candidateId.trim() === externalId.trim());
        }),
      );

      if (exactMatches.length > 1) {
        throw new Error(
          `Найдено несколько локальных записей с тем же внешним ID для ${anime.titles.english ?? anime.titles.romaji ?? anime.id}. Сначала объедини точные дубли в настройках библиотеки.`,
        );
      }

      const matchedAnime = exactMatches[0];
      const canonicalAnime = matchedAnime
        ? mergeAnimeForReconciliation(matchedAnime, anime)
        : structuredClone(anime);
      const canonicalId = canonicalAnime.id;
      const canonicalEntry = {
        ...structuredClone(entry),
        animeId: canonicalId,
      };

      const pendingDeletions = await deletionStore.getAll();
      await Promise.all(pendingDeletions
        .filter((intent) => {
          const service = getProviderServiceId(intent.provider);
          return canonicalAnime.externalIds[service] === intent.externalId;
        })
        .map((intent) => deletionStore.delete(intent.id)));

      await animeStore.put(canonicalAnime);
      await sourceStore.put(canonicalEntry);
      await membershipStore.put({
        animeId: canonicalId,
        inLibrary: true,
        updatedAt: new Date().toISOString(),
        origin: "explicit-add",
      });

      const sourceEntries = await sourceStore.getAll(
        IDBKeyRange.bound([canonicalId, ""], [canonicalId, "\uffff"]),
      );
      const resolution = await resolutionStore.get(canonicalId);
      const validResolutions = mergeConflictResolutions(
        sourceEntries,
        resolution ? [resolution] : [],
      );
      const mergedEntry = buildMergedEntries(sourceEntries, validResolutions)[0];

      if (mergedEntry) await entriesStore.put(mergedEntry);
      if (resolution && validResolutions.length === 0) {
        await resolutionStore.delete(canonicalId);
      }

      await transactionDone;
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // The transaction may already have completed or aborted.
      }
      await transactionDone.catch(() => undefined);
      throw error;
    }
  }

  async saveAnime(anime: AnimeIdentity): Promise<void> {
    const transaction = this.db.transaction(["anime", "deletionIntents"], "readwrite");
    const animeStore = transaction.objectStore("anime");
    const deletionStore = transaction.objectStore("deletionIntents");
    const existingAnime = await animeStore.getAll();

    // Проверяем до любых изменений, включая очистку deletion intents.
    assertExternalIdsDoNotConflict(anime, existingAnime);

    const pendingDeletions = await deletionStore.getAll();
    await Promise.all(pendingDeletions
      .filter((intent) => {
        const service = getProviderServiceId(intent.provider);
        return anime.externalIds[service] === intent.externalId;
      })
      .map((intent) => deletionStore.delete(intent.id)));
    await animeStore.put(structuredClone(anime));
    await transaction.done;
  }

  /**
   * Adds catalog metadata to an existing local anime record.
   * The local ID and all personal watch-list entries remain untouched.
   */
  /**
   * Adds explicitly approved external IDs only. Personal entries and all
   * non-ID anime metadata remain untouched.
   */
  async updateAnimeExternalIds(animeId: string, externalIds: Partial<Record<ServiceId, string>>): Promise<void> {
    const transaction = this.db.transaction("anime", "readwrite");
    const store = transaction.objectStore("anime");
    const existing = await store.get(animeId);
    if (!existing) { await transaction.done; throw new Error(`Unknown animeId: ${animeId}`); }
    const nextIds = { ...existing.externalIds };
    for (const [rawService, rawId] of Object.entries(externalIds)) {
      const service = rawService as ServiceId, incomingId = rawId?.trim();
      if (!incomingId) continue;
      const currentId = nextIds[service]?.trim();
      if (currentId && currentId !== incomingId) { await transaction.done; throw new Error(`В ${service} уже сохранён другой ID: ${currentId}. Перезапись запрещена.`); }
      nextIds[service] = incomingId;
    }
    const updated = { ...existing, externalIds: nextIds };
    try { assertExternalIdsDoNotConflict(updated, await store.getAll()); }
    catch (error) { await transaction.done; throw error; }
    await store.put(updated);
    await transaction.done;
  }

  async updateAnimeMetadata(
    animeId: string,
    metadata: AnimeIdentity,
  ): Promise<void> {
    const transaction = this.db.transaction("anime", "readwrite");
    const store = transaction.objectStore("anime");
    const existing = await store.get(animeId);

    if (!existing) {
      await transaction.done;
      throw new Error(`Unknown animeId: ${animeId}`);
    }

    for (const [service, incomingId] of Object.entries(metadata.externalIds)) {
      const existingId =
        existing.externalIds[service as keyof AnimeIdentity["externalIds"]];
      if (existingId && incomingId && existingId !== incomingId) {
        await transaction.done;
        throw new Error(
          `Catalog metadata ID conflict for ${service}: ${existingId} vs ${incomingId}`,
        );
      }
    }

    const merged = mergeAnimeIdentity(existing, {
      ...structuredClone(metadata),
      id: animeId,
    });

    // Validate the complete merged identity against every other local record
    // before writing, while keeping the check inside the same transaction.
    try {
      assertExternalIdsDoNotConflict(merged, await store.getAll());
    } catch (error) {
      await transaction.done;
      throw error;
    }

    await store.put(merged);
    await transaction.done;
  }

  async saveEntry(entry: AnimeListEntry): Promise<void> {
    await this.saveSourceEntry(entry);
  }

  async saveSourceEntry(entry: AnimeSourceEntry): Promise<void> {
    await this.saveSourceEntries([entry]);
  }

  /**
   * Atomically stores a batch of provider baselines/source entries and rebuilds
   * the affected aggregate library entries in the same IndexedDB transaction.
   */
  async saveSourceEntries(entries: AnimeSourceEntry[]): Promise<void> {
    for (const entry of entries) validateEntry(entry);
    if (entries.length === 0) return;

    const transaction = this.db.transaction(
      ["anime", "entries", "sourceEntries", "conflictResolutions", "libraryMembership"],
      "readwrite",
    );
    const transactionDone = transaction.done;
    void transactionDone.catch(() => undefined);

    try {
      const animeStore = transaction.objectStore("anime");
      const entriesStore = transaction.objectStore("entries");
      const sourceStore = transaction.objectStore("sourceEntries");
      const resolutionStore = transaction.objectStore("conflictResolutions");
      const membershipStore = transaction.objectStore("libraryMembership");
      const affectedAnimeIds = new Set<string>();

      for (const entry of entries) {
        const anime = await animeStore.get(entry.animeId);
        if (!anime) throw new Error(`Unknown animeId: ${entry.animeId}`);

        await sourceStore.put(structuredClone(entry));
        if (entry.source === "local") {
          await membershipStore.put({
            animeId: entry.animeId,
            inLibrary: true,
            updatedAt: entry.updatedAt,
            origin: "local-state",
          });
        }
        affectedAnimeIds.add(entry.animeId);
      }

      for (const animeId of affectedAnimeIds) {
        const sourceEntries = await sourceStore.getAll(
          IDBKeyRange.bound([animeId, ""], [animeId, "\uffff"]),
        );
        const resolution = await resolutionStore.get(animeId);
        const validResolutions = mergeConflictResolutions(
          sourceEntries,
          resolution ? [resolution] : [],
        );
        const mergedEntry = buildMergedEntries(sourceEntries, validResolutions)[0];

        if (mergedEntry) await entriesStore.put(mergedEntry);
        if (resolution && validResolutions.length === 0) {
          await resolutionStore.delete(animeId);
        }
      }

      await transactionDone;
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // The transaction may already have completed or aborted.
      }
      await transactionDone.catch(() => undefined);
      throw error;
    }
  }

  async saveAnimeRelation(relation: AnimeRelation): Promise<void> {
    await this.saveAnimeRelations([relation]);
  }

  /**
   * Сохраняет несколько связей одной транзакцией.
   * Проверяет типы связей и существование обоих аниме.
   */
  async saveAnimeRelations(relations: AnimeRelation[]): Promise<void> {
    const transaction = this.db.transaction(
      ["anime", "animeRelations"],
      "readwrite",
    );

    const transactionDone = transaction.done;
    void transactionDone.catch(() => undefined);

    try {
      const anime = await transaction.objectStore("anime").getAll();
      const animeIds = new Set(anime.map((item) => item.id));

      const candidate = validateSnapshot({
        schemaVersion: 4,
        exportedAt: new Date().toISOString(),
        anime,
        entries: [],
        sourceEntries: [],
        conflictResolutions: [],
        animeRelations: relations,
      });

      assertRelationsReferenceExistingAnime(candidate.animeRelations, animeIds);

      const relationStore = transaction.objectStore("animeRelations");
      const existing = await relationStore.getAll();
      const merged = mergeAnimeRelations(existing, candidate.animeRelations);

      assertRelationsReferenceExistingAnime(merged, animeIds);

      await Promise.all([
        relationStore.clear(),
        ...merged.map((relation) =>
          relationStore.put(structuredClone(relation)),
        ),
      ]);

      await transactionDone;
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // Транзакция могла уже завершиться или прерваться.
      }

      await transactionDone.catch(() => undefined);
      throw error;
    }
  }

  /**
   * Возвращает все связи или только связи, в которых участвует указанное аниме.
   * Учитываются оба конца связи: sourceAnimeId и targetAnimeId.
   */
  async getAnimeRelations(animeId?: string): Promise<AnimeRelation[]> {
    const relations = await this.db.getAll("animeRelations");

    const filtered = animeId
      ? relations.filter(
          (relation) =>
            relation.sourceAnimeId === animeId ||
            relation.targetAnimeId === animeId,
        )
      : relations;

    return filtered.map((relation) => structuredClone(relation));
  }

  async getAnime(id: string): Promise<AnimeIdentity | undefined> {
    const value = await this.db.get("anime", id);
    return value ? structuredClone(value) : undefined;
  }

  async getEntry(animeId: string): Promise<AnimeListEntry | undefined> {
    const value = await this.db.get("entries", animeId);
    return value ? structuredClone(value) : undefined;
  }

  async getLibraryEntry(animeId: string): Promise<AnimeListEntry | undefined> {
    const membership = await this.db.get("libraryMembership", animeId);
    if (!membership || membership.inLibrary === false) return undefined;
    const value = await this.db.get("entries", animeId);
    return value ? structuredClone(value) : undefined;
  }

  async getSourceEntries(animeId: string): Promise<AnimeSourceEntry[]> {
    const entries = await this.db.getAll(
      "sourceEntries",
      IDBKeyRange.bound([animeId, ""], [animeId, "\uffff"]),
    );

    return entries.map((entry) => structuredClone(entry));
  }

  async getConflicts(animeId?: string): Promise<SyncConflict[]> {
    const entries = animeId
      ? await this.getSourceEntries(animeId)
      : await this.db.getAll("sourceEntries");

    const grouped = new Map<string, AnimeSourceEntry[]>();

    for (const entry of entries) {
      const group = grouped.get(entry.animeId) ?? [];
      group.push(entry);
      grouped.set(entry.animeId, group);
    }

    const resolutions = await this.db.getAll("conflictResolutions");

    const resolutionsByAnimeId = new Map(
      resolutions.map((resolution) => [resolution.animeId, resolution]),
    );

    return [...grouped.entries()].flatMap(([id, group]) => {
      const resolution = resolutionsByAnimeId.get(id);

      if (resolution && resolution.fingerprint === createFingerprint(group)) {
        return [];
      }

      return detectMaxProgressStatusConflicts(group);
    });
  }

  async resolveStatusConflict(
    animeId: string,
    status: AnimeStatus,
  ): Promise<void> {
    const sourceEntries = await this.getSourceEntries(animeId);

    const conflicts = detectMaxProgressStatusConflicts(sourceEntries);

    if (conflicts.length === 0) {
      throw new Error("No status conflict exists for this anime");
    }

    const knownProgressEntries = sourceEntries.filter(
      (entry) => entry.sourceMetadata?.progressKnown !== false,
    );
    const maxProgress = knownProgressEntries.length
      ? Math.max(...knownProgressEntries.map((entry) => entry.progress))
      : null;

    const availableStatuses = new Set(
      (maxProgress === null
        ? sourceEntries.filter((entry) => entry.sourceMetadata?.statusKnown !== false)
        : knownProgressEntries.filter(
            (entry) => entry.progress === maxProgress &&
              entry.sourceMetadata?.statusKnown !== false,
          ))
        .map((entry) => entry.status),
    );

    if (!availableStatuses.has(status)) {
      throw new Error("Selected status is not one of the conflicting statuses");
    }

    const resolution: ConflictResolution = {
      animeId,
      status,
      fingerprint: createFingerprint(sourceEntries),
      resolvedAt: new Date().toISOString(),
    };

    const transaction = this.db.transaction(
      ["entries", "conflictResolutions"],
      "readwrite",
    );

    await transaction
      .objectStore("conflictResolutions")
      .put(structuredClone(resolution));

    const merged = buildMergedEntries(sourceEntries, [resolution]);

    if (merged[0]) {
      await transaction.objectStore("entries").put(merged[0]);
    }

    await transaction.done;
  }

  async getConflictResolution(
    animeId: string,
  ): Promise<ConflictResolution | undefined> {
    const resolution = await this.db.get("conflictResolutions", animeId);

    return resolution ? structuredClone(resolution) : undefined;
  }

  async getAll(): Promise<
    Array<{
      anime: AnimeIdentity;
      entry: AnimeListEntry | undefined;
    }>
  > {
    const transaction = this.db.transaction(["anime", "entries", "libraryMembership"], "readonly");

    const [animeList, entriesList, memberships] = await Promise.all([
      transaction.objectStore("anime").getAll(),
      transaction.objectStore("entries").getAll(),
      transaction.objectStore("libraryMembership").getAll(),
    ]);

    await transaction.done;

    const memberIds = new Set(
      memberships.filter((membership) => membership.inLibrary !== false).map((membership) => membership.animeId),
    );
    const entriesByAnimeId = new Map(
      entriesList.map((entry) => [entry.animeId, entry]),
    );

    return animeList
      .filter((anime) => memberIds.has(anime.id))
      .map((anime) => ({
        anime: structuredClone(anime),
        entry: entriesByAnimeId.has(anime.id)
          ? structuredClone(entriesByAnimeId.get(anime.id)!)
          : undefined,
      }));
  }

  /** All locally cached catalog records, including titles outside the personal library. */
  async getAllCatalogAnime(): Promise<AnimeIdentity[]> {
    return (await this.db.getAll("anime")).map((anime) => structuredClone(anime));
  }

  /** Resolves a catalog record by an exact provider ID without requiring library membership. */
  async findAnimeByExternalId(provider: ServiceId, externalId: string): Promise<AnimeIdentity | undefined> {
    const normalized = externalId.trim();
    if (!normalized) return undefined;
    const matches = (await this.db.getAll("anime")).filter(
      (anime) => anime.externalIds[provider]?.trim() === normalized,
    );
    if (matches.length > 1) {
      throw new Error(`Ambiguous catalog identity for ${provider} external ID "${normalized}".`);
    }
    return matches[0] ? structuredClone(matches[0]) : undefined;
  }

  /**
   * Repairs only unique, pairwise-safe duplicates: exact shared provider IDs,
   * or exact title aliases corroborated by matching known year and format.
   * Episode totals are not identity evidence. Ambiguous groups, provider collisions,
   * conflicting local entries, and all other merge failures are left untouched.
   */
  async reconcileExactIdentityDuplicates(): Promise<{
    mergedPairs: number;
    skippedPairs: number;
  }> {
    const [anime, sourceEntries] = await Promise.all([
      this.db.getAll("anime"),
      this.db.getAll("sourceEntries"),
    ]);
    const pairsByKey = new Map<string, ReturnType<typeof findExactIdentityDuplicatePairs>[number]>();

    for (const pair of findExactIdentityDuplicatePairs(anime)) {
      const key = [pair.first.id, pair.second.id].sort().join("\u0000");
      pairsByKey.set(key, pair);
    }

    // Add only title-based pairs that pass the same classifier used by account
    // imports. Each pair is evaluated independently; no transitive grouping.
    for (let firstIndex = 0; firstIndex < anime.length; firstIndex += 1) {
      const first = anime[firstIndex];
      if (!first) continue;
      for (let secondIndex = firstIndex + 1; secondIndex < anime.length; secondIndex += 1) {
        const second = anime[secondIndex];
        if (!second || !isSafeAutomaticExactTitleMatch(first, second)) continue;
        const key = [first.id, second.id].sort().join("\u0000");
        if (!pairsByKey.has(key)) {
          pairsByKey.set(key, { first, second, sharedServices: [] });
        }
      }
    }

    const pairs = [...pairsByKey.values()];
    const pairCounts = new Map<string, number>();

    for (const pair of pairs) {
      pairCounts.set(pair.first.id, (pairCounts.get(pair.first.id) ?? 0) + 1);
      pairCounts.set(pair.second.id, (pairCounts.get(pair.second.id) ?? 0) + 1);
    }

    let mergedPairs = 0;
    let skippedPairs = 0;

    for (const pair of pairs) {
      if (pairCounts.get(pair.first.id) !== 1 || pairCounts.get(pair.second.id) !== 1) {
        skippedPairs += 1;
        continue;
      }

      // An exact provider ID collision is not enough to merge records when
      // titles, years, formats, seasons or another provider ID contradict it.
      if (getExactIdentityDuplicateConflicts(pair.first, pair.second).length > 0) {
        skippedPairs += 1;
        continue;
      }

      const firstEntries = sourceEntries.filter((entry) => entry.animeId === pair.first.id);
      const secondEntries = sourceEntries.filter((entry) => entry.animeId === pair.second.id);
      const firstSources = new Set(firstEntries.map((entry) => entry.source));
      const hasProviderCollision = secondEntries.some((entry) => firstSources.has(entry.source));

      if (hasProviderCollision) {
        skippedPairs += 1;
        continue;
      }

      const firstScore = Object.values(pair.first.externalIds).filter(Boolean).length;
      const secondScore = Object.values(pair.second.externalIds).filter(Boolean).length;
      const target = firstScore > secondScore
        ? pair.first
        : secondScore > firstScore
          ? pair.second
          : pair.first.id.localeCompare(pair.second.id) <= 0
            ? pair.first
            : pair.second;
      const source = target.id === pair.first.id ? pair.second : pair.first;

      try {
        // Preflight metadata and ID compatibility before opening the write transaction.
        mergeAnimeForReconciliation(target, source);
        await this.mergeAnimeRecords(source.id, target.id);
        mergedPairs += 1;
      } catch {
        skippedPairs += 1;
      }
    }

    return { mergedPairs, skippedPairs };
  }

  /**
   * Создаёт read-only предварительный просмотр объединения.
   * Никакие записи IndexedDB не изменяются.
   */
  async previewAnimeMerge(
    sourceId: string,
    targetId: string,
    options: {
      localEntryChoice?: "target" | "source" | "none";
      localEntryFieldChoices?: LocalEntryFieldChoices;
      externalIdsToAdd?: Partial<Record<ServiceId, string>>;
    } = {},
  ): Promise<AnimeMergePreview> {
    if (sourceId === targetId) {
      throw new Error("Cannot merge an anime record into itself");
    }

    const transaction = this.db.transaction(
      ["anime", "entries", "sourceEntries", "conflictResolutions", "animeRelations", "syncOperations", "deletionIntents"],
      "readonly",
    );
    const [
      anime,
      entries,
      allSourceEntries,
      resolutions,
      relations,
      operations,
      deletionIntents,
    ] = await Promise.all([
      transaction.objectStore("anime").getAll(),
      transaction.objectStore("entries").getAll(),
      transaction.objectStore("sourceEntries").getAll(),
      transaction.objectStore("conflictResolutions").getAll(),
      transaction.objectStore("animeRelations").getAll(),
      transaction.objectStore("syncOperations").getAll(),
      transaction.objectStore("deletionIntents").getAll(),
    ]);
    const snapshot: AnimeMergeSnapshot = {
      anime,
      entries,
      sourceEntries: allSourceEntries,
      resolutions,
      relations,
      operations,
      deletionIntents,
    };
    await transaction.done;

    const sourceAnime = snapshot.anime.find((anime) => anime.id === sourceId);
    const targetAnime = snapshot.anime.find((anime) => anime.id === targetId);
    if (!sourceAnime) throw new Error(`Source anime not found: ${sourceId}`);
    if (!targetAnime) throw new Error(`Target anime not found: ${targetId}`);

    const sourceEntries = snapshot.sourceEntries.filter((entry) => entry.animeId === sourceId);
    const targetEntries = snapshot.sourceEntries.filter((entry) => entry.animeId === targetId);
    const sourceHasBaseline = sourceEntries.length > 0;
    const targetHasBaseline = targetEntries.length > 0;
    const legacyEntries = snapshot.entries.filter((entry) =>
      (entry.animeId === sourceId || entry.animeId === targetId) &&
      !(entry.animeId === sourceId ? sourceHasBaseline : targetHasBaseline),
    );
    const allAffectedEntries = filterMirroredLocalEntries([
      ...sourceEntries,
      ...targetEntries,
      ...legacyEntries.map((entry) => structuredClone(entry)),
    ]);
    const conflicts: string[] = [];

    let mergedAnime: AnimeIdentity | undefined;
    try {
      mergedAnime = mergeAnimeForReconciliation(targetAnime, sourceAnime, options.externalIdsToAdd);
      assertExternalIdsDoNotConflict(
        mergedAnime,
        snapshot.anime.filter((anime) => anime.id !== sourceId),
      );
    } catch (error) {
      conflicts.push(error instanceof Error ? error.message : String(error));
    }

    const byProvider = new Map<string, AnimeSourceEntry[]>();
    for (const entry of allAffectedEntries) {
      const group = byProvider.get(entry.source) ?? [];
      group.push(entry);
      byProvider.set(entry.source, group);
    }
    let resolvedLocalEntryChoice: "target" | "source" | "none" | undefined;
    const localRecords = allAffectedEntries.filter((entry) => entry.source === "local");
    const targetLocalRecord = localRecords.find((entry) => entry.animeId === targetId);
    const sourceLocalRecord = localRecords.find((entry) => entry.animeId === sourceId);
    const hasTargetLocal = Boolean(targetLocalRecord);
    const hasSourceLocal = Boolean(sourceLocalRecord);
    let localEntryMerge: LocalEntryMergeResult | undefined;

    if (options.localEntryChoice === "target" && !hasTargetLocal) {
      conflicts.push("В основной карточке больше нет локальной записи для сохранения.");
    } else if (options.localEntryChoice === "source" && !hasSourceLocal) {
      conflicts.push("В переносимой карточке больше нет локальной записи для сохранения.");
    } else if (options.localEntryChoice) {
      resolvedLocalEntryChoice = options.localEntryChoice;
    } else if (localRecords.length > 0) {
      localEntryMerge = mergeLocalAnimeEntries(
        targetLocalRecord,
        sourceLocalRecord,
        targetId,
        options.localEntryFieldChoices ?? {},
      );
      for (const fieldConflict of localEntryMerge.conflicts) {
        conflicts.push(`Конфликт локального поля «${fieldConflict.label}».`);
      }
      if (localEntryMerge.conflicts.length > 0) {
        conflicts.push("Обе записи содержат разные исходные данные сервиса local.");
      }
    }

    for (const [provider, records] of byProvider) {
      const hasConflict = records.length > 1 && records.some((entry) =>
        JSON.stringify(entry) !== JSON.stringify(records[0])
      );
      if (!hasConflict) continue;

      if (provider === "local" && (resolvedLocalEntryChoice || localEntryMerge)) continue;
      conflicts.push(`Обе записи содержат разные исходные данные сервиса ${provider}.`);
    }

    const remappedRelations = remapAnimeRelations(snapshot.relations, { [sourceId]: targetId });
    try {
      assertRelationsReferenceExistingAnime(
        remappedRelations,
        new Set(snapshot.anime.filter((anime) => anime.id !== sourceId).map((anime) => anime.id)),
      );
    } catch (error) {
      conflicts.push(error instanceof Error ? error.message : String(error));
    }

    return {
      sourceId,
      targetId,
      sourceAnime: structuredClone(sourceAnime),
      targetAnime: structuredClone(targetAnime),
      ...(mergedAnime ? { mergedAnime: structuredClone(mergedAnime) } : {}),
      sourceEntries: structuredClone(sourceEntries),
      targetEntries: structuredClone(targetEntries),
      ...(allAffectedEntries.find((entry) => entry.animeId === sourceId && entry.source === "local")
        ? { sourceLocalEntry: structuredClone(allAffectedEntries.find((entry) => entry.animeId === sourceId && entry.source === "local")!) }
        : {}),
      ...(allAffectedEntries.find((entry) => entry.animeId === targetId && entry.source === "local")
        ? { targetLocalEntry: structuredClone(allAffectedEntries.find((entry) => entry.animeId === targetId && entry.source === "local")!) }
        : {}),
      conflicts: [...new Set(conflicts)],
      affectedRelations: snapshot.relations.filter((relation) =>
        relation.sourceAnimeId === sourceId || relation.targetAnimeId === sourceId ||
        relation.sourceAnimeId === targetId || relation.targetAnimeId === targetId
      ).length,
      affectedSyncOperations: snapshot.operations.filter((operation) =>
        operation.animeId === sourceId
      ).length,
      affectedDeletionIntents: snapshot.deletionIntents.filter((intent) =>
        intent.animeId === sourceId
      ).length,
      fingerprint: createAnimeMergeFingerprint(snapshot),
      ...(resolvedLocalEntryChoice ? { localEntryChoice: resolvedLocalEntryChoice } : {}),
      ...(localEntryMerge ? { localEntryMerge: structuredClone(localEntryMerge) } : {}),
      ...(options.externalIdsToAdd && Object.keys(options.externalIdsToAdd).length > 0
        ? { externalIdsToAdd: structuredClone(options.externalIdsToAdd) }
        : {}),
      canMerge: conflicts.length === 0,
    };
  }

  /**
   * Применяет только ранее просмотренный план. Проверяет отпечаток внутри
   * той же readwrite-транзакции, которая выполняет объединение.
   */
  async confirmAnimeMerge(preview: AnimeMergePreview): Promise<void> {
    if (!preview.canMerge || preview.conflicts.length > 0) {
      throw new Error("Cannot apply a blocked anime merge preview");
    }
    await this.mergeAnimeRecords(
      preview.sourceId,
      preview.targetId,
      preview.fingerprint,
      preview.localEntryChoice,
      preview.externalIdsToAdd,
      preview.localEntryMerge?.mergedEntry,
    );
  }

  /**
   * Объединяет две записи аниме под ID целевой записи.
   * Исходная запись удаляется, а её источники и связи переносятся
   * в целевую запись.
   */
  async mergeAnimeRecords(
    sourceId: string,
    targetId: string,
    expectedFingerprint?: string,
    localEntryChoice?: "target" | "source" | "none",
    externalIdsToAdd: Partial<Record<ServiceId, string>> = {},
    mergedLocalEntry?: AnimeSourceEntry,
  ): Promise<void> {
    if (sourceId === targetId) {
      throw new Error("Cannot merge an anime record into itself");
    }

    const transaction = this.db.transaction(
      [
        "anime",
        "entries",
        "sourceEntries",
        "conflictResolutions",
        "animeRelations",
        "syncOperations",
        "deletionIntents",
      ],
      "readwrite",
    );

    const transactionDone = transaction.done;
    void transactionDone.catch(() => undefined);

    const animeStore = transaction.objectStore("anime");
    const entriesStore = transaction.objectStore("entries");
    const sourceStore = transaction.objectStore("sourceEntries");
    const resolutionStore = transaction.objectStore("conflictResolutions");
    const relationStore = transaction.objectStore("animeRelations");
    const operationsStore = transaction.objectStore("syncOperations");
    const deletionStore = transaction.objectStore("deletionIntents");

    try {
      const [
        allAnime,
        allEntries,
        allSourceEntries,
        resolutions,
        allRelations,
        allOperations,
        allDeletionIntents,
      ] = await Promise.all([
        animeStore.getAll(),
        entriesStore.getAll(),
        sourceStore.getAll(),
        resolutionStore.getAll(),
        relationStore.getAll(),
        operationsStore.getAll(),
        deletionStore.getAll(),
      ]);

      if (expectedFingerprint) {
        const currentFingerprint = createAnimeMergeFingerprint({
          anime: allAnime,
          entries: allEntries,
          sourceEntries: allSourceEntries,
          resolutions,
          relations: allRelations,
          operations: allOperations,
          deletionIntents: allDeletionIntents,
        });
        if (currentFingerprint !== expectedFingerprint) {
          throw new Error("Library changed after preview. Create a new merge preview before confirming.");
        }
      }

      const sourceAnime = allAnime.find((anime) => anime.id === sourceId);
      const targetAnime = allAnime.find((anime) => anime.id === targetId);

      if (!sourceAnime) {
        throw new Error(`Source anime not found: ${sourceId}`);
      }

      if (!targetAnime) {
        throw new Error(`Target anime not found: ${targetId}`);
      }

      const mergedAnime = mergeAnimeForReconciliation(targetAnime, sourceAnime, externalIdsToAdd);
      assertExternalIdsDoNotConflict(
        mergedAnime,
        allAnime.filter((anime) => anime.id !== sourceId),
      );

      // Older snapshots may contain aggregate entries without sourceEntries.
      // Convert only those legacy records that have no provider baselines;
      // otherwise the aggregate is derived data and must not overwrite them.
      const sourceEntryAnimeIds = new Set(allSourceEntries.map((entry) => entry.animeId));
      const legacyEntries = allEntries
        .filter((entry) =>
          (entry.animeId === sourceId || entry.animeId === targetId) &&
          !sourceEntryAnimeIds.has(entry.animeId),
        )
        .map((entry) => structuredClone(entry));

      const allAffectedEntries = filterMirroredLocalEntries([
        ...allSourceEntries.filter(
          (entry) => entry.animeId === sourceId || entry.animeId === targetId,
        ),
        ...legacyEntries,
      ]);
      const localRecords = allAffectedEntries.filter((entry) => entry.source === "local");
      if (
        (localEntryChoice === "target" && !localRecords.some((entry) => entry.animeId === targetId)) ||
        (localEntryChoice === "source" && !localRecords.some((entry) => entry.animeId === sourceId))
      ) {
        throw new Error("Local merge choice is no longer valid. Create a new merge preview.");
      }
      if (mergedLocalEntry && (
        mergedLocalEntry.source !== "local" ||
        mergedLocalEntry.animeId !== targetId ||
        localRecords.length === 0
      )) {
        throw new Error("The field-level local merge plan is invalid. Create a new merge preview.");
      }
      const chosenLocalAnimeId = localEntryChoice === "target"
        ? targetId
        : localEntryChoice === "source"
          ? sourceId
          : undefined;
      const affectedEntries = mergedLocalEntry
        ? [
            ...allAffectedEntries.filter((entry) => entry.source !== "local"),
            structuredClone(mergedLocalEntry),
          ]
        : allAffectedEntries.filter((entry) =>
            entry.source !== "local" ||
            (localEntryChoice !== "none" &&
              (!chosenLocalAnimeId || entry.animeId === chosenLocalAnimeId))
          );

      const entriesByProvider = new Map<string, AnimeSourceEntry[]>();
      for (const entry of affectedEntries) {
        const group = entriesByProvider.get(entry.source) ?? [];
        group.push(entry);
        entriesByProvider.set(entry.source, group);
      }
      for (const [provider, records] of entriesByProvider) {
        if (
          records.length > 1 &&
          records.some((entry) => JSON.stringify(entry) !== JSON.stringify(records[0]))
        ) {
          throw new Error(
            `Cannot merge ${sourceId} into ${targetId}: both records contain different ${provider} source entries.`,
          );
        }
      }

      const remappedEntries = affectedEntries.map((entry) => ({
        ...structuredClone(entry),
        animeId: targetId,
      }));
      const mergedSourceEntries = mergeSourceEntries([], remappedEntries);
      const unaffectedEntries = allSourceEntries.filter(
        (entry) => entry.animeId !== sourceId && entry.animeId !== targetId,
      );
      const allUpdatedSourceEntries = [
        ...unaffectedEntries,
        ...mergedSourceEntries,
      ];

      const affectedResolutions = resolutions
        .filter(
          (resolution) =>
            resolution.animeId === sourceId || resolution.animeId === targetId,
        )
        .map((resolution) => ({
          ...structuredClone(resolution),
          animeId: targetId,
        }));
      const unaffectedResolutions = resolutions.filter(
        (resolution) =>
          resolution.animeId !== sourceId && resolution.animeId !== targetId,
      );
      const mergedResolutions = mergeConflictResolutions(
        mergedSourceEntries,
        affectedResolutions,
      );
      const updatedResolutions = [
        ...unaffectedResolutions,
        ...mergedResolutions,
      ];

      const updatedEntries = buildMergedEntries(
        allUpdatedSourceEntries,
        updatedResolutions,
      );
      const mergedListEntry = mergedLocalEntry
        ? structuredClone(mergedLocalEntry)
        : chosenLocalAnimeId
          ? (() => {
              const selectedLocalEntry = localRecords.find(
                (entry) => entry.animeId === chosenLocalAnimeId,
              ) ?? allEntries.find((entry) => entry.animeId === chosenLocalAnimeId);
              return selectedLocalEntry
                ? { ...structuredClone(selectedLocalEntry), animeId: targetId }
                : updatedEntries.find((entry) => entry.animeId === targetId);
            })()
          : updatedEntries.find((entry) => entry.animeId === targetId);

      const remappedRelations = remapAnimeRelations(allRelations, {
        [sourceId]: targetId,
      });
      const remainingAnimeIds = new Set(
        allAnime
          .filter((anime) => anime.id !== sourceId)
          .map((anime) => anime.id),
      );
      assertRelationsReferenceExistingAnime(remappedRelations, remainingAnimeIds);

      // Keep the sync journal and pending remote-deletion intents addressable
      // after the canonical anime ID changes. Historical payloads are retained.
      const remappedOperations = allOperations
        .filter((operation) => operation.animeId === sourceId)
        .map((operation) => ({
          ...structuredClone(operation),
          animeId: targetId,
          entry: { ...structuredClone(operation.entry), animeId: targetId },
          ...(operation.anime
            ? { anime: { ...structuredClone(operation.anime), id: targetId } }
            : {}),
        }));
      const remappedDeletionIntents = allDeletionIntents
        .filter((intent) => intent.animeId === sourceId)
        .map((intent) => ({
          ...structuredClone(intent),
          animeId: targetId,
          entry: { ...structuredClone(intent.entry), animeId: targetId },
          anime: { ...structuredClone(intent.anime), id: targetId },
        }));

      await Promise.all([
        animeStore.delete(sourceId),
        animeStore.put(mergedAnime),
        entriesStore.delete(sourceId),
        entriesStore.delete(targetId),
        resolutionStore.delete(sourceId),
        resolutionStore.delete(targetId),
        ...allSourceEntries
          .filter((entry) => entry.animeId === sourceId || entry.animeId === targetId)
          .map((entry) => sourceStore.delete([entry.animeId, entry.source])),
        ...remappedOperations.map((operation) => operationsStore.put(operation)),
        ...remappedDeletionIntents.map((intent) => deletionStore.put(intent)),
        relationStore.clear(),
      ]);

      await Promise.all([
        ...mergedSourceEntries.map((entry) =>
          sourceStore.put(structuredClone(entry)),
        ),
        ...(mergedListEntry
          ? [entriesStore.put(structuredClone(mergedListEntry))]
          : []),
        ...mergedResolutions.map((resolution) =>
          resolutionStore.put(structuredClone(resolution)),
        ),
        ...remappedRelations.map((relation) =>
          relationStore.put(structuredClone(relation)),
        ),
      ]);

      await transactionDone;
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // Транзакция могла уже завершиться или прерваться.
      }

      await transactionDone.catch(() => undefined);
      throw error;
    }
  }

  async deleteAnime(
    id: string,
    deletionIntents: SyncDeletionIntent[] = [],
  ): Promise<void> {
    if (deletionIntents.some((intent) => intent.animeId !== id)) {
      throw new Error("Deletion intents must belong to the anime being deleted");
    }
    if (deletionIntents.length > 0) {
      validateSnapshot({
        schemaVersion: 4,
        exportedAt: new Date().toISOString(),
        anime: [],
        entries: [],
        sourceEntries: [],
        conflictResolutions: [],
        animeRelations: [],
        deletionIntents,
      });
    }

    const transaction = this.db.transaction(
      [
        "anime",
        "entries",
        "sourceEntries",
        "conflictResolutions",
        "animeRelations",
        "deletionIntents",
        "syncOperations",
        "syncSessions",
        "libraryMembership",
      ],
      "readwrite",
    );
    const transactionDone = transaction.done;
    void transactionDone.catch(() => undefined);

    try {
      const animeStore = transaction.objectStore("anime");
      const entriesStore = transaction.objectStore("entries");
      const sourceStore = transaction.objectStore("sourceEntries");
      const resolutionStore = transaction.objectStore("conflictResolutions");
      const relationStore = transaction.objectStore("animeRelations");
      const deletionStore = transaction.objectStore("deletionIntents");
      const operationsStore = transaction.objectStore("syncOperations");
      const sessionsStore = transaction.objectStore("syncSessions");
      const membershipStore = transaction.objectStore("libraryMembership");

      const [sourceRecords, relations, operations, sessions] = await Promise.all([
        sourceStore.getAll(IDBKeyRange.bound([id, ""], [id, "\uffff"])),
        relationStore.getAll(),
        operationsStore.getAll(),
        sessionsStore.getAll(),
      ]);
      const relatedRelations = relations.filter(
        (relation) => relation.sourceAnimeId === id || relation.targetAnimeId === id,
      );

      // Deleting an anime must not leave unfinished journal entries pointing at
      // a record that no longer exists. Cancel the whole affected session so
      // its other pending operations cannot resume as an orphaned partial run.
      const interruptedSessionIds = new Set(
        operations
          .filter(
            (operation) =>
              operation.animeId === id &&
              (operation.status === "pending" || operation.status === "in_progress"),
          )
          .map((operation) => operation.sessionId),
      );
      const deletedAt = new Date().toISOString();
      const updatedOperations = operations.map((operation) => {
        if (
          !interruptedSessionIds.has(operation.sessionId) ||
          (operation.status !== "pending" && operation.status !== "in_progress")
        ) {
          return operation;
        }
        return {
          ...operation,
          status: "cancelled" as const,
          error: "Сеанс прерван удалением аниме из локальной библиотеки.",
          updatedAt: deletedAt,
        };
      });
      const updatedSessions = sessions.map((session) => {
        if (!interruptedSessionIds.has(session.sessionId)) return session;
        const sessionOperations = updatedOperations.filter(
          (operation) => operation.sessionId === session.sessionId,
        );
        return {
          ...session,
          status: "cancelled" as const,
          finishedAt: deletedAt,
          operationCount: sessionOperations.length,
          succeededCount: sessionOperations.filter(
            (operation) => operation.status === "succeeded",
          ).length,
          failedCount: sessionOperations.filter(
            (operation) => operation.status === "failed",
          ).length,
          pendingCount: 0,
          error: "Сеанс прерван удалением аниме из локальной библиотеки.",
        };
      });

      await Promise.all([
        animeStore.delete(id),
        entriesStore.delete(id),
        membershipStore.delete(id),
        resolutionStore.delete(id),
        ...sourceRecords.map((entry) => sourceStore.delete([entry.animeId, entry.source])),
        ...relatedRelations.map((relation) => relationStore.delete(relation.id)),
        ...deletionIntents.map((intent) => deletionStore.put(structuredClone(intent))),
        ...updatedOperations
          .filter((operation, index) => operation !== operations[index])
          .map((operation) => operationsStore.put(operation)),
        ...updatedSessions
          .filter((session, index) => session !== sessions[index])
          .map((session) => sessionsStore.put(session)),
      ]);

      await transactionDone;
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // The transaction may already have completed or aborted.
      }
      await transactionDone.catch(() => undefined);
      throw error;
    }
  }

  /**
   * Removes only the user's library membership and local state.
   * Catalog identity, relations and provider list rows remain available.
   */
  async removeFromLibrary(
    id: string,
    deletionIntents: SyncDeletionIntent[] = [],
  ): Promise<void> {
    if (deletionIntents.some((intent) => intent.animeId !== id)) {
      throw new Error("Deletion intents must belong to the anime being removed from the library");
    }
    if (deletionIntents.length > 0) {
      validateSnapshot({
        schemaVersion: 4,
        exportedAt: new Date().toISOString(),
        anime: [],
        entries: [],
        sourceEntries: [],
        conflictResolutions: [],
        animeRelations: [],
        deletionIntents,
      });
    }

    const transaction = this.db.transaction(
      ["anime", "entries", "sourceEntries", "conflictResolutions", "libraryMembership", "deletionIntents", "syncOperations", "syncSessions"],
      "readwrite",
    );
    const transactionDone = transaction.done;
    void transactionDone.catch(() => undefined);

    try {
      const animeStore = transaction.objectStore("anime");
      const entriesStore = transaction.objectStore("entries");
      const sourceStore = transaction.objectStore("sourceEntries");
      const resolutionStore = transaction.objectStore("conflictResolutions");
      const membershipStore = transaction.objectStore("libraryMembership");
      const deletionStore = transaction.objectStore("deletionIntents");
      const operationsStore = transaction.objectStore("syncOperations");
      const sessionsStore = transaction.objectStore("syncSessions");

      if (!(await animeStore.get(id))) {
        throw new Error("Аниме отсутствует в каталоге.");
      }

      const [operations, sessions] = await Promise.all([
        operationsStore.getAll(),
        sessionsStore.getAll(),
      ]);
      const interruptedSessionIds = new Set(
        operations
          .filter((operation) =>
            operation.animeId === id &&
            (operation.status === "pending" || operation.status === "in_progress"),
          )
          .map((operation) => operation.sessionId),
      );
      const removedAt = new Date().toISOString();
      const updatedOperations = operations.map((operation) => {
        if (!interruptedSessionIds.has(operation.sessionId) ||
            (operation.status !== "pending" && operation.status !== "in_progress")) return operation;
        return {
          ...operation,
          status: "cancelled" as const,
          error: "Сеанс прерван удалением тайтла из личной библиотеки.",
          updatedAt: removedAt,
        };
      });
      const updatedSessions = sessions.map((session) => {
        if (!interruptedSessionIds.has(session.sessionId)) return session;
        const sessionOperations = updatedOperations.filter((operation) => operation.sessionId === session.sessionId);
        return {
          ...session,
          status: "cancelled" as const,
          finishedAt: removedAt,
          operationCount: sessionOperations.length,
          succeededCount: sessionOperations.filter((operation) => operation.status === "succeeded").length,
          failedCount: sessionOperations.filter((operation) => operation.status === "failed").length,
          pendingCount: 0,
          error: "Сеанс прерван удалением тайтла из личной библиотеки.",
        };
      });

      await Promise.all([
        entriesStore.delete(id),
        membershipStore.delete(id),
        sourceStore.delete([id, "local"]),
        ...deletionIntents.map((intent) => deletionStore.put(structuredClone(intent))),
        ...updatedOperations
          .filter((operation, index) => operation !== operations[index])
          .map((operation) => operationsStore.put(operation)),
        ...updatedSessions
          .filter((session, index) => session !== sessions[index])
          .map((session) => sessionsStore.put(session)),
      ]);

      const remainingSourceEntries = await sourceStore.getAll(
        IDBKeyRange.bound([id, ""], [id, "\\uffff"]),
      );
      const resolution = await resolutionStore.get(id);
      const validResolutions = mergeConflictResolutions(
        remainingSourceEntries,
        resolution ? [resolution] : [],
      );
      const mergedEntry = buildMergedEntries(remainingSourceEntries, validResolutions)[0];
      if (mergedEntry) await entriesStore.put(mergedEntry);
      else await entriesStore.delete(id);
      if (resolution && validResolutions.length === 0) await resolutionStore.delete(id);

      await transactionDone;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await transactionDone.catch(() => undefined);
      throw error;
    }
  }

  async getDeletionIntents(provider?: SyncDeletionIntent["provider"]): Promise<SyncDeletionIntent[]> {
    const intents = await this.db.getAll("deletionIntents");
    return intents
      .filter((intent) => provider === undefined || intent.provider === provider)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((intent) => structuredClone(intent));
  }

  async deleteDeletionIntent(id: string): Promise<void> {
    await this.db.delete("deletionIntents", id);
  }

  /**
   * Removes only one provider's source entry and rebuilds the aggregate entry.
   * The anime identity and entries from other providers remain untouched.
   */
  async deleteSourceEntry(animeId: string, source: ServiceId): Promise<void> {
    const transaction = this.db.transaction(["entries", "sourceEntries", "conflictResolutions"], "readwrite");
    const transactionDone = transaction.done;
    void transactionDone.catch(() => undefined);
    try {
      const entriesStore = transaction.objectStore("entries");
      const sourceStore = transaction.objectStore("sourceEntries");
      const resolutionStore = transaction.objectStore("conflictResolutions");
      // Removing a provider row must never erase the user's own local state.
      await sourceStore.delete([animeId, source]);
      const remaining = await sourceStore.getAll(
        IDBKeyRange.bound([animeId, ""], [animeId, "\uffff"]),
      );
      const resolution = await resolutionStore.get(animeId);
      const validResolutions = mergeConflictResolutions(remaining, resolution ? [resolution] : []);
      const merged = buildMergedEntries(remaining, validResolutions)[0];
      if (merged) await entriesStore.put(merged);
      else await entriesStore.delete(animeId);
      if (resolution && validResolutions.length === 0) await resolutionStore.delete(animeId);
      await transactionDone;
    } catch (error) {
      try { transaction.abort(); } catch {}
      await transactionDone.catch(() => undefined);
      throw error;
    }
  }

  /**
   * Создаёт резервную копию V4.
   * Сохраняет исходные записи, решения конфликтов и связи аниме.
   */
  async snapshot(): Promise<AnimeSnapshotV4> {
    const transaction = this.db.transaction(
      [
        "anime",
        "entries",
        "sourceEntries",
        "conflictResolutions",
        "animeRelations",
        "deletionIntents",
        "libraryMembership",
      ],
      "readonly",
    );

    const [anime, entries, sourceEntries, storedResolutions, animeRelations, deletionIntents, memberships] =
      await Promise.all([
        transaction.objectStore("anime").getAll(),
        transaction.objectStore("entries").getAll(),
        transaction.objectStore("sourceEntries").getAll(),
        transaction.objectStore("conflictResolutions").getAll(),
        transaction.objectStore("animeRelations").getAll(),
        transaction.objectStore("deletionIntents").getAll(),
        transaction.objectStore("libraryMembership").getAll(),
      ]);

    await transaction.done;

    const conflictResolutions = mergeConflictResolutions(
      sourceEntries,
      storedResolutions,
    );
    const animeIds = new Set(anime.map((item) => item.id));

    return {
      schemaVersion: 4,
      exportedAt: new Date().toISOString(),
      anime: anime.map((item) => structuredClone(item)),
      entries: entries.map((item) => structuredClone(item)),
      libraryMembership: memberships
        .filter((membership) => membership.inLibrary !== false && animeIds.has(membership.animeId))
        .map((membership) => membership.animeId),
      sourceEntries: sourceEntries.map((item) => structuredClone(item)),
      conflictResolutions: conflictResolutions.map((item) =>
        structuredClone(item),
      ),
      animeRelations: animeRelations.map((item) => structuredClone(item)),
      deletionIntents: deletionIntents.map((item) => structuredClone(item)),
    };
  }

  /**
   * Exports all user-owned local data in one readonly transaction.
   * Authentication credentials are held outside IndexedDB and are never exported.
   */
  async fullBackupSnapshot(): Promise<AnimeFullBackupV1> {
    const transaction = this.db.transaction(
      [
        "anime",
        "entries",
        "sourceEntries",
        "conflictResolutions",
        "animeRelations",
        "deletionIntents",
        "syncOperations",
        "syncSessions",
        "importHistory",
        "libraryMembership",
      ],
      "readonly",
    );

    const [
      anime,
      entries,
      sourceEntries,
      storedResolutions,
      animeRelations,
      deletionIntents,
      syncOperations,
      syncSessions,
      importHistory,
      memberships,
    ] = await Promise.all([
      transaction.objectStore("anime").getAll(),
      transaction.objectStore("entries").getAll(),
      transaction.objectStore("sourceEntries").getAll(),
      transaction.objectStore("conflictResolutions").getAll(),
      transaction.objectStore("animeRelations").getAll(),
      transaction.objectStore("deletionIntents").getAll(),
      transaction.objectStore("syncOperations").getAll(),
      transaction.objectStore("syncSessions").getAll(),
      transaction.objectStore("importHistory").getAll(),
      transaction.objectStore("libraryMembership").getAll(),
    ]);
    await transaction.done;

    const exportedAt = new Date().toISOString();
    const animeIds = new Set(anime.map((item) => item.id));
    const library: AnimeSnapshotV4 = {
      schemaVersion: 4,
      exportedAt,
      anime: anime.map((item) => structuredClone(item)),
      entries: entries.map((item) => structuredClone(item)),
      libraryMembership: memberships
        .filter((membership) => membership.inLibrary !== false)
        .map((membership) => membership.animeId),
      sourceEntries: sourceEntries.map((item) => structuredClone(item)),
      conflictResolutions: mergeConflictResolutions(sourceEntries, storedResolutions)
        .map((item) => structuredClone(item)),
      animeRelations: animeRelations.map((item) => structuredClone(item)),
      deletionIntents: deletionIntents.map((item) => structuredClone(item)),
    };

    return validateAnimeFullBackup({
      format: "mido-anime-sync-full-backup",
      version: 1,
      exportedAt,
      library,
      syncOperations,
      syncSessions,
      importHistory,
    });
  }

  /**
   * Restores library data and merges operational history in the same IndexedDB transaction.
   * Pending operations from both the current database and backup are cancelled, never replayed.
   */
  async restoreFullBackup(value: unknown): Promise<void> {
    const backup = validateAnimeFullBackup(value);
    await this.restoreSnapshot(backup.library, backup);
  }

  /**
   * Объединяет входящую резервную копию с текущей библиотекой.
   * Существующие аниме, записи и связи не удаляются.
   */
  async mergeSnapshot(value: unknown): Promise<void> {
    const incoming = validateSnapshot(value);
    const current = await this.snapshot();

    const animeMap = new Map<string, AnimeIdentity>();

    for (const item of current.anime) {
      animeMap.set(item.id, structuredClone(item));
    }

    for (const item of incoming.anime) {
      const existing = animeMap.get(item.id);

      animeMap.set(
        item.id,
        existing ? mergeAnimeIdentity(existing, item) : structuredClone(item),
      );
    }

    const anime = [...animeMap.values()];

    // The incoming snapshot and current library may each be valid separately,
    // yet collide when combined. Validate the complete result before writing.
    for (const item of anime) {
      assertExternalIdsDoNotConflict(item, anime);
    }

    const sourceEntries = mergeSourceEntries(
      current.sourceEntries,
      incoming.sourceEntries,
    );

    const conflictResolutions = mergeConflictResolutions(
      sourceEntries,
      current.conflictResolutions,
      incoming.conflictResolutions,
    );

    const entries = buildMergedEntries(sourceEntries, conflictResolutions);

    const animeRelations = mergeAnimeRelations(
      current.animeRelations,
      incoming.animeRelations,
    );

    assertRelationsReferenceExistingAnime(
      animeRelations,
      new Set(anime.map((item) => item.id)),
    );

    const transaction = this.db.transaction(
      [
        "anime",
        "entries",
        "sourceEntries",
        "conflictResolutions",
        "animeRelations",
        "deletionIntents",
        "libraryMembership",
      ],
      "readwrite",
    );

    const animeStore = transaction.objectStore("anime");
    const entriesStore = transaction.objectStore("entries");
    const sourceEntriesStore = transaction.objectStore("sourceEntries");
    const resolutionStore = transaction.objectStore("conflictResolutions");
    const relationStore = transaction.objectStore("animeRelations");
    const deletionStore = transaction.objectStore("deletionIntents");
    const membershipStore = transaction.objectStore("libraryMembership");
    const pendingDeletions = await deletionStore.getAll();
    const intentsToCancel = pendingDeletions.filter((intent) => {
      const service = getProviderServiceId(intent.provider);
      return anime.some((item) => item.externalIds[service] === intent.externalId);
    });

    const requests = [
      ...intentsToCancel.map((intent) => deletionStore.delete(intent.id)),
      ...anime.map((item) => animeStore.put(structuredClone(item))),
      ...entries.map((item) => entriesStore.put(structuredClone(item))),
      ...sourceEntries.map((item) =>
        sourceEntriesStore.put(structuredClone(item)),
      ),
      ...conflictResolutions.map((item) =>
        resolutionStore.put(structuredClone(item)),
      ),
      ...animeRelations.map((item) => relationStore.put(structuredClone(item))),
      ...(incoming.libraryMembership ?? incoming.entries.map((entry) => entry.animeId)).map((animeId) => membershipStore.put({
        animeId,
        inLibrary: true,
        updatedAt: new Date().toISOString(),
        origin: "snapshot-import",
      })),
    ];

    await Promise.all(requests);
    await transaction.done;
  }

  /**
   * Безопасно объединяет импортированный снимок с текущей библиотекой,
   * учитывая выбранные пользователем соответствия ID.
   *
   * mappings: ID импортируемого аниме -> ID существующего аниме.
   * Все изменения выполняются в одной транзакции.
   */
  async mergeSnapshotWithMappings(
    value: unknown,
    mappings: Record<string, string>,
  ): Promise<void> {
    const incoming = validateSnapshot(value);

    if (!mappings || typeof mappings !== "object" || Array.isArray(mappings)) {
      throw new Error("Invalid anime mappings");
    }

    const incomingIds = new Set(incoming.anime.map((anime) => anime.id));
    const mappingEntries = Object.entries(mappings);
    const sourceIds = new Set<string>();
    const targetIds = new Set<string>();

    for (const [sourceId, targetId] of mappingEntries) {
      if (
        typeof sourceId !== "string" ||
        typeof targetId !== "string" ||
        !incomingIds.has(sourceId)
      ) {
        throw new Error(`Invalid import mapping: ${sourceId}`);
      }

      if (sourceId === targetId) {
        throw new Error("Unnecessary self mapping");
      }

      if (sourceIds.has(sourceId) || targetIds.has(targetId)) {
        throw new Error("Duplicate anime mapping detected");
      }

      sourceIds.add(sourceId);
      targetIds.add(targetId);
    }

    for (const targetId of targetIds) {
      if (sourceIds.has(targetId)) {
        throw new Error("Chained anime mappings are not allowed");
      }
    }

    const transaction = this.db.transaction(
      [
        "anime",
        "entries",
        "sourceEntries",
        "conflictResolutions",
        "animeRelations",
        "deletionIntents",
        "libraryMembership",
      ],
      "readwrite",
    );

    const transactionDone = transaction.done;
    void transactionDone.catch(() => undefined);

    const animeStore = transaction.objectStore("anime");
    const entriesStore = transaction.objectStore("entries");
    const sourceStore = transaction.objectStore("sourceEntries");
    const resolutionStore = transaction.objectStore("conflictResolutions");
    const relationStore = transaction.objectStore("animeRelations");
    const deletionStore = transaction.objectStore("deletionIntents");
    const membershipStore = transaction.objectStore("libraryMembership");

    try {
      const [
        currentAnime,
        currentEntries,
        currentSourceEntries,
        currentResolutions,
        currentRelations,
        currentDeletionIntents,
        currentMemberships,
      ] = await Promise.all([
        animeStore.getAll(),
        entriesStore.getAll(),
        sourceStore.getAll(),
        resolutionStore.getAll(),
        relationStore.getAll(),
        deletionStore.getAll(),
        membershipStore.getAll(),
      ]);

      const currentAnimeMap = new Map(
        currentAnime.map((anime) => [anime.id, anime]),
      );

      for (const [sourceId, targetId] of mappingEntries) {
        if (!currentAnimeMap.has(targetId)) {
          throw new Error(`Mapping target not found: ${targetId}`);
        }

        if (currentAnimeMap.has(sourceId)) {
          throw new Error(`Import ID already exists in library: ${sourceId}`);
        }
      }

      const resolvedIds = new Set<string>();

      for (const anime of incoming.anime) {
        const resolvedId = mappings[anime.id] ?? anime.id;

        if (resolvedIds.has(resolvedId)) {
          throw new Error(
            `Multiple imported anime map to the same ID: ${resolvedId}`,
          );
        }

        resolvedIds.add(resolvedId);
      }

      const animeMap = new Map<string, AnimeIdentity>();

      for (const anime of currentAnime) {
        animeMap.set(anime.id, structuredClone(anime));
      }

      for (const importedAnime of incoming.anime) {
        const targetId = mappings[importedAnime.id] ?? importedAnime.id;
        const existing = animeMap.get(targetId);

        if (existing) {
          animeMap.set(
            targetId,
            mergeAnimeForReconciliation(existing, importedAnime),
          );
        } else {
          animeMap.set(targetId, {
            ...structuredClone(importedAnime),
            id: targetId,
          });
        }
      }

      const currentSourceAnimeIds = new Set(
        currentSourceEntries.map((entry) => entry.animeId),
      );

      const currentFallbackEntries = currentEntries
        .filter((entry) => !currentSourceAnimeIds.has(entry.animeId))
        .map((entry) => structuredClone(entry));

      const incomingSourceAnimeIds = new Set(
        incoming.sourceEntries.map((entry) => entry.animeId),
      );

      const incomingFallbackEntries = incoming.entries
        .filter((entry) => !incomingSourceAnimeIds.has(entry.animeId))
        .map((entry) => structuredClone(entry));

      const remappedIncomingEntries: AnimeSourceEntry[] = [
        ...incoming.sourceEntries,
        ...incomingFallbackEntries,
      ].map((entry) => ({
        ...structuredClone(entry),
        animeId: mappings[entry.animeId] ?? entry.animeId,
      }));

      const allCurrentSourceEntries: AnimeSourceEntry[] = [
        ...currentSourceEntries.map((entry) => structuredClone(entry)),
        ...currentFallbackEntries,
      ];

      const mergedSourceEntries = mergeSourceEntries(
        allCurrentSourceEntries,
        remappedIncomingEntries,
      );

      const remappedIncomingResolutions = incoming.conflictResolutions.map(
        (resolution) => ({
          ...structuredClone(resolution),
          animeId: mappings[resolution.animeId] ?? resolution.animeId,
        }),
      );

      const mergedResolutions = mergeConflictResolutions(
        mergedSourceEntries,
        currentResolutions,
        remappedIncomingResolutions,
      );

      const mergedEntries = buildMergedEntries(
        mergedSourceEntries,
        mergedResolutions,
      );

      for (const entry of mergedSourceEntries) {
        if (!animeMap.has(entry.animeId)) {
          throw new Error(
            `Source entry references missing anime: ${entry.animeId}`,
          );
        }
      }

      const remappedIncomingRelations = remapAnimeRelations(
        incoming.animeRelations,
        mappings,
      );

      const mergedRelations = mergeAnimeRelations(
        currentRelations,
        remappedIncomingRelations,
      );

      assertRelationsReferenceExistingAnime(
        mergedRelations,
        new Set(animeMap.keys()),
      );

      const mergedAnime = [...animeMap.values()];
      // Validate after applying mappings so remapped records are checked
      // against every other record in the final library.
      for (const item of mergedAnime) {
        assertExternalIdsDoNotConflict(item, mergedAnime);
      }

      const deletionIntentsToCancel = currentDeletionIntents.filter((intent) => {
        const service = getProviderServiceId(intent.provider);
        return mergedAnime.some((item) => item.externalIds[service] === intent.externalId);
      });

      await Promise.all([
        entriesStore.clear(),
        resolutionStore.clear(),
        relationStore.clear(),
        ...deletionIntentsToCancel.map((intent) => deletionStore.delete(intent.id)),

        ...[...animeMap.values()].map((anime) =>
          animeStore.put(structuredClone(anime)),
        ),

        ...mergedSourceEntries.map((entry) =>
          sourceStore.put(structuredClone(entry)),
        ),

        ...mergedEntries.map((entry) =>
          entriesStore.put(structuredClone(entry)),
        ),

        ...mergedResolutions.map((resolution) =>
          resolutionStore.put(structuredClone(resolution)),
        ),

        ...mergedRelations.map((relation) =>
          relationStore.put(structuredClone(relation)),
        ),
        ...(incoming.libraryMembership ?? incoming.entries.map((entry) => entry.animeId)).map((animeId) => membershipStore.put({
          animeId: mappings[animeId] ?? animeId,
          inLibrary: true,
          updatedAt: new Date().toISOString(),
          origin: "snapshot-import",
        })),
        ...currentMemberships.map((membership) => membershipStore.put(structuredClone(membership))),
      ]);

      await transactionDone;
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // Транзакция могла уже завершиться или прерваться.
      }

      await transactionDone.catch(() => undefined);
      throw error;
    }
  }

  /**
   * Полностью заменяет библиотеку из резервной копии.
   * Использует тот же атомарный restore-путь, чтобы незавершённые
   * операции и сессии не оставались привязанными к удалённым anime ID.
   */
  async importSnapshot(value: unknown): Promise<void> {
    await this.restoreSnapshot(value);
  }

  /**
   * Полностью восстанавливает библиотеку и одновременно обезвреживает
   * незавершённые операции синхронизации. История завершённых операций
   * и прошлых сессий сохраняется.
   *
   * Все изменения выполняются одной IndexedDB-транзакцией: либо применится
   * весь снимок вместе с обновлением журнала, либо не изменится ничего.
   */
  async restoreSnapshot(value: unknown, operationalBackup?: AnimeFullBackupV1): Promise<void> {
    const snapshot = validateSnapshot(value);
    const restoredMembershipIds = snapshot.libraryMembership ?? snapshot.entries.map((entry) => entry.animeId);
    const membershipIdSet = new Set(restoredMembershipIds);
    const sourceAnimeIds = new Set(snapshot.sourceEntries.map((entry) => entry.animeId));
    const fallbackLocalEntries = snapshot.entries
      .filter((entry) => membershipIdSet.has(entry.animeId) && !sourceAnimeIds.has(entry.animeId))
      .map((entry) => ({ ...structuredClone(entry), source: "local" as const }));
    const restoredSourceEntries = mergeSourceEntries(snapshot.sourceEntries, fallbackLocalEntries);
    const conflictResolutions = mergeConflictResolutions(
      restoredSourceEntries,
      snapshot.conflictResolutions,
    );
    const entries = buildMergedEntries(restoredSourceEntries, conflictResolutions);

    assertRelationsReferenceExistingAnime(
      snapshot.animeRelations,
      new Set(snapshot.anime.map((anime) => anime.id)),
    );

    const transaction = this.db.transaction(
      [
        "anime",
        "entries",
        "sourceEntries",
        "conflictResolutions",
        "animeRelations",
        "syncOperations",
        "syncSessions",
        "deletionIntents",
        "importHistory",
        "libraryMembership",
      ],
      "readwrite",
    );
    const transactionDone = transaction.done;
    void transactionDone.catch(() => undefined);

    try {
      const animeStore = transaction.objectStore("anime");
      const entriesStore = transaction.objectStore("entries");
      const sourceEntriesStore = transaction.objectStore("sourceEntries");
      const resolutionStore = transaction.objectStore("conflictResolutions");
      const relationStore = transaction.objectStore("animeRelations");
      const operationsStore = transaction.objectStore("syncOperations");
      const sessionsStore = transaction.objectStore("syncSessions");
      const deletionIntentsStore = transaction.objectStore("deletionIntents");
      const importHistoryStore = transaction.objectStore("importHistory");
      const membershipStore = transaction.objectStore("libraryMembership");

      const [currentOperations, currentSessions, currentImportHistory] = await Promise.all([
        operationsStore.getAll(),
        sessionsStore.getAll(),
        importHistoryStore.getAll(),
      ]);
      const mergeById = <T,>(current: T[], incoming: T[], getId: (item: T) => string): T[] => {
        const merged = new Map(current.map((item) => [getId(item), item]));
        for (const item of incoming) merged.set(getId(item), item);
        return [...merged.values()];
      };
      const operations = operationalBackup
        ? mergeById(currentOperations, operationalBackup.syncOperations, (item) => item.id)
        : currentOperations;
      const sessions = operationalBackup
        ? mergeById(currentSessions, operationalBackup.syncSessions, (item) => item.sessionId)
        : currentSessions;
      const importHistory = operationalBackup
        ? mergeById(currentImportHistory, operationalBackup.importHistory, (item) => item.id)
        : currentImportHistory;

      const restoredAt = new Date().toISOString();
      const interruptedSessionIds = new Set<string>();

      const updatedOperations = operations.map((operation) => {
        if (operation.status !== "pending" && operation.status !== "in_progress") {
          return operation;
        }

        interruptedSessionIds.add(operation.sessionId);
        return {
          ...operation,
          status: "cancelled" as const,
          error: "Операция прервана восстановлением резервной копии. Запусти новую синхронизацию.",
          updatedAt: restoredAt,
        };
      });

      const updatedSessions = sessions.map((session) => {
        if (!interruptedSessionIds.has(session.sessionId) && session.status !== "running") return session;

        const sessionOperations = updatedOperations.filter(
          (operation) => operation.sessionId === session.sessionId,
        );
        const failedCount = sessionOperations.filter(
          (operation) => operation.status === "failed",
        ).length;

        return {
          ...session,
          status: "cancelled" as const,
          finishedAt: restoredAt,
          operationCount: sessionOperations.length,
          succeededCount: sessionOperations.filter(
            (operation) => operation.status === "succeeded",
          ).length,
          failedCount,
          pendingCount: 0,
          error: "Сессия прервана восстановлением резервной копии.",
        };
      });

      await Promise.all([
        animeStore.clear(),
        entriesStore.clear(),
        sourceEntriesStore.clear(),
        resolutionStore.clear(),
        relationStore.clear(),
        deletionIntentsStore.clear(),
        membershipStore.clear(),
        ...(operationalBackup ? [operationsStore.clear(), sessionsStore.clear(), importHistoryStore.clear()] : []),
      ]);

      await Promise.all([
        ...snapshot.anime.map((item) => animeStore.put(structuredClone(item))),
        ...entries.map((item) => entriesStore.put(structuredClone(item))),
        ...restoredSourceEntries.map((item) =>
          sourceEntriesStore.put(structuredClone(item)),
        ),
        ...restoredMembershipIds.map((animeId) => membershipStore.put({
          animeId,
          inLibrary: true,
          updatedAt: new Date().toISOString(),
          origin: "snapshot-restore",
        })),
        ...conflictResolutions.map((item) =>
          resolutionStore.put(structuredClone(item)),
        ),
        ...snapshot.animeRelations.map((item) =>
          relationStore.put(structuredClone(item)),
        ),
        ...(snapshot.deletionIntents ?? []).map((item) =>
          deletionIntentsStore.put(structuredClone(item)),
        ),
        ...(operationalBackup
          ? updatedOperations.map((operation) => operationsStore.put(operation))
          : updatedOperations
              .filter((operation, index) => operation !== operations[index])
              .map((operation) => operationsStore.put(operation))),
        ...(operationalBackup
          ? updatedSessions.map((session) => sessionsStore.put(session))
          : updatedSessions
              .filter((session, index) => session !== sessions[index])
              .map((session) => sessionsStore.put(session))),
        ...(operationalBackup
          ? importHistory.map((record) => importHistoryStore.put(structuredClone(record)))
          : []),
      ]);

      await transactionDone;
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // Транзакция могла уже завершиться или прерваться.
      }
      await transactionDone.catch(() => undefined);
      throw error;
    }
  }

  /**
   * Полностью очищает локальную библиотеку, сохраняя историю синхронизации.
   * Незавершённые операции и запущенные сеансы помечаются отменёнными.
   */
  /**
   * Clears only the personal library. Shared catalog metadata, relations and
   * provider list snapshots remain intact; no remote provider data is changed.
   * Pending sync sessions are cancelled so they cannot repopulate stale state.
   */
  async clearLibrary(): Promise<void> {
    const transaction = this.db.transaction(
      [
        "entries",
        "sourceEntries",
        "conflictResolutions",
        "libraryMembership",
        "deletionIntents",
        "syncOperations",
        "syncSessions",
      ],
      "readwrite",
    );
    const transactionDone = transaction.done;
    void transactionDone.catch(() => undefined);

    try {
      const entriesStore = transaction.objectStore("entries");
      const sourceEntriesStore = transaction.objectStore("sourceEntries");
      const resolutionStore = transaction.objectStore("conflictResolutions");
      const membershipStore = transaction.objectStore("libraryMembership");
      const deletionIntentsStore = transaction.objectStore("deletionIntents");
      const operationsStore = transaction.objectStore("syncOperations");
      const sessionsStore = transaction.objectStore("syncSessions");

      const [sourceEntries, operations, sessions] = await Promise.all([
        sourceEntriesStore.getAll(),
        operationsStore.getAll(),
        sessionsStore.getAll(),
      ]);
      const clearedAt = new Date().toISOString();
      const interruptedSessionIds = new Set<string>();
      const updatedOperations = operations.map((operation) => {
        if (operation.status !== "pending" && operation.status !== "in_progress") return operation;
        interruptedSessionIds.add(operation.sessionId);
        return {
          ...operation,
          status: "cancelled" as const,
          error: "Операция прервана очисткой личной библиотеки.",
          updatedAt: clearedAt,
        };
      });
      const updatedSessions = sessions.map((session) => {
        if (session.status !== "running" && !interruptedSessionIds.has(session.sessionId)) return session;
        const sessionOperations = updatedOperations.filter((operation) => operation.sessionId === session.sessionId);
        return {
          ...session,
          status: "cancelled" as const,
          finishedAt: clearedAt,
          operationCount: sessionOperations.length,
          succeededCount: sessionOperations.filter((operation) => operation.status === "succeeded").length,
          failedCount: sessionOperations.filter((operation) => operation.status === "failed").length,
          pendingCount: 0,
          error: "Сеанс прерван очисткой личной библиотеки.",
        };
      });

      const localAnimeIds = new Set(sourceEntries.filter((entry) => entry.source === "local").map((entry) => entry.animeId));
      await Promise.all([
        membershipStore.clear(),
        deletionIntentsStore.clear(),
        ...sourceEntries
          .filter((entry) => entry.source === "local")
          .map((entry) => sourceEntriesStore.delete([entry.animeId, "local"])),
        ...updatedOperations
          .filter((operation, index) => operation !== operations[index])
          .map((operation) => operationsStore.put(operation)),
        ...updatedSessions
          .filter((session, index) => session !== sessions[index])
          .map((session) => sessionsStore.put(session)),
      ]);

      for (const animeId of localAnimeIds) {
        const remaining = await sourceEntriesStore.getAll(
          IDBKeyRange.bound([animeId, ""], [animeId, "\uffff"]),
        );
        const resolution = await resolutionStore.get(animeId);
        const validResolutions = mergeConflictResolutions(remaining, resolution ? [resolution] : []);
        const merged = buildMergedEntries(remaining, validResolutions)[0];
        if (merged) await entriesStore.put(merged);
        else await entriesStore.delete(animeId);
        if (resolution && validResolutions.length === 0) await resolutionStore.delete(animeId);
      }

      await transactionDone;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await transactionDone.catch(() => undefined);
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }
}