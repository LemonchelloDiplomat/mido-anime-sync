import type { AnimeIdentity, AnimeListEntry, AnimeStatus } from "../core/types.js";
import { buildProviderExportPayload } from "./provider-export-pipeline.js";

export interface YummySyncLibraryItem {
  anime: AnimeIdentity;
  entry: AnimeListEntry | undefined;
}
export interface YummySyncRemoteItem {
  anime: AnimeIdentity;
  entry: AnimeListEntry;
}
export type YummySyncWrite =
  | { externalId: string; kind: "list"; listId: number; animeId: string; title: string }
  | { externalId: string; kind: "favorite"; favorite: boolean; animeId: string; title: string };

export interface YummySyncWritePlan {
  operations: YummySyncWrite[];
  skipped: number;
  duplicateExternalIds: string[];
  unmappedStatuses: AnimeStatus[];
}

/**
 * Builds only writes supported by the current YummyAnime account contract.
 * Status writes require a user-selected list mapping. Favorite writes are
 * emitted only when a fresh remote snapshot proves the value differs (or when
 * adding a local favorite to a not-yet-listed title). Progress and score remain
 * read-only in the canonical capability registry.
 */
export function buildYummySyncWritePlan(
  localItems: readonly YummySyncLibraryItem[],
  remoteItems: readonly YummySyncRemoteItem[],
  mapping: Partial<Record<AnimeStatus, number>>,
): YummySyncWritePlan {
  const localCounts = new Map<string, number>();
  const remoteByExternalId = new Map<string, YummySyncRemoteItem>();
  for (const item of localItems) {
    const id = item.anime.externalIds.yummyanime?.trim();
    if (id) localCounts.set(id, (localCounts.get(id) ?? 0) + 1);
  }
  for (const item of remoteItems) {
    const id = item.anime.externalIds.yummyanime?.trim();
    if (!id) continue;
    if (remoteByExternalId.has(id)) throw new Error("YummyAnime returned duplicate account ID: " + id);
    remoteByExternalId.set(id, item);
  }
  const duplicateExternalIds = [...localCounts].filter(([, count]) => count > 1).map(([id]) => id).sort();
  const duplicateSet = new Set(duplicateExternalIds);
  const operations: YummySyncWrite[] = [];
  const unmapped = new Set<AnimeStatus>();
  let skipped = 0;

  for (const item of localItems) {
    const externalId = item.anime.externalIds.yummyanime?.trim();
    if (!externalId || !item.entry || duplicateSet.has(externalId)) {
      skipped++;
      continue;
    }
    const title = item.anime.titles.english || item.anime.titles.romaji || item.anime.titles.native || item.anime.id;
    const remote = remoteByExternalId.get(externalId);
    const exportable = buildProviderExportPayload("yummyanime", externalId, item.entry);
    const exportStatus = exportable.fields.status as AnimeStatus | undefined;
    const listId = exportStatus ? mapping[exportStatus] : undefined;
    if (exportStatus && listId === undefined) unmapped.add(exportStatus);
    else if (exportStatus && listId !== undefined) {
      const currentListId = remote?.entry.sourceMetadata?.yummyanimeListId;
      if (String(currentListId ?? "") !== String(listId)) {
        operations.push({ externalId, kind: "list", listId, animeId: item.anime.id, title });
      }
    }

    const exportFavorite = exportable.fields.favorite;
    const favoriteKnown = remote?.entry.sourceMetadata?.favoriteKnown === true;
    if (typeof exportFavorite === "boolean" && remote && favoriteKnown && remote.entry.favorite !== exportFavorite) {
      operations.push({ externalId, kind: "favorite", favorite: exportFavorite, animeId: item.anime.id, title });
    } else if (typeof exportFavorite === "boolean" && !remote && exportFavorite) {
      operations.push({ externalId, kind: "favorite", favorite: true, animeId: item.anime.id, title });
    }
  }

  return {
    operations,
    skipped,
    duplicateExternalIds,
    unmappedStatuses: [...unmapped].sort(),
  };
}
