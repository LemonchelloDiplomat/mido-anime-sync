import type { AnimeIdentity, AnimeListEntry, SyncOperation, SyncSession } from "../core/types.js";
import type { BrowserAnimeRepository } from "../storage/browser-repository.js";
import { normalizeYummyLists, yummyTrackerApi } from "./streaming-tracker-api.js";
import type { TrackerChange, TrackerField, TrackerSyncPlan } from "./streaming-tracker-sync.js";
import { createStreamingTrackerSyncPlan, suggestTrackerMatches, type TrackerMatchSuggestion } from "./streaming-tracker-sync.js";
import { updateYummyAnimeRating } from "./yummyanime-api.js";

type Repository = Pick<BrowserAnimeRepository,
  "getAll" | "getSourceEntries" | "saveSourceEntry" | "saveSyncJournal" | "updateSyncOperation" | "updateSyncSession" | "updateAnimeMetadata"
>;

export interface YummyAnimeLibrarySyncPreview {
  plan: TrackerSyncPlan;
  matchedCount: number;
  remoteOnlyCount: number;
  localOnlyCount: number;
  baselineByAnimeId: Map<string, AnimeListEntry>;
  remoteByAnimeId: Map<string, AnimeListEntry>;
  animeById: Map<string, AnimeIdentity>;
}

export interface YummyAnimeLibrarySyncResult {
  sessionId: string;
  succeeded: number;
  failed: number;
  blockedProgress: number;
  conflicts: number;
  unchanged: number;
}

const STATUS_TO_LIST_ID: Partial<Record<AnimeListEntry["status"], number>> = {
  WATCHING: 0,
  PLANNING: 1,
  COMPLETED: 2,
  DROPPED: 3,
  ON_HOLD: 5,
};

function withProviderIdentity(anime: AnimeIdentity, externalId: string): AnimeIdentity {
  return { ...anime, externalIds: { ...anime.externalIds, yummyanime: externalId } };
}

export async function prepareYummyAnimeLibrarySync(
  repository: Repository,
): Promise<YummyAnimeLibrarySyncPreview> {
  const [items, payload] = await Promise.all([repository.getAll(), yummyTrackerApi.lists()]);
  const localRecords = await Promise.all(items.map(async (item) => {
    const sources = await repository.getSourceEntries(item.anime.id);
    const localEntry = sources.find((entry) => entry.source === "local") ?? item.entry;
    const baseline = sources.find((entry) => entry.source === "yummyanime");
    return { anime: item.anime, ...(localEntry ? { entry: localEntry } : {}), ...(baseline ? { baseline } : {}) };
  }));
  const localByExternalId = new Map<string, AnimeIdentity>();
  const duplicateIds = new Set<string>();
  for (const item of localRecords) {
    const id = item.anime.externalIds.yummyanime;
    if (!id) continue;
    if (localByExternalId.has(id)) duplicateIds.add(id);
    localByExternalId.set(id, item.anime);
  }
  if (duplicateIds.size) {
    throw new Error("В библиотеке найдены повторяющиеся YummyAnime ID: " + [...duplicateIds].join(", ") + ". Сначала устрани дубликаты сопоставления.");
  }

  const normalized = normalizeYummyLists(payload);
  const remoteByAnimeId = new Map<string, AnimeListEntry>();
  const remote = normalized.map(({ anime, entry }) => {
    const externalId = anime.externalIds.yummyanime;
    const localAnime = externalId ? localByExternalId.get(externalId) : undefined;
    const identity = localAnime && externalId ? withProviderIdentity(localAnime, externalId) : anime;
    const mappedEntry = { ...entry, animeId: identity.id, source: "yummyanime" as const };
    if (localAnime) remoteByAnimeId.set(localAnime.id, mappedEntry);
    return { anime: identity, entry: mappedEntry };
  });

  const baselineByAnimeId = new Map<string, AnimeListEntry>();
  for (const item of localRecords) {
    if (item.baseline) baselineByAnimeId.set(item.anime.id, item.baseline);
  }
  const plan = createStreamingTrackerSyncPlan("yummyanime", localRecords, remote);
  const matchedCount = remote.filter((item) => localByExternalId.get(item.anime.externalIds.yummyanime ?? "")?.id === item.anime.id).length;
  return {
    plan,
    matchedCount,
    remoteOnlyCount: plan.unmatchedRemote.length,
    localOnlyCount: plan.unmatchedLocal.length,
    baselineByAnimeId,
    remoteByAnimeId,
    animeById: new Map(localRecords.map((item) => [item.anime.id, item.anime])),
  };
}


