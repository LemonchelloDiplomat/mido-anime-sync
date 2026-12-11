import type {
  AnimeSnapshotV4,
  AnimeListEntry,
  SyncOperation,
  SyncSession,
} from "../core/types.js";
import {
  CATALOG_METADATA_FIELDS,
  type CatalogMetadataField,
  type CatalogMetadataProvenanceMap,
  type CatalogMetadataSource,
  type ProviderLibraryDeletionIntent,
} from "../core/catalog-library-model.js";
import { validateEntry, validateSnapshot } from "./snapshot-validation.js";

export interface AccountImportHistoryRecord {
  id: string;
  provider: "animego" | "yummyanime";
  kind: "account_list_import";
  status: "succeeded" | "failed";
  importedCount: number;
  skippedCount: number;
  startedAt: string;
  finishedAt: string;
  error?: string;
}

export interface AnimeFullBackupV1 {
  format: "mido-anime-sync-full-backup";
  /** Version 1 is accepted for backward compatibility; exports use version 2. */
  version: 1 | 2;
  exportedAt: string;
  /** Catalogue, personal library, source rows, relations and deletion intents. */
  library: AnimeSnapshotV4;
  /** Historical journal. Active operations are cancelled when restored. */
  syncOperations: SyncOperation[];
  syncSessions: SyncSession[];
  importHistory: AccountImportHistoryRecord[];
  /** Present in v2. Per-title provenance is kept outside editable anime metadata. */
  metadataProvenance?: AnimeMetadataProvenanceBackupRecord[];
  /** Present in v2. Durable remote removals for all six connected providers. */
  providerDeletionIntents?: ProviderLibraryDeletionIntent[];
}

export interface AnimeMetadataProvenanceBackupRecord {
  animeId: string;
  provenance: CatalogMetadataProvenanceMap;
  sources: CatalogMetadataSource[];
}

