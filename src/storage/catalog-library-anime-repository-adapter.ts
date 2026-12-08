import type {
  AnimeIdentity,
  AnimeListEntry,
  AnimeRelation,
  AnimeSourceEntry,
  AnimeStatus,
  ConflictResolution,
  SyncConflict,
  ServiceId,
  SyncDeletionIntent,
  SyncOperation,
  SyncSession,
} from "../core/types.js";
import type {
  CatalogAnimeId,
  CatalogAnimeRecord,
  ProviderEntryId,
  LibraryOwnerId,
  ProviderLibraryEntry,
  UserLibraryEntry,
  UserLibraryEntryId,
} from "../core/catalog-library-model.js";
import { detectMaxProgressStatusConflicts } from "../core/conflicts.js";
import { CatalogLibraryRepository } from "./catalog-library-repository.js";
import type { AnimeRepositoryPort } from "./anime-repository-port.js";
import { CatalogLibraryOperationalSidecar } from "./catalog-library-operational-sidecar.js";

/**
 * Compatibility facade for the legacy application repository contract.
 *
 * The facade translates old AnimeIdentity / AnimeListEntry calls into the
 * catalog + personal-library + provider-entry model. It deliberately accepts
 * an already-open migration sandbox repository; it cannot open production
 * IndexedDB and is not wired into App until the final cutover gate.
 */
export class CatalogLibraryAnimeRepositoryAdapter implements AnimeRepositoryPort {
  private readonly sidecar: CatalogLibraryOperationalSidecar;
  private ownerId: LibraryOwnerId | null = null;

  constructor(private readonly repository: CatalogLibraryRepository) {
    this.sidecar = new CatalogLibraryOperationalSidecar(repository);
  }

  close(): void {
    this.repository.close();
  }

  async clearLibrary(): Promise<void> {
    await this.repository.clearAllLibraryData();
    this.ownerId = null;
  }

  private async getOwnerId(): Promise<LibraryOwnerId> {
    if (this.ownerId) return this.ownerId;
    const metadata = await this.repository.getMigrationMetadata();
    const value = metadata?.value as { ownerId?: unknown } | undefined;
    if (typeof value?.ownerId !== "string" || !value.ownerId.trim()) {
      throw new Error("Migration metadata does not contain the library owner ID.");
    }
    this.ownerId = value.ownerId as LibraryOwnerId;
    return this.ownerId;
  }

  private async toIdentity(record: CatalogAnimeRecord): Promise<AnimeIdentity> {
    return { id: record.id, ...structuredClone(record.identity) };
  }

  private async toLibraryEntry(entry: UserLibraryEntry): Promise<AnimeListEntry> {
    return {
      animeId: entry.catalogAnimeId,
      status: entry.status,
      progress: entry.progress,
      score: entry.score,
      favorite: entry.favorite,
      updatedAt: entry.updatedAt,
      source: "local",
      ...(entry.sharedMetadata ? { sharedMetadata: structuredClone(entry.sharedMetadata) } : {}),
    };
  }

  private async toProviderSourceEntry(entry: ProviderLibraryEntry): Promise<AnimeSourceEntry> {
    const knowledge = entry.fieldKnowledge;
    return {
      animeId: entry.catalogAnimeId,
      source: entry.provider,
      status: knowledge.status && entry.status ? entry.status : "PLANNING",
      progress: knowledge.progress && entry.progress !== null ? entry.progress : 0,
      score: knowledge.score ? entry.score : null,
      favorite: knowledge.favorite && entry.favorite !== null ? entry.favorite : false,
      updatedAt: entry.updatedAt ?? entry.fetchedAt ?? "",
      sourceMetadata: {
        ...structuredClone(entry.providerMetadata),
        externalId: entry.externalId,
        ...(entry.providerEntryId !== undefined ? { providerEntryId: entry.providerEntryId } : {}),
        statusKnown: knowledge.status,
        progressKnown: knowledge.progress,
        scoreKnown: knowledge.score,
        favoriteKnown: knowledge.favorite,
      },
    };
  }

  async getAnime(id: string): Promise<AnimeIdentity | undefined> {
    const record = await this.repository.getCatalogAnime(id);
    return record ? this.toIdentity(record) : undefined;
  }

  async getEntry(animeId: string): Promise<AnimeListEntry | undefined> {
    const entry = await this.repository.getLibraryEntryByCatalogAnimeId(animeId);
    return entry ? this.toLibraryEntry(entry) : undefined;
  }

