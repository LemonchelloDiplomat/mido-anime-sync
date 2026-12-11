import type {
  AnimeSnapshotV4,
  AnimeListEntry,
  SyncOperation,
  SyncSession,
} from "../core/types.js";
import { validateEntry, validateSnapshot } from "./snapshot-validation.js";
import type { ProviderWriteJob } from "../services/durable-provider-write-queue.js";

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
  version: 1;
  exportedAt: string;
  /** Catalogue, personal library, source rows, relations and deletion intents. */
  library: AnimeSnapshotV4;
  /** Historical journal. Active operations are cancelled when restored. */
  syncOperations: SyncOperation[];
  syncSessions: SyncSession[];
  importHistory: AccountImportHistoryRecord[];
  /** AnimeGO writes are archived for audit, but never replayed automatically on restore. */
  providerWriteQueue?: ProviderWriteJob[];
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

function validateProviderWriteQueue(value: unknown): ProviderWriteJob[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100_000) {
    throw new Error("Некорректная очередь отложенных изменений AnimeGO в резервной копии.");
  }

  const ids = new Set<string>();
  const kinds = ["rating", "status", "progress", "delete"] as const;
  const states = ["pending", "processing", "failed"] as const;
  const statuses = ["PLANNING", "WATCHING", "COMPLETED", "ON_HOLD", "DROPPED", "REWATCHING"] as const;

  return value.map((raw) => {
    if (!isRecord(raw) ||
      !isNonEmptyString(raw.id) ||
      raw.provider !== "animego" ||
      !kinds.includes(raw.kind as (typeof kinds)[number]) ||
      !/^\\d+$/.test(String(raw.externalId ?? "")) ||
      !isNonEmptyString(raw.titleUrl) ||
      !states.includes(raw.state as (typeof states)[number]) ||
      !isCount(raw.attempts) ||
      !isTimestamp(raw.createdAt) ||
      !isTimestamp(raw.updatedAt) ||
      !isCount(raw.nextAttemptAt) ||
      (raw.lastError !== null && typeof raw.lastError !== "string") ||
      !isRecord(raw.payload)
    ) {
      throw new Error("В резервной копии обнаружена некорректная запись очереди AnimeGO.");
    }
    if (ids.has(raw.id)) throw new Error("В очереди AnimeGO повторяется ID задания.");
    ids.add(raw.id);

    let url: URL;
    try { url = new URL(raw.titleUrl); } catch {
      throw new Error("В очереди AnimeGO обнаружена некорректная ссылка на тайтл.");
    }
    const urlId = url.pathname.match(/-(\\d+)\\/?$/)?.[1];
    if (url.protocol !== "https:" || url.hostname !== "animego.me" ||
      !/^\\/anime\\/[^/]+-\\d+\\/?$/.test(url.pathname) || urlId !== raw.externalId) {
      throw new Error("В очереди AnimeGO обнаружена некорректная ссылка или несовпадающий ID.");
    }

    const payload = raw.payload;
    switch (raw.kind) {
      case "rating":
        if (!Number.isInteger(payload.rating) || (payload.rating as number) < 1 || (payload.rating as number) > 10 ||
          Object.keys(payload).some((key) => key !== "rating")) {
          throw new Error("Некорректная оценка в очереди AnimeGO.");
        }
        break;
      case "status":
        if (!statuses.includes(payload.status as (typeof statuses)[number]) ||
          Object.keys(payload).some((key) => key !== "status")) {
          throw new Error("Некорректный статус в очереди AnimeGO.");
        }
        break;
      case "progress":
        if (!isCount(payload.progress) || Object.keys(payload).some((key) => key !== "progress")) {
          throw new Error("Некорректный прогресс в очереди AnimeGO.");
        }
        break;
      case "delete":
        if (Object.keys(payload).length > 0) {
          throw new Error("Задание удаления AnimeGO не должно содержать данные изменения.");
        }
        break;
    }

    return structuredClone(raw) as unknown as ProviderWriteJob;
  });
}

/** Validate a complete user-data backup before any IndexedDB write is attempted. */
export function validateAnimeFullBackup(value: unknown): AnimeFullBackupV1 {
  if (!isRecord(value) ||
    value.format !== "mido-anime-sync-full-backup" ||
    value.version !== 1 ||
    !isTimestamp(value.exportedAt)
  ) {
    throw new Error("Формат полной резервной копии Mido не распознан.");
  }

  const library = validateSnapshot(value.library);
  if (library.schemaVersion !== 4) {
    throw new Error("Полная резервная копия содержит неподдерживаемую версию библиотеки.");
  }

  return {
    format: "mido-anime-sync-full-backup",
    version: 1,
    exportedAt: value.exportedAt,
    library,
    syncOperations: validateSyncOperations(value.syncOperations),
    syncSessions: validateSyncSessions(value.syncSessions),
    importHistory: validateImportHistory(value.importHistory),
    providerWriteQueue: validateProviderWriteQueue(value.providerWriteQueue),
  };
}
