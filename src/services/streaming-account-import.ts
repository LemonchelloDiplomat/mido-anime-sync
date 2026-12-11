import type { AnimeIdentity, AnimeSnapshotV4, ServiceId } from "../core/types.js";
import { buildProviderImportBatch } from "./provider-import-pipeline.js";

/**
 * Compatibility facade for the streaming account import call sites.
 * The shared import pipeline now owns provider validation, exact identity
 * linking, safe title fallback, ambiguity warnings and unknown-field coverage.
 */
export function reconcileStreamingAccountSnapshot(
  snapshot: AnimeSnapshotV4,
  existingAnime: AnimeIdentity[],
): AnimeSnapshotV4 {
  const rows = snapshot.sourceEntries.length > 0 ? snapshot.sourceEntries : snapshot.entries;
  if (rows.length === 0) return structuredClone(snapshot);

  const providers = new Set(rows.map((entry) => entry.source));
  if (providers.size !== 1 || providers.has("local")) {
    throw new Error("Streaming account snapshot must contain entries from exactly one external provider.");
  }
  const provider = [...providers][0] as ServiceId;
  const identities = new Map(snapshot.anime.map((anime) => [anime.id, anime]));
  const importRows = rows.map((entry) => {
    const anime = identities.get(entry.animeId);
    if (!anime) throw new Error("Streaming account entry references a missing anime: " + entry.animeId);
    return { anime, entry };
  });
  const batch = buildProviderImportBatch(provider, importRows, existingAnime, snapshot.exportedAt);
  return { ...batch.snapshot, entries: batch.snapshot.sourceEntries };
}
