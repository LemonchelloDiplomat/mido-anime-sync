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
import { mergeAnimeMetadata } from "../core/anime-metadata.js";
import { applyCatalogMetadataEnrichment } from "../core/catalog-library-model.js";
import { findExactIdentityDuplicatePairs, getExactIdentityDuplicateConflicts } from "../core/identity-reconciliation.js";
import type { AnimeMergePreview } from "./browser-repository.js";
import {
  CATALOG_METADATA_FIELDS,
  createLegacyMetadataProvenance,
  createProviderMetadataProvenance,
  type CatalogAnimeId,
  type CatalogAnimeRecord,
  type CatalogMetadataField,
  type ProviderEntryId,
  type LibraryOwnerId,
  type ProviderLibraryEntry,
  type ProviderLibraryDeletionIntent,
  type UserLibraryEntry,
  type UserLibraryEntryId,
} from "../core/catalog-library-model.js";
import { detectMaxProgressStatusConflicts } from "../core/conflicts.js";
import { CatalogLibraryRepository } from "./catalog-library-repository.js";
import type { AnimeRepositoryPort } from "./anime-repository-port.js";
import { CatalogLibraryOperationalSidecar } from "./catalog-library-operational-sidecar.js";
import { validateEntry, validateSnapshot } from "./snapshot-validation.js";
import { validateAnimeFullBackup, type AnimeFullBackupV1, type AnimeMetadataProvenanceBackupRecord } from "./full-backup.js";
import type { LegacyMigrationPlan } from "./legacy-migration-mapper.js";


function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}


type PreservedSnapshotRows = {
  localSourceEntries: AnimeSourceEntry[];
  unresolvedProviderEntries: AnimeSourceEntry[];
  providerLibraryDeletionIntents: ProviderLibraryDeletionIntent[];
};

function readPreservedSnapshot(value: unknown): PreservedSnapshotRows | undefined {
  if (!value || typeof value !== "object" || !("preserved" in value)) return undefined;
  const preserved = (value as { preserved?: unknown }).preserved;
  if (!preserved || typeof preserved !== "object" ||
      !Array.isArray((preserved as Record<string, unknown>).localSourceEntries) ||
      !Array.isArray((preserved as Record<string, unknown>).unresolvedProviderEntries)) {
    throw new Error("Invalid preserved snapshot collections.");
  }
  const raw = preserved as Record<string, unknown>;
  if (raw.providerLibraryDeletionIntents !== undefined &&
      !Array.isArray(raw.providerLibraryDeletionIntents)) {
    throw new Error("Invalid preserved provider library deletion intents.");
  }
  const localSourceEntries = structuredClone((preserved as PreservedSnapshotRows).localSourceEntries);
  const unresolvedProviderEntries = structuredClone((preserved as PreservedSnapshotRows).unresolvedProviderEntries);
  const providerLibraryDeletionIntents = structuredClone(
    (raw.providerLibraryDeletionIntents ?? []) as ProviderLibraryDeletionIntent[],
  );
  const validProviders: readonly ServiceId[] = [
    "myanimelist", "anilist", "shikimori", "anixart", "animego", "yummyanime",
  ];
  if (localSourceEntries.some((entry) => !entry || typeof entry !== "object" || entry.source !== "local") ||
      unresolvedProviderEntries.some((entry) => !entry || typeof entry !== "object" || entry.source === "local") ||
      providerLibraryDeletionIntents.some((intent) =>
        !intent || typeof intent !== "object" ||
        typeof intent.id !== "string" || !intent.id.trim() ||
        typeof intent.userId !== "string" || !intent.userId.trim() ||
        typeof intent.catalogAnimeId !== "string" || !intent.catalogAnimeId.trim() ||
        !validProviders.includes(intent.provider) ||
        typeof intent.externalId !== "string" || !intent.externalId.trim() ||
        typeof intent.providerEntryRecordId !== "string" || !intent.providerEntryRecordId.trim() ||
        typeof intent.requestedAt !== "string" || !Number.isFinite(Date.parse(intent.requestedAt))
      )) {
    throw new Error("Preserved snapshot rows have invalid source identities or deletion intents.");
  }
  return { localSourceEntries, unresolvedProviderEntries, providerLibraryDeletionIntents };
}

function mergePreservedRows(...groups: AnimeSourceEntry[][]): AnimeSourceEntry[] {
  const rows = new Map<string, AnimeSourceEntry>();
  for (const group of groups) {
    for (const entry of group) rows.set(stableSerialize([entry.animeId, entry.source]), structuredClone(entry));
  }
  return [...rows.values()];
}

function incomingOperationalOperations(value: unknown): SyncOperation[] {
  if (!value || typeof value !== "object") return [];
  const operational = (value as { operational?: { syncOperations?: unknown } }).operational;
  if (operational === undefined) return [];
  if (!Array.isArray(operational.syncOperations)) throw new Error("Invalid operational snapshot syncOperations.");
  return structuredClone(operational.syncOperations as SyncOperation[]);
}

function incomingOperationalSessions(value: unknown): SyncSession[] {
  if (!value || typeof value !== "object") return [];
  const operational = (value as { operational?: { syncSessions?: unknown } }).operational;
  if (operational === undefined) return [];
  if (!Array.isArray(operational.syncSessions)) throw new Error("Invalid operational snapshot syncSessions.");
  return structuredClone(operational.syncSessions as SyncSession[]);
}

function mergeFingerprint(snapshot: {
  anime: AnimeIdentity[];
  entries: AnimeListEntry[];
  sourceEntries: AnimeSourceEntry[];
  conflictResolutions: ConflictResolution[];
  animeRelations: AnimeRelation[];
  deletionIntents: SyncDeletionIntent[];
  preserved?: PreservedSnapshotRows;
  operational?: { syncOperations: SyncOperation[]; syncSessions: SyncSession[] };
}): string {
  const stable = <T>(items: T[]) =>
    [...items].sort((a, b) => stableSerialize(a).localeCompare(stableSerialize(b)));
  return stableSerialize({
    anime: stable(snapshot.anime),
    entries: stable(snapshot.entries),
    sourceEntries: stable(snapshot.sourceEntries),
    conflictResolutions: stable(snapshot.conflictResolutions),
    animeRelations: stable(snapshot.animeRelations),
    deletionIntents: stable(snapshot.deletionIntents),
    preserved: {
      localSourceEntries: stable(snapshot.preserved?.localSourceEntries ?? []),
      unresolvedProviderEntries: stable(snapshot.preserved?.unresolvedProviderEntries ?? []),
      providerLibraryDeletionIntents: stable(snapshot.preserved?.providerLibraryDeletionIntents ?? []),
    },
    syncOperations: stable(snapshot.operational?.syncOperations ?? []),
    syncSessions: stable(snapshot.operational?.syncSessions ?? []),
  });
}

function provenanceForSnapshotIdentity(
  identity: Omit<AnimeIdentity, "id">,
  existing?: CatalogAnimeRecord,
): NonNullable<CatalogAnimeRecord["metadataProvenance"]> {
  const provenance = createLegacyMetadataProvenance(identity);
  if (!existing?.metadataProvenance) return provenance;

  for (const field of CATALOG_METADATA_FIELDS) {
    if (stableSerialize(existing.identity[field]) === stableSerialize(identity[field]) &&
        existing.metadataProvenance[field]) {
      provenance[field] = structuredClone(existing.metadataProvenance[field]);
    }
  }
  return provenance;
}

function metadataSourcesForSnapshotIdentity(
  identity: Omit<AnimeIdentity, "id">,
  existing?: CatalogAnimeRecord,
): CatalogAnimeRecord["metadataSources"] {
  if (!existing) return [];
  return existing.metadataSources
    .map((source) => ({
      ...structuredClone(source),
      suppliedFields: source.suppliedFields.filter((field) =>
        CATALOG_METADATA_FIELDS.includes(field as typeof CATALOG_METADATA_FIELDS[number]) &&
        stableSerialize(existing.identity[field as typeof CATALOG_METADATA_FIELDS[number]]) ===
          stableSerialize(identity[field as typeof CATALOG_METADATA_FIELDS[number]])
      ),
    }))
    .filter((source) => source.suppliedFields.length > 0);
}

