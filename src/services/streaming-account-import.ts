import type { AnimeIdentity, AnimeListEntry, AnimeSnapshotV4, ServiceId } from "../core/types.js";
import { getAnimeSeasonEvidence, normalizeAnimeTitle } from "../core/matching.js";
import { mergeAnimeMetadata } from "../core/anime-metadata.js";
import { attachResolvedExternalIds, resolveExternalId } from "../core/external-id-resolver.js";

/**
 * Title fallback is intentionally stricter than catalogue search:
 * it is used only during account import, when both records share an exact
 * normalized title and a known matching release year. Fuzzy title matches
 * are never enough to merge user data automatically.
 */
function hasExactSharedTitle(first: AnimeIdentity, second: AnimeIdentity): boolean {
  const titles = (anime: AnimeIdentity) => new Set([
    anime.titles.english,
    anime.titles.romaji,
    anime.titles.native,
    ...anime.titles.synonyms,
  ].filter((value): value is string => Boolean(value?.trim()))
    .map(normalizeAnimeTitle)
    .filter(Boolean));

  const firstTitles = titles(first);
  return [...titles(second)].some((title) => firstTitles.has(title));
}

function hasExternalIdConflict(first: AnimeIdentity, second: AnimeIdentity): boolean {
  const services: ServiceId[] = [
    "myanimelist", "anilist", "shikimori", "anixart", "animego", "yummyanime",
  ];
  return services.some((service) => {
    const firstId = first.externalIds[service]?.trim();
    const secondId = second.externalIds[service]?.trim();
    return Boolean(firstId && secondId && firstId !== secondId);
  });
}

function isSafeExactTitleImportMatch(incoming: AnimeIdentity, existing: AnimeIdentity): boolean {
  // A year is required on both sides. This avoids collapsing unrelated works
  // that happen to share a short or generic title.
  if (incoming.year == null || existing.year == null || incoming.year !== existing.year) return false;
  if (!hasExactSharedTitle(incoming, existing)) return false;
  if (hasExternalIdConflict(incoming, existing)) return false;

  if (incoming.format && existing.format &&
      incoming.format !== "UNKNOWN" && existing.format !== "UNKNOWN" &&
      incoming.format !== existing.format) return false;

  return !getAnimeSeasonEvidence(incoming, existing).conflict;
}

/**
 * Reconcile a streaming-site account snapshot against the current library.
 * Exact same-provider IDs remain the strongest identity signal. If no ID is
 * shared, a single exact-title + matching-year candidate may be reused.
 * Fuzzy matches and ambiguous title matches never remap automatically.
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
      isSafeExactTitleImportMatch(incoming, existing));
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
