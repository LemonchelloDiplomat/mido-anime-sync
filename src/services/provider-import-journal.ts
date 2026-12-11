import { openDB, type IDBPDatabase } from "idb";
import type { AnimeIdentity, AnimeListEntry, AnimeSnapshotV4, ServiceId } from "../core/types.js";
import type { AnimeRepositoryPort } from "../storage/anime-repository-port.js";
import type { ProviderImportBatch } from "./provider-import-pipeline.js";

export type ProviderImportJournalState = "prepared" | "applying" | "completed" | "blocked" | "failed";

export interface ProviderImportJournalRecord {
  id: string;
  provider: ServiceId;
  state: ProviderImportJournalState;
  fetchedAt: string;
  createdAt: string;
  updatedAt: string;
  totalRows: number;
  appliedRows: number;
  nextRowIndex: number;
  summary: ProviderImportBatch["summary"];
  warnings: ProviderImportBatch["warnings"];
  fieldCoverage: ProviderImportBatch["fieldCoverage"];
  snapshot: AnimeSnapshotV4;
  lastError: string | null;
}

interface JournalSchema {
  reports: {
    key: string;
    value: ProviderImportJournalRecord;
    indexes: { "by-provider": ServiceId; "by-state": ProviderImportJournalState; "by-updated": string };
  };
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Provider import failed.";
  return message.replace(/(token|cookie|authorization|password)\s*[:=]\s*[^\s&]+/gi, "$1=[redacted]").slice(0, 500);
}

export class ProviderImportJournal {
  private databasePromise: Promise<IDBPDatabase<JournalSchema>> | null = null;

  constructor(private readonly databaseName = "mido-anime-sync-provider-import-journal") {}

  private database(): Promise<IDBPDatabase<JournalSchema>> {
    if (!this.databasePromise) {
      this.databasePromise = openDB<JournalSchema>(this.databaseName, 1, {
        upgrade(db) {
          if (!db.objectStoreNames.contains("reports")) {
            const store = db.createObjectStore("reports", { keyPath: "id" });
            store.createIndex("by-provider", "provider");
            store.createIndex("by-state", "state");
            store.createIndex("by-updated", "updatedAt");
          }
        },
        blocked: () => { this.databasePromise = null; },
        terminated: () => { this.databasePromise = null; },
      });
    }
    return this.databasePromise;
  }

  async saveBatch(
    batch: ProviderImportBatch,
    snapshot: AnimeSnapshotV4 = batch.snapshot,
  ): Promise<ProviderImportJournalRecord> {
    const now = new Date().toISOString();
    const record: ProviderImportJournalRecord = {
      id: crypto.randomUUID(),
      provider: batch.provider,
      state: batch.warnings.length ? "blocked" : "prepared",
      fetchedAt: batch.fetchedAt,
      createdAt: now,
      updatedAt: now,
      totalRows: snapshot.sourceEntries.length || snapshot.entries.length,
      appliedRows: 0,
      nextRowIndex: 0,
      summary: structuredClone(batch.summary),
      warnings: structuredClone(batch.warnings),
      fieldCoverage: structuredClone(batch.fieldCoverage),
      snapshot: structuredClone(snapshot),
      lastError: null,
    };
    await (await this.database()).put("reports", record);
    return record;
  }

  async get(id: string): Promise<ProviderImportJournalRecord | undefined> {
    return (await this.database()).get("reports", id);
  }

  async list(provider?: ServiceId): Promise<ProviderImportJournalRecord[]> {
    const db = await this.database();
    const rows = provider
      ? await db.getAllFromIndex("reports", "by-provider", provider)
      : await db.getAll("reports");
    return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async listIncomplete(provider?: ServiceId): Promise<ProviderImportJournalRecord[]> {
    return (await this.list(provider)).filter((record) =>
      record.state === "prepared" || record.state === "applying" || record.state === "failed",
    );
  }

  async applyBatch(
    batch: ProviderImportBatch,
    repository: Pick<AnimeRepositoryPort, "mergeSnapshot">,
    options: {
      snapshot?: AnimeSnapshotV4;
      chunkSize?: number;
      onProgress?: (appliedRows: number, totalRows: number) => void;
    } = {},
  ): Promise<ProviderImportJournalRecord> {
    const record = await this.saveBatch(batch, options.snapshot ?? batch.snapshot);
    if (record.state === "blocked") return record;
    return this.applyRecord(record.id, repository, options);
  }

  async resumeIncomplete(
    provider: ServiceId,
    repository: Pick<AnimeRepositoryPort, "mergeSnapshot">,
    options: { chunkSize?: number; onProgress?: (appliedRows: number, totalRows: number) => void } = {},
  ): Promise<ProviderImportJournalRecord[]> {
    const records = await this.listIncomplete(provider);
    const resumed: ProviderImportJournalRecord[] = [];
    for (const record of records) {
      resumed.push(await this.applyRecord(record.id, repository, options));
    }
    return resumed;
  }

  async applyRecord(
    id: string,
    repository: Pick<AnimeRepositoryPort, "mergeSnapshot">,
    options: { chunkSize?: number; onProgress?: (appliedRows: number, totalRows: number) => void } = {},
  ): Promise<ProviderImportJournalRecord> {
    const db = await this.database();
    let record = await db.get("reports", id);
    if (!record) throw new Error("Provider import journal record was not found.");
    if (record.state === "blocked") return record;
    if (record.state === "completed") return record;

    const chunkSize = Math.max(1, Math.min(200, Math.floor(options.chunkSize ?? 50)));
    const rows: AnimeListEntry[] = record.snapshot.sourceEntries.length > 0
      ? record.snapshot.sourceEntries
      : record.snapshot.entries;
    const animeById = new Map<string, AnimeIdentity>(record.snapshot.anime.map((anime: AnimeIdentity) => [anime.id, anime]));

    try {
      while (record.nextRowIndex < rows.length) {
        const start = record.nextRowIndex;
        const chunkRows: AnimeListEntry[] = rows.slice(start, start + chunkSize);
        const chunkAnimeIds = new Set<string>(chunkRows.map((entry: AnimeListEntry) => entry.animeId));
        const chunkAnime: AnimeIdentity[] = [...chunkAnimeIds].map((animeId: string) => {
          const anime = animeById.get(animeId);
          if (!anime) throw new Error("Import row references missing anime: " + animeId);
          return anime;
        });
        const chunk: AnimeSnapshotV4 = {
          ...record.snapshot,
          anime: chunkAnime,
          entries: chunkRows,
          sourceEntries: chunkRows,
        };

        record = { ...record, state: "applying", updatedAt: new Date().toISOString() };
        await db.put("reports", record);
        await repository.mergeSnapshot(chunk);

        const nextRowIndex = start + chunkRows.length;
        record = {
          ...record,
          state: nextRowIndex >= rows.length ? "completed" : "applying",
          appliedRows: nextRowIndex,
          nextRowIndex,
          updatedAt: new Date().toISOString(),
          lastError: null,
        };
        await db.put("reports", record);
        options.onProgress?.(record.appliedRows, record.totalRows);
      }

      if (rows.length === 0) {
        await repository.mergeSnapshot(record.snapshot);
        record = { ...record, state: "completed", updatedAt: new Date().toISOString(), lastError: null };
        await db.put("reports", record);
      }
      return record;
    } catch (error) {
      record = {
        ...record,
        state: "failed",
        updatedAt: new Date().toISOString(),
        lastError: safeError(error),
      };
      await db.put("reports", record);
      throw error;
    }
  }
}

export const providerImportJournal = new ProviderImportJournal();
