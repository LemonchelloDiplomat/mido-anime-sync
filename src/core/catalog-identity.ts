import type { AnimeIdentity, ServiceId } from "./types.js";

const PROVIDER_ID_PREFIXES: Record<string, ServiceId> = {
  mal: "myanimelist",
  myanimelist: "myanimelist",
  anilist: "anilist",
  shikimori: "shikimori",
  anixart: "anixart",
  animego: "animego",
  yummyanime: "yummyanime",
};

/** Returns true when the primary key itself is a recognized provider ID. */
export function isProviderKeyedIdentity(
  anime: Pick<AnimeIdentity, "id">,
): boolean {
  const match = /^([a-z]+):(.+)$/.exec(anime.id.trim());
  return Boolean(match?.[1] && PROVIDER_ID_PREFIXES[match[1]] && match[2]?.trim());
}

/**
 * Legacy imports sometimes used "provider:id" as the primary key instead of
 * storing that identifier in externalIds. Treat that prefix as an external ID
 * during identity resolution, without changing the stored record.
 */
export function getIdentityExternalIds(
  anime: Pick<AnimeIdentity, "id" | "externalIds">,
): Partial<Record<ServiceId, string>> {
  const result: Partial<Record<ServiceId, string>> = {};
  for (const [service, rawId] of Object.entries(anime.externalIds ?? {})) {
    const id = rawId?.trim();
    if (id) result[service as ServiceId] = id;
  }

  const match = /^([a-z]+):(.+)$/.exec(anime.id.trim());
  const prefixedService = match?.[1] ? PROVIDER_ID_PREFIXES[match[1]] : undefined;
  const prefixedId = match?.[2]?.trim();
  if (prefixedService && prefixedId) {
    const existing = result[prefixedService];
    if (!existing) result[prefixedService] = prefixedId;
  }

  return result;
}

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

  const candidateIds = getIdentityExternalIds(candidate);
  const existingIds = getIdentityExternalIds(existing);
  return Object.entries(candidateIds).some(([provider, externalId]) => {
    const normalizedId = externalId?.trim();
    if (!normalizedId) return false;
    return existingIds[provider as ServiceId]?.trim() === normalizedId;
  });
}
