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
    expect(() => validateAnimeFullBackup({ ...validBackup(), version: 3 }))
      .toThrow("Формат полной резервной копии Mido не распознан.");
  });

  it("accepts v2 backups with provenance and keeps v1 backward compatible", () => {
    expect(validateAnimeFullBackup({
      ...validBackup(),
      version: 2,
      metadataProvenance: [],
    })).toMatchObject({ version: 2, metadataProvenance: [] });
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
});
