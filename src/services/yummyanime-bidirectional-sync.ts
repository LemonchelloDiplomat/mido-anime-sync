import type { AnimeIdentity, AnimeListEntry, SyncOperation, SyncSession } from "../core/types.js";
import type { BrowserAnimeRepository } from "../storage/browser-repository.js";
import { normalizeYummyLists, yummyTrackerApi } from "./streaming-tracker-api.js";
import type { TrackerChange, TrackerConflict, TrackerField, TrackerSyncPlan } from "./streaming-tracker-sync.js";
import { createStreamingTrackerSyncPlan, suggestTrackerMatches, type TrackerMatchSuggestion } from "./streaming-tracker-sync.js";
import { fetchYummyAnimeHistory, fetchYummyAnimeLists, updateYummyAnimeRating } from "./yummyanime-api.js";
import { mergeYummyAccountEntries, parseYummyAccountSnapshot } from "./yummyanime.js";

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
  historyWarning?: string;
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
  const [items, payload, historyResult] = await Promise.all([
    repository.getAll(),
    yummyTrackerApi.lists(),
    // History is an additional progress source. Its failure must not block
    // status, score and favorite synchronization from the account lists.
    fetchYummyAnimeHistory(500, 0).then(
      (snapshot) => ({ status: "fulfilled" as const, value: snapshot }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    ),
  ]);
  const historySnapshot = historyResult.status === "fulfilled" ? historyResult.value : {
    schemaVersion: 4 as const,
    exportedAt: new Date().toISOString(),
    anime: [],
    entries: [],
    sourceEntries: [],
    conflictResolutions: [],
    animeRelations: [],
  };
  const historyWarning = historyResult.status === "rejected"
    ? "История просмотра YummyAnime недоступна: " + (historyResult.reason instanceof Error ? historyResult.reason.message : "неизвестная ошибка") + ". Статусы и оценки всё равно загружены, прогресс не считается нулевым."
    : undefined;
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

  const historyByExternalId = new Map<string, AnimeListEntry>();
  for (const historyEntry of historySnapshot.entries) {
    const historyAnime = historySnapshot.anime.find((item) => item.id === historyEntry.animeId);
    const externalId = historyAnime?.externalIds.yummyanime;
    if (!externalId) continue;
    const existing = historyByExternalId.get(externalId);
    if (!existing || historyEntry.progress > existing.progress) {
      historyByExternalId.set(externalId, historyEntry);
    }
  }

  const normalized = normalizeYummyLists(payload);
  const listSnapshot = parseYummyAccountSnapshot({ response: payload.entries });
  const mergedEntries = mergeYummyAccountEntries(listSnapshot.entries, historySnapshot);
  const listAnimeById = new Map(listSnapshot.anime.map((item) => [item.id, item]));
  const historyAnimeById = new Map(historySnapshot.anime.map((item) => [item.id, item]));
  const normalizedByExternalId = new Map(normalized.map((item) => [item.anime.externalIds.yummyanime ?? "", item]));
  const remoteByAnimeId = new Map<string, AnimeListEntry>();
  const remote = mergedEntries.flatMap((mergedEntry) => {
    const externalId = mergedEntry.animeId.startsWith("yummyanime:")
      ? mergedEntry.animeId.slice("yummyanime:".length)
      : listAnimeById.get(mergedEntry.animeId)?.externalIds.yummyanime
        ?? historyAnimeById.get(mergedEntry.animeId)?.externalIds.yummyanime;
    if (!externalId) return [];
    const normalizedItem = normalizedByExternalId.get(externalId);
    const historyAnime = historyAnimeById.get(mergedEntry.animeId);
    const sourceAnime = normalizedItem?.anime ?? listAnimeById.get(mergedEntry.animeId) ?? historyAnime;
    if (!sourceAnime) return [];
    const localAnime = localByExternalId.get(externalId);
    const identity = localAnime ? withProviderIdentity(localAnime, externalId) : sourceAnime;
    const mappedEntry: AnimeListEntry = {
      ...mergedEntry,
      animeId: identity.id,
      source: "yummyanime",
    };
    if (localAnime) remoteByAnimeId.set(localAnime.id, mappedEntry);
    return [{ anime: identity, entry: mappedEntry }];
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
    ...(historyWarning ? { historyWarning } : {}),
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
  if (!externalId || !/^\d+$/.test(externalId)) {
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


export type YummyAnimeConflictChoice = "local" | "remote";

/** Resolve one field conflict, rechecking the remote snapshot to reject stale previews. */
export async function resolveYummyAnimeLibraryConflict(
  repository: Repository,
  preview: YummyAnimeLibrarySyncPreview,
  conflict: TrackerConflict,
  choice: YummyAnimeConflictChoice,
): Promise<{ sessionId: string; field: TrackerField; choice: YummyAnimeConflictChoice }> {
  const previewConflict = preview.plan.conflicts.find(
    (item) => item.animeId === conflict.animeId && item.field === conflict.field,
  );
  if (!previewConflict ||
      !Object.is(previewConflict.localValue, conflict.localValue) ||
      !Object.is(previewConflict.remoteValue, conflict.remoteValue)) {
    throw new Error("Выбранный конфликт отсутствует в текущем предпросмотре.");
  }
  const fresh = await prepareYummyAnimeLibrarySync(repository);
  const currentConflict = fresh.plan.conflicts.find(
    (item) => item.animeId === conflict.animeId && item.field === conflict.field,
  );
  if (!currentConflict ||
      !Object.is(currentConflict.localValue, conflict.localValue) ||
      !Object.is(currentConflict.remoteValue, conflict.remoteValue)) {
    throw new Error("Конфликт изменился после предпросмотра. Обнови сравнение и выбери решение заново.");
  }

  const item = (await repository.getAll()).find((row) => row.anime.id === conflict.animeId);
  if (!item) throw new Error("Тайтл больше не существует в библиотеке.");
  const sources = await repository.getSourceEntries(conflict.animeId);
  const localEntry = sources.find((entry) => entry.source === "local") ?? item.entry;
  const remoteEntry = fresh.remoteByAnimeId.get(conflict.animeId);
  if (!localEntry || !remoteEntry) throw new Error("Не удалось получить обе записи для разрешения конфликта.");
  if (choice === "local" && conflict.field === "progress") {
    throw new Error("Для отправки локального прогресса сначала выбери конкретную серию и озвучку в карточке тайтла.");
  }

  const selectedValue = choice === "local" ? conflict.localValue : conflict.remoteValue;
  const now = new Date().toISOString();
  const resolvedEntry: AnimeListEntry = { ...localEntry, [conflict.field]: selectedValue, updatedAt: now };
  const externalId = item.anime.externalIds.yummyanime;
  if (!externalId) throw new Error("У тайтла отсутствует YummyAnime ID.");
  const change: TrackerChange = {
    animeId: conflict.animeId, externalId, fields: [conflict.field],
    entry: { ...resolvedEntry, source: "yummyanime" },
  };

  const sessionId = "sync-yummyanime-conflict-" + Date.now() + "-" + Math.random().toString(36).slice(2);
  const operation: SyncOperation = {
    id: sessionId + "-0", sessionId, provider: "yummyanime",
    direction: choice === "local" ? "remote" : "local", kind: "update",
    animeId: conflict.animeId, externalId, entry: structuredClone(change.entry),
    anime: structuredClone(item.anime), status: "pending", attempts: 0,
    createdAt: now, updatedAt: now,
  };
  const session: SyncSession = {
    sessionId, provider: "yummyanime", status: "running", startedAt: now,
    operationCount: 1, succeededCount: 0, failedCount: 0, pendingCount: 1,
    unchangedCount: 0, conflictCount: 1, recoveredCount: 0,
  };
  await repository.saveSyncJournal(session, [operation]);

  try {
    if (choice === "local") {
      const result = await writeRemoteFields(change);
      if (result.blocked.length) throw new Error("Это поле нельзя отправить автоматически: " + result.blocked.join(", "));
      if (!result.applied.includes(conflict.field)) throw new Error("Сервис не подтвердил запись выбранного значения.");
    } else {
      await repository.saveSourceEntry({ ...localEntry, [conflict.field]: selectedValue, updatedAt: now });
    }
    const baseline = mergeBaseline(
      change, fresh.baselineByAnimeId.get(conflict.animeId) ?? remoteEntry, [conflict.field], now,
    );
    await repository.saveSourceEntry(baseline);
    await repository.updateSyncOperation(operation.id, { status: "succeeded", attempts: 1 });
    await repository.updateSyncSession(sessionId, {
      status: "succeeded", finishedAt: new Date().toISOString(),
      succeededCount: 1, failedCount: 0, pendingCount: 0,
    });
    return { sessionId, field: conflict.field, choice };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await repository.updateSyncOperation(operation.id, { status: "failed", attempts: 1, error: message });
    await repository.updateSyncSession(sessionId, {
      status: "failed", finishedAt: new Date().toISOString(),
      succeededCount: 0, failedCount: 1, pendingCount: 0, error: message,
    });
    throw error;
  }
}

export function getYummyAnimeSyncFieldLabel(field: TrackerField): string {
  return ({ status: "статус", progress: "прогресс", score: "оценка", favorite: "избранное" })[field];
}
