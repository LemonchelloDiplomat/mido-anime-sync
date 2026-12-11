import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import {
  applyCatalogMetadataEnrichment as applyCatalogMetadataEnrichmentToRecord,
  createUserLibraryEntry,
  validateCatalogMetadataProvenance,
} from "../core/catalog-library-model.js";
import type {
  CatalogAnimeId,
  CatalogAnimeRecord,
  CatalogMetadataField,
  CatalogMetadataProvenanceMap,
  ProviderLibraryEntry,
  ProviderLibraryDeletionIntent,
  UserLibraryEntry,
  CreateUserLibraryEntryInput,
} from "../core/catalog-library-model.js";
import type { AnimeIdentity, AnimeStatus, ServiceId, SharedAnimeEntryMetadata, SyncDeletionIntent } from "../core/types.js";
import type { LegacyMigrationPlan } from "./legacy-migration-mapper.js";

type RelationRecord = LegacyMigrationPlan["relations"][number];
type ConflictResolutionRecord = LegacyMigrationPlan["conflictResolutions"][number];
type SidecarRecord = { key: string; records: unknown[] };
type MetadataRecord = { key: string; value: unknown };

interface CatalogLibraryDatabase extends DBSchema {
  catalog: { key: string; value: CatalogAnimeRecord };
  libraryEntries: { key: string; value: UserLibraryEntry };
  providerEntries: { key: string; value: ProviderLibraryEntry };
  relations: { key: string; value: RelationRecord };
  conflictResolutions: { key: string; value: ConflictResolutionRecord };
  migrationSidecar: { key: string; value: SidecarRecord };
  migrationMetadata: { key: string; value: MetadataRecord };
}

const STORE_NAMES = [
  "catalog",
  "libraryEntries",
  "providerEntries",
  "relations",
  "conflictResolutions",
  "migrationSidecar",
  "migrationMetadata",
] as const;

const TEST_DATABASE_PATTERN =
  /^midahoshi-anime-sync-test-migration-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function clone<T>(value: T): T {
  return structuredClone(value);
}

