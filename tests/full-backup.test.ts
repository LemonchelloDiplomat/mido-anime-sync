import { describe, expect, it } from "vitest";
import { validateAnimeFullBackup } from "../src/storage/full-backup.js";

const timestamp = "2026-12-11T12:00:00.000Z";

function validBackup() {
  return {
    format: "mido-anime-sync-full-backup",
    version: 1,
    exportedAt: timestamp,
    library: {
      schemaVersion: 4,
      exportedAt: timestamp,
      anime: [],
      entries: [],
      sourceEntries: [],
      conflictResolutions: [],
      animeRelations: [],
      deletionIntents: [],
    },
    syncOperations: [],
    syncSessions: [],
    importHistory: [],
  };
}

describe("Mido full backup validation", () => {
  it("accepts a complete empty backup", () => {
    expect(validateAnimeFullBackup(validBackup())).toMatchObject({
      format: "mido-anime-sync-full-backup",
      version: 1,
      library: { schemaVersion: 4 },
      syncOperations: [],
      syncSessions: [],
      importHistory: [],
    });
  });

  it("rejects unsupported formats and versions", () => {
    expect(() => validateAnimeFullBackup({ ...validBackup(), format: "unknown" }))
      .toThrow("Формат полной резервной копии Mido не распознан.");
    expect(() => validateAnimeFullBackup({ ...validBackup(), version: 2 }))
      .toThrow("Формат полной резервной копии Mido не распознан.");
  });

  it("rejects malformed operational history before any restore can start", () => {
    expect(() => validateAnimeFullBackup({
      ...validBackup(),
      syncOperations: [{ id: "broken", status: "pending" }],
    })).toThrow("В резервной копии обнаружена некорректная операция синхронизации.");
    expect(() => validateAnimeFullBackup({
      ...validBackup(),
      syncSessions: [{ sessionId: "broken", status: "running" }],
    })).toThrow("В резервной копии обнаружена некорректная сессия синхронизации.");
    expect(() => validateAnimeFullBackup({
      ...validBackup(),
      importHistory: [{ id: "broken", provider: "unknown" }],
    })).toThrow("В резервной копии обнаружена некорректная запись истории импорта.");
  });

  it("rejects an invalid embedded library snapshot", () => {
    expect(() => validateAnimeFullBackup({
      ...validBackup(),
      library: { schemaVersion: 4, anime: "not-an-array" },
    })).toThrow();
  });

  it("preserves validated AnimeGO queue jobs in the backup without changing their state", () => {
    const job = {
      id: "queue-job-1",
      provider: "animego",
      kind: "progress",
      externalId: "12345",
      titleUrl: "https://animego.me/anime/example-12345",
      payload: { progress: 7 },
      state: "pending",
      attempts: 2,
      createdAt: timestamp,
      updatedAt: timestamp,
      nextAttemptAt: 1_797_000_000_000,
      lastError: "Temporary network error",
    };
    const backup = validateAnimeFullBackup({
      ...validBackup(),
      providerWriteQueue: [job],
    });
    expect(backup.providerWriteQueue).toEqual([job]);
  });

  it("keeps compatibility with earlier full backups that did not contain the AnimeGO queue", () => {
    expect(validateAnimeFullBackup(validBackup()).providerWriteQueue).toEqual([]);
  });

  it("rejects AnimeGO queue jobs whose URL identity or payload is invalid", () => {
    const job = {
      id: "queue-job-1",
      provider: "animego",
      kind: "progress",
      externalId: "12345",
      titleUrl: "https://animego.me/anime/example-12345",
      payload: { progress: 7 },
      state: "pending",
      attempts: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
      nextAttemptAt: 1_797_000_000_000,
      lastError: null,
    };
    expect(() => validateAnimeFullBackup({
      ...validBackup(),
      providerWriteQueue: [{ ...job, externalId: "99999" }],
    })).toThrow("В очереди AnimeGO обнаружена некорректная ссылка или несовпадающий ID.");
    expect(() => validateAnimeFullBackup({
      ...validBackup(),
      providerWriteQueue: [{ ...job, payload: { progress: -1 } }],
    })).toThrow("Некорректный прогресс в очереди AnimeGO.");
  });
});