function mergeAnimeForAdapter(target: AnimeIdentity, source: AnimeIdentity): AnimeIdentity {
  for (const [service, sourceId] of Object.entries(source.externalIds)) {
    const targetId = target.externalIds[service as ServiceId];
    if (targetId && sourceId && targetId.trim() !== sourceId.trim()) {
      throw new Error(`External ID conflict for ${service}: ${targetId} vs ${sourceId}`);
    }
  }
  return mergeAnimeMetadata(target, source, { preferIncoming: false });
}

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
    // Clearing the user's list must not erase shared catalogue metadata or
    // provider snapshots. The repository queues remote removals atomically.
    await this.repository.clearLibrary(await this.getOwnerId());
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
      updatedAt: entry.updatedAt ?? entry.fetchedAt ?? new Date(0).toISOString(),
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
    const entry = await this.repository.getLibraryEntryByCatalogAnimeId(animeId, await this.getOwnerId());
    return entry ? this.toLibraryEntry(entry) : undefined;
  }

  async getAll(): Promise<Array<{ anime: AnimeIdentity; entry: AnimeListEntry | undefined }>> {
    const ownerId = await this.getOwnerId();
    const [catalog, library, providers, pendingDeletions] = await Promise.all([
      this.repository.listCatalogAnime(),
      this.repository.listLibraryEntries(ownerId),
      this.repository.listProviderEntries({ userId: ownerId }),
      this.repository.listProviderDeletionIntents(ownerId),
    ]);
    const entriesByCatalogId = new Map(library.map((entry) => [entry.catalogAnimeId, entry]));
    const providerCatalogIds = new Set(providers.map((entry) => entry.catalogAnimeId));
    const deletingCatalogIds = new Set(pendingDeletions.map((intent) => intent.catalogAnimeId));
    return Promise.all(catalog
      .filter((record) => !deletingCatalogIds.has(record.id) &&
        (entriesByCatalogId.has(record.id) || providerCatalogIds.has(record.id)))
      .map(async (record) => {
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
    const presentSources = new Set(rows.map((row) => row.source));
    for (const row of [...localRows, ...unresolvedRows]) {
      // Legacy preserved rows are included only when they already reference
      // the canonical catalog ID. Prefer normalized rows when both exist.
      if (row.animeId === animeId && !presentSources.has(row.source)) {
        rows.push(structuredClone(row));
        presentSources.add(row.source);
      }
    }
    return rows;
  }

  private async makeCatalogRecord(anime: AnimeIdentity): Promise<CatalogAnimeRecord> {
    const { id, ...incomingIdentity } = structuredClone(anime);
    const existing = await this.repository.getCatalogAnime(id);
    if (existing) {
      // saveAnime/saveAnimeWithEntry are identity-preserving compatibility
      // operations, not catalogue metadata update APIs. Never let an import
      // or personal-list write silently bypass field-level provenance.
      for (const [provider, incomingId] of Object.entries(incomingIdentity.externalIds)) {
        const currentId = existing.identity.externalIds[provider as ServiceId];
        if (currentId && incomingId && currentId.trim() !== incomingId.trim()) {
          throw new Error(`Catalog identity conflict for ${provider}: ${currentId} vs ${incomingId}`);
        }
      }
      return structuredClone(existing);
    }
    return {
      id: id as CatalogAnimeId,
      identity: incomingIdentity,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      metadataSources: [],
      metadataProvenance: createLegacyMetadataProvenance(incomingIdentity),
      relationIds: [],
    };
  }

  private async makeLibraryRecord(entry: AnimeListEntry): Promise<UserLibraryEntry> {
    const ownerId = await this.getOwnerId();
    const existing = await this.repository.getLibraryEntryByCatalogAnimeId(entry.animeId, ownerId);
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

  async updateAnimeExternalIds(animeId: string, externalIds: Partial<Record<ServiceId, string>>): Promise<void> {
    const existing = await this.repository.getCatalogAnime(animeId);
    if (!existing) throw new Error(`Unknown animeId: ${animeId}`);
    const nextIds = { ...existing.identity.externalIds };
    const all = await this.getAll();
    for (const [rawService, rawId] of Object.entries(externalIds)) {
      const service = rawService as ServiceId, incomingId = rawId?.trim();
      if (!incomingId) continue;
      const currentId = nextIds[service]?.trim();
      if (currentId && currentId !== incomingId) throw new Error(`В ${service} уже сохранён другой ID: ${currentId}. Перезапись запрещена.`);
      const owner = all.find(item => item.anime.id !== animeId && item.anime.externalIds[service]?.trim() === incomingId);
      if (owner) throw new Error(`External ID conflict for ${service}: "${incomingId}" is already assigned to anime "${owner.anime.id}"`);
      nextIds[service] = incomingId;
    }
    await this.repository.saveCatalogAnime({
      ...existing,
      identity: { ...existing.identity, externalIds: nextIds },
      updatedAt: new Date().toISOString(),
    });
  }

  /**
   * Provider metadata must enter through this method with the original,
   * unmerged provider payload. It is attributed field-by-field and persisted
   * through the repository's atomic provenance-aware enrichment transaction.
   */
  async enrichAnimeMetadata(
    animeId: string,
    providerIdentity: AnimeIdentity,
    provider: ServiceId,
    externalId: string,
    fetchedAt: string,
    options: { confidence?: "verified" | "inferred"; replaceVerifiedFields?: readonly CatalogMetadataField[] } = {},
  ): Promise<void> {
    if (!externalId.trim() || !Number.isFinite(Date.parse(fetchedAt))) {
      throw new Error("Metadata enrichment requires an exact provider ID and a valid fetch timestamp.");
    }
    const providerExternalId = providerIdentity.externalIds[provider]?.trim();
    if (providerExternalId && providerExternalId !== externalId.trim()) {
      throw new Error(`Metadata provider ID mismatch for ${provider}: ${providerExternalId} vs ${externalId}`);
    }
    const { id: _sourceId, ...incoming } = structuredClone(providerIdentity);
    const provenance = createProviderMetadataProvenance(
      incoming,
      provider,
      externalId.trim(),
      fetchedAt,
      options.confidence ?? "verified",
    );
    await this.repository.enrichCatalogAnime(animeId, incoming, provenance, {
      now: fetchedAt,
      ...(options.replaceVerifiedFields ? { replaceVerifiedFields: options.replaceVerifiedFields } : {}),
    });
  }

  /** Direct catalogue writes are disabled; use enrichAnimeMetadata with source evidence. */
  async updateAnimeMetadata(_animeId: string, _metadata: AnimeIdentity): Promise<void> {
    throw new Error(
      "Direct catalogue metadata updates are disabled. Use enrichAnimeMetadata with the original provider payload and provenance.",
    );
  }

  async saveEntry(entry: AnimeListEntry): Promise<void> {
    if (entry.source !== "local") {
      await this.saveSourceEntry(entry);
      return;
    }
    const ownerId = await this.getOwnerId();
    await this.repository.updateUserLibraryEntry(ownerId, entry.animeId, {
      status: entry.status,
      progress: entry.progress,
      score: entry.score,
      favorite: entry.favorite,
      ...(entry.sharedMetadata ? { sharedMetadata: structuredClone(entry.sharedMetadata) } : {}),
    }, entry.updatedAt || new Date().toISOString());
    // Re-adding a title cancels both the new provider deletion intents and
    // legacy MAL/AniList deletion intents for the same catalogue record.
    const staleIntents = (await this.getDeletionIntents()).filter((intent) => intent.animeId === entry.animeId);
    for (const intent of staleIntents) await this.deleteDeletionIntent(intent.id);
  }

  private async seedPersonalLibraryFromProvider(entry: AnimeSourceEntry): Promise<void> {
    if (entry.source === "local") return;
    const ownerId = await this.getOwnerId();
    const [existing, pendingDeletions] = await Promise.all([
      this.repository.getLibraryEntryByCatalogAnimeId(entry.animeId, ownerId),
      this.repository.listProviderDeletionIntents(ownerId),
    ]);
    if (existing || pendingDeletions.some((intent) => intent.catalogAnimeId === entry.animeId)) return;

    const metadata = entry.sourceMetadata ?? {};
    const known = (field: "status" | "progress" | "score" | "favorite") => metadata[`${field}Known`] !== false;
    const updatedAt = Number.isFinite(Date.parse(entry.updatedAt)) ? entry.updatedAt : new Date().toISOString();
    await this.repository.updateUserLibraryEntry(ownerId, entry.animeId, {
      status: known("status") ? entry.status : "PLANNING",
      progress: known("progress") ? entry.progress : 0,
      score: known("score") ? entry.score : null,
      favorite: known("favorite") ? entry.favorite : false,
      ...(entry.sharedMetadata ? { sharedMetadata: structuredClone(entry.sharedMetadata) } : {}),
    }, updatedAt);
  }

  async saveSourceEntry(entry: AnimeSourceEntry): Promise<void> {
    if (entry.source === "local") {
      await this.saveEntry({ ...entry, source: "local" });
      return;
    }
    await this.repository.saveBatch({ providerEntries: [await this.makeProviderRecord(entry)] });
    await this.seedPersonalLibraryFromProvider(entry);
  }

  async saveSourceEntries(entries: AnimeSourceEntry[]): Promise<void> {
    const providerEntries: ProviderLibraryEntry[] = [];
    const localEntries: AnimeSourceEntry[] = [];
    const newestProviderByAnime = new Map<string, AnimeSourceEntry>();
    for (const entry of entries) {
      if (entry.source === "local") {
        localEntries.push(entry);
      } else {
        providerEntries.push(await this.makeProviderRecord(entry));
        const current = newestProviderByAnime.get(entry.animeId);
        const timestamp = (value: string) => Number.isFinite(Date.parse(value)) ? Date.parse(value) : 0;
        if (!current || timestamp(entry.updatedAt) >= timestamp(current.updatedAt)) {
          newestProviderByAnime.set(entry.animeId, entry);
        }
      }
    }
    await this.repository.saveBatch({ providerEntries });
    for (const entry of localEntries) await this.saveEntry({ ...entry, source: "local" });
    for (const entry of newestProviderByAnime.values()) await this.seedPersonalLibraryFromProvider(entry);
  }

  async saveAnimeWithEntry(anime: AnimeIdentity, entry: AnimeSourceEntry): Promise<void> {
    const catalog = await this.makeCatalogRecord(anime);
    if (entry.animeId !== anime.id) throw new Error("Anime and entry IDs must match.");
    if (entry.source === "local") {
      await this.repository.saveBatch({ catalog: [catalog] });
      const ownerId = await this.getOwnerId();
      await this.repository.updateUserLibraryEntry(ownerId, entry.animeId, {
        status: entry.status,
        progress: entry.progress,
        score: entry.score,
        favorite: entry.favorite,
        ...(entry.sharedMetadata ? { sharedMetadata: structuredClone(entry.sharedMetadata) } : {}),
      }, entry.updatedAt || new Date().toISOString());
      const staleIntents = (await this.getDeletionIntents()).filter((intent) => intent.animeId === entry.animeId);
      for (const intent of staleIntents) await this.deleteDeletionIntent(intent.id);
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
      await this.seedPersonalLibraryFromProvider(entry);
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

  async previewAnimeMerge(sourceId: string, targetId: string): Promise<AnimeMergePreview> {
    if (sourceId === targetId) throw new Error("Cannot merge an anime record into itself");
    const snapshot = await this.snapshot();
    const sourceAnime = snapshot.anime.find((anime) => anime.id === sourceId);
    const targetAnime = snapshot.anime.find((anime) => anime.id === targetId);
    if (!sourceAnime) throw new Error(`Source anime not found: ${sourceId}`);
    if (!targetAnime) throw new Error(`Target anime not found: ${targetId}`);

    const sourceEntries = snapshot.sourceEntries.filter((entry) => entry.animeId === sourceId);
    const targetEntries = snapshot.sourceEntries.filter((entry) => entry.animeId === targetId);
    const conflicts: string[] = [];
    try {
      mergeAnimeForAdapter(targetAnime, sourceAnime);
    } catch (error) {
      conflicts.push(error instanceof Error ? error.message : String(error));
    }
    const byProvider = new Map<string, AnimeSourceEntry[]>();
    for (const entry of [...sourceEntries, ...targetEntries]) {
      const group = byProvider.get(entry.source) ?? [];
      group.push(entry);
      byProvider.set(entry.source, group);
    }
    for (const [provider, records] of byProvider) {
      if (records.length > 1 && records.some((entry) => {
        const first = { ...records[0]!, animeId: targetId };
        const current = { ...entry, animeId: targetId };
        return stableSerialize(current) !== stableSerialize(first);
      })) {
        conflicts.push(`Обе записи содержат разные исходные данные сервиса ${provider}.`);
      }
    }
    const remappedRelations = snapshot.animeRelations
      .map((relation) => ({
        ...relation,
        sourceAnimeId: relation.sourceAnimeId === sourceId ? targetId : relation.sourceAnimeId,
        targetAnimeId: relation.targetAnimeId === sourceId ? targetId : relation.targetAnimeId,
      }))
      .filter((relation) => relation.sourceAnimeId !== relation.targetAnimeId);
    const remainingIds = new Set(snapshot.anime.filter((anime) => anime.id !== sourceId).map((anime) => anime.id));
    for (const relation of remappedRelations) {
      if (!remainingIds.has(relation.sourceAnimeId) || !remainingIds.has(relation.targetAnimeId)) {
        conflicts.push("Связь после объединения будет ссылаться на отсутствующую карточку.");
      }
    }
    const sourceLocalEntry = snapshot.entries.find((entry) => entry.animeId === sourceId);
    const targetLocalEntry = snapshot.entries.find((entry) => entry.animeId === targetId);
    if (sourceLocalEntry && targetLocalEntry) {
      const left = { ...sourceLocalEntry, animeId: targetId };
      const right = { ...targetLocalEntry, animeId: targetId };
      if (stableSerialize(left) !== stableSerialize(right)) {
        conflicts.push("Обе карточки содержат разные локальные записи. Сначала разреши конфликт локальных данных.");
      }
    }
    return {
      sourceId,
      targetId,
      sourceAnime: structuredClone(sourceAnime),
      targetAnime: structuredClone(targetAnime),
      ...(!conflicts.some((item) => item.startsWith("External ID conflict"))
        ? { mergedAnime: mergeAnimeForAdapter(targetAnime, sourceAnime) } : {}),
      sourceEntries: structuredClone(sourceEntries),
      targetEntries: structuredClone(targetEntries),
      ...(sourceLocalEntry ? { sourceLocalEntry: structuredClone(sourceLocalEntry) } : {}),
      ...(targetLocalEntry ? { targetLocalEntry: structuredClone(targetLocalEntry) } : {}),
      conflicts: [...new Set(conflicts)],
      affectedRelations: snapshot.animeRelations.filter((relation) =>
        relation.sourceAnimeId === sourceId || relation.targetAnimeId === sourceId ||
        relation.sourceAnimeId === targetId || relation.targetAnimeId === targetId).length,
      affectedSyncOperations: snapshot.operational.syncOperations.filter((operation) => operation.animeId === sourceId).length,
      affectedDeletionIntents: snapshot.deletionIntents.filter((intent) => intent.animeId === sourceId).length,
      fingerprint: mergeFingerprint(snapshot),
      canMerge: conflicts.length === 0,
    };
  }

  async confirmAnimeMerge(preview: AnimeMergePreview): Promise<void> {
    if (!preview.canMerge || preview.conflicts.length) {
      throw new Error("Cannot apply a blocked anime merge preview");
    }
    await this.mergeAnimeRecords(preview.sourceId, preview.targetId, preview.fingerprint);
  }

  async mergeAnimeRecords(sourceId: string, targetId: string, expectedFingerprint?: string): Promise<void> {
    if (sourceId === targetId) throw new Error("Cannot merge an anime record into itself");
    const current = await this.snapshot();
    if (expectedFingerprint && mergeFingerprint(current) !== expectedFingerprint) {
      throw new Error("Library changed after preview. Create a new merge preview before confirming.");
    }
    const sourceAnime = current.anime.find((anime) => anime.id === sourceId);
    const targetAnime = current.anime.find((anime) => anime.id === targetId);
    if (!sourceAnime) throw new Error(`Source anime not found: ${sourceId}`);
    if (!targetAnime) throw new Error(`Target anime not found: ${targetId}`);
    const [sourceCatalogRecord, targetCatalogRecord] = await Promise.all([
      this.repository.getCatalogAnime(sourceId),
      this.repository.getCatalogAnime(targetId),
    ]);
    if (!sourceCatalogRecord || !targetCatalogRecord) {
      throw new Error("Cannot merge catalogue records without both persisted provenance records.");
    }
    const mergedIdentity = mergeAnimeForAdapter(targetAnime, sourceAnime);
    const { id: _mergedId, ...mergedIdentityFields } = mergedIdentity;
    const baseMergedCatalogRecord: CatalogAnimeRecord = {
      ...targetCatalogRecord,
      identity: mergedIdentityFields,
      metadataProvenance: provenanceForSnapshotIdentity(mergedIdentityFields, targetCatalogRecord),
      metadataSources: metadataSourcesForSnapshotIdentity(mergedIdentityFields, targetCatalogRecord),
      updatedAt: new Date().toISOString(),
    };
    const sourceProvenance = sourceCatalogRecord.metadataProvenance ??
      createLegacyMetadataProvenance(sourceCatalogRecord.identity);
    const verifiedSourceProvenance = Object.fromEntries(
      Object.entries(sourceProvenance).filter(([, provenance]) =>
        provenance?.origin === "provider",
      ),
    );
    const mergedCatalogRecord = applyCatalogMetadataEnrichment(
      baseMergedCatalogRecord,
      sourceCatalogRecord.identity,
      verifiedSourceProvenance,
      { now: baseMergedCatalogRecord.updatedAt },
    );
    const mergedAnime: AnimeIdentity = { id: targetId, ...mergedCatalogRecord.identity };

    const affectedSources = current.sourceEntries.filter((entry) => entry.animeId === sourceId || entry.animeId === targetId);
    const bySource = new Map<string, AnimeSourceEntry>();
    for (const entry of affectedSources) {
      const normalized = { ...structuredClone(entry), animeId: targetId };
      const previous = bySource.get(entry.source);
      if (previous && stableSerialize(previous) !== stableSerialize(normalized)) {
        throw new Error(`Cannot merge ${sourceId} into ${targetId}: both records contain different ${entry.source} source entries.`);
      }
      bySource.set(entry.source, normalized);
    }
    const sourceEntries = [
      ...current.sourceEntries.filter((entry) => entry.animeId !== sourceId && entry.animeId !== targetId),
      ...bySource.values(),
    ];

    const localEntries = current.entries.filter((entry) => entry.animeId === sourceId || entry.animeId === targetId);
    let mergedLocalEntry: AnimeListEntry | undefined;
    if (localEntries.length) {
      const normalized = localEntries.map((entry) => ({ ...structuredClone(entry), animeId: targetId }));
      if (normalized.some((entry) => stableSerialize(entry) !== stableSerialize(normalized[0]))) {
        throw new Error("Cannot merge different local library entries. Resolve the local values first.");
      }
      mergedLocalEntry = normalized[0];
    }
    const entries = [
      ...current.entries.filter((entry) => entry.animeId !== sourceId && entry.animeId !== targetId),
      ...(mergedLocalEntry ? [mergedLocalEntry] : []),
    ];

    const animeRelations = current.animeRelations
      .map((relation) => ({
        ...structuredClone(relation),
        sourceAnimeId: relation.sourceAnimeId === sourceId ? targetId : relation.sourceAnimeId,
        targetAnimeId: relation.targetAnimeId === sourceId ? targetId : relation.targetAnimeId,
      }))
      .filter((relation) => relation.sourceAnimeId !== relation.targetAnimeId);
    const relationKeys = new Set<string>();
    const uniqueRelations = animeRelations.filter((relation) => {
      const key = JSON.stringify([relation.sourceAnimeId, relation.targetAnimeId, relation.type, relation.seasonNumber, relation.partNumber]);
      if (relationKeys.has(key)) return false;
      relationKeys.add(key);
      return true;
    });

    const affectedResolutions = current.conflictResolutions
      .filter((resolution) => resolution.animeId === sourceId || resolution.animeId === targetId)
      .map((resolution) => ({ ...resolution, animeId: targetId }));
    const unaffectedResolutions = current.conflictResolutions.filter((resolution) =>
      resolution.animeId !== sourceId && resolution.animeId !== targetId);
    const mergedGroup = sourceEntries.filter((entry) => entry.animeId === targetId);
    const currentFingerprint = this.createSourceFingerprint(mergedGroup);
    const currentResolution = affectedResolutions
      .filter((resolution) => resolution.fingerprint === currentFingerprint)
      .sort((a, b) => b.resolvedAt.localeCompare(a.resolvedAt))[0];
    const conflictResolutions = [
      ...unaffectedResolutions,
      ...(currentResolution ? [currentResolution] : []),
    ];

    const operational = {
      syncOperations: current.operational.syncOperations.map((operation) => operation.animeId !== sourceId
        ? operation
        : {
            ...operation,
            animeId: targetId,
            entry: { ...operation.entry, animeId: targetId },
            ...(operation.anime ? { anime: { ...operation.anime, id: targetId } } : {}),
          }),
      syncSessions: current.operational.syncSessions,
    };
    const mergedSnapshot = {
      schemaVersion: 4 as const,
      exportedAt: new Date().toISOString(),
      anime: [
        ...current.anime.filter((anime) => anime.id !== sourceId && anime.id !== targetId),
        mergedAnime,
      ],
      entries,
      sourceEntries,
      conflictResolutions,
      animeRelations: uniqueRelations,
      // A deletion intent represents a remote action for the old identity.
      // Keep its immutable source identity so restore validation can prove it.
      deletionIntents: current.deletionIntents.filter((intent) => {
        const service: ServiceId = intent.provider === "mal" ? "myanimelist" : intent.provider;
        return mergedAnime.externalIds[service] !== intent.externalId;
      }),
      preserved: {
        localSourceEntries: current.preserved.localSourceEntries.map((entry) => ({
          ...entry, animeId: entry.animeId === sourceId ? targetId : entry.animeId,
        })),
        unresolvedProviderEntries: current.preserved.unresolvedProviderEntries.map((entry) => ({
          ...entry, animeId: entry.animeId === sourceId ? targetId : entry.animeId,
        })),
        providerLibraryDeletionIntents: current.preserved.providerLibraryDeletionIntents.map((intent) => ({
          ...intent,
          catalogAnimeId: intent.catalogAnimeId === sourceId
            ? targetId as ProviderLibraryDeletionIntent["catalogAnimeId"]
            : intent.catalogAnimeId,
        })),
      },
      operational,
    };
    await this.applySnapshot(mergedSnapshot, false, new Map([[targetId, mergedCatalogRecord]]));
  }

  async reconcileExactIdentityDuplicates(): Promise<{ mergedPairs: number; skippedPairs: number }> {
    const anime = (await this.getAll()).map((item) => item.anime);
    const pairs = findExactIdentityDuplicatePairs(anime);
    const pairCounts = new Map<string, number>();
    for (const pair of pairs) {
      pairCounts.set(pair.first.id, (pairCounts.get(pair.first.id) ?? 0) + 1);
      pairCounts.set(pair.second.id, (pairCounts.get(pair.second.id) ?? 0) + 1);
    }
    let mergedPairs = 0;
    let skippedPairs = 0;
    for (const pair of pairs) {
      if (pairCounts.get(pair.first.id) !== 1 || pairCounts.get(pair.second.id) !== 1 ||
          getExactIdentityDuplicateConflicts(pair.first, pair.second).length) {
        skippedPairs += 1;
        continue;
      }
      const firstEntries = await this.getSourceEntries(pair.first.id);
      const secondEntries = await this.getSourceEntries(pair.second.id);
      if (secondEntries.some((entry) => firstEntries.some((candidate) => candidate.source === entry.source))) {
        skippedPairs += 1;
        continue;
      }
      const firstScore = Object.values(pair.first.externalIds).filter(Boolean).length;
      const secondScore = Object.values(pair.second.externalIds).filter(Boolean).length;
      const target = firstScore > secondScore ? pair.first
        : secondScore > firstScore ? pair.second
          : pair.first.id.localeCompare(pair.second.id) <= 0 ? pair.first : pair.second;
      const source = target.id === pair.first.id ? pair.second : pair.first;
      try {
        await this.mergeAnimeRecords(source.id, target.id);
        mergedPairs += 1;
      } catch {
        skippedPairs += 1;
      }
    }
    return { mergedPairs, skippedPairs };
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
    const current = await this.getEntry(animeId);
    if (current) {
      await this.saveEntry({ ...current, status, updatedAt: new Date().toISOString() });
    }
    // The local library row is also a source baseline in the split schema.
    // Recompute after the local status update so the saved resolution remains current.
    const updatedSourceEntries = await this.getSourceEntries(animeId);
    await this.repository.saveConflictResolution({
      catalogAnimeId: animeId as CatalogAnimeId,
      status,
      fingerprint: this.createSourceFingerprint(updatedSourceEntries),
      resolvedAt: new Date().toISOString(),
    });
  }

  async snapshot() {
    const ownerId = await this.getOwnerId();
    const [catalog, library, relations, resolutions, operations, sessions, deletions,
      preservedLocalRows, unresolvedProviderRows, providerLibraryDeletionIntents] =
      await Promise.all([
        this.repository.listCatalogAnime(),
        this.repository.listLibraryEntries(ownerId),
        this.repository.listRelations(),
        this.repository.listConflictResolutions(),
        this.getSyncOperations(),
        this.getSyncSessions(),
        this.getDeletionIntents(),
        this.sidecar.getPreservedLocalSourceEntries(),
        this.sidecar.getUnresolvedProviderEntries(),
        this.repository.listProviderDeletionIntents(ownerId),
      ]);
    // A portable backup includes the complete catalogue, even entries hidden
    // from the active personal list while remote deletion is pending.
    const items = await Promise.all(catalog.map(async (record) => {
      const personal = library.find((entry) => entry.catalogAnimeId === record.id);
      return {
        anime: await this.toIdentity(record),
        entry: personal ? await this.toLibraryEntry(personal) : undefined,
      };
    }));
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
      preserved: {
        localSourceEntries: preservedLocalRows,
        unresolvedProviderEntries: unresolvedProviderRows,
        providerLibraryDeletionIntents,
      },
      operational: { syncOperations: operations, syncSessions: sessions },
    };
  }

  /**
   * Exports the catalog, personal/provider list state, provenance and
   * operational journals as the same portable full-backup format as v2.
   */
  async fullBackupSnapshot(): Promise<AnimeFullBackupV1> {
    const library = await this.snapshot();
    const [catalog, importHistory] = await Promise.all([
      this.repository.listCatalogAnime(),
      this.sidecar.getImportHistory(),
    ]);
    const metadataProvenance: AnimeMetadataProvenanceBackupRecord[] = catalog.flatMap((record) =>
      record.metadataProvenance
        ? [{
            animeId: record.id,
            provenance: structuredClone(record.metadataProvenance),
            sources: structuredClone(record.metadataSources),
          }]
        : [],
    );
    return validateAnimeFullBackup({
      format: "mido-anime-sync-full-backup",
      version: 2,
      exportedAt: library.exportedAt,
      library,
      syncOperations: library.operational.syncOperations,
      syncSessions: library.operational.syncSessions,
      importHistory,
      metadataProvenance,
      providerDeletionIntents: library.preserved.providerLibraryDeletionIntents,
    });
  }

  /**
   * Validates the entire backup before writes, restores its catalog provenance
   * alongside the snapshot, and replaces import history without retaining
   * records that are absent from the backup.
   */
  async restoreFullBackup(value: unknown): Promise<void> {
    const backup = validateAnimeFullBackup(value);
    const ownerId = await this.getOwnerId();
    const providerDeletionIntents = (backup.providerDeletionIntents ?? []).map((intent) => ({
      ...intent,
      userId: ownerId,
    }));
    const provenanceByAnimeId = new Map(
      (backup.metadataProvenance ?? []).map((item) => [item.animeId, item]),
    );
    const relationIdsByAnime = new Map<string, string[]>();
    for (const relation of backup.library.animeRelations) {
      for (const animeId of [relation.sourceAnimeId, relation.targetAnimeId]) {
        const ids = relationIdsByAnime.get(animeId) ?? [];
        ids.push(relation.id);
        relationIdsByAnime.set(animeId, ids);
      }
    }
    const catalogRecordOverrides = new Map<string, CatalogAnimeRecord>();
    for (const anime of backup.library.anime) {
      const provenance = provenanceByAnimeId.get(anime.id);
      const { id, ...identity } = structuredClone(anime);
      catalogRecordOverrides.set(id, {
        id: id as CatalogAnimeId,
        identity,
        createdAt: backup.exportedAt,
        updatedAt: backup.exportedAt,
        // A v1 backup has no provenance. Treat its metadata as legacy/unknown
        // rather than accidentally retaining provenance from the replaced DB.
        metadataSources: provenance
          ? structuredClone(provenance.sources)
          : [],
        metadataProvenance: provenance
          ? structuredClone(provenance.provenance)
          : createLegacyMetadataProvenance(identity),
        relationIds: relationIdsByAnime.get(id) ?? [],
      });
    }
    const libraryWithOperations = {
      ...backup.library,
      operational: {
        syncOperations: backup.syncOperations,
        syncSessions: backup.syncSessions,
      },
    };
    await this.applySnapshot(libraryWithOperations, true, catalogRecordOverrides, [
      { key: "otherStore:importHistory", records: backup.importHistory },
      { key: "providerDeletionIntents", records: providerDeletionIntents },
    ]);
  }

  async mergeSnapshot(value: unknown): Promise<void> {
    const incoming = validateSnapshot(value);
    const incomingPreserved = readPreservedSnapshot(value);
    const current = await this.snapshot();

    const animeById = new Map(current.anime.map((anime) => [anime.id, structuredClone(anime)]));
    for (const anime of incoming.anime) {
      const existing = animeById.get(anime.id);
      animeById.set(anime.id, existing
        ? mergeAnimeForAdapter(existing, anime)
        : structuredClone(anime));
    }
    const anime = [...animeById.values()];
    const externalOwners = new Map<string, string>();
    for (const item of anime) {
      for (const [service, rawId] of Object.entries(item.externalIds)) {
        const externalId = rawId?.trim();
        if (!externalId) continue;
        const key = JSON.stringify([service, externalId]);
        const owner = externalOwners.get(key);
        if (owner && owner !== item.id) {
          throw new Error(`External ID conflict for ${service}: "${externalId}" is assigned to multiple catalog records.`);
        }
        externalOwners.set(key, item.id);
      }
    }

    const getTimestamp = (value: string | undefined) => {
      const parsed = value ? Date.parse(value) : 0;
      return Number.isFinite(parsed) ? parsed : 0;
    };
    const entryByAnime = new Map(current.entries.map((entry) => [entry.animeId, structuredClone(entry)]));
    for (const entry of incoming.entries) {
      const existing = entryByAnime.get(entry.animeId);
      if (!existing || getTimestamp(entry.updatedAt) >= getTimestamp(existing.updatedAt)) {
        entryByAnime.set(entry.animeId, structuredClone(entry));
      }
    }
    const entries = [...entryByAnime.values()];

    const sourceByKey = new Map(current.sourceEntries.map((entry) =>
      [JSON.stringify([entry.animeId, entry.source]), structuredClone(entry)]));
    for (const entry of incoming.sourceEntries) {
      const key = JSON.stringify([entry.animeId, entry.source]);
      const existing = sourceByKey.get(key);
      if (!existing || getTimestamp(entry.updatedAt) >= getTimestamp(existing.updatedAt)) {
        sourceByKey.set(key, structuredClone(entry));
      }
    }
    const sourceEntries = [...sourceByKey.values()];

    const resolutionByAnime = new Map(current.conflictResolutions.map((item) =>
      [item.animeId, structuredClone(item)]));
    for (const item of incoming.conflictResolutions) {
      const existing = resolutionByAnime.get(item.animeId as CatalogAnimeId);
      if (!existing || getTimestamp(item.resolvedAt) >= getTimestamp(existing.resolvedAt)) {
        resolutionByAnime.set(item.animeId as CatalogAnimeId, {
          ...structuredClone(item), animeId: item.animeId as CatalogAnimeId,
        });
      }
    }

    const relationById = new Map<string, AnimeRelation>();
    const relationSemanticKeys = new Set<string>();
    for (const relation of [...current.animeRelations, ...incoming.animeRelations]) {
      const normalized: AnimeRelation = {
        ...structuredClone(relation),
        sourceAnimeId: relation.sourceAnimeId as CatalogAnimeId,
        targetAnimeId: relation.targetAnimeId as CatalogAnimeId,
      };
      const semanticEndpoints = normalized.type === "SAME_WORK"
        ? [normalized.sourceAnimeId, normalized.targetAnimeId].sort()
        : [normalized.sourceAnimeId, normalized.targetAnimeId];
      const semanticKey = JSON.stringify([
        ...semanticEndpoints, normalized.type, normalized.seasonNumber ?? null, normalized.partNumber ?? null,
      ]);
      const existingById = relationById.get(normalized.id);
      if (existingById && stableSerialize(existingById) !== stableSerialize(normalized)) {
        throw new Error(`Anime relation ID collision: ${normalized.id}`);
      }
      if (existingById || relationSemanticKeys.has(semanticKey)) continue;
      relationById.set(normalized.id, normalized);
      relationSemanticKeys.add(semanticKey);
    }

    const providerService = (provider: SyncDeletionIntent["provider"]): ServiceId =>
      provider === "mal" ? "myanimelist" : provider;
    const deletionById = new Map(current.deletionIntents.map((item) => [item.id, structuredClone(item)]));
    for (const item of incoming.deletionIntents ?? []) deletionById.set(item.id, structuredClone(item));
    const deletionIntents = [...deletionById.values()].filter((intent) =>
      !anime.some((item) => item.externalIds[providerService(intent.provider)] === intent.externalId));

    const operationById = new Map(current.operational.syncOperations.map((item) => [item.id, structuredClone(item)]));
    for (const item of incomingOperationalOperations(value)) {
      const existing = operationById.get(item.id);
      if (!existing || getTimestamp(item.updatedAt) >= getTimestamp(existing.updatedAt)) {
        operationById.set(item.id, structuredClone(item));
      }
    }
    const sessionById = new Map(current.operational.syncSessions.map((item) => [item.sessionId, structuredClone(item)]));
    for (const item of incomingOperationalSessions(value)) {
      const existing = sessionById.get(item.sessionId);
      const itemTimestamp = getTimestamp(item.finishedAt ?? item.startedAt);
      const existingTimestamp = existing ? getTimestamp(existing.finishedAt ?? existing.startedAt) : -1;
      if (!existing || itemTimestamp >= existingTimestamp) sessionById.set(item.sessionId, structuredClone(item));
    }

    await this.applySnapshot({
      schemaVersion: 4,
      exportedAt: new Date().toISOString(),
      anime,
      entries,
      sourceEntries,
      conflictResolutions: [...resolutionByAnime.values()],
      animeRelations: [...relationById.values()],
      deletionIntents,
      preserved: {
        localSourceEntries: mergePreservedRows(current.preserved.localSourceEntries, incomingPreserved?.localSourceEntries ?? []),
        unresolvedProviderEntries: mergePreservedRows(current.preserved.unresolvedProviderEntries, incomingPreserved?.unresolvedProviderEntries ?? []),
        providerLibraryDeletionIntents: [
          ...new Map([
            ...current.preserved.providerLibraryDeletionIntents,
            ...(incomingPreserved?.providerLibraryDeletionIntents ?? []),
          ].map((intent) => [intent.id, intent])).values(),
        ],
      },
      operational: {
        syncOperations: [...operationById.values()],
        syncSessions: [...sessionById.values()],
      },
    }, false);
  }

  async mergeSnapshotWithMappings(value: unknown, mappings: Record<string, string>): Promise<void> {
    const incoming = validateSnapshot(value);
    const incomingPreserved = readPreservedSnapshot(value);
    if (!mappings || typeof mappings !== "object" || Array.isArray(mappings)) {
      throw new Error("Invalid anime mappings");
    }
    const current = await this.snapshot();
    const incomingIds = new Set(incoming.anime.map((anime) => anime.id));
    const sourceIds = new Set<string>();
    const targetIds = new Set<string>();
    for (const [sourceId, targetId] of Object.entries(mappings)) {
      if (!incomingIds.has(sourceId) || typeof targetId !== "string" || !targetId.trim()) {
        throw new Error(`Invalid import mapping: ${sourceId}`);
      }
      if (sourceId === targetId) throw new Error("Unnecessary self mapping");
      if (sourceIds.has(sourceId) || targetIds.has(targetId)) throw new Error("Duplicate anime mapping detected");
      if (!current.anime.some((anime) => anime.id === targetId)) {
        throw new Error(`Mapping target not found: ${targetId}`);
      }
      sourceIds.add(sourceId);
      targetIds.add(targetId);
    }
    for (const targetId of targetIds) {
      if (sourceIds.has(targetId)) throw new Error("Chained anime mappings are not allowed");
    }
    const remap = (id: string) => mappings[id] ?? id;

    const animeById = new Map<string, AnimeIdentity>();
    for (const item of incoming.anime) {
      const id = remap(item.id);
      const mapped = { ...structuredClone(item), id };
      const previous = animeById.get(id);
      animeById.set(id, previous ? mergeAnimeForAdapter(previous, mapped) : mapped);
    }

    const entriesByAnime = new Map<string, AnimeListEntry>();
    for (const entry of incoming.entries) {
      const mapped = { ...structuredClone(entry), animeId: remap(entry.animeId) };
      const previous = entriesByAnime.get(mapped.animeId);
      if (previous && stableSerialize(previous) !== stableSerialize(mapped)) {
        throw new Error(`Imported local entries conflict after mapping: ${mapped.animeId}`);
      }
      entriesByAnime.set(mapped.animeId, mapped);
    }

    const sourcesByKey = new Map<string, AnimeSourceEntry>();
    for (const entry of incoming.sourceEntries) {
      const mapped = { ...structuredClone(entry), animeId: remap(entry.animeId) };
      const key = JSON.stringify([mapped.animeId, mapped.source]);
      const previous = sourcesByKey.get(key);
      if (previous && stableSerialize(previous) !== stableSerialize(mapped)) {
        throw new Error(`Imported ${mapped.source} entries conflict after mapping: ${mapped.animeId}`);
      }
      sourcesByKey.set(key, mapped);
    }

    const resolutionByAnime = new Map<string, ConflictResolution>();
    for (const resolution of incoming.conflictResolutions) {
      const mapped = { ...structuredClone(resolution), animeId: remap(resolution.animeId) };
      const previous = resolutionByAnime.get(mapped.animeId);
      if (!previous || mapped.resolvedAt > previous.resolvedAt) resolutionByAnime.set(mapped.animeId, mapped);
    }

    const animeRelations = incoming.animeRelations
      .map((relation) => ({
        ...structuredClone(relation),
        sourceAnimeId: remap(relation.sourceAnimeId),
        targetAnimeId: remap(relation.targetAnimeId),
      }))
      .filter((relation) => relation.sourceAnimeId !== relation.targetAnimeId);

    const currentEntriesByAnime = new Map(current.entries.map((entry) => [entry.animeId, entry]));
    for (const entry of entriesByAnime.values()) {
      const existing = currentEntriesByAnime.get(entry.animeId);
      if (existing && stableSerialize(existing) !== stableSerialize(entry)) {
        throw new Error(`Mapped local entry conflicts with the existing target: ${entry.animeId}`);
      }
    }
    const currentSourcesByKey = new Map(current.sourceEntries.map((entry) =>
      [JSON.stringify([entry.animeId, entry.source]), entry]));
    for (const entry of sourcesByKey.values()) {
      // Personal local values are checked above through entriesByAnime. The
      // local source baseline may also contain preserved legacy audit fields.
      if (entry.source === "local") continue;
      const existing = currentSourcesByKey.get(JSON.stringify([entry.animeId, entry.source]));
      if (existing && stableSerialize(existing) !== stableSerialize(entry)) {
        throw new Error(`Mapped ${entry.source} baseline conflicts with the existing target: ${entry.animeId}`);
      }
    }

    const operational = {
      syncOperations: incomingOperationalOperations(value).map((operation) => {
        const animeId = remap(operation.animeId);
        return {
          ...operation,
          animeId,
          entry: { ...operation.entry, animeId: remap(operation.entry.animeId) },
          ...(operation.anime ? { anime: { ...operation.anime, id: remap(operation.anime.id) } } : {}),
        };
      }),
      syncSessions: incomingOperationalSessions(value),
    };

    await this.mergeSnapshot({
      schemaVersion: 4,
      exportedAt: incoming.exportedAt,
      anime: [...animeById.values()],
      entries: [...entriesByAnime.values()],
      sourceEntries: [...sourcesByKey.values()],
      conflictResolutions: [...resolutionByAnime.values()],
      animeRelations,
      deletionIntents: incoming.deletionIntents,
      preserved: {
        localSourceEntries: (incomingPreserved?.localSourceEntries ?? []).map((entry) => ({
          ...entry, ...(typeof entry.animeId === "string" ? { animeId: remap(entry.animeId) } : {}),
        })),
        unresolvedProviderEntries: (incomingPreserved?.unresolvedProviderEntries ?? []).map((entry) => ({
          ...entry, animeId: remap(entry.animeId),
        })),
        providerLibraryDeletionIntents: (incomingPreserved?.providerLibraryDeletionIntents ?? []).map((intent) => ({
          ...intent, catalogAnimeId: remap(intent.catalogAnimeId) as ProviderLibraryDeletionIntent["catalogAnimeId"],
        })),
      },
      operational,
    });
  }

  private async applySnapshot(
    value: unknown,
    cancelPendingOperations: boolean,
    catalogRecordOverrides: Map<string, CatalogAnimeRecord> = new Map(),
    additionalSidecarCollections: Array<{ key: string; records: unknown[] }> = [],
  ): Promise<void> {
    const snapshot = validateSnapshot(value);
    const preservedInput = readPreservedSnapshot(value);
    const ownerId = await this.getOwnerId();
    const exportedAt = snapshot.exportedAt || new Date().toISOString();
    const existingCatalog = await this.repository.listCatalogAnime();
    const existingCatalogById = new Map(existingCatalog.map((record) => [record.id, record]));

    const relationIdsByAnime = new Map<string, string[]>();
    for (const relation of snapshot.animeRelations) {
      for (const animeId of [relation.sourceAnimeId, relation.targetAnimeId]) {
        const ids = relationIdsByAnime.get(animeId) ?? [];
        ids.push(relation.id);
        relationIdsByAnime.set(animeId, ids);
      }
    }

    const catalog: CatalogAnimeRecord[] = snapshot.anime.map((anime) => {
      const { id, ...identity } = structuredClone(anime);
      const existing = existingCatalogById.get(id as CatalogAnimeId);
      const override = catalogRecordOverrides.get(id);
      if (override) {
        if (stableSerialize(override.identity) !== stableSerialize(identity)) {
          throw new Error(`Catalogue metadata override does not match merged identity for "${id}".`);
        }
        return {
          ...structuredClone(override),
          updatedAt: exportedAt,
          relationIds: relationIdsByAnime.get(id) ?? [],
        };
      }
      return {
        id: id as CatalogAnimeId,
        identity,
        createdAt: existing?.createdAt ?? exportedAt,
        updatedAt: exportedAt,
        metadataSources: metadataSourcesForSnapshotIdentity(identity, existing),
        metadataProvenance: provenanceForSnapshotIdentity(identity, existing),
        relationIds: relationIdsByAnime.get(id) ?? [],
      };
    });

    const libraryEntries: UserLibraryEntry[] = snapshot.entries.map((entry) => ({
      id: `library-entry:${entry.animeId}` as UserLibraryEntryId,
      userId: ownerId,
      catalogAnimeId: entry.animeId as CatalogAnimeId,
      status: entry.status,
      progress: entry.progress,
      score: entry.score,
      favorite: entry.favorite,
      ...(entry.sharedMetadata ? { sharedMetadata: structuredClone(entry.sharedMetadata) } : {}),
      createdAt: exportedAt,
      updatedAt: entry.updatedAt,
    }));

    const animeById = new Map(snapshot.anime.map((anime) => [anime.id, anime]));
    const providerEntries: ProviderLibraryEntry[] = [];
    const unresolvedProviderEntries: AnimeSourceEntry[] = [];
    for (const entry of snapshot.sourceEntries) {
      if (entry.source === "local") continue;
      const anime = animeById.get(entry.animeId);
      const metadata = structuredClone(entry.sourceMetadata ?? {});
      const rawExternalId = anime?.externalIds[entry.source] ?? metadata.externalId;
      if (typeof rawExternalId !== "string" || !rawExternalId.trim()) {
        unresolvedProviderEntries.push(structuredClone(entry));
        continue;
      }
      const fieldKnowledge = {
        status: metadata.statusKnown !== false,
        progress: metadata.progressKnown !== false,
        score: metadata.scoreKnown !== false,
        favorite: metadata.favoriteKnown !== false,
      };
      const rawProviderEntryId = metadata.providerEntryId;
      providerEntries.push({
        id: `provider-entry:${entry.source}:${rawExternalId.trim()}` as ProviderEntryId,
        userId: ownerId,
        catalogAnimeId: entry.animeId as CatalogAnimeId,
        provider: entry.source,
        externalId: rawExternalId.trim(),
        ...(typeof rawProviderEntryId === "string" || typeof rawProviderEntryId === "number"
          ? { providerEntryId: rawProviderEntryId } : {}),
        status: fieldKnowledge.status ? entry.status : null,
        progress: fieldKnowledge.progress ? entry.progress : null,
        score: fieldKnowledge.score ? entry.score : null,
        favorite: fieldKnowledge.favorite ? entry.favorite : null,
        updatedAt: entry.updatedAt || null,
        fetchedAt: null,
        fieldKnowledge,
        providerMetadata: metadata,
      });
    }

    const relations: LegacyMigrationPlan["relations"] = snapshot.animeRelations.map(
      ({ sourceAnimeId, targetAnimeId, ...relation }) => ({
        ...structuredClone(relation),
        sourceCatalogAnimeId: sourceAnimeId as CatalogAnimeId,
        targetCatalogAnimeId: targetAnimeId as CatalogAnimeId,
      }),
    );
    const conflictResolutions: LegacyMigrationPlan["conflictResolutions"] =
      snapshot.conflictResolutions.map(({ animeId, ...resolution }) => ({
        ...structuredClone(resolution),
        catalogAnimeId: animeId as CatalogAnimeId,
      }));

    const operational = (value && typeof value === "object"
      ? (value as { operational?: unknown }).operational : undefined) as
      | { syncOperations?: unknown; syncSessions?: unknown }
      | undefined;
    if (operational !== undefined &&
        (!operational || !Array.isArray(operational.syncOperations) || !Array.isArray(operational.syncSessions))) {
      throw new Error("Invalid operational snapshot: syncOperations and syncSessions must be arrays.");
    }
    const operations = operational
      ? structuredClone(operational.syncOperations as SyncOperation[])
      : await this.getSyncOperations();
    const sessions = operational
      ? structuredClone(operational.syncSessions as SyncSession[])
      : await this.getSyncSessions();
    const operationIds = new Set<string>();
    for (const operation of operations) {
      if (!operation || typeof operation.id !== "string" || !operation.id.trim() ||
          typeof operation.sessionId !== "string" || !operation.sessionId.trim() ||
          !["mal", "anilist", "shikimori"].includes(operation.provider) ||
          !["local", "remote"].includes(operation.direction) ||
          !["create", "update", "delete"].includes(operation.kind) ||
          !["pending", "in_progress", "succeeded", "failed", "cancelled"].includes(operation.status) ||
          !Number.isSafeInteger(operation.attempts) || operation.attempts < 0 ||
          !Number.isFinite(Date.parse(operation.createdAt)) ||
          !Number.isFinite(Date.parse(operation.updatedAt))) {
        throw new Error("Invalid sync operation in snapshot.");
      }
      validateEntry(operation.entry);
      if (operationIds.has(operation.id)) throw new Error(`Duplicate sync operation ID: ${operation.id}`);
      operationIds.add(operation.id);
    }
    const sessionIds = new Set<string>();
    for (const session of sessions) {
      if (!session || typeof session.sessionId !== "string" || !session.sessionId.trim() ||
          !["mal", "anilist", "shikimori"].includes(session.provider) ||
          !["running", "succeeded", "failed", "cancelled"].includes(session.status) ||
          !Number.isFinite(Date.parse(session.startedAt)) ||
          !["operationCount", "succeededCount", "failedCount", "pendingCount", "unchangedCount", "conflictCount", "recoveredCount"]
            .every((key) => Number.isSafeInteger(session[key as keyof SyncSession]) &&
              Number(session[key as keyof SyncSession]) >= 0)) {
        throw new Error("Invalid sync session in snapshot.");
      }
      if (session.finishedAt !== undefined && !Number.isFinite(Date.parse(session.finishedAt))) {
        throw new Error("Invalid sync session finish date in snapshot.");
      }
      if (sessionIds.has(session.sessionId)) throw new Error(`Duplicate sync session ID: ${session.sessionId}`);
      sessionIds.add(session.sessionId);
    }

    const restoredAt = new Date().toISOString();
    const interruptedSessionIds = new Set<string>();
    const updatedOperations = cancelPendingOperations
      ? operations.map((operation) => {
          if (operation.status !== "pending" && operation.status !== "in_progress") return operation;
          interruptedSessionIds.add(operation.sessionId);
          return {
            ...operation,
            status: "cancelled" as const,
            error: "Операция прервана восстановлением резервной копии. Запусти новую синхронизацию.",
            updatedAt: restoredAt,
          };
        })
      : operations;
    const updatedSessions = cancelPendingOperations
      ? sessions.map((session) => {
          if (session.status !== "running" && !interruptedSessionIds.has(session.sessionId)) return session;
          const sessionOperations = updatedOperations.filter((operation) => operation.sessionId === session.sessionId);
          return {
            ...session,
            status: "cancelled" as const,
            finishedAt: restoredAt,
            operationCount: sessionOperations.length,
            succeededCount: sessionOperations.filter((operation) => operation.status === "succeeded").length,
            failedCount: sessionOperations.filter((operation) => operation.status === "failed").length,
            pendingCount: 0,
            error: "Сессия прервана восстановлением резервной копии.",
          };
        })
      : sessions;

    const fallbackLocalRows = preservedInput
      ? []
      : await this.sidecar.getPreservedLocalSourceEntries();
    const fallbackUnresolvedRows = preservedInput
      ? []
      : await this.sidecar.getUnresolvedProviderEntries();
    const fallbackProviderLibraryDeletionIntents = preservedInput
      ? []
      : await this.repository.listProviderDeletionIntents(await this.getOwnerId());
    const localSourceEntries = mergePreservedRows(
      preservedInput?.localSourceEntries ?? fallbackLocalRows,
      snapshot.sourceEntries.filter((entry) => entry.source === "local"),
    );
    const preservedUnresolvedRows = mergePreservedRows(
      preservedInput?.unresolvedProviderEntries ?? fallbackUnresolvedRows,
      unresolvedProviderEntries,
    );
    const providerLibraryDeletionIntents = [
      ...new Map([
        ...(preservedInput?.providerLibraryDeletionIntents ?? fallbackProviderLibraryDeletionIntents),
      ].map((intent) => [intent.id, intent])).values(),
    ];

    const sidecarCollections = new Map<string, { key: string; records: unknown[] }>();
    for (const collection of [
      { key: "otherStore:syncOperations", records: updatedOperations },
      { key: "otherStore:syncSessions", records: updatedSessions },
      { key: "deletionIntents", records: snapshot.deletionIntents ?? [] },
      { key: "localSourceEntries", records: localSourceEntries },
      { key: "unresolvedProviderEntries", records: preservedUnresolvedRows },
      { key: "providerDeletionIntents", records: providerLibraryDeletionIntents },
      ...additionalSidecarCollections,
    ]) {
      // Additional full-backup sidecars override their normal snapshot values.
      sidecarCollections.set(collection.key, collection);
    }
    await this.repository.replaceSnapshotData({
      catalog,
      libraryEntries,
      providerEntries,
      relations,
      conflictResolutions,
      sidecarCollections: [...sidecarCollections.values()],
    });
  }


  async restoreSnapshot(value: unknown): Promise<void> {
    await this.applySnapshot(value, true);
  }

  async deleteAnime(id: string, deletionIntents: SyncDeletionIntent[] = []): Promise<void> {
    if (deletionIntents.length) {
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
    const ownerId = await this.getOwnerId();
    // Removing a title from the user's list never deletes its shared catalogue
    // record or provider snapshots. Remote removals are tracked separately.
    await this.repository.removeUserLibraryEntry(ownerId, id);
    if (deletionIntents.length) await this.saveDeletionIntents(deletionIntents);
  }

  async getProviderDeletionIntents(provider?: ServiceId): Promise<ProviderLibraryDeletionIntent[]> {
    const intents = await this.repository.listProviderDeletionIntents(await this.getOwnerId());
    return provider ? intents.filter((intent) => intent.provider === provider) : intents;
  }

  async acknowledgeProviderDeletionIntent(id: string): Promise<boolean> {
    return this.repository.acknowledgeProviderDeletionIntent(id);
  }

  async deleteSourceEntry(animeId: string, source: ServiceId): Promise<void> {
    await this.repository.deleteProviderEntriesForAnime(animeId, source, await this.getOwnerId());
  }
}
