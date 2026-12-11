import type { AnimeIdentity, ServiceId } from "./types.js";

const IDENTITY_PROVIDERS: readonly ServiceId[] = [
  "myanimelist",
  "anilist",
  "shikimori",
  "animego",
  "yummyanime",
  "anixart",
];

/**
 * Returns true only when two records have a shared, non-conflicting identity.
 * A matching ID from one provider is not enough when another provider already
 * points both records at different catalogue entries.
 */
export function shareAnimeIdentity(left: AnimeIdentity, right: AnimeIdentity): boolean {
  if (left.id === right.id) return true;

  let hasSharedExternalId = false;
  for (const provider of IDENTITY_PROVIDERS) {
    const leftId = left.externalIds[provider]?.trim();
    const rightId = right.externalIds[provider]?.trim();
    if (!leftId || !rightId) continue;
    if (leftId !== rightId) return false;
    hasSharedExternalId = true;
  }

  return hasSharedExternalId;
}
