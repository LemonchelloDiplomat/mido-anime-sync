import type { AnimeIdentity, ServiceId } from "./types.js";

/**
 * Checks whether two catalogue records share the same Mido identity or an
 * explicitly matching external ID from the same provider.
 *
 * IDs are never compared across providers: an AniList ID must not accidentally
 * match an AnimeGO ID with the same digits.
 */
export function sharesAnimeIdentity(
  candidate: Pick<AnimeIdentity, "id" | "externalIds">,
  existing: Pick<AnimeIdentity, "id" | "externalIds">,
): boolean {
  if (candidate.id && candidate.id === existing.id) return true;

  return Object.entries(candidate.externalIds).some(([provider, externalId]) => {
    const normalizedId = externalId?.trim();
    if (!normalizedId) return false;
    return existing.externalIds[provider as ServiceId]?.trim() === normalizedId;
  });
}
