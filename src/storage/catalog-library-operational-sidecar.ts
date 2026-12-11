import type {
  AnimeSourceEntry,
  SyncDeletionIntent,
  SyncOperation,
  SyncSession,
} from "../core/types.js";
import { CatalogLibraryRepository } from "./catalog-library-repository.js";

const SIDEcar_KEYS = {
  syncOperations: "otherStore:syncOperations",
  syncSessions: "otherStore:syncSessions",
  deletionIntents: "deletionIntents",
  appMetadata: "otherStore:appMetadata",
  importHistory: "otherStore:importHistory",
  libraryMembership: "otherStore:libraryMembership",
  localSourceEntries: "localSourceEntries",
  unresolvedProviderEntries: "unresolvedProviderEntries",
  providerDeletionIntents: "providerDeletionIntents",
} as const;

export interface PreservedAppMetadataRecord {
  key: string;
  value: number | string;
  updatedAt: string;
  [key: string]: unknown;
}

export interface PreservedImportHistoryRecord {
  id: string;
  provider: "animego" | "yummyanime";
  kind: "account_list_import";
  status: "succeeded" | "failed";
  importedCount: number;
  skippedCount: number;
  startedAt: string;
  finishedAt: string;
  error?: string;
  [key: string]: unknown;
}

export interface PreservedLibraryMembershipRecord {
  animeId: string;
  [key: string]: unknown;
}

/**
 * Compatibility access to operational records preserved during the catalog
 * migration. These records intentionally remain separate from user-library
 * and provider-list state.
 *
 * This adapter is not wired into the application runtime yet. It is the
 * tested persistence seam used before the final repository cutover.
 */
export class CatalogLibraryOperationalSidecar {
  constructor(private readonly repository: CatalogLibraryRepository) {}