  async getAll(): Promise<Array<{ anime: AnimeIdentity; entry: AnimeListEntry | undefined }>> {
    const [catalog, library] = await Promise.all([
      this.repository.listCatalogAnime(),
      this.repository.listLibraryEntries(await this.getOwnerId()),
    ]);
    const entriesByCatalogId = new Map(library.map((entry) => [entry.catalogAnimeId, entry]));
    return Promise.all(catalog.map(async (record) => {
      const entry = entriesByCatalogId.get(record.id);
      return {
        anime: await this.toIdentity(record),
        entry: entry ? await this.toLibraryEntry(entry) : undefined,
      };
    }));
  }

  async getSourceEntries(animeId: string): Promise<AnimeSourceEntry[]> {
    const [providers, localRows, unresolvedRows] = await Promise.all([
      this.repository.listProviderEntries({ catalogAnimeId: animeId, userId: await this.getOwnerId() }),
      this.sidecar.getPreservedLocalSourceEntries(),
      this.sidecar.getUnresolvedProviderEntries(),
    ]);
    const localEntry = await this.getEntry(animeId);
    const rows: AnimeSourceEntry[] = [];
    if (localEntry) rows.push(localEntry);
    for (const provider of providers) rows.push(await this.toProviderSourceEntry(provider));
    for (const row of [...localRows, ...unresolvedRows]) {
      // Legacy preserved rows are included only when they already reference
      // the canonical catalog ID. Unmapped legacy IDs remain audit-only.
      if (row.animeId === animeId) rows.push(structuredClone(row));
    }
    return rows;
  }

  private async makeCatalogRecord(anime: AnimeIdentity): Promise<CatalogAnimeRecord> {
    const { id, ...identity } = structuredClone(anime);
    const existing = await this.repository.getCatalogAnime(id);
    return {
      id: id as CatalogAnimeId,
      identity,
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      metadataSources: existing?.metadataSources ?? [],
      relationIds: existing?.relationIds ?? [],
    };
  }

  private async makeLibraryRecord(entry: AnimeListEntry): Promise<UserLibraryEntry> {
    const ownerId = await this.getOwnerId();
    const existing = await this.repository.getLibraryEntryByCatalogAnimeId(entry.animeId);
    return {
      id: existing?.id ?? (`library-entry:${entry.animeId}` as UserLibraryEntryId),
      userId: ownerId,
      catalogAnimeId: entry.animeId as CatalogAnimeId,
      status: entry.status,
      progress: entry.progress,
      score: entry.score,
      favorite: entry.favorite,
      ...(entry.sharedMetadata ? { sharedMetadata: structuredClone(entry.sharedMetadata) } : {}),
      ...(existing?.notes !== undefined ? { notes: existing.notes } : {}),
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      updatedAt: entry.updatedAt || new Date().toISOString(),
    };
  }

  private async makeProviderRecord(entry: AnimeSourceEntry): Promise<ProviderLibraryEntry> {
    if (entry.source === "local") throw new Error("Local entries cannot be converted to provider records.");
    const catalog = await this.repository.getCatalogAnime(entry.animeId);
    if (!catalog) throw new Error(`Unknown animeId: ${entry.animeId}`);
    const externalId = catalog.identity.externalIds[entry.source] ?? entry.sourceMetadata?.externalId;
    if (typeof externalId !== "string" || !externalId.trim()) {
      throw new Error(`Cannot save ${entry.source} baseline without an exact external ID.`);
    }
    const ownerId = await this.getOwnerId();
    const existing = await this.repository.getProviderEntryByExternalId(entry.source, externalId, ownerId);
    const metadata = structuredClone(entry.sourceMetadata ?? {});
    const known = (field: "status" | "progress" | "score" | "favorite") => metadata[`${field}Known`] !== false;
    return {
      id: existing?.id ?? (`provider-entry:${entry.source}:${externalId}` as ProviderEntryId),
      userId: ownerId,
      catalogAnimeId: entry.animeId as CatalogAnimeId,
      provider: entry.source,
      externalId: externalId.trim(),
      ...(typeof metadata.providerEntryId === "string" || typeof metadata.providerEntryId === "number"
        ? { providerEntryId: metadata.providerEntryId } : {}),
      status: known("status") ? entry.status : null,
      progress: known("progress") ? entry.progress : null,
      score: known("score") ? entry.score : null,
      favorite: known("favorite") ? entry.favorite : null,
      updatedAt: entry.updatedAt || null,
      fetchedAt: existing?.fetchedAt ?? null,
      fieldKnowledge: {
        status: known("status"), progress: known("progress"),
        score: known("score"), favorite: known("favorite"),
      },
      providerMetadata: metadata,
    };
  }

