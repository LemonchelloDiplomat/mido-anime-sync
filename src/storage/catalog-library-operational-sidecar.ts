import type {
  SyncDeletionIntent,
  SyncOperation,
  SyncSession,
} from "../core/types.js";
import { CatalogLibraryRepository } from "./catalog-library-repository.js";

const SIDEcar_KEYS = {
  syncOperations: "otherStore:syncOperations",
  syncSessions: "otherStore:syncSessions",
  deletionIntents: "deletionIntents",
} as const;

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
    for (const operation of operations) {
      await this.repository.upsertSidecarRecord(SIDEcar_KEYS.syncOperations, operation, "id");
    }
  }

  async updateSyncOperation(
    id: string,
    changes: Partial<Pick<SyncOperation, "status" | "attempts" | "error">>,
  ): Promise<void> {
    const existing = (await this.getSyncOperations()).find((operation) => operation.id === id);
    if (!existing) throw new Error(`Unknown sync operation: ${id}`);
    const updated: SyncOperation = {
      ...existing,
      ...changes,
      updatedAt: new Date().toISOString(),
    };
    if (changes.error === undefined && changes.status !== "failed") delete updated.error;
    await this.repository.upsertSidecarRecord(SIDEcar_KEYS.syncOperations, updated, "id");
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
    const existing = (await this.getSyncSessions()).find((session) => session.sessionId === sessionId);
    if (!existing) throw new Error(`Unknown sync session: ${sessionId}`);
    await this.repository.upsertSidecarRecord(SIDEcar_KEYS.syncSessions, {
      ...existing,
      ...changes,
    }, "sessionId");
  }

  async getDeletionIntents(provider?: SyncDeletionIntent["provider"]): Promise<SyncDeletionIntent[]> {
    const intents = (await this.repository.getSidecarCollection(SIDEcar_KEYS.deletionIntents))
      .map((record) => structuredClone(record as SyncDeletionIntent));
    return intents
      .filter((intent) => provider === undefined || intent.provider === provider)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async saveDeletionIntents(intents: SyncDeletionIntent[]): Promise<void> {
    for (const intent of intents) {
      await this.repository.upsertSidecarRecord(SIDEcar_KEYS.deletionIntents, intent, "id");
    }
  }

  async deleteDeletionIntent(id: string): Promise<void> {
    await this.repository.deleteSidecarRecord(SIDEcar_KEYS.deletionIntents, id, "id");
  }
}
