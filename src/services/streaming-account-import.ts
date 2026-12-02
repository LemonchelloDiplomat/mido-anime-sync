import type { AnimeIdentity, AnimeListEntry, AnimeSnapshotV4 } from "../core/types.js";
import { mergeAnimeMetadata } from "../core/anime-metadata.js";

const EXACT_EXTERNAL_KEYS: Array<keyof AnimeIdentity["externalIds"]> = [
  "myanimelist",
  "anilist",
  "shikimori",
  "yummyanime",
  "animego",
  "anixart",
];

/**
 * Reconcile a streaming-site account snapshot against the current library.
 * Exact shared external IDs are preferred. Anixart currently omits shared
 * catalog IDs, so it may additionally use a conservative exact-title match
 * guarded by year and episode-count compatibility. Fuzzy title matches are
 * deliberately never used.
 */
function isUsablePosterUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.pathname.length > 1;
  } catch {
    return false;
  }
}

function normalizeTitle(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase()
    .replace(/[’‘'".,!?()[\]{}:;_+\\/-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getTitleKeys(anime: AnimeIdentity): Set<string> {
  return new Set([
    anime.titles.english,
    anime.titles.romaji,
    anime.titles.native,
    ...anime.titles.synonyms,
  ].filter((value): value is string => typeof value === "string")
    .map(normalizeTitle)
    .filter((value) => value.length >= 5));
}

function hasCompatibleAnixartMetadata(incoming: AnimeIdentity, local: AnimeIdentity): boolean {
  if (incoming.year != null && local.year != null && incoming.year !== local.year) return false;
  if (incoming.episodes != null && local.episodes != null && incoming.episodes !== local.episodes) return false;

  // If the release year is missing on either side, require a known matching
  // episode count as a second independent guard against remakes/sequels.
  if (incoming.year == null || local.year == null) {
    return incoming.episodes != null && local.episodes != null &&
      incoming.episodes === local.episodes;
  }
  return true;
}

function findAnixartTitleMatches(incoming: AnimeIdentity, existingAnime: AnimeIdentity[]): AnimeIdentity[] {
  const incomingTitles = getTitleKeys(incoming);
  if (incomingTitles.size === 0) return [];
  return existingAnime.filter((local) => {
    if (!hasCompatibleAnixartMetadata(incoming, local)) return false;
    const localTitles = getTitleKeys(local);
    return [...incomingTitles].some((title) => localTitles.has(title));
  });
}

export function reconcileStreamingAccountSnapshot(
  snapshot: AnimeSnapshotV4,
  existingAnime: AnimeIdentity[],
  provider?: "animego" | "yummyanime" | "anixart",
): AnimeSnapshotV4 {
  const candidates = new Map<string, string[]>();
  for (const incoming of snapshot.anime) {
    const exactMatches = existingAnime.filter((local) =>
      EXACT_EXTERNAL_KEYS.some((key) => {
        const externalId = incoming.externalIds[key];
        return externalId != null && local.externalIds[key] === externalId;
      }),
    );
    const matches = exactMatches.length > 0
      ? exactMatches
      : provider === "anixart" ? findAnixartTitleMatches(incoming, existingAnime) : [];
    candidates.set(incoming.id, matches.length === 1 ? [matches[0]!.id] : []);
  }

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
    const genres = existing?.genres?.length ? existing.genres : incoming.genres;
    const format = existing?.format ?? incoming.format;
    const releaseStatus = existing?.releaseStatus ?? incoming.releaseStatus;
    const merged: AnimeIdentity = existing ? {
      ...mergeAnimeMetadata(incoming, existing),
      id: targetId,
      titles: {
        ...incoming.titles,
        ...existing.titles,
        synonyms: [...new Set([...incoming.titles.synonyms, ...existing.titles.synonyms])],
      },
      externalIds: { ...incoming.externalIds, ...existing.externalIds },
      year: existing.year ?? incoming.year ?? null,
      episodes: existing.episodes ?? incoming.episodes ?? null,
      ...(format ? { format } : {}),
      ...(genres ? { genres } : {}),
      ageRating: existing.ageRating ?? incoming.ageRating ?? null,
      posterUrl: isUsablePosterUrl(existing.posterUrl) ? existing.posterUrl : (incoming.posterUrl ?? null),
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