const SYNC_PROVIDERS = ["mal", "anilist", "shikimori"] as const;
const SYNC_STATUSES = ["pending", "in_progress", "succeeded", "failed", "cancelled"] as const;
const SESSION_STATUSES = ["running", "succeeded", "failed", "cancelled"] as const;
const DIRECTIONS = ["local", "remote"] as const;
const OPERATION_KINDS = ["create", "update", "delete"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function validateSyncOperations(value: unknown): SyncOperation[] {
  if (!Array.isArray(value) || value.length > 500_000) {
    throw new Error("Некорректный журнал операций синхронизации в резервной копии.");
  }

  const ids = new Set<string>();
  return value.map((raw) => {
    if (!isRecord(raw) ||
      !isNonEmptyString(raw.id) ||
      !isNonEmptyString(raw.sessionId) ||
      !SYNC_PROVIDERS.includes(raw.provider as (typeof SYNC_PROVIDERS)[number]) ||
      !DIRECTIONS.includes(raw.direction as (typeof DIRECTIONS)[number]) ||
      !OPERATION_KINDS.includes(raw.kind as (typeof OPERATION_KINDS)[number]) ||
      !isNonEmptyString(raw.animeId) ||
      !SYNC_STATUSES.includes(raw.status as (typeof SYNC_STATUSES)[number]) ||
      !isCount(raw.attempts) ||
      !isTimestamp(raw.createdAt) ||
      !isTimestamp(raw.updatedAt)
    ) {
      throw new Error("В резервной копии обнаружена некорректная операция синхронизации.");
    }
    if (ids.has(raw.id)) throw new Error("В резервной копии повторяется ID операции синхронизации.");
    ids.add(raw.id);

    if (!isRecord(raw.entry)) {
      throw new Error("В операции синхронизации отсутствует запись аниме.");
    }
    const entry = raw.entry as unknown as AnimeListEntry;
    validateEntry(entry);
    if (entry.animeId !== raw.animeId) {
      throw new Error("ID аниме в операции синхронизации не совпадает с её записью.");
    }
    if (raw.externalId !== undefined && !isNonEmptyString(raw.externalId)) {
      throw new Error("Некорректный внешний ID в журнале синхронизации.");
    }
    if (raw.error !== undefined && typeof raw.error !== "string") {
      throw new Error("Некорректная ошибка в журнале синхронизации.");
    }

    return structuredClone({ ...raw, entry }) as unknown as SyncOperation;
  });
}

function validateSyncSessions(value: unknown): SyncSession[] {
  if (!Array.isArray(value) || value.length > 100_000) {
    throw new Error("Некорректная история сессий синхронизации в резервной копии.");
  }

  const ids = new Set<string>();
  return value.map((raw) => {
    if (!isRecord(raw) ||
      !isNonEmptyString(raw.sessionId) ||
      !SYNC_PROVIDERS.includes(raw.provider as (typeof SYNC_PROVIDERS)[number]) ||
      !SESSION_STATUSES.includes(raw.status as (typeof SESSION_STATUSES)[number]) ||
      !isTimestamp(raw.startedAt) ||
      (raw.finishedAt !== undefined && !isTimestamp(raw.finishedAt)) ||
      !isCount(raw.operationCount) ||
      !isCount(raw.succeededCount) ||
      !isCount(raw.failedCount) ||
      !isCount(raw.pendingCount) ||
      !isCount(raw.unchangedCount) ||
      !isCount(raw.conflictCount) ||
      !isCount(raw.recoveredCount)
    ) {
      throw new Error("В резервной копии обнаружена некорректная сессия синхронизации.");
    }
    if (ids.has(raw.sessionId)) throw new Error("В резервной копии повторяется ID сессии синхронизации.");
    ids.add(raw.sessionId);
    if (raw.error !== undefined && typeof raw.error !== "string") {
      throw new Error("Некорректная ошибка в истории синхронизации.");
    }
    return structuredClone(raw) as unknown as SyncSession;
  });
}

function validateImportHistory(value: unknown): AccountImportHistoryRecord[] {
  if (!Array.isArray(value) || value.length > 100_000) {
    throw new Error("Некорректная история импорта в резервной копии.");
  }
  const ids = new Set<string>();
  return value.map((raw) => {
    if (!isRecord(raw) ||
      !isNonEmptyString(raw.id) ||
      (raw.provider !== "animego" && raw.provider !== "yummyanime") ||
      raw.kind !== "account_list_import" ||
      (raw.status !== "succeeded" && raw.status !== "failed") ||
      !isCount(raw.importedCount) ||
      !isCount(raw.skippedCount) ||
      !isTimestamp(raw.startedAt) ||
      !isTimestamp(raw.finishedAt) ||
      (raw.error !== undefined && typeof raw.error !== "string")
    ) {
      throw new Error("В резервной копии обнаружена некорректная запись истории импорта.");
    }
    if (ids.has(raw.id)) throw new Error("В резервной копии повторяется ID записи истории импорта.");
    ids.add(raw.id);
    return structuredClone(raw) as unknown as AccountImportHistoryRecord;
  });
}

function validateProviderDeletionIntents(value: unknown): ProviderLibraryDeletionIntent[] {
  if (!Array.isArray(value) || value.length > 500_000) {
    throw new Error("Некорректная очередь удаления провайдеров в резервной копии.");
  }
  const providers = ["myanimelist", "anilist", "shikimori", "animego", "yummyanime", "anixart"];
  const ids = new Set<string>();
  return value.map((raw) => {
    if (!isRecord(raw) ||
      !isNonEmptyString(raw.id) ||
      !isNonEmptyString(raw.userId) ||
      !isNonEmptyString(raw.catalogAnimeId) ||
      !providers.includes(String(raw.provider)) ||
      !isNonEmptyString(raw.externalId) ||
      !isNonEmptyString(raw.providerEntryRecordId) ||
      !isTimestamp(raw.requestedAt) ||
      (raw.providerEntryId !== undefined &&
        typeof raw.providerEntryId !== "string" && typeof raw.providerEntryId !== "number")) {
      throw new Error("В резервной копии обнаружена некорректная очередь удаления провайдера.");
    }
    if (ids.has(raw.id)) throw new Error("В очереди удаления провайдера повторяется ID.");
    ids.add(raw.id);
    return structuredClone(raw) as unknown as ProviderLibraryDeletionIntent;
  });
}

function validateMetadataProvenance(value: unknown, animeIds: Set<string>): AnimeMetadataProvenanceBackupRecord[] {
  if (!Array.isArray(value) || value.length > 500_000) {
    throw new Error("Некорректное происхождение метаданных в резервной копии.");
  }
  const fields = new Set<string>(CATALOG_METADATA_FIELDS);
  const providers = ["myanimelist", "anilist", "shikimori", "animego", "yummyanime", "anixart"];
  const seen = new Set<string>();
  return value.map((raw) => {
    if (!isRecord(raw) || !isNonEmptyString(raw.animeId) || !animeIds.has(raw.animeId) ||
      seen.has(raw.animeId) || !isRecord(raw.provenance) || !Array.isArray(raw.sources)) {
      throw new Error("Некорректная запись происхождения метаданных.");
    }
    seen.add(raw.animeId);
    const provenance: CatalogMetadataProvenanceMap = {};
    for (const [field, rawSource] of Object.entries(raw.provenance)) {
      if (!fields.has(field) || !isRecord(rawSource) ||
        (rawSource.origin !== "provider" && rawSource.origin !== "legacy_unknown") ||
        !["verified", "inferred", "unknown"].includes(String(rawSource.confidence)) ||
        (rawSource.provider !== null && !providers.includes(String(rawSource.provider))) ||
        (rawSource.externalId !== null && !isNonEmptyString(rawSource.externalId)) ||
        (rawSource.fetchedAt !== null && !isTimestamp(rawSource.fetchedAt))) {
        throw new Error("Некорректный источник поля метаданных.");
      }
      const providerOrigin = rawSource.origin === "provider";
      if (providerOrigin !== (rawSource.provider !== null && rawSource.externalId !== null && rawSource.fetchedAt !== null)) {
        throw new Error("Источник метаданных не содержит согласованную идентичность провайдера.");
      }
      provenance[field as CatalogMetadataField] = structuredClone(rawSource) as unknown as NonNullable<CatalogMetadataProvenanceMap[CatalogMetadataField]>;
    }
    const sources: CatalogMetadataSource[] = raw.sources.map((source) => {
      if (!isRecord(source) || !providers.includes(String(source.provider)) ||
        !isNonEmptyString(source.externalId) || !isTimestamp(source.fetchedAt) ||
        !Array.isArray(source.suppliedFields) ||
        source.suppliedFields.some((field) => typeof field !== "string" || !fields.has(field))) {
        throw new Error("Некорректная запись источника метаданных.");
      }
      return structuredClone(source) as unknown as CatalogMetadataSource;
    });
    return { animeId: raw.animeId, provenance, sources };
  });
}

/** Validate a complete user-data backup before any IndexedDB write is attempted. */
export function validateAnimeFullBackup(value: unknown): AnimeFullBackupV1 {
  if (!isRecord(value) ||
    value.format !== "mido-anime-sync-full-backup" ||
    (value.version !== 1 && value.version !== 2) ||
    !isTimestamp(value.exportedAt)
  ) {
    throw new Error("Формат полной резервной копии Mido не распознан.");
  }

  const library = validateSnapshot(value.library);
  if (library.schemaVersion !== 4) {
    throw new Error("Полная резервная копия содержит неподдерживаемую версию библиотеки.");
  }

  const metadataProvenance = value.version === 2
    ? validateMetadataProvenance(value.metadataProvenance, new Set(library.anime.map((anime) => anime.id)))
    : undefined;
  const providerDeletionIntents = value.version === 2 && value.providerDeletionIntents !== undefined
    ? validateProviderDeletionIntents(value.providerDeletionIntents)
    : undefined;

  return {
    format: "mido-anime-sync-full-backup",
    version: value.version,
    exportedAt: value.exportedAt,
    library,
    syncOperations: validateSyncOperations(value.syncOperations),
    syncSessions: validateSyncSessions(value.syncSessions),
    importHistory: validateImportHistory(value.importHistory),
    ...(metadataProvenance ? { metadataProvenance } : {}),
    ...(providerDeletionIntents ? { providerDeletionIntents } : {}),
  };
}