/**
 * Suggest local candidates for an unmatched YummyAnime title. Suggestions are
 * informational only; no identity is changed until the user explicitly selects one.
 */
export function suggestYummyAnimeLibraryMatches(
  remoteAnime: AnimeIdentity,
  localAnime: readonly AnimeIdentity[],
  limit = 5,
): TrackerMatchSuggestion[] {
  return suggestTrackerMatches(
    remoteAnime,
    localAnime.filter((anime) => !anime.externalIds.yummyanime),
    limit,
  );
}

/** Persist an explicit user-approved YummyAnime ID mapping on a local title. */
export async function linkYummyAnimeTitle(
  repository: Pick<BrowserAnimeRepository, "getAll" | "updateAnimeMetadata">,
  remoteAnime: AnimeIdentity,
  localAnimeId: string,
): Promise<void> {
  const externalId = remoteAnime.externalIds.yummyanime;
  if (!externalId || !/^\\d+$/.test(externalId)) {
    throw new Error("У удалённого тайтла отсутствует корректный YummyAnime ID.");
  }
  const items = await repository.getAll();
  const target = items.find((item) => item.anime.id === localAnimeId)?.anime;
  if (!target) throw new Error("Выбранный локальный тайтл больше не существует.");
  const duplicate = items.find((item) =>
    item.anime.id !== localAnimeId && item.anime.externalIds.yummyanime === externalId
  );
  if (duplicate) {
    throw new Error("Этот YummyAnime ID уже связан с другим тайтлом: " + (duplicate.anime.titles.english ?? duplicate.anime.id));
  }
  await repository.updateAnimeMetadata(
    target.id,
    withProviderIdentity(target, externalId),
  );
}

function mergeBaseline(
  change: TrackerChange,
  existing: AnimeListEntry | undefined,
  fields: readonly TrackerField[],
  now: string,
): AnimeListEntry {
  const base = existing ?? change.entry;
  const next: AnimeListEntry = {
    ...base,
    animeId: change.animeId,
    source: "yummyanime",
    updatedAt: now,
  };
  for (const field of fields) {
    (next as unknown as Record<string, unknown>)[field] = change.entry[field];
  }
  return next;
}

function makeOperation(
  sessionId: string,
  direction: "local" | "remote",
  change: TrackerChange,
  anime: AnimeIdentity,
  now: string,
  index: number,
): SyncOperation {
  return {
    id: sessionId + "-" + index,
    sessionId,
    provider: "yummyanime",
    direction,
    kind: "update",
    animeId: change.animeId,
    externalId: change.externalId,
    entry: structuredClone(change.entry),
    anime: structuredClone(anime),
    status: "pending",
    attempts: 0,
    createdAt: now,
    updatedAt: now,
  };
}

async function writeRemoteFields(change: TrackerChange): Promise<{ applied: TrackerField[]; blocked: TrackerField[] }> {
  const applied: TrackerField[] = [];
  const blocked: TrackerField[] = [];
  for (const field of change.fields) {
    if (field === "status") {
      const listId = STATUS_TO_LIST_ID[change.entry.status];
      if (listId === undefined) { blocked.push(field); continue; }
      await yummyTrackerApi.setList(change.externalId, listId);
      applied.push(field);
    } else if (field === "score") {
      const score = change.entry.score === null ? null : Math.max(1, Math.min(10, Math.round(change.entry.score / 10)));
      await updateYummyAnimeRating(change.externalId, score);
      applied.push(field);
    } else if (field === "favorite") {
      await yummyTrackerApi.setFavorite(change.externalId, change.entry.favorite);
      applied.push(field);
    } else if (field === "progress") {
      // A list progress number is not a YummyAnime video ID or playback position.
      // Keep it pending for the explicit episode/voice selector in the title panel.
      blocked.push(field);
    }
  }
  return { applied, blocked };
}

