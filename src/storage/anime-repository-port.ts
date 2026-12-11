import type { BrowserAnimeRepository } from "./browser-repository.js";

/**
 * Application-facing repository contract. Both the legacy IndexedDB
 * implementation and the catalog/library compatibility adapter implement
 * this shape, allowing the runtime cutover to be a single composition change.
 */
export type AnimeRepositoryPort = Pick<
  BrowserAnimeRepository,
  | "close"
  | "clearLibrary"
  | "getAll"
  | "getAnime"
  | "getEntry"
  | "getSourceEntries"
  | "getAnimeRelations"
  | "getConflicts"
  | "resolveStatusConflict"
  | "getConflictResolution"
  | "saveAnime"
  | "updateAnimeMetadata"
  | "enrichAnimeMetadata"
  | "updateAnimeExternalIds"
  | "saveEntry"
  | "saveSourceEntry"
  | "saveSourceEntries"
  | "reconcileExactIdentityDuplicates"
  | "previewAnimeMerge"
  | "confirmAnimeMerge"
  | "mergeAnimeRecords"
  | "saveAnimeWithEntry"
  | "saveAnimeRelation"
  | "saveSyncOperations"
  | "updateSyncOperation"
  | "getSyncOperations"
  | "getUnfinishedSyncOperations"
  | "saveSyncSession"
  | "updateSyncSession"
  | "getSyncSessions"
  | "getDeletionIntents"
  | "deleteDeletionIntent"
  | "snapshot"
  | "mergeSnapshot"
  | "mergeSnapshotWithMappings"
  | "restoreSnapshot"
  | "deleteAnime"
  | "deleteSourceEntry"
> & Partial<Pick<BrowserAnimeRepository, "fullBackupSnapshot" | "restoreFullBackup">>;