  async getSyncOperations(): Promise<SyncOperation[]> {
    return (await this.repository.getSidecarCollection(SIDEcar_KEYS.syncOperations))
      .map((record) => structuredClone(record as SyncOperation))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async saveSyncOperations(operations: SyncOperation[]): Promise<void> {
    await this.repository.upsertSidecarRecords(SIDEcar_KEYS.syncOperations, operations, "id");
  }

  async updateSyncOperation(
    id: string,
    changes: Partial<Pick<SyncOperation, "status" | "attempts" | "error">>,
  ): Promise<void> {
    await this.repository.updateSidecarRecord(
      SIDEcar_KEYS.syncOperations,
      id,
      "id",
      (record) => {
        const updated: SyncOperation = {
          ...record as unknown as SyncOperation,
          ...changes,
          updatedAt: new Date().toISOString(),
        };
        if (changes.error === undefined && changes.status !== "failed") delete updated.error;
        return updated as unknown as Record<string, unknown>;
      },
    ).catch((error: unknown) => {
      if (error instanceof Error && error.message === `Unknown sidecar record: ${id}`) {
        throw new Error(`Unknown sync operation: ${id}`);
      }
      throw error;
    });
  }

  async getUnfinishedSyncOperations(provider?: SyncOperation["provider"]): Promise<SyncOperation[]> {
    return (await this.getSyncOperations()).filter((operation) =>
      operation.status !== "succeeded" &&
      operation.status !== "cancelled" &&
      (provider === undefined || operation.provider === provider)
    );
  }

  async getSyncSessions(): Promise<SyncSession[]> {
    return (await this.repository.getSidecarCollection(SIDEcar_KEYS.syncSessions))
      .map((record) => structuredClone(record as SyncSession))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  async saveSyncSession(session: SyncSession): Promise<void> {
    await this.repository.upsertSidecarRecord(SIDEcar_KEYS.syncSessions, session, "sessionId");
  }

  async updateSyncSession(
    sessionId: string,
    changes: Partial<Omit<SyncSession, "sessionId" | "provider" | "startedAt">>,
  ): Promise<void> {
    await this.repository.updateSidecarRecord(
      SIDEcar_KEYS.syncSessions,
      sessionId,
      "sessionId",
      (record) => ({
        ...record,
        ...changes,
        sessionId,
        provider: record.provider,
        startedAt: record.startedAt,
      }),
    ).catch((error: unknown) => {
      if (error instanceof Error && error.message === `Unknown sidecar record: ${sessionId}`) {
        throw new Error(`Unknown sync session: ${sessionId}`);
      }
      throw error;
    });
  }

  async getDeletionIntents(provider?: SyncDeletionIntent["provider"]): Promise<SyncDeletionIntent[]> {
    const intents = (await this.repository.getSidecarCollection(SIDEcar_KEYS.deletionIntents))
      .map((record) => structuredClone(record as SyncDeletionIntent));
    return intents
      .filter((intent) => provider === undefined || intent.provider === provider)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async saveDeletionIntents(intents: SyncDeletionIntent[]): Promise<void> {
    await this.repository.upsertSidecarRecords(SIDEcar_KEYS.deletionIntents, intents, "id");
  }

  async deleteDeletionIntent(id: string): Promise<void> {
    await this.repository.deleteSidecarRecord(SIDEcar_KEYS.deletionIntents, id, "id");
  }
  /**
   * App metadata, import history and legacy library-membership rows are kept
   * in sidecar collections during the schema transition. Keeping their
   * original records intact avoids silently dropping fields that newer app
   * versions may not understand yet.
   */
  async getAppMetadata(): Promise<PreservedAppMetadataRecord[]> {
    return (await this.repository.getSidecarCollection(SIDEcar_KEYS.appMetadata))
      .map((record) => structuredClone(record as PreservedAppMetadataRecord))
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  async saveAppMetadata(records: PreservedAppMetadataRecord[]): Promise<void> {
    await this.repository.upsertSidecarRecords(SIDEcar_KEYS.appMetadata, records, "key");
  }

  async deleteAppMetadata(key: string): Promise<void> {
    await this.repository.deleteSidecarRecord(SIDEcar_KEYS.appMetadata, key, "key");
  }

  async replaceImportHistory(records: unknown[]): Promise<void> {
    if (!Array.isArray(records) || records.some((record) =>
      !record || typeof record !== "object" || typeof (record as { id?: unknown }).id !== "string"
    )) throw new Error("Import history must contain records with stable IDs.");
    await this.repository.replaceSidecarCollection(SIDEcar_KEYS.importHistory, records);
  }

  async replaceProviderDeletionIntents(records: unknown[]): Promise<void> {
    if (!Array.isArray(records) || records.some((record) =>
      !record || typeof record !== "object" ||
      typeof (record as { id?: unknown }).id !== "string"
    )) throw new Error("Provider deletion intents must contain stable IDs.");
    await this.repository.replaceSidecarCollection(SIDEcar_KEYS.providerDeletionIntents, records);
  }

  async getImportHistory(): Promise<PreservedImportHistoryRecord[]> {
    return (await this.repository.getSidecarCollection(SIDEcar_KEYS.importHistory))
      .map((record) => structuredClone(record as PreservedImportHistoryRecord))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  async saveImportHistory(records: PreservedImportHistoryRecord[]): Promise<void> {
    await this.repository.upsertSidecarRecords(SIDEcar_KEYS.importHistory, records, "id");
  }

  async deleteImportHistory(id: string): Promise<void> {
    await this.repository.deleteSidecarRecord(SIDEcar_KEYS.importHistory, id, "id");
  }

  async getLibraryMembership(): Promise<PreservedLibraryMembershipRecord[]> {
    return (await this.repository.getSidecarCollection(SIDEcar_KEYS.libraryMembership))
      .map((record) => structuredClone(record as PreservedLibraryMembershipRecord))
      .sort((a, b) => a.animeId.localeCompare(b.animeId));
  }

  async saveLibraryMembership(records: PreservedLibraryMembershipRecord[]): Promise<void> {
    await this.repository.upsertSidecarRecords(SIDEcar_KEYS.libraryMembership, records, "animeId");
  }

  async deleteLibraryMembership(animeId: string): Promise<void> {
    await this.repository.deleteSidecarRecord(SIDEcar_KEYS.libraryMembership, animeId, "animeId");
  }


  async getPreservedLocalSourceEntries(): Promise<AnimeSourceEntry[]> {
    return (await this.repository.getSidecarCollection(SIDEcar_KEYS.localSourceEntries))
      .map((record) => structuredClone(record as AnimeSourceEntry));
  }

  /** Replaces the complete preserved-local collection after validating composite keys. */
  async replacePreservedLocalSourceEntries(entries: AnimeSourceEntry[]): Promise<void> {
    this.assertUniqueSourceEntryKeys(entries);
    if (entries.some((entry) => entry.source !== "local")) {
      throw new Error("Preserved local source entries must use source=local.");
    }
    await this.repository.replaceSidecarCollection(SIDEcar_KEYS.localSourceEntries, entries);
  }

  async getUnresolvedProviderEntries(): Promise<AnimeSourceEntry[]> {
    return (await this.repository.getSidecarCollection(SIDEcar_KEYS.unresolvedProviderEntries))
      .map((record) => structuredClone(record as AnimeSourceEntry));
  }

  /** Replaces the complete unresolved collection after validating composite keys. */
  async replaceUnresolvedProviderEntries(entries: AnimeSourceEntry[]): Promise<void> {
    this.assertUniqueSourceEntryKeys(entries);
    if (entries.some((entry) => entry.source === "local")) {
      throw new Error("Unresolved provider entries cannot use source=local.");
    }
    await this.repository.replaceSidecarCollection(SIDEcar_KEYS.unresolvedProviderEntries, entries);
  }

  private assertUniqueSourceEntryKeys(entries: AnimeSourceEntry[]): void {
    if (!Array.isArray(entries)) throw new Error("Source entry collection must be an array.");
    const keys = new Set<string>();
    for (const entry of entries) {
      if (!entry || typeof entry.animeId !== "string" || !entry.animeId.trim() ||
          typeof entry.source !== "string" || !entry.source.trim()) {
        throw new Error("Source entries require animeId and source.");
      }
      const key = JSON.stringify([entry.animeId, entry.source]);
      if (keys.has(key)) throw new Error(`Duplicate source entry key: ${key}`);
      keys.add(key);
    }
  }

}