  async saveAnime(anime: AnimeIdentity): Promise<void> {
    await this.repository.saveBatch({ catalog: [await this.makeCatalogRecord(anime)] });
  }

  async updateAnimeMetadata(animeId: string, metadata: AnimeIdentity): Promise<void> {
    const existing = await this.repository.getCatalogAnime(animeId);
    if (!existing) throw new Error(`Unknown animeId: ${animeId}`);
    const { id: _id, ...incoming } = structuredClone(metadata);
    const merged = { ...existing.identity, ...incoming, externalIds: { ...existing.identity.externalIds, ...incoming.externalIds } };
    await this.repository.saveCatalogAnime({ ...existing, identity: merged, updatedAt: new Date().toISOString() });
  }

  async saveEntry(entry: AnimeListEntry): Promise<void> {
    if (entry.source !== "local") {
      await this.saveSourceEntry(entry);
      return;
    }
    await this.repository.saveBatch({ libraryEntries: [await this.makeLibraryRecord(entry)] });
  }

  async saveSourceEntry(entry: AnimeSourceEntry): Promise<void> {
    if (entry.source === "local") {
      await this.saveEntry({ ...entry, source: "local" });
      return;
    }
    await this.repository.saveBatch({ providerEntries: [await this.makeProviderRecord(entry)] });
  }

  async saveSourceEntries(entries: AnimeSourceEntry[]): Promise<void> {
    const libraryEntries: UserLibraryEntry[] = [];
    const providerEntries: ProviderLibraryEntry[] = [];
    for (const entry of entries) {
      if (entry.source === "local") {
        libraryEntries.push(await this.makeLibraryRecord({ ...entry, source: "local" }));
      } else {
        providerEntries.push(await this.makeProviderRecord(entry));
      }
    }
    await this.repository.saveBatch({ libraryEntries, providerEntries });
  }

  async saveAnimeWithEntry(anime: AnimeIdentity, entry: AnimeSourceEntry): Promise<void> {
    const catalog = await this.makeCatalogRecord(anime);
    if (entry.animeId !== anime.id) throw new Error("Anime and entry IDs must match.");
    if (entry.source === "local") {
      await this.repository.saveBatch({
        catalog: [catalog],
        libraryEntries: [await this.makeLibraryRecord({ ...entry, source: "local" })],
      });
    } else {
      // The provider row may refer to the catalog record being created in this same transaction.
      const ownerId = await this.getOwnerId();
      const metadata = structuredClone(entry.sourceMetadata ?? {});
      const externalId = catalog.identity.externalIds[entry.source] ?? metadata.externalId;
      if (typeof externalId !== "string" || !externalId.trim()) {
        throw new Error(`Cannot save ${entry.source} baseline without an exact external ID.`);
      }
      const known = (field: "status" | "progress" | "score" | "favorite") => metadata[`${field}Known`] !== false;
      const existing = await this.repository.getProviderEntryByExternalId(entry.source, externalId, ownerId);
      const provider: ProviderLibraryEntry = {
        id: existing?.id ?? (`provider-entry:${entry.source}:${externalId}` as ProviderEntryId),
        userId: ownerId, catalogAnimeId: anime.id as CatalogAnimeId,
        provider: entry.source, externalId: externalId.trim(),
        ...(typeof metadata.providerEntryId === "string" || typeof metadata.providerEntryId === "number" ? { providerEntryId: metadata.providerEntryId } : {}),
        status: known("status") ? entry.status : null,
        progress: known("progress") ? entry.progress : null,
        score: known("score") ? entry.score : null,
        favorite: known("favorite") ? entry.favorite : null,
        updatedAt: entry.updatedAt || null, fetchedAt: existing?.fetchedAt ?? null,
        fieldKnowledge: { status: known("status"), progress: known("progress"), score: known("score"), favorite: known("favorite") },
        providerMetadata: metadata,
      };
      await this.repository.saveBatch({ catalog: [catalog], providerEntries: [provider] });
    }
  }

  async getAnimeRelations(animeId?: string): Promise<AnimeRelation[]> {
    const records = await this.repository.listRelations(animeId);
    return records.map(({ sourceCatalogAnimeId, targetCatalogAnimeId, ...relation }) => ({
      ...relation,
      sourceAnimeId: sourceCatalogAnimeId,
      targetAnimeId: targetCatalogAnimeId,
    }));
  }