export async function applyYummyAnimeLibrarySync(
  repository: Repository,
  preview: YummyAnimeLibrarySyncPreview,
): Promise<YummyAnimeLibrarySyncResult> {
  const now = new Date().toISOString();
  const sessionId = "sync-yummyanime-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  const items = await repository.getAll();
  const animeById = new Map(items.map((item) => [item.anime.id, item.anime]));
  const operations: SyncOperation[] = [
    ...preview.plan.localUpdates.map((change, index) =>
      makeOperation(sessionId, "local", change, animeById.get(change.animeId)!, now, index)),
    ...preview.plan.remoteUpdates.map((change, index) =>
      makeOperation(sessionId, "remote", change, animeById.get(change.animeId)!, now, preview.plan.localUpdates.length + index)),
  ];
  const session: SyncSession = {
    sessionId, provider: "yummyanime", status: "running", startedAt: now,
    operationCount: operations.length, succeededCount: 0, failedCount: 0,
    pendingCount: operations.length, unchangedCount: preview.plan.unchanged,
    conflictCount: preview.plan.conflicts.length, recoveredCount: 0,
  };
  await repository.saveSyncJournal(session, operations);

  let succeeded = 0;
  let failed = 0;
  let blockedProgress = 0;
  let operationIndex = 0;

  for (const change of preview.plan.localUpdates) {
    const operation = operations[operationIndex++]!;
    try {
      const baseline = mergeBaseline(change, preview.baselineByAnimeId.get(change.animeId) ?? preview.remoteByAnimeId.get(change.animeId), change.fields, new Date().toISOString());
      await repository.saveSourceEntry(baseline);
      await repository.updateSyncOperation(operation.id, { status: "succeeded", attempts: 1 });
      succeeded++;
    } catch (error) {
      await repository.updateSyncOperation(operation.id, { status: "failed", attempts: 1, error: error instanceof Error ? error.message : String(error) });
      failed++;
    }
  }

  for (const change of preview.plan.remoteUpdates) {
    const operation = operations[operationIndex++]!;
    try {
      const { applied, blocked } = await writeRemoteFields(change);
      blockedProgress += blocked.filter((field) => field === "progress").length;
      if (applied.length) {
        const baseline = mergeBaseline(change, preview.baselineByAnimeId.get(change.animeId) ?? preview.remoteByAnimeId.get(change.animeId), applied, new Date().toISOString());
        await repository.saveSourceEntry(baseline);
      }
      if (blocked.length) {
        await repository.updateSyncOperation(operation.id, {
          status: "failed", attempts: 1,
          error: "Не все поля можно записать автоматически: " + blocked.join(", ") + ". Для прогресса выбери эпизод и озвучку в карточке тайтла.",
        });
        failed++;
      } else {
        await repository.updateSyncOperation(operation.id, { status: "succeeded", attempts: 1 });
        succeeded++;
      }
    } catch (error) {
      await repository.updateSyncOperation(operation.id, { status: "failed", attempts: 1, error: error instanceof Error ? error.message : String(error) });
      failed++;
    }
  }

  const finishedAt = new Date().toISOString();
  await repository.updateSyncSession(sessionId, {
    status: failed > 0 ? "failed" : "succeeded",
    finishedAt,
    succeededCount: succeeded,
    failedCount: failed,
    pendingCount: 0,
  });
  return {
    sessionId, succeeded, failed, blockedProgress,
    conflicts: preview.plan.conflicts.length,
    unchanged: preview.plan.unchanged,
  };
}

export function getYummyAnimeSyncFieldLabel(field: TrackerField): string {
  return ({ status: "статус", progress: "прогресс", score: "оценка", favorite: "избранное" })[field];
}
