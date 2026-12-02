import type { AnimeIdentity, AnimeListEntry, SyncOperation, SyncSession } from "../core/types.js";
import type { BrowserAnimeRepository } from "../storage/browser-repository.js";
import { normalizeYummyLists, yummyTrackerApi } from "./streaming-tracker-api.js";
import type { TrackerChange, TrackerConflict, TrackerField, TrackerSyncPlan } from "./streaming-tracker-sync.js";
import { createStreamingTrackerSyncPlan } from "./streaming-tracker-sync.js";
import { fetchYummyAnimeHistory, syncYummyAnimeProgress, updateYummyAnimeRating } from "./yummyanime-api.js";
import { mergeYummyAccountEntries } from "./yummyanime.js";

type Repository = Pick<BrowserAnimeRepository,
  "getAll" | "getSourceEntries" | "saveEntry" | "saveSourceEntry" | "saveSyncJournal" | "updateSyncOperation" | "updateSyncSession" | "updateAnimeMetadata"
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
  autoLinkedCount?: number;
  unlinkedLocalCount?: number;
}

export interface YummyAnimeLibrarySyncResult {
  sessionId: string;
  succeeded: number;
  failed: number;
  blockedProgress: number;
  conflicts: number;
  unchanged: number;
  unmatchedLocal: number;
  unmatchedRemote: number;
}

const STATUS_TO_LIST_ID: Partial<Record<AnimeListEntry["status"], number>> = {
  WATCHING: 0,
  PLANNING: 1,
  COMPLETED: 2,
  DROPPED: 3,
  ON_HOLD: 5,
};