  async saveAnimeRelation(relation: AnimeRelation): Promise<void> {
    const { sourceAnimeId, targetAnimeId, ...rest } = structuredClone(relation);
    await this.repository.saveRelation({
      ...rest,
      sourceCatalogAnimeId: sourceAnimeId as CatalogAnimeId,
      targetCatalogAnimeId: targetAnimeId as CatalogAnimeId,
    });
  }

  async getSyncOperations(): Promise<SyncOperation[]> { return this.sidecar.getSyncOperations(); }
  async saveSyncOperations(items: SyncOperation[]): Promise<void> { return this.sidecar.saveSyncOperations(items); }
  async updateSyncOperation(id: string, changes: Partial<Pick<SyncOperation, "status" | "attempts" | "error">>): Promise<void> {
    return this.sidecar.updateSyncOperation(id, changes);
  }
  async getUnfinishedSyncOperations(provider?: SyncOperation["provider"]): Promise<SyncOperation[]> {
    return this.sidecar.getUnfinishedSyncOperations(provider);
  }
  async getSyncSessions(): Promise<SyncSession[]> { return this.sidecar.getSyncSessions(); }
  async saveSyncSession(session: SyncSession): Promise<void> { return this.sidecar.saveSyncSession(session); }
  async updateSyncSession(sessionId: string, changes: Partial<Omit<SyncSession, "sessionId" | "provider" | "startedAt">>): Promise<void> {
    return this.sidecar.updateSyncSession(sessionId, changes);
  }
  async getDeletionIntents(provider?: SyncDeletionIntent["provider"]): Promise<SyncDeletionIntent[]> {
    return this.sidecar.getDeletionIntents(provider);
  }
  async saveDeletionIntents(intents: SyncDeletionIntent[]): Promise<void> { return this.sidecar.saveDeletionIntents(intents); }
  async deleteDeletionIntent(id: string): Promise<void> { return this.sidecar.deleteDeletionIntent(id); }

  async getConflictResolution(animeId: string): Promise<ConflictResolution | undefined> {
    const stored = await this.repository.getConflictResolution(animeId);
    if (!stored) return undefined;
    const { catalogAnimeId, ...rest } = stored;
    return { ...rest, animeId: catalogAnimeId };
  }