function assertRecordId(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} must have a non-empty ID.`);
  }
}

function assertValidTimestamp(value: string, label: string): void {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw new Error(`${label} must be a valid timestamp.`);
  }
}

function assertNotStaleUpdate(incoming: string, current: string): void {
  assertValidTimestamp(incoming, "Personal library updatedAt");
  assertValidTimestamp(current, "Stored personal library updatedAt");
  if (Date.parse(incoming) < Date.parse(current)) {
    throw new Error("Stale personal library update rejected; a newer local change already exists.");
  }
}

/**
 * Repository for the new catalog/library split.
 *
 * This first implementation is deliberately restricted to an already-created
 * migration sandbox database. It cannot create, upgrade, or open the production
 * legacy database. Runtime cutover is a later, separately gated stage.
 */
export class CatalogLibraryRepository {
  private constructor(private readonly db: IDBPDatabase<CatalogLibraryDatabase>) {}

  /**
   * Opens the new production catalog database without touching the legacy
   * database. A missing database is initialized once; an existing database
   * must already have the exact v1 schema and a valid local owner record.
   */
  static async openProduction(databaseName: string): Promise<CatalogLibraryRepository> {
    if (databaseName !== "midahoshi-anime-sync-catalog") {
      throw new Error("The production catalog database name is not allowed.");
    }
    if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") {
      throw new Error("Safe IndexedDB database enumeration is unavailable.");
    }

    const existing = await indexedDB.databases();
    const wasCreated = !existing.some((database) => database.name === databaseName);
    let db: IDBPDatabase<CatalogLibraryDatabase> | undefined;
    try {
      db = await openDB<CatalogLibraryDatabase>(databaseName, 1, {
        upgrade(database, oldVersion, _newVersion, transaction) {
          if (oldVersion !== 0) {
            transaction.abort();
            return;
          }
          database.createObjectStore("catalog", { keyPath: "id" });
          database.createObjectStore("libraryEntries", { keyPath: "id" });
          database.createObjectStore("providerEntries", { keyPath: "id" });
          database.createObjectStore("relations", { keyPath: "id" });
          database.createObjectStore("conflictResolutions", { keyPath: "catalogAnimeId" });
          database.createObjectStore("migrationSidecar", { keyPath: "key" });
          database.createObjectStore("migrationMetadata", { keyPath: "key" });
        },
      });

      const actualStores = Array.from(db.objectStoreNames).sort();
      const expectedStores = [...STORE_NAMES].sort();
      if (db.version !== 1 || JSON.stringify(actualStores) !== JSON.stringify(expectedStores)) {
        throw new Error("Production catalog database schema is unsupported. No upgrade was attempted.");
      }

      const metadata = await db.get("migrationMetadata", "migration");
      if (!metadata) {
        if (!wasCreated) {
          throw new Error("Production catalog database is missing valid local owner metadata. It was not modified.");
        }
        const ownerId = `local-user:${crypto.randomUUID()}`;
        await db.put("migrationMetadata", {
          key: "migration",
          value: { schemaVersion: 1, ownerId, initializedAt: new Date().toISOString(), mode: "fresh_catalog" },
        });
      } else if (!metadata.value || typeof metadata.value !== "object" ||
          (metadata.value as { schemaVersion?: unknown }).schemaVersion !== 1 ||
          typeof (metadata.value as { ownerId?: unknown }).ownerId !== "string" ||
          !(metadata.value as { ownerId: string }).ownerId.trim()) {
        throw new Error("Production catalog database contains invalid local owner metadata. It was not modified.");
      }

      return new CatalogLibraryRepository(db);
    } catch (error) {
      db?.close();
      throw error;
    }
  }

  static async openExistingMigrationSandbox(databaseName: string): Promise<CatalogLibraryRepository> {
    if (!TEST_DATABASE_PATTERN.test(databaseName)) {
      throw new Error("Only an existing isolated migration test database can be opened.");
    }
    if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") {
      throw new Error("Safe IndexedDB database enumeration is unavailable.");
    }

    const existing = await indexedDB.databases();
    if (!existing.some((database) => database.name === databaseName)) {
      throw new Error("Migration sandbox database does not exist. No database was created.");
    }

    let db: IDBPDatabase<CatalogLibraryDatabase> | undefined;
    try {
      db = await openDB<CatalogLibraryDatabase>(databaseName, undefined, {
        upgrade(_database, oldVersion, _newVersion, transaction) {
          if (oldVersion === 0) transaction.abort();
          else transaction.abort();
        },
      });
      const actualStores = Array.from(db.objectStoreNames).sort();
      const expectedStores = [...STORE_NAMES].sort();
      if (db.version !== 1 || JSON.stringify(actualStores) !== JSON.stringify(expectedStores)) {
        throw new Error("Migration sandbox schema does not match catalog/library schema v1.");
      }
      return new CatalogLibraryRepository(db);
    } catch (error) {
      db?.close();
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  async getCatalogAnime(id: string): Promise<CatalogAnimeRecord | undefined> {
    const value = await this.db.get("catalog", id);
    return value ? clone(value) : undefined;
  }

  async listCatalogAnime(): Promise<CatalogAnimeRecord[]> {
    return (await this.db.getAll("catalog")).map(clone);
  }

  async saveCatalogAnime(record: CatalogAnimeRecord): Promise<void> {
    assertRecordId(record.id, "Catalog record");
    if (!record.identity || !Array.isArray(record.metadataSources) || !Array.isArray(record.relationIds)) {
      throw new Error("Catalog record is missing required identity or relationship metadata.");
    }
    if (record.metadataProvenance !== undefined) {
      validateCatalogMetadataProvenance(record.metadataProvenance);
    }

    // Provider IDs are unique aliases, not catalog primary keys. Enforce that
    // invariant in the same readwrite transaction as the catalog write.
    const transaction = this.db.transaction("catalog", "readwrite");
    const done = transaction.done;
    try {
      const store = transaction.objectStore("catalog");
      const existing = await store.getAll();
      for (const [provider, rawExternalId] of Object.entries(record.identity.externalIds)) {
        const externalId = rawExternalId?.trim();
        if (!externalId) continue;
        const owner = existing.find((candidate) =>
          candidate.id !== record.id &&
          candidate.identity.externalIds[provider as ServiceId]?.trim() === externalId
        );
        if (owner) {
          throw new Error(`External ID conflict for ${provider}: "${externalId}" is already assigned to catalog record "${owner.id}".`);
        }
      }
      await store.put(clone(record));
      await done;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

  /**
   * Atomically applies provider metadata using field-level provenance rules.
   * The user-owned library and provider list stores are never opened for write.
   */
  async enrichCatalogAnime(
    id: string,
    incoming: Omit<AnimeIdentity, "id">,
    incomingProvenance: CatalogMetadataProvenanceMap,
    options: { now?: string; replaceVerifiedFields?: readonly CatalogMetadataField[] } = {},
  ): Promise<CatalogAnimeRecord> {
    assertRecordId(id, "Catalog record");
    validateCatalogMetadataProvenance(incomingProvenance);

    const transaction = this.db.transaction("catalog", "readwrite");
    const done = transaction.done;
    try {
      const store = transaction.objectStore("catalog");
      const existing = await store.get(id);
      if (!existing) throw new Error(`Unknown catalog record: ${id}`);
      const updated = applyCatalogMetadataEnrichmentToRecord(
        existing,
        incoming,
        incomingProvenance,
        {
          ...(options.now ? { now: options.now } : {}),
          ...(options.replaceVerifiedFields ? { replaceVerifiedFields: options.replaceVerifiedFields } : {}),
        },
      );

      const allRecords = await store.getAll();
      for (const [provider, rawExternalId] of Object.entries(updated.identity.externalIds)) {
        const externalId = rawExternalId?.trim();
        if (!externalId) continue;
        const owner = allRecords.find(candidate =>
          candidate.id !== id &&
          candidate.identity.externalIds[provider as ServiceId]?.trim() === externalId,
        );
        if (owner) {
          throw new Error(`External ID conflict for ${provider}: "${externalId}" is already assigned to catalog record "${owner.id}".`);
        }
      }
      await store.put(clone(updated));
      await done;
      return clone(updated);
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

  /** Finds a canonical catalog record by an exact provider ID. Ambiguity is an error. */
  async findCatalogAnimeByExternalId(
    provider: ServiceId,
    externalId: string,
  ): Promise<CatalogAnimeRecord | undefined> {
    assertRecordId(externalId, "Provider external ID");
    const matches = (await this.db.getAll("catalog")).filter(
      (record) => record.identity.externalIds[provider]?.trim() === externalId.trim(),
    );
    if (matches.length > 1) {
      throw new Error(`Ambiguous catalog identity for ${provider} external ID "${externalId}".`);
    }
    return matches[0] ? clone(matches[0]) : undefined;
  }

  async getLibraryEntry(id: string): Promise<UserLibraryEntry | undefined> {
    const value = await this.db.get("libraryEntries", id);
    return value ? clone(value) : undefined;
  }

  async getLibraryEntryByCatalogAnimeId(catalogAnimeId: string, userId?: string): Promise<UserLibraryEntry | undefined> {
    const entries = await this.db.getAll("libraryEntries");
    const value = entries.find((entry) => entry.catalogAnimeId === catalogAnimeId &&
      (userId === undefined || entry.userId === userId));
    return value ? clone(value) : undefined;
  }

  async listLibraryEntries(userId?: string): Promise<UserLibraryEntry[]> {
    const entries = await this.db.getAll("libraryEntries");
    return entries.filter((entry) => userId === undefined || entry.userId === userId).map(clone);
  }

  async saveLibraryEntry(entry: UserLibraryEntry): Promise<void> {
    assertRecordId(entry.id, "Library entry");
    assertRecordId(entry.userId, "Library owner");
    assertRecordId(entry.catalogAnimeId, "Library catalog reference");
    if (!Number.isInteger(entry.progress) || entry.progress < 0) {
      throw new Error("Library progress must be a non-negative whole number.");
    }
    if (entry.score !== null && (!Number.isFinite(entry.score) || entry.score < 0 || entry.score > 100)) {
      throw new Error("Library score must be between 0 and 100, or null.");
    }
    assertValidTimestamp(entry.updatedAt, "Personal library updatedAt");

    const transaction = this.db.transaction(["catalog", "libraryEntries"], "readwrite");
    const done = transaction.done;
    try {
      const catalogRecord = await transaction.objectStore("catalog").get(entry.catalogAnimeId);
      if (!catalogRecord) throw new Error(`Unknown catalogAnimeId: ${entry.catalogAnimeId}`);
      const libraryStore = transaction.objectStore("libraryEntries");
      const existingEntries = await libraryStore.getAll();
      const duplicate = existingEntries.find((candidate) =>
        candidate.id !== entry.id &&
        candidate.userId === entry.userId &&
        candidate.catalogAnimeId === entry.catalogAnimeId
      );
      if (duplicate) {
        throw new Error(`A personal library entry already exists for user "${entry.userId}" and catalog anime "${entry.catalogAnimeId}".`);
      }
      const current = existingEntries.find((candidate) =>
        candidate.userId === entry.userId && candidate.catalogAnimeId === entry.catalogAnimeId
      );
      if (current) assertNotStaleUpdate(entry.updatedAt, current.updatedAt);
      await libraryStore.put(clone(entry));
      await done;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

  /**
   * Adds a title to the user's library or updates its personal watch state.
   * Status is required for creation; omitted optional fields preserve existing
   * values. Catalog metadata and provider-owned rows are never written.
   */
  async upsertUserLibraryEntry(input: CreateUserLibraryEntryInput): Promise<UserLibraryEntry> {
    assertRecordId(input.userId, "Library owner");
    assertRecordId(input.catalogAnimeId, "Library catalog reference");
    const validStatuses: readonly AnimeStatus[] = [
      "PLANNING", "WATCHING", "COMPLETED", "ON_HOLD", "DROPPED", "REWATCHING",
    ];
    if (!validStatuses.includes(input.status)) throw new Error("Unsupported personal library status.");
    const now = input.now ?? new Date().toISOString();
    assertValidTimestamp(now, "Personal library updatedAt");
    const transaction = this.db.transaction(["catalog", "libraryEntries", "migrationSidecar"], "readwrite");
    const done = transaction.done;
    try {
      const catalogStore = transaction.objectStore("catalog");
      const libraryStore = transaction.objectStore("libraryEntries");
      const [catalogRecord, entries, deletionCollection] = await Promise.all([
        catalogStore.get(input.catalogAnimeId),
        libraryStore.getAll(),
        transaction.objectStore("migrationSidecar").get("providerDeletionIntents"),
      ]);
      if (!catalogRecord) throw new Error(`Unknown catalogAnimeId: ${input.catalogAnimeId}`);
      const matchingEntries = entries.filter((entry) =>
        entry.userId === input.userId && entry.catalogAnimeId === input.catalogAnimeId
      );
      if (matchingEntries.length > 1) {
        throw new Error("Duplicate personal library rows must be resolved before updating.");
      }
      const existing = matchingEntries[0];
      if (existing) assertNotStaleUpdate(now, existing.updatedAt);
      const updated: UserLibraryEntry = existing
        ? {
            ...existing,
            status: input.status,
            progress: input.progress ?? existing.progress,
            score: input.score !== undefined ? input.score : existing.score,
            favorite: input.favorite ?? existing.favorite,
            ...(input.sharedMetadata !== undefined
              ? { sharedMetadata: clone(input.sharedMetadata) }
              : {}),
            ...(input.notes !== undefined ? { notes: input.notes } : {}),
            updatedAt: now,
          }
        : createUserLibraryEntry(input);
      if (!Number.isInteger(updated.progress) || updated.progress < 0) {
        throw new Error("Library progress must be a non-negative whole number.");
      }
      if (updated.score !== null && (!Number.isFinite(updated.score) || updated.score < 0 || updated.score > 100)) {
        throw new Error("Library score must be between 0 and 100, or null.");
      }
      await libraryStore.put(clone(updated));
      if (deletionCollection) {
        const remainingIntents = deletionCollection.records.filter((record) => {
          if (!record || typeof record !== "object") return true;
          const intent = record as Partial<ProviderLibraryDeletionIntent>;
          return !(intent.userId === input.userId && intent.catalogAnimeId === input.catalogAnimeId);
        });
        await transaction.objectStore("migrationSidecar").put({
          key: "providerDeletionIntents",
          records: remainingIntents,
        });
      }
      await done;
      return clone(updated);
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

  /**
   * Updates personal fields only. A missing entry is created only when the
   * caller supplies a status, preventing a progress/score toggle from silently
   * inventing a default status.
   */
  async updateUserLibraryEntry(
    userId: string,
    catalogAnimeId: string,
    patch: {
      status?: AnimeStatus;
      progress?: number;
      score?: number | null;
      favorite?: boolean;
      sharedMetadata?: SharedAnimeEntryMetadata;
      notes?: string;
    },
    now = new Date().toISOString(),
  ): Promise<UserLibraryEntry> {
    assertRecordId(userId, "Library owner");
    assertRecordId(catalogAnimeId, "Library catalog reference");
    assertValidTimestamp(now, "Personal library updatedAt");
    if (patch.progress !== undefined && (!Number.isInteger(patch.progress) || patch.progress < 0)) {
      throw new Error("Library progress must be a non-negative whole number.");
    }
    if (patch.score !== undefined && patch.score !== null &&
        (!Number.isFinite(patch.score) || patch.score < 0 || patch.score > 100)) {
      throw new Error("Library score must be between 0 and 100, or null.");
    }
    const validStatuses: readonly AnimeStatus[] = [
      "PLANNING", "WATCHING", "COMPLETED", "ON_HOLD", "DROPPED", "REWATCHING",
    ];
    if (patch.status !== undefined && !validStatuses.includes(patch.status)) {
      throw new Error("Unsupported personal library status.");
    }

    const transaction = this.db.transaction(["catalog", "libraryEntries", "migrationSidecar"], "readwrite");
    const done = transaction.done;
    try {
      const [catalogRecord, entries, deletionCollection] = await Promise.all([
        transaction.objectStore("catalog").get(catalogAnimeId),
        transaction.objectStore("libraryEntries").getAll(),
        transaction.objectStore("migrationSidecar").get("providerDeletionIntents"),
      ]);
      if (!catalogRecord) throw new Error(`Unknown catalogAnimeId: ${catalogAnimeId}`);
      const matchingEntries = entries.filter((entry) =>
        entry.userId === userId && entry.catalogAnimeId === catalogAnimeId
      );
      if (matchingEntries.length > 1) {
        throw new Error("Duplicate personal library rows must be resolved before updating.");
      }
      const existing = matchingEntries[0];
      if (existing) assertNotStaleUpdate(now, existing.updatedAt);
      if (!existing && patch.status === undefined) {
        throw new Error("A status is required when adding a title to the personal library.");
      }
      const updated: UserLibraryEntry = existing
        ? {
            ...existing,
            ...patch,
            ...(patch.sharedMetadata !== undefined
              ? { sharedMetadata: clone(patch.sharedMetadata) }
              : {}),
            updatedAt: now,
          }
        : createUserLibraryEntry({
            userId: userId as UserLibraryEntry["userId"],
            catalogAnimeId: catalogAnimeId as UserLibraryEntry["catalogAnimeId"],
            status: patch.status!,
            ...(patch.progress !== undefined ? { progress: patch.progress } : {}),
            ...(patch.score !== undefined ? { score: patch.score } : {}),
            ...(patch.favorite !== undefined ? { favorite: patch.favorite } : {}),
            ...(patch.sharedMetadata !== undefined ? { sharedMetadata: patch.sharedMetadata } : {}),
            ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
            now,
          });
      await transaction.objectStore("libraryEntries").put(clone(updated));
      if (deletionCollection) {
        const remainingIntents = deletionCollection.records.filter((record) => {
          if (!record || typeof record !== "object") return true;
          const intent = record as Partial<ProviderLibraryDeletionIntent>;
          return !(intent.userId === userId && intent.catalogAnimeId === catalogAnimeId);
        });
        await transaction.objectStore("migrationSidecar").put({
          key: "providerDeletionIntents",
          records: remainingIntents,
        });
      }
      await done;
      return clone(updated);
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

  /** Removes only the user's row for this title. Catalog and provider rows survive. */
  async removeUserLibraryEntry(userId: string, catalogAnimeId: string): Promise<boolean> {
    assertRecordId(userId, "Library owner");
    assertRecordId(catalogAnimeId, "Library catalog reference");
    const transaction = this.db.transaction(
      ["libraryEntries", "providerEntries", "migrationSidecar"],
      "readwrite",
    );
    const done = transaction.done;
    try {
      const libraryStore = transaction.objectStore("libraryEntries");
      const providerStore = transaction.objectStore("providerEntries");
      const sidecarStore = transaction.objectStore("migrationSidecar");
      const [entries, providerEntries, sidecars] = await Promise.all([
        libraryStore.getAll(), providerStore.getAll(), sidecarStore.getAll(),
      ]);
      const matches = entries.filter((entry) =>
        entry.userId === userId && entry.catalogAnimeId === catalogAnimeId
      );
      if (matches.length > 1) {
        throw new Error("Duplicate personal library rows must be resolved before removal.");
      }
      const existing = matches[0];
      if (!existing) {
        await done;
        return false;
      }

      const collections = new Map(sidecars.map((collection) => [collection.key, collection]));
      const deletionCollection = collections.get("providerDeletionIntents");
      const intents = deletionCollection ? [...deletionCollection.records] : [];
      const existingIntentKeys = new Set(intents.flatMap((record) => {
        if (!record || typeof record !== "object") return [];
        const intent = record as Partial<ProviderLibraryDeletionIntent>;
        return intent.userId === userId && intent.catalogAnimeId === catalogAnimeId
          ? [`${intent.provider}:${intent.externalId}`]
          : [];
      }));
      for (const providerEntry of providerEntries) {
        if (providerEntry.userId !== userId || providerEntry.catalogAnimeId !== catalogAnimeId) continue;
        const key = `${providerEntry.provider}:${providerEntry.externalId}`;
        if (existingIntentKeys.has(key)) continue;
        const intent: ProviderLibraryDeletionIntent = {
          id: `provider-delete:${globalThis.crypto.randomUUID()}`,
          userId: providerEntry.userId,
          catalogAnimeId: providerEntry.catalogAnimeId,
          provider: providerEntry.provider,
          externalId: providerEntry.externalId,
          providerEntryRecordId: providerEntry.id,
          ...(providerEntry.providerEntryId !== undefined
            ? { providerEntryId: providerEntry.providerEntryId }
            : {}),
          requestedAt: new Date().toISOString(),
        };
        intents.push(clone(intent));
        existingIntentKeys.add(key);
      }

      const operationsCollection = collections.get("otherStore:syncOperations");
      const sessionsCollection = collections.get("otherStore:syncSessions");
      const allOperations = (operationsCollection?.records ?? []) as Array<Record<string, unknown>>;
      const allSessions = (sessionsCollection?.records ?? []) as Array<Record<string, unknown>>;
      const interruptedSessionIds = new Set(allOperations
        .filter((operation) => operation.animeId === catalogAnimeId &&
          (operation.status === "pending" || operation.status === "in_progress"))
        .map((operation) => String(operation.sessionId)));
      const cancelledAt = new Date().toISOString();
      const updatedOperations = allOperations.map((operation) => {
        if (!interruptedSessionIds.has(String(operation.sessionId)) ||
            (operation.status !== "pending" && operation.status !== "in_progress")) return operation;
        return {
          ...operation,
          status: "cancelled",
          error: "Операция прервана удалением записи из личной библиотеки.",
          updatedAt: cancelledAt,
        };
      });
      const updatedSessions = allSessions.map((session) => {
        if (!interruptedSessionIds.has(String(session.sessionId))) return session;
        const related = updatedOperations.filter((operation) => operation.sessionId === session.sessionId);
        return {
          ...session,
          status: "cancelled",
          finishedAt: cancelledAt,
          operationCount: related.length,
          succeededCount: related.filter((operation) => operation.status === "succeeded").length,
          failedCount: related.filter((operation) => operation.status === "failed").length,
          pendingCount: 0,
          error: "Сессия прервана удалением записи из личной библиотеки.",
        };
      });

      const updates: Promise<unknown>[] = [libraryStore.delete(existing.id)];
      if (intents.length > 0 || deletionCollection) {
        updates.push(sidecarStore.put({ key: "providerDeletionIntents", records: intents }));
      }
      if (operationsCollection) {
        updates.push(sidecarStore.put({ key: operationsCollection.key, records: updatedOperations }));
      }
      if (sessionsCollection) {
        updates.push(sidecarStore.put({ key: sessionsCollection.key, records: updatedSessions }));
      }
      await Promise.all(updates);
      await done;
      return true;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

  async listProviderDeletionIntents(userId?: string): Promise<ProviderLibraryDeletionIntent[]> {
    const collection = await this.db.get("migrationSidecar", "providerDeletionIntents");
    const records = collection?.records ?? [];
    return records
      .filter((record): record is ProviderLibraryDeletionIntent =>
        Boolean(record && typeof record === "object" &&
          (userId === undefined || (record as ProviderLibraryDeletionIntent).userId === userId))
      )
      .map(clone);
  }

  /**
   * Acknowledges a successful remote deletion. The provider snapshot is removed
   * only if the title has not been re-added to the user's Mido library meanwhile.
   */
  async acknowledgeProviderDeletionIntent(id: string): Promise<boolean> {
    assertRecordId(id, "Provider deletion intent ID");
    const transaction = this.db.transaction(
      ["libraryEntries", "providerEntries", "migrationSidecar"],
      "readwrite",
    );
    const done = transaction.done;
    try {
      const libraryStore = transaction.objectStore("libraryEntries");
      const providerStore = transaction.objectStore("providerEntries");
      const sidecarStore = transaction.objectStore("migrationSidecar");
      const [libraryEntries, providerEntries, collection] = await Promise.all([
        libraryStore.getAll(),
        providerStore.getAll(),
        sidecarStore.get("providerDeletionIntents"),
      ]);
      const records = collection?.records ?? [];
      const intent = records.find((record) =>
        Boolean(record && typeof record === "object" &&
          (record as ProviderLibraryDeletionIntent).id === id)
      ) as ProviderLibraryDeletionIntent | undefined;
      if (!intent) {
        await done;
        return false;
      }
      const titleWasReAdded = libraryEntries.some((entry) =>
        entry.userId === intent.userId && entry.catalogAnimeId === intent.catalogAnimeId
      );
      if (!titleWasReAdded) {
        const providerEntry = providerEntries.find((entry) =>
          entry.id === intent.providerEntryRecordId &&
          entry.userId === intent.userId &&
          entry.catalogAnimeId === intent.catalogAnimeId &&
          entry.provider === intent.provider &&
          entry.externalId === intent.externalId
        );
        if (providerEntry) await providerStore.delete(providerEntry.id);
      }
      await sidecarStore.put({
        key: "providerDeletionIntents",
        records: records.filter((record) =>
          !record || typeof record !== "object" ||
          (record as ProviderLibraryDeletionIntent).id !== id
        ),
      });
      await done;
      return true;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

  /** Removes only the user's list row and queues linked provider deletions. */
  async deleteLibraryEntry(id: string): Promise<void> {
    const entry = await this.getLibraryEntry(id);
    if (entry) await this.removeUserLibraryEntry(entry.userId, entry.catalogAnimeId);
  }

  async getProviderEntry(id: string): Promise<ProviderLibraryEntry | undefined> {
    const value = await this.db.get("providerEntries", id);
    return value ? clone(value) : undefined;
  }

  async listProviderEntries(filters: {
    catalogAnimeId?: string;
    provider?: ProviderLibraryEntry["provider"];
    externalId?: string;
    userId?: string;
  } = {}): Promise<ProviderLibraryEntry[]> {
    const entries = await this.db.getAll("providerEntries");
    return entries.filter((entry) =>
      (filters.catalogAnimeId === undefined || entry.catalogAnimeId === filters.catalogAnimeId) &&
      (filters.provider === undefined || entry.provider === filters.provider) &&
      (filters.externalId === undefined || entry.externalId === filters.externalId) &&
      (filters.userId === undefined || entry.userId === filters.userId)
    ).map(clone);
  }


  async getProviderEntryByExternalId(
    provider: ProviderLibraryEntry["provider"],
    externalId: string,
    userId?: string,
  ): Promise<ProviderLibraryEntry | undefined> {
    assertRecordId(externalId, "Provider external ID");
    const matches = await this.listProviderEntries({
      provider,
      externalId: externalId.trim(),
      ...(userId !== undefined ? { userId } : {}),
    });
    if (matches.length > 1) {
      throw new Error(`Ambiguous provider entry for ${provider} external ID "${externalId}".`);
    }
    return matches[0] ? clone(matches[0]) : undefined;
  }

  async saveProviderEntry(entry: ProviderLibraryEntry): Promise<void> {
    assertRecordId(entry.id, "Provider entry");
    assertRecordId(entry.userId, "Provider owner");
    assertRecordId(entry.catalogAnimeId, "Provider catalog reference");
    assertRecordId(entry.externalId, "Provider external ID");
    for (const field of ["status", "progress", "score", "favorite"] as const) {
      if (typeof entry.fieldKnowledge?.[field] !== "boolean") {
        throw new Error(`Provider field knowledge is required for ${field}.`);
      }
      if (!entry.fieldKnowledge[field] && entry[field] !== null) {
        throw new Error(`Unknown provider field ${field} must be null.`);
      }
    }

    const transaction = this.db.transaction(["catalog", "providerEntries"], "readwrite");
    const done = transaction.done;
    try {
      const catalogStore = transaction.objectStore("catalog");
      const providerStore = transaction.objectStore("providerEntries");
      const [catalogRecord, existingEntries] = await Promise.all([
        catalogStore.get(entry.catalogAnimeId),
        providerStore.getAll(),
      ]);
      if (!catalogRecord) throw new Error(`Unknown catalogAnimeId: ${entry.catalogAnimeId}`);
      const duplicate = existingEntries.find((candidate) =>
        candidate.id !== entry.id &&
        candidate.userId === entry.userId &&
        candidate.provider === entry.provider &&
        candidate.externalId.trim() === entry.externalId.trim()
      );
      if (duplicate) {
        throw new Error(`Provider external ID conflict for ${entry.provider}: "${entry.externalId}" is already assigned to provider entry "${duplicate.id}".`);
      }
      await providerStore.put(clone(entry));
      await done;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

  async deleteProviderEntry(id: string): Promise<void> {
    await this.db.delete("providerEntries", id);
  }

  async getRelation(id: string): Promise<RelationRecord | undefined> {
    const value = await this.db.get("relations", id);
    return value ? clone(value) : undefined;
  }

  async listRelations(catalogAnimeId?: string): Promise<RelationRecord[]> {
    const relations = await this.db.getAll("relations");
    return relations.filter((relation) => catalogAnimeId === undefined ||
      relation.sourceCatalogAnimeId === catalogAnimeId ||
      relation.targetCatalogAnimeId === catalogAnimeId
    ).map(clone);
  }

  async saveRelation(relation: RelationRecord): Promise<void> {
    const transaction = this.db.transaction(["catalog", "relations"], "readwrite");
    const done = transaction.done;
    try {
      const [source, target] = await Promise.all([
        transaction.objectStore("catalog").get(relation.sourceCatalogAnimeId),
        transaction.objectStore("catalog").get(relation.targetCatalogAnimeId),
      ]);
      if (!source || !target) throw new Error("Relation references a missing catalog record.");
      await transaction.objectStore("relations").put(clone(relation));
      await done;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

  async deleteRelation(id: string): Promise<void> {
    await this.db.delete("relations", id);
  }

  async listConflictResolutions(): Promise<ConflictResolutionRecord[]> {
    return (await this.db.getAll("conflictResolutions")).map(clone);
  }

  async getConflictResolution(catalogAnimeId: string): Promise<ConflictResolutionRecord | undefined> {
    const value = await this.db.get("conflictResolutions", catalogAnimeId);
    return value ? clone(value) : undefined;
  }

  async saveConflictResolution(record: ConflictResolutionRecord): Promise<void> {
    if (!(await this.db.get("catalog", record.catalogAnimeId))) {
      throw new Error(`Unknown catalogAnimeId: ${record.catalogAnimeId}`);
    }
    await this.db.put("conflictResolutions", clone(record));
  }

  async deleteConflictResolution(catalogAnimeId: string): Promise<void> {
    await this.db.delete("conflictResolutions", catalogAnimeId);
  }

  async getSidecarCollection(key: string): Promise<unknown[]> {
    assertRecordId(key, "Sidecar collection key");
    const value = await this.db.get("migrationSidecar", key);
    return value ? clone(value.records) : [];
  }

  /**
   * Replaces one preserved legacy collection atomically.
   * This is the compatibility seam for operational stores that are deliberately
   * kept outside the catalog, personal-library and provider-entry tables.
   */
  async replaceSidecarCollection(key: string, records: unknown[]): Promise<void> {
    assertRecordId(key, "Sidecar collection key");
    if (!Array.isArray(records)) throw new Error("Sidecar collection records must be an array.");
    await this.db.put("migrationSidecar", { key, records: clone(records) });
  }

  /**
   * Upserts a record inside a sidecar collection without discarding fields that
   * belong to older or newer service versions.
   */
  async upsertSidecarRecord(key: string, record: unknown, idField: string): Promise<void> {
    await this.upsertSidecarRecords(key, [record], idField);
  }

  /** Atomically upserts a batch, matching the legacy sync journal's batch semantics. */
  async upsertSidecarRecords(key: string, incoming: unknown[], idField: string): Promise<void> {
    assertRecordId(key, "Sidecar collection key");
    assertRecordId(idField, "Sidecar record ID field");
    if (!Array.isArray(incoming)) throw new Error("Sidecar records must be an array.");
    const incomingById = new Map<string, unknown>();
    for (const record of incoming) {
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw new Error("Sidecar record must be an object.");
      }
      const recordId = (record as Record<string, unknown>)[idField];
      assertRecordId(recordId, `Sidecar record ${idField}`);
      incomingById.set(recordId, clone(record));
    }
    if (incomingById.size === 0) return;

    const transaction = this.db.transaction("migrationSidecar", "readwrite");
    const done = transaction.done;
    try {
      const store = transaction.objectStore("migrationSidecar");
      const collection = await store.get(key);
      const records = collection ? clone(collection.records) : [];
      const indexById = new Map<string, number>();
      records.forEach((record, index) => {
        if (record && typeof record === "object" && !Array.isArray(record)) {
          const recordId = (record as Record<string, unknown>)[idField];
          if (typeof recordId === "string") indexById.set(recordId, index);
        }
      });
      for (const [recordId, record] of incomingById) {
        const index = indexById.get(recordId);
        if (index === undefined) {
          indexById.set(recordId, records.length);
          records.push(record);
        } else {
          records[index] = record;
        }
      }
      await store.put({ key, records });
      await done;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

  /**
   * Atomically reads, transforms and writes one sidecar record.
   * The updater runs inside the same IndexedDB readwrite transaction, so
   * concurrent status/counter updates cannot overwrite each other's fields.
   */
  async updateSidecarRecord(
    key: string,
    recordId: string,
    idField: string,
    update: (existing: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<void> {
    assertRecordId(key, "Sidecar collection key");
    assertRecordId(recordId, "Sidecar record ID");
    assertRecordId(idField, "Sidecar record ID field");
    if (typeof update !== "function") throw new Error("Sidecar update callback is required.");

    const transaction = this.db.transaction("migrationSidecar", "readwrite");
    const done = transaction.done;
    try {
      const store = transaction.objectStore("migrationSidecar");
      const collection = await store.get(key);
      const records = collection ? clone(collection.records) : [];
      const index = records.findIndex((record) =>
        Boolean(record && typeof record === "object" && !Array.isArray(record) &&
          (record as Record<string, unknown>)[idField] === recordId)
      );
      if (index < 0) throw new Error(`Unknown sidecar record: ${recordId}`);

      const current = records[index] as Record<string, unknown>;
      const updated = update(clone(current));
      if (!updated || typeof updated !== "object" || Array.isArray(updated)) {
        throw new Error("Sidecar update must return a record object.");
      }
      if (updated[idField] !== recordId) {
        throw new Error("Sidecar update cannot change the record ID.");
      }
      records[index] = clone(updated);
      await store.put({ key, records });
      await done;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

  async deleteSidecarRecord(key: string, recordId: string, idField: string): Promise<void> {
    assertRecordId(key, "Sidecar collection key");
    assertRecordId(recordId, "Sidecar record ID");
    assertRecordId(idField, "Sidecar record ID field");

    const transaction = this.db.transaction("migrationSidecar", "readwrite");
    const done = transaction.done;
    try {
      const store = transaction.objectStore("migrationSidecar");
      const collection = await store.get(key);
      if (!collection) {
        await done;
        return;
      }
      const records = collection.records.filter((item) =>
        !(item && typeof item === "object" && !Array.isArray(item) &&
          (item as Record<string, unknown>)[idField] === recordId)
      );
      if (records.length === collection.records.length) {
        await done;
        return;
      }
      await store.put({ key, records });
      await done;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

  async getMigrationMetadata(): Promise<MetadataRecord | undefined> {
    const value = await this.db.get("migrationMetadata", "migration");
    return value ? clone(value) : undefined;
  }

  async getCounts(): Promise<Record<(typeof STORE_NAMES)[number], number>> {
    const values = await Promise.all(STORE_NAMES.map(async (name) => [name, await this.db.count(name)] as const));
    return Object.fromEntries(values) as Record<(typeof STORE_NAMES)[number], number>;
  }

  /**
   * Writes catalog, personal-library and provider rows in one transaction.
   * Every reference and provider identity is validated before the transaction
   * is allowed to commit. Empty arrays are valid no-ops.
   */
  async saveBatch(input: {
    catalog?: CatalogAnimeRecord[];
    libraryEntries?: UserLibraryEntry[];
    providerEntries?: ProviderLibraryEntry[];
  }): Promise<void> {
    const catalog = (input.catalog ?? []).map(clone);
    const library = (input.libraryEntries ?? []).map(clone);
    const providers = (input.providerEntries ?? []).map(clone);
    if (!Array.isArray(input.catalog ?? []) || !Array.isArray(input.libraryEntries ?? []) ||
        !Array.isArray(input.providerEntries ?? [])) {
      throw new Error("Batch records must be arrays.");
    }
    const unique = <T>(items: T[], key: (item: T) => string, label: string) => {
      const seen = new Set<string>();
      for (const item of items) {
        const value = key(item);
        if (seen.has(value)) throw new Error(`Duplicate ${label}: ${value}`);
        seen.add(value);
      }
    };
    unique(catalog, item => item.id, "catalog ID");
    unique(library, item => item.id, "library entry ID");
    unique(providers, item => item.id, "provider entry ID");
    for (const record of catalog) {
      assertRecordId(record.id, "Catalog record");
      if (!record.identity || !Array.isArray(record.metadataSources) || !Array.isArray(record.relationIds)) {
        throw new Error("Catalog record is missing required identity or relationship metadata.");
      }
    }
    for (const entry of library) {
      assertRecordId(entry.id, "Library entry");
      assertRecordId(entry.userId, "Library owner");
      assertRecordId(entry.catalogAnimeId, "Library catalog reference");
      if (!Number.isInteger(entry.progress) || entry.progress < 0) throw new Error("Library progress must be a non-negative whole number.");
      if (entry.score !== null && (!Number.isFinite(entry.score) || entry.score < 0 || entry.score > 100)) {
        throw new Error("Library score must be between 0 and 100, or null.");
      }
      assertValidTimestamp(entry.updatedAt, "Personal library updatedAt");
    }
    for (const entry of providers) {
      assertRecordId(entry.id, "Provider entry");
      assertRecordId(entry.userId, "Provider owner");
      assertRecordId(entry.catalogAnimeId, "Provider catalog reference");
      assertRecordId(entry.externalId, "Provider external ID");
      for (const field of ["status", "progress", "score", "favorite"] as const) {
        if (typeof entry.fieldKnowledge?.[field] !== "boolean") throw new Error(`Provider field knowledge is required for ${field}.`);
        if (!entry.fieldKnowledge[field] && entry[field] !== null) throw new Error(`Unknown provider field ${field} must be null.`);
      }
    }
    if (catalog.length + library.length + providers.length === 0) return;

    const transaction = this.db.transaction(["catalog", "libraryEntries", "providerEntries", "migrationSidecar"], "readwrite");
    const done = transaction.done;
    try {
      const catalogStore = transaction.objectStore("catalog");
      const libraryStore = transaction.objectStore("libraryEntries");
      const providerStore = transaction.objectStore("providerEntries");
      const sidecarStore = transaction.objectStore("migrationSidecar");
      const [existingCatalog, existingLibrary, existingProviders, deletionCollection] = await Promise.all([
        catalogStore.getAll(), libraryStore.getAll(), providerStore.getAll(),
        library.length ? sidecarStore.get("providerDeletionIntents") : Promise.resolve(undefined),
      ]);
      const allCatalog = [...existingCatalog.filter(row => !catalog.some(next => next.id === row.id)), ...catalog];
      const catalogIds = new Set(allCatalog.map(row => row.id));
      const externalOwners = new Map<string, string>();
      for (const record of allCatalog) {
        for (const [provider, rawId] of Object.entries(record.identity.externalIds)) {
          const externalId = rawId?.trim();
          if (!externalId) continue;
          const key = JSON.stringify([provider, externalId]);
          const owner = externalOwners.get(key);
          if (owner && owner !== record.id) throw new Error(`External ID conflict for ${provider}: "${externalId}" is assigned to multiple catalog records.`);
          externalOwners.set(key, record.id);
        }
      }
      for (const entry of library) {
        const current = existingLibrary.find((row) =>
          row.userId === entry.userId && row.catalogAnimeId === entry.catalogAnimeId
        );
        if (current) assertNotStaleUpdate(entry.updatedAt, current.updatedAt);
      }
      const allLibraryEntries = [
        ...existingLibrary.filter(row => !library.some(next => next.id === row.id)),
        ...library,
      ];
      const libraryOwners = new Map<string, string>();
      for (const entry of allLibraryEntries) {
        if (!catalogIds.has(entry.catalogAnimeId)) throw new Error(`Unknown catalogAnimeId: ${entry.catalogAnimeId}`);
        const key = JSON.stringify([entry.userId, entry.catalogAnimeId]);
        const owner = libraryOwners.get(key);
        if (owner && owner !== entry.id) throw new Error(`Duplicate personal library entry for catalog record: ${entry.catalogAnimeId}`);
        libraryOwners.set(key, entry.id);
      }
      const allProviderEntries = [
        ...existingProviders.filter(row => !providers.some(next => next.id === row.id)),
        ...providers,
      ];
      const providerOwners = new Map<string, string>();
      for (const entry of allProviderEntries) {
        if (!catalogIds.has(entry.catalogAnimeId)) throw new Error(`Unknown catalogAnimeId: ${entry.catalogAnimeId}`);
        const key = JSON.stringify([entry.userId, entry.provider, entry.externalId.trim()]);
        const owner = providerOwners.get(key);
        if (owner && owner !== entry.id) throw new Error(`Provider external ID conflict for ${entry.provider}: "${entry.externalId}" is assigned more than once.`);
        providerOwners.set(key, entry.id);
      }
      await Promise.all([
        ...catalog.map(record => catalogStore.put(record)),
        ...library.map(entry => libraryStore.put(entry)),
        ...providers.map(entry => providerStore.put(entry)),
      ]);
      if (deletionCollection && library.length) {
        const readded = new Set(library.map((entry) =>
          JSON.stringify([entry.userId, entry.catalogAnimeId])
        ));
        await sidecarStore.put({
          key: "providerDeletionIntents",
          records: deletionCollection.records.filter((record) => {
            if (!record || typeof record !== "object") return true;
            const intent = record as Partial<ProviderLibraryDeletionIntent>;
            return !readded.has(JSON.stringify([intent.userId, intent.catalogAnimeId]));
          }),
        });
      }
      await done;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

  /** Clears one user's personal rows and queues deletion for their remote list entries. */
  async clearLibrary(userId: string): Promise<void> {
    assertRecordId(userId, "Library owner");
    const transaction = this.db.transaction(
      ["libraryEntries", "providerEntries", "migrationSidecar"],
      "readwrite",
    );
    const done = transaction.done;
    try {
      const libraryStore = transaction.objectStore("libraryEntries");
      const providerStore = transaction.objectStore("providerEntries");
      const sidecarStore = transaction.objectStore("migrationSidecar");
      const [entries, providers, sidecars] = await Promise.all([
        libraryStore.getAll(), providerStore.getAll(), sidecarStore.getAll(),
      ]);
      const ownedEntries = entries.filter((entry) => entry.userId === userId);
      const ownedCatalogIds = new Set(ownedEntries.map((entry) => entry.catalogAnimeId));
      const collections = new Map(sidecars.map((collection) => [collection.key, collection]));
      const deletionCollection = collections.get("providerDeletionIntents");
      const intents = deletionCollection ? [...deletionCollection.records] : [];
      const intentKeys = new Set(intents.flatMap((record) => {
        if (!record || typeof record !== "object") return [];
        const intent = record as Partial<ProviderLibraryDeletionIntent>;
        return intent.userId === userId ? [`${intent.catalogAnimeId}:${intent.provider}:${intent.externalId}`] : [];
      }));
      for (const provider of providers) {
        if (provider.userId !== userId || !ownedCatalogIds.has(provider.catalogAnimeId)) continue;
        const key = `${provider.catalogAnimeId}:${provider.provider}:${provider.externalId}`;
        if (intentKeys.has(key)) continue;
        intents.push({
          id: `provider-delete:${globalThis.crypto.randomUUID()}`,
          userId: provider.userId,
          catalogAnimeId: provider.catalogAnimeId,
          provider: provider.provider,
          externalId: provider.externalId,
          providerEntryRecordId: provider.id,
          ...(provider.providerEntryId !== undefined ? { providerEntryId: provider.providerEntryId } : {}),
          requestedAt: new Date().toISOString(),
        } satisfies ProviderLibraryDeletionIntent);
        intentKeys.add(key);
      }

      const operationsCollection = collections.get("otherStore:syncOperations");
      const sessionsCollection = collections.get("otherStore:syncSessions");
      const allOperations = (operationsCollection?.records ?? []) as Array<Record<string, unknown>>;
      const allSessions = (sessionsCollection?.records ?? []) as Array<Record<string, unknown>>;
      const interruptedSessionIds = new Set(allOperations
        .filter((operation) => typeof operation.animeId === "string" &&
          ownedCatalogIds.has(operation.animeId as CatalogAnimeId) &&
          (operation.status === "pending" || operation.status === "in_progress"))
        .map((operation) => String(operation.sessionId)));
      const cancelledAt = new Date().toISOString();
      const updatedOperations = allOperations.map((operation) => {
        if (!interruptedSessionIds.has(String(operation.sessionId)) ||
            (operation.status !== "pending" && operation.status !== "in_progress")) return operation;
        return {
          ...operation,
          status: "cancelled",
          error: "Операция прервана удалением записи из личной библиотеки.",
          updatedAt: cancelledAt,
        };
      });
      const updatedSessions = allSessions.map((session) => {
        if (!interruptedSessionIds.has(String(session.sessionId))) return session;
        const related = updatedOperations.filter((operation) => operation.sessionId === session.sessionId);
        return {
          ...session,
          status: "cancelled",
          finishedAt: cancelledAt,
          operationCount: related.length,
          succeededCount: related.filter((operation) => operation.status === "succeeded").length,
          failedCount: related.filter((operation) => operation.status === "failed").length,
          pendingCount: 0,
          error: "Сессия прервана очисткой личной библиотеки.",
        };
      });

      const updates: Promise<unknown>[] = ownedEntries.map((entry) => libraryStore.delete(entry.id));
      if (ownedEntries.length || intents.length) {
        updates.push(sidecarStore.put({ key: "providerDeletionIntents", records: intents }));
      }
      if (operationsCollection) {
        updates.push(sidecarStore.put({ key: operationsCollection.key, records: updatedOperations }));
      }
      if (sessionsCollection) {
        updates.push(sidecarStore.put({ key: sessionsCollection.key, records: updatedSessions }));
      }
      await Promise.all(updates);
      await done;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

  /**
   * Cascades deletion across catalog-owned rows and preserves remote deletion
   * intents in the same transaction. This method is sandbox-only by construction.
   */
  async deleteCatalogAnime(id: string, deletionIntents: SyncDeletionIntent[] = []): Promise<void> {
    assertRecordId(id, "Catalog anime ID");
    if (deletionIntents.some(intent => intent.animeId !== id)) {
      throw new Error("Deletion intents must belong to the anime being deleted.");
    }
    const transaction = this.db.transaction(
      ["catalog", "libraryEntries", "providerEntries", "relations", "conflictResolutions", "migrationSidecar"],
      "readwrite",
    );
    const done = transaction.done;
    try {
      const catalogStore = transaction.objectStore("catalog");
      const libraryStore = transaction.objectStore("libraryEntries");
      const providerStore = transaction.objectStore("providerEntries");
      const relationStore = transaction.objectStore("relations");
      const resolutionStore = transaction.objectStore("conflictResolutions");
      const sidecarStore = transaction.objectStore("migrationSidecar");
      const [library, providers, relations, sidecars] = await Promise.all([
        libraryStore.getAll(), providerStore.getAll(), relationStore.getAll(), sidecarStore.getAll(),
      ]);
      const operationCollection = sidecars.find(collection => collection.key === "otherStore:syncOperations");
      const sessionCollection = sidecars.find(collection => collection.key === "otherStore:syncSessions");
      const allOperations = (operationCollection?.records ?? []) as Array<Record<string, unknown>>;
      const allSessions = (sessionCollection?.records ?? []) as Array<Record<string, unknown>>;
      const interruptedSessionIds = new Set(allOperations
        .filter(operation => operation.animeId === id &&
          (operation.status === "pending" || operation.status === "in_progress"))
        .map(operation => String(operation.sessionId)));
      const deletedAt = new Date().toISOString();
      const updatedOperations = allOperations.map(operation => {
        if (!interruptedSessionIds.has(String(operation.sessionId)) ||
            (operation.status !== "pending" && operation.status !== "in_progress")) return operation;
        return {
          ...operation,
          status: "cancelled",
          error: "Сеанс прерван удалением аниме из локальной библиотеки.",
          updatedAt: deletedAt,
        };
      });
      const updatedSessions = allSessions.map(session => {
        if (!interruptedSessionIds.has(String(session.sessionId))) return session;
        const sessionOperations = updatedOperations.filter(operation => operation.sessionId === session.sessionId);
        return {
          ...session,
          status: "cancelled",
          finishedAt: deletedAt,
          operationCount: sessionOperations.length,
          succeededCount: sessionOperations.filter(operation => operation.status === "succeeded").length,
          failedCount: sessionOperations.filter(operation => operation.status === "failed").length,
          pendingCount: 0,
          error: "Сеанс прерван удалением аниме из локальной библиотеки.",
        };
      });
      await Promise.all([
        catalogStore.delete(id),
        resolutionStore.delete(id),
        ...library.filter(entry => entry.catalogAnimeId === id).map(entry => libraryStore.delete(entry.id)),
        ...providers.filter(entry => entry.catalogAnimeId === id).map(entry => providerStore.delete(entry.id)),
        ...relations.filter(relation => relation.sourceCatalogAnimeId === id || relation.targetCatalogAnimeId === id)
          .map(relation => relationStore.delete(relation.id)),
      ]);
      const sidecarUpdates = sidecars.map(collection => {
        let records = collection.records;
        if (collection.key === "deletionIntents") {
          const byId = new Map(records.map(record => [String((record as Record<string, unknown>)?.id ?? ""), record]));
          for (const intent of deletionIntents) byId.set(intent.id, clone(intent));
          records = [...byId.values()];
        } else if (collection.key === "otherStore:syncOperations") {
          records = updatedOperations;
        } else if (collection.key === "otherStore:syncSessions") {
          records = updatedSessions;
        } else if (collection.key === "localSourceEntries" ||
                   collection.key === "unresolvedProviderEntries" ||
                   collection.key === "otherStore:libraryMembership") {
          records = records.filter(record => {
            if (!record || typeof record !== "object") return true;
            const row = record as Record<string, unknown>;
            return row.animeId !== id;
          });
        }
        return { key: collection.key, records };
      });
      const knownSidecarKeys = new Set(sidecars.map(collection => collection.key));
      if (deletionIntents.length && !knownSidecarKeys.has("deletionIntents")) {
        sidecarUpdates.push({ key: "deletionIntents", records: clone(deletionIntents) });
      }
      await Promise.all(sidecarUpdates.map(collection => sidecarStore.put(collection)));
      await done;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }


  /**
   * Mirrors the legacy clear-library operation while retaining audit history.
   * All catalog/list data is cleared atomically; unfinished sync work is
   * cancelled so no queued operation can resume against an empty catalog.
   */
  async clearAllLibraryData(): Promise<void> {
    const transaction = this.db.transaction(STORE_NAMES, "readwrite");
    const done = transaction.done;
    try {
      const sidecarStore = transaction.objectStore("migrationSidecar");
      const collections = await sidecarStore.getAll();
      const now = new Date().toISOString();
      const updatedCollections = collections.map(collection => {
        let records = collection.records;
        if (collection.key === "otherStore:syncOperations") {
          records = records.map(raw => {
            const operation = raw as Record<string, unknown>;
            if (operation.status !== "pending" && operation.status !== "in_progress") return raw;
            return {
              ...operation,
              status: "cancelled",
              error: "Операция прервана очисткой библиотеки. Запусти новую синхронизацию.",
              updatedAt: now,
            };
          });
        } else if (collection.key === "otherStore:syncSessions") {
          records = records.map(raw => {
            const session = raw as Record<string, unknown>;
            if (session.status !== "running") return raw;
            return {
              ...session,
              status: "cancelled",
              finishedAt: now,
              pendingCount: 0,
              error: "Сессия прервана очисткой библиотеки.",
            };
          });
        } else if (collection.key === "deletionIntents" ||
                   collection.key === "localSourceEntries" ||
                   collection.key === "unresolvedProviderEntries" ||
                   collection.key === "otherStore:libraryMembership") {
          records = [];
        }
        return { key: collection.key, records };
      });
      await Promise.all([
        transaction.objectStore("catalog").clear(),
        transaction.objectStore("libraryEntries").clear(),
        transaction.objectStore("providerEntries").clear(),
        transaction.objectStore("relations").clear(),
        transaction.objectStore("conflictResolutions").clear(),
        ...updatedCollections.map(collection => sidecarStore.put(collection)),
      ]);
      await done;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }


  /**
   * Atomically replaces the catalog/library snapshot in the isolated schema.
   * Operational sidecar collections not named by the caller are preserved.
   * Migration metadata is deliberately never cleared or rewritten.
   */
  async replaceSnapshotData(input: {
    catalog: CatalogAnimeRecord[];
    libraryEntries: UserLibraryEntry[];
    providerEntries: ProviderLibraryEntry[];
    relations: RelationRecord[];
    conflictResolutions: ConflictResolutionRecord[];
    sidecarCollections: SidecarRecord[];
  }): Promise<void> {
    for (const [name, value] of Object.entries(input)) {
      if (!Array.isArray(value)) throw new Error(`Snapshot ${name} must be an array.`);
    }
    const catalog = input.catalog.map(clone);
    const library = input.libraryEntries.map(clone);
    const providers = input.providerEntries.map(clone);
    const relations = input.relations.map(clone);
    const resolutions = input.conflictResolutions.map(clone);
    const sidecars = input.sidecarCollections.map(clone);
    const assertUnique = <T>(items: T[], key: (item: T) => string, label: string) => {
      const ids = new Set<string>();
      for (const item of items) {
        const id = key(item);
        assertRecordId(id, label);
        if (ids.has(id)) throw new Error(`Duplicate ${label}: ${id}`);
        ids.add(id);
      }
    };
    assertUnique(catalog, row => row.id, "catalog ID");
    assertUnique(library, row => row.id, "library entry ID");
    assertUnique(providers, row => row.id, "provider entry ID");
    assertUnique(relations, row => row.id, "relation ID");
    assertUnique(resolutions, row => row.catalogAnimeId, "conflict resolution catalog ID");
    assertUnique(sidecars, row => row.key, "sidecar collection key");

    const catalogIds = new Set(catalog.map(row => row.id));
    const externalIds = new Set<string>();
    for (const row of catalog) {
      if (!row.identity || !Array.isArray(row.metadataSources) || !Array.isArray(row.relationIds)) {
        throw new Error(`Invalid catalog record: ${row.id}`);
      }
      for (const [provider, rawId] of Object.entries(row.identity.externalIds)) {
        const externalId = rawId?.trim();
        if (!externalId) continue;
        const key = JSON.stringify([provider, externalId]);
        if (externalIds.has(key)) throw new Error(`Duplicate catalog external ID: ${provider}:${externalId}`);
        externalIds.add(key);
      }
    }
    const libraryOwners = new Set<string>();
    for (const row of library) {
      assertRecordId(row.userId, "Library owner");
      if (!catalogIds.has(row.catalogAnimeId)) throw new Error(`Unknown catalogAnimeId: ${row.catalogAnimeId}`);
      if (!Number.isInteger(row.progress) || row.progress < 0) throw new Error("Invalid library progress.");
      if (row.score !== null && (!Number.isFinite(row.score) || row.score < 0 || row.score > 100)) throw new Error("Invalid library score.");
      const ownerKey = JSON.stringify([row.userId, row.catalogAnimeId]);
      if (libraryOwners.has(ownerKey)) throw new Error(`Duplicate personal library entry for catalog record: ${row.catalogAnimeId}`);
      libraryOwners.add(ownerKey);
    }
    const providerKeys = new Set<string>();
    for (const row of providers) {
      assertRecordId(row.userId, "Provider owner");
      assertRecordId(row.externalId, "Provider external ID");
      if (!catalogIds.has(row.catalogAnimeId)) throw new Error(`Unknown catalogAnimeId: ${row.catalogAnimeId}`);
      for (const field of ["status", "progress", "score", "favorite"] as const) {
        if (typeof row.fieldKnowledge?.[field] !== "boolean") throw new Error(`Missing provider field knowledge: ${field}`);
        if (!row.fieldKnowledge[field] && row[field] !== null) throw new Error(`Unknown provider field ${field} must be null.`);
      }
      const key = JSON.stringify([row.userId, row.provider, row.externalId.trim()]);
      if (providerKeys.has(key)) throw new Error(`Duplicate provider entry identity: ${row.provider}:${row.externalId}`);
      providerKeys.add(key);
    }
    for (const relation of relations) {
      if (!catalogIds.has(relation.sourceCatalogAnimeId) || !catalogIds.has(relation.targetCatalogAnimeId)) {
        throw new Error("Relation references a missing catalog record.");
      }
      if (relation.sourceCatalogAnimeId === relation.targetCatalogAnimeId) throw new Error("Relation cannot reference itself.");
    }
    for (const resolution of resolutions) {
      if (!catalogIds.has(resolution.catalogAnimeId)) throw new Error(`Conflict resolution references missing catalog record: ${resolution.catalogAnimeId}`);
    }
    for (const collection of sidecars) {
      if (!Array.isArray(collection.records)) throw new Error(`Invalid sidecar collection: ${collection.key}`);
    }

    const transaction = this.db.transaction([
      "catalog", "libraryEntries", "providerEntries", "relations",
      "conflictResolutions", "migrationSidecar",
    ], "readwrite");
    const done = transaction.done;
    try {
      const stores = {
        catalog: transaction.objectStore("catalog"),
        libraryEntries: transaction.objectStore("libraryEntries"),
        providerEntries: transaction.objectStore("providerEntries"),
        relations: transaction.objectStore("relations"),
        conflictResolutions: transaction.objectStore("conflictResolutions"),
        migrationSidecar: transaction.objectStore("migrationSidecar"),
      };
      const existingSidecars = await stores.migrationSidecar.getAll();
      const sidecarsByKey = new Map(existingSidecars.map(row => [row.key, row]));
      for (const collection of sidecars) sidecarsByKey.set(collection.key, collection);
      await Promise.all([
        stores.catalog.clear(),
        stores.libraryEntries.clear(),
        stores.providerEntries.clear(),
        stores.relations.clear(),
        stores.conflictResolutions.clear(),
        ...catalog.map(row => stores.catalog.put(row)),
        ...library.map(row => stores.libraryEntries.put(row)),
        ...providers.map(row => stores.providerEntries.put(row)),
        ...relations.map(row => stores.relations.put(row)),
        ...resolutions.map(row => stores.conflictResolutions.put(row)),
        ...[...sidecarsByKey.values()].map(row => stores.migrationSidecar.put(row)),
      ]);
      await done;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }


  /** Removes a provider baseline and its unresolved audit counterpart atomically. */
  async deleteProviderEntriesForAnime(
    catalogAnimeId: string,
    provider: ServiceId,
    userId: string,
  ): Promise<void> {
    assertRecordId(catalogAnimeId, "Catalog anime ID");
    assertRecordId(userId, "Library owner");
    const transaction = this.db.transaction(["providerEntries", "migrationSidecar"], "readwrite");
    const done = transaction.done;
    try {
      const providerStore = transaction.objectStore("providerEntries");
      const sidecarStore = transaction.objectStore("migrationSidecar");
      const [providers, unresolved] = await Promise.all([
        providerStore.getAll(),
        sidecarStore.get("unresolvedProviderEntries"),
      ]);
      const remainingUnresolved = (unresolved?.records ?? []).filter((record) => {
        if (!record || typeof record !== "object") return true;
        const row = record as Record<string, unknown>;
        return !(row.animeId === catalogAnimeId && row.source === provider);
      });
      await Promise.all([
        ...providers.filter((entry) => entry.catalogAnimeId === catalogAnimeId &&
          entry.provider === provider && entry.userId === userId).map((entry) => providerStore.delete(entry.id)),
        ...(unresolved ? [sidecarStore.put({ key: "unresolvedProviderEntries", records: remainingUnresolved })] : []),
      ]);
      await done;
    } catch (error) {
      try { transaction.abort(); } catch { /* transaction may already be inactive */ }
      await done.catch(() => undefined);
      throw error;
    }
  }

}