export async function prepareYummyAnimeLibrarySync(
  repository: Repository,
): Promise<YummyAnimeLibrarySyncPreview> {
  const [items, payload, historyResult] = await Promise.all([
    repository.getAll(),
    yummyTrackerApi.lists(),
    // History is an additional progress source. Its failure must not block
    // status, score and favorite synchronization from the account lists.
    fetchYummyAnimeHistory(100000, 0).then(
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
  const normalized = normalizeYummyLists(payload);
  const mergedEntries = mergeYummyAccountEntries(normalized.map((item) => item.entry), historySnapshot);
  const listAnimeById = new Map(normalized.map((item) => [item.anime.id, item.anime]));
  const historyAnimeById = new Map(historySnapshot.anime.map((item) => [item.id, item]));
  const normalizedByExternalId = new Map(normalized.map((item) => [item.anime.externalIds.yummyanime ?? "", item]));

  const localByExternalId = new Map<string, AnimeIdentity>();
  const duplicateIds = new Set<string>();
  for (const item of localRecords) {
    const id = item.anime.externalIds.yummyanime;
    if (!id) continue;
    if (localByExternalId.has(id)) duplicateIds.add(id);
    localByExternalId.set(id, item.anime);
  }
  if (duplicateIds.size) {
    throw new Error("В библиотеке найдены повторяющиеся YummyAnime ID: " + [...duplicateIds].join(", ") + ".");
  }

  // YummyAnime exposes MAL and Shikimori IDs in remote_ids. Use any shared
  // provider ID as a crosswalk, but only when it identifies one local record
  // and none of the other shared IDs contradict that record.
  const localBySharedId = new Map<string, Set<string>>();
  for (const item of localRecords) {
    for (const [provider, value] of Object.entries(item.anime.externalIds)) {
      if (provider === "yummyanime" || !value) continue;
      const key = provider + ":" + value;
      const ids = localBySharedId.get(key) ?? new Set<string>();
      ids.add(item.anime.id);
      localBySharedId.set(key, ids);
    }
  }
  const remoteIdsSeen = new Set<string>();
  const remoteSharedIdCounts = new Map<string, number>();
  for (const remoteItem of normalized) {
    for (const [provider, value] of Object.entries(remoteItem.anime.externalIds)) {
      if (provider === "yummyanime" || !value) continue;
      const key = provider + ":" + value;
      remoteSharedIdCounts.set(key, (remoteSharedIdCounts.get(key) ?? 0) + 1);
    }
  }
  const claimedLocalIds = new Set(
    localRecords.filter((item) => Boolean(item.anime.externalIds.yummyanime)).map((item) => item.anime.id),
  );
  let autoLinkedCount = 0;
  for (const remoteItem of normalized) {
    const externalId = remoteItem.anime.externalIds.yummyanime;
    if (!externalId) continue;
    if (remoteIdsSeen.has(externalId)) throw new Error("YummyAnime вернул повторяющийся ID: " + externalId + ".");
    remoteIdsSeen.add(externalId);

    const direct = localRecords.filter((item) => item.anime.externalIds.yummyanime === externalId);
    if (direct.length > 1) throw new Error("YummyAnime ID " + externalId + " уже связан с несколькими локальными тайтлами.");
    let target = direct[0];
    if (!target) {
      const candidates = new Set<string>();
      let ambiguous = false;
      let foundSharedId = false;
      for (const [provider, value] of Object.entries(remoteItem.anime.externalIds)) {
        if (provider === "yummyanime" || !value) continue;
        const key = provider + ":" + value;
        const matches = localBySharedId.get(key);
        if (!matches?.size) continue;
        foundSharedId = true;
        if (matches.size !== 1 || remoteSharedIdCounts.get(key) !== 1) ambiguous = true;
        for (const id of matches) candidates.add(id);
      }
      if (foundSharedId && !ambiguous && candidates.size === 1) {
        const candidateId = [...candidates][0]!;
        const candidate = localRecords.find((item) => item.anime.id === candidateId);
        const hasContradictoryId = candidate && Object.entries(remoteItem.anime.externalIds).some(([provider, value]) => {
          if (provider === "yummyanime" || !value) return false;
          const localValue = candidate.anime.externalIds[provider as keyof typeof candidate.anime.externalIds];
          return Boolean(localValue && localValue !== value);
        });
        if (candidate && !hasContradictoryId && !claimedLocalIds.has(candidateId)) target = candidate;
      }
    }

    if (target) {
      const mergedExternalIds = { ...target.anime.externalIds };
      for (const [provider, value] of Object.entries(remoteItem.anime.externalIds)) {
        if (value && !mergedExternalIds[provider as keyof typeof mergedExternalIds]) {
          (mergedExternalIds as Record<string, string>)[provider] = value;
        }
      }
      mergedExternalIds.yummyanime = externalId;
      const linkedIdentity: AnimeIdentity = { ...target.anime, externalIds: mergedExternalIds };
      if (JSON.stringify(linkedIdentity.externalIds) !== JSON.stringify(target.anime.externalIds)) {
        await repository.updateAnimeMetadata(target.anime.id, linkedIdentity);
        target.anime = linkedIdentity;
        autoLinkedCount++;
      }
      localByExternalId.set(externalId, target.anime);
      claimedLocalIds.add(target.anime.id);
    }
  }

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
    const identity = localAnime ? { ...localAnime, externalIds: { ...localAnime.externalIds, yummyanime: externalId } } : sourceAnime;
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
    autoLinkedCount,
    unlinkedLocalCount: localRecords.filter((item) => Boolean(item.entry) && !item.anime.externalIds.yummyanime).length,
  };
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
      const score = change.entry.score === null || change.entry.score === 0
        ? null
        : Math.max(1, Math.min(10, Math.round(change.entry.score / 10)));
      await updateYummyAnimeRating(change.externalId, score);
      applied.push(field);
    } else if (field === "favorite") {
      await yummyTrackerApi.setFavorite(change.externalId, change.entry.favorite);
      applied.push(field);
    } else if (field === "progress") {
      // Progress is a count of watched episodes, not a video ID or playback
      // position. The server resolves the target count to real video IDs and
      // verifies the result against /video/watch-history.
      await syncYummyAnimeProgress(change.externalId, change.entry.progress);
      applied.push(field);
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
    unmatchedLocalCount: preview.plan.unmatchedLocal.length + (preview.unlinkedLocalCount ?? 0),
    unmatchedRemoteCount: preview.plan.unmatchedRemote.length,
  };
  await repository.saveSyncJournal(session, operations);

  let succeeded = 0;
  let failed = 0;
  let blockedProgress = 0;
  let operationIndex = 0;

  for (const change of preview.plan.localUpdates) {
    const operation = operations[operationIndex++]!;
    try {
      const now = new Date().toISOString();
      // A local update must change the canonical library entry as well as the
      // provider baseline. Previously only the baseline was persisted, so the
      // preview could claim an import succeeded while the visible library stayed stale.
      await repository.saveEntry({ ...change.entry, animeId: change.animeId, source: "local", updatedAt: now });
      const baseline = mergeBaseline(change, preview.baselineByAnimeId.get(change.animeId) ?? preview.remoteByAnimeId.get(change.animeId), change.fields, now);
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
    unmatchedLocal: preview.plan.unmatchedLocal.length + (preview.unlinkedLocalCount ?? 0),
    unmatchedRemote: preview.plan.unmatchedRemote.length,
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
