import type { AnimeIdentity, AnimeListEntry, AnimeSnapshotV4 } from "../core/types.js";
import { isSafeAutomaticExactTitleMatch } from "../core/identity-reconciliation.js";
import { mergeAnimeMetadata } from "../core/anime-metadata.js";
import { attachResolvedExternalIds, resolveExternalId } from "../core/external-id-resolver.js";

/**
 * Reconcile a streaming-site account snapshot against the current library.
 * Exact same-provider IDs remain the strongest identity signal. If no ID is
 * shared, a unique exact-title candidate may be reused only when both known
 * year and format agree. Episode totals are not identity evidence. Missing
 * metadata is treated as unknown, while known contradictions and ambiguous
 * candidates never remap automatically.
 */
export function reconcileStreamingAccountSnapshot(
  snapshot: AnimeSnapshotV4,
  existingAnime: AnimeIdentity[],
): AnimeSnapshotV4 {
  const candidateTargets = new Map<string, {
    targetId: string;
    strength: "external-id" | "exact-title";
  }>();
  for (const incoming of snapshot.anime) {
    const resolution = resolveExternalId(incoming, existingAnime);
    if (resolution.status === "matched" && resolution.matchedAnime) {
      candidateTargets.set(incoming.id, {
        targetId: resolution.matchedAnime.id,
        strength: "external-id",
      });
      continue;
    }

    if (resolution.status !== "new") continue;

    const exactTitleMatches = existingAnime.filter((existing) =>
      isSafeAutomaticExactTitleMatch(incoming, existing));
    if (exactTitleMatches.length === 1) {
      candidateTargets.set(incoming.id, {
        targetId: exactTitleMatches[0]!.id,
        strength: "exact-title",
      });
    }
  }

  // A strong external-ID claim wins over a weaker title fallback. If multiple
  // records claim the same target with equally strong evidence, keep them
  // separate rather than guessing which incoming record is canonical.
  const targetClaims = new Map<string, Array<{
    sourceId: string;
    strength: "external-id" | "exact-title";
  }>>();
  for (const [sourceId, candidate] of candidateTargets) {
    const claims = targetClaims.get(candidate.targetId) ?? [];
    claims.push({ sourceId, strength: candidate.strength });
    targetClaims.set(candidate.targetId, claims);
  }

  const remappedIds = new Map<string, string>();
  for (const [targetId, claims] of targetClaims) {
    const externalIdClaims = claims.filter((claim) => claim.strength === "external-id");
    const titleClaims = claims.filter((claim) => claim.strength === "exact-title");
    const selected = externalIdClaims.length === 1
      ? externalIdClaims[0]
      : externalIdClaims.length === 0 && titleClaims.length === 1
        ? titleClaims[0]
        : undefined;
    if (selected) remappedIds.set(selected.sourceId, targetId);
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
      posterSource: existing.posterUrl && isUsablePosterUrl(existing.posterUrl)
        ? existing.posterSource ?? (existing.posterUrl === incoming.posterUrl ? incoming.posterSource ?? null : null)
        : incoming.posterUrl ? incoming.posterSource ?? null : null,
      averageScore: existing.averageScore ?? incoming.averageScore ?? null,
      startDate: existing.startDate ?? incoming.startDate ?? null,
      ...(releaseStatus ? { releaseStatus } : {}),
    } : { ...incoming, id: targetId };
    const previous = animeById.get(targetId);
    if (previous) {
      // Several provider rows can converge on one canonical local ID. Merge
      // the complete metadata payload, not only titles and external IDs, or
      // the later row silently loses scores, credits, tags and provider data.
      animeById.set(targetId, mergeAnimeMetadata(previous, merged, { preferIncoming: false }));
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
