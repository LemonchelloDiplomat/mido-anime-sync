import type { AnimeIdentity, AnimeListEntry, AnimeSnapshotV4 } from "../core/types.js";
import { isSafeAutomaticExactTitleMatch } from "../core/identity-reconciliation.js";
import { mergeAnimeMetadata } from "../core/anime-metadata.js";
import { attachResolvedExternalIds, resolveExternalId } from "../core/external-id-resolver.js";

/**
 * Reconcile a streaming-site account snapshot against the current library.
 * Exact same-provider IDs remain the strongest identity signal. If no ID is
 * shared, a unique exact-title candidate may be reused when corroborated by
 * the same known year and format, or equal positive episode total. Missing metadata is
 * treated as unknown, while known contradictions and ambiguous candidates
 * never remap automatically.
 */
export function reconcileStreamingAccountSnapshot(
  snapshot: AnimeSnapshotV4,
  existingAnime: AnimeIdentity[],
): AnimeSnapshotV4 {
  const candidates = new Map<string, string[]>();
  for (const incoming of snapshot.anime) {
    const resolution = resolveExternalId(incoming, existingAnime);
    if (resolution.status === "matched" && resolution.matchedAnime) {
      candidates.set(incoming.id, [resolution.matchedAnime.id]);
      continue;
    }

    if (resolution.status !== "new") {
      candidates.set(incoming.id, []);
      continue;
    }

    const exactTitleMatches = existingAnime.filter((existing) =>
      isSafeAutomaticExactTitleMatch(incoming, existing));
    candidates.set(
      incoming.id,
      exactTitleMatches.length === 1 ? [exactTitleMatches[0]!.id] : [],
    );
  }

  // One remote record may not claim a local identity already claimed by another
  // remote record in the same import. Keep all such records separate.
  const targetUseCount = new Map<string, number>();
  for (const targets of candidates.values()) {
    if (targets[0]) targetUseCount.set(targets[0], (targetUseCount.get(targets[0]) ?? 0) + 1);
  }

  const remappedIds = new Map<string, string>();
  for (const [sourceId, targets] of candidates) {
    const targetId = targets[0];
    if (targetId && targetUseCount.get(targetId) === 1) remappedIds.set(sourceId, targetId);
  }

  const localById = new Map(existingAnime.map((anime) => [anime.id, anime]));
  const animeById = new Map<string, AnimeIdentity>();
  for (const incoming of snapshot.anime) {
    const targetId = remappedIds.get(incoming.id) ?? incoming.id;
    const existing = localById.get(targetId);
    const format = existing?.format && existing.format !== "UNKNOWN"
      ? existing.format
      : incoming.format ?? existing?.format;
    const releaseStatus = existing?.releaseStatus ?? incoming.releaseStatus;
    const merged: AnimeIdentity = existing ? {
      // Keep the established local record authoritative while filling every
      // missing shared field and unioning provider metadata from the import.
      ...mergeAnimeMetadata(existing, incoming, { preferIncoming: false }),
      id: targetId,
      titles: {
        ...incoming.titles,
        ...existing.titles,
        synonyms: [...new Set([...incoming.titles.synonyms, ...existing.titles.synonyms])],
      },
      externalIds: attachResolvedExternalIds(existing, incoming).externalIds,
      year: existing.year ?? incoming.year ?? null,
      episodes: existing.episodes ?? incoming.episodes ?? null,
      ...(format ? { format } : {}),
      ageRating: existing.ageRating ?? incoming.ageRating ?? null,
      posterUrl: existing.posterUrl && isUsablePosterUrl(existing.posterUrl) ? existing.posterUrl : (incoming.posterUrl ?? null),
      averageScore: existing.averageScore ?? incoming.averageScore ?? null,
      startDate: existing.startDate ?? incoming.startDate ?? null,
      ...(releaseStatus ? { releaseStatus } : {}),
    } : { ...incoming, id: targetId };
    const previous = animeById.get(targetId);
    if (previous) {
      animeById.set(targetId, {
        ...previous,
        externalIds: { ...merged.externalIds, ...previous.externalIds },
        titles: {
          ...merged.titles,
          ...previous.titles,
          synonyms: [...new Set([...merged.titles.synonyms, ...previous.titles.synonyms])],
        },
      });
    } else animeById.set(targetId, merged);
  }

  const remapEntry = (entry: AnimeListEntry): AnimeListEntry => ({
    ...entry,
    animeId: remappedIds.get(entry.animeId) ?? entry.animeId,
  });

  return {
    ...snapshot,
    anime: [...animeById.values()],
    entries: snapshot.entries.map(remapEntry),
    sourceEntries: snapshot.sourceEntries.map(remapEntry),
  };
}

function isUsablePosterUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.pathname.length > 1;
  } catch {
    return false;
  }
}
