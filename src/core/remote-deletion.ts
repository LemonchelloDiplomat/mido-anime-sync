import { getProviderServiceId } from "./provider-capabilities.js";
import type {
  AnimeListEntry,
  AnimeSnapshot,
  SyncDeletionIntent,
  SyncOperation,
  SyncProvider,
} from "./types.js";

export interface RemoteDeletionCandidate {
  intent: SyncDeletionIntent;
  entry: AnimeListEntry;
  entryId?: number;
}

export async function resolvePendingRemoteDeletionIntents(
  intents: SyncDeletionIntent[],
  remoteSnapshot: AnimeSnapshot,
  provider: SyncProvider,
  deleteDeletionIntent: (id: string) => Promise<void>,
): Promise<RemoteDeletionCandidate[]> {
  const providerSource = getProviderServiceId(provider);
  const candidates: RemoteDeletionCandidate[] = [];

  for (const intent of intents) {
    const remoteAnime = remoteSnapshot.anime.find(
      (anime) => anime.externalIds[providerSource] === intent.externalId,
    );
    const remoteEntry = remoteAnime
      ? remoteSnapshot.entries.find((entry) => entry.animeId === remoteAnime.id)
      : undefined;

    // The provider already reflects the requested deletion. Clear the intent
    // without issuing another destructive request.
    if (!remoteAnime || !remoteEntry) {
      await deleteDeletionIntent(intent.id);
      continue;
    }

    const entryId = provider === "anilist"
      ? Number(remoteEntry.sourceMetadata?.anilistEntryId)
      : provider === "shikimori"
        ? Number(remoteEntry.sourceMetadata?.shikimoriRateId)
        : undefined;
    if (provider !== "mal" && (!Number.isSafeInteger(entryId) || entryId! <= 0)) {
      throw new Error("Не удалось определить ID записи удалённого сервиса для безопасного удаления. Запрос сохранён, ничего не удалено.");
    }

    candidates.push({
      intent,
      entry: { ...remoteEntry, animeId: intent.animeId, source: providerSource },
      ...(entryId !== undefined ? { entryId } : {}),
    });
  }

  return candidates;
}

export async function executeRemoteDeletions(
  provider: SyncProvider,
  candidates: RemoteDeletionCandidate[],
  operations: SyncOperation[],
  dependencies: {
    deleteAccountEntry: (
      provider: SyncProvider,
      input: { externalId: string; entryId?: number },
    ) => Promise<{ ok: boolean }>;
    deleteDeletionIntent: (id: string) => Promise<void>;
    updateSyncOperation: (
      id: string,
      update: Partial<SyncOperation>,
    ) => Promise<void>;
  },
): Promise<{ succeeded: number; deleted: number; failures: string[]; succeededIntentIds: string[] }> {
  let succeeded = 0;
  let deleted = 0;
  const failures: string[] = [];
  const succeededIntentIds: string[] = [];

  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]!;
    const operation = operations[index]!;
    await dependencies.updateSyncOperation(operation.id, {
      status: "in_progress",
      attempts: operation.attempts + 1,
    });

    try {
      await dependencies.deleteAccountEntry(provider, {
        externalId: candidate.intent.externalId,
        ...(candidate.entryId !== undefined ? { entryId: candidate.entryId } : {}),
      });
      await dependencies.deleteDeletionIntent(candidate.intent.id);
      await dependencies.updateSyncOperation(operation.id, { status: "succeeded" });
      succeeded += 1;
      deleted += 1;
      succeededIntentIds.push(candidate.intent.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : "ошибка удаления";
      await dependencies.updateSyncOperation(operation.id, {
        status: "failed",
        error: message,
      });
      failures.push(
        (candidate.intent.anime.titles.english ||
          candidate.intent.anime.titles.romaji ||
          candidate.intent.animeId) +
        " (удаление на сервисе: " + message + ")",
      );
    }
  }

  return { succeeded, deleted, failures, succeededIntentIds };
}