  private createSourceFingerprint(entries: AnimeSourceEntry[]): string {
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

  async getConflicts(animeId?: string): Promise<SyncConflict[]> {
    let flattened: AnimeSourceEntry[];
    if (animeId) {
      flattened = await this.getSourceEntries(animeId);
    } else {
      const items = await this.getAll();
      flattened = (await Promise.all(items.map((item) => this.getSourceEntries(item.anime.id)))).flat();
    }
    const groups = new Map<string, AnimeSourceEntry[]>();
    for (const entry of flattened) {
      const group = groups.get(entry.animeId) ?? [];
      group.push(entry);
      groups.set(entry.animeId, group);
    }
    const resolutions = await this.repository.listConflictResolutions();
    const resolutionByAnimeId = new Map(resolutions.map((item) => [item.catalogAnimeId, item]));
    return [...groups.entries()].flatMap(([id, group]) => {
      const resolution = resolutionByAnimeId.get(id as CatalogAnimeId);
      if (resolution && resolution.fingerprint === this.createSourceFingerprint(group)) return [];
      return detectMaxProgressStatusConflicts(group);
    });
  }

  async resolveStatusConflict(animeId: string, status: AnimeStatus): Promise<void> {
    const sourceEntries = await this.getSourceEntries(animeId);
    const conflicts = detectMaxProgressStatusConflicts(sourceEntries);
    if (conflicts.length === 0) throw new Error("No status conflict exists for this anime");
    const knownProgressEntries = sourceEntries.filter((entry) => entry.sourceMetadata?.progressKnown !== false);
    const maxProgress = knownProgressEntries.length
      ? Math.max(...knownProgressEntries.map((entry) => entry.progress))
      : null;
    const availableStatuses = new Set(
      (maxProgress === null
        ? sourceEntries.filter((entry) => entry.sourceMetadata?.statusKnown !== false)
        : knownProgressEntries.filter((entry) =>
            entry.progress === maxProgress && entry.sourceMetadata?.statusKnown !== false))
        .map((entry) => entry.status),
    );
    if (!availableStatuses.has(status)) {
      throw new Error("Selected status is not one of the conflicting statuses");
    }
    await this.repository.saveConflictResolution({
      catalogAnimeId: animeId as CatalogAnimeId,
      status,
      fingerprint: this.createSourceFingerprint(sourceEntries),
      resolvedAt: new Date().toISOString(),
    });
    const current = await this.getEntry(animeId);
    if (current) await this.saveEntry({ ...current, status, updatedAt: new Date().toISOString() });
  }

  async snapshot() {
    const [items, catalog, library, providers, relations, resolutions, operations, sessions, deletions] =
      await Promise.all([
        this.getAll(),
        this.repository.listCatalogAnime(),
        this.repository.listLibraryEntries(await this.getOwnerId()),
        this.repository.listProviderEntries({ userId: await this.getOwnerId() }),
        this.repository.listRelations(),
        this.repository.listConflictResolutions(),
        this.getSyncOperations(),
        this.getSyncSessions(),
        this.getDeletionIntents(),
      ]);
    const sourceEntries: AnimeSourceEntry[] = [];
    for (const item of items) sourceEntries.push(...await this.getSourceEntries(item.anime.id));
    const animeRelations = relations.map(({ sourceCatalogAnimeId, targetCatalogAnimeId, ...relation }) => ({
      ...relation, sourceAnimeId: sourceCatalogAnimeId, targetAnimeId: targetCatalogAnimeId,
    }));
    return {
      schemaVersion: 4 as const,
      exportedAt: new Date().toISOString(),
      anime: items.map((item) => item.anime),
      entries: items.flatMap((item) => item.entry ? [item.entry] : []),
      sourceEntries,
      conflictResolutions: resolutions.map(({ catalogAnimeId, ...rest }) => ({ ...rest, animeId: catalogAnimeId })),
      animeRelations,
      deletionIntents: deletions,
      operational: { syncOperations: operations, syncSessions: sessions },
    };
  }

  async mergeSnapshot(value: unknown): Promise<void> {
    const snapshot = value as { anime?: AnimeIdentity[]; entries?: AnimeListEntry[]; sourceEntries?: AnimeSourceEntry[]; animeRelations?: AnimeRelation[] };
    if (!snapshot || !Array.isArray(snapshot.anime) || !Array.isArray(snapshot.entries) || !Array.isArray(snapshot.sourceEntries)) {
      throw new Error("Invalid snapshot for catalog/library adapter.");
    }
    for (const anime of snapshot.anime) await this.saveAnime(anime);
    for (const entry of snapshot.entries) await this.saveEntry(entry);
    await this.saveSourceEntries(snapshot.sourceEntries);
    for (const relation of snapshot.animeRelations ?? []) await this.saveAnimeRelation(relation);
  }

  async mergeSnapshotWithMappings(value: unknown, mappings: Record<string, string>): Promise<void> {
    const snapshot = structuredClone(value) as { anime?: AnimeIdentity[]; entries?: AnimeListEntry[]; sourceEntries?: AnimeSourceEntry[]; animeRelations?: AnimeRelation[] };
    if (!Array.isArray(snapshot.anime)) throw new Error("Invalid snapshot for mapped import.");
    const remap = (id: string) => mappings[id] ?? id;
    snapshot.anime = snapshot.anime.map((anime) => ({ ...anime, id: remap(anime.id) }));
    snapshot.entries = (snapshot.entries ?? []).map((entry) => ({ ...entry, animeId: remap(entry.animeId) }));
    snapshot.sourceEntries = (snapshot.sourceEntries ?? []).map((entry) => ({ ...entry, animeId: remap(entry.animeId) }));
    snapshot.animeRelations = (snapshot.animeRelations ?? []).map((relation) => ({
      ...relation, sourceAnimeId: remap(relation.sourceAnimeId), targetAnimeId: remap(relation.targetAnimeId),
    }));
    await this.mergeSnapshot(snapshot);
  }

  async restoreSnapshot(_value: unknown): Promise<void> {
    throw new Error("Destructive restore is intentionally disabled in the catalog/library adapter until the verified migration cutover.");
  }

  async deleteAnime(id: string, deletionIntents: SyncDeletionIntent[] = []): Promise<void> {
    await this.repository.deleteCatalogAnime(id, deletionIntents);
  }

  async deleteSourceEntry(animeId: string, source: ServiceId): Promise<void> {
    const entry = await this.repository.getProviderEntryByExternalId(source, (await this.getAnime(animeId))?.externalIds[source] ?? "", await this.getOwnerId());
    if (entry) await this.repository.deleteProviderEntry(entry.id);
  }
}
