import type { AnimeIdentity, ServiceId } from "./types.js";
import { getIdentityExternalIds } from "./catalog-identity.js";

export type ExternalIdResolutionStatus = "matched" | "new" | "review";

export interface ExternalIdConflict {
  service: ServiceId;
  incomingId: string;
  existingId: string;
}

export interface ExternalIdResolution {
  status: ExternalIdResolutionStatus;
  matchedAnime: AnimeIdentity | null;
  sharedIds: Array<{ service: ServiceId; id: string }>;
  conflicts: ExternalIdConflict[];
  candidateIds: string[];
  reason: string;
}

export interface ExternalIdResolverOptions {
  /** A caller-supplied, previously confirmed link. Never inferred from a title. */
  confirmedTargetId?: string | null;
}

const SERVICES: ServiceId[] = [
  "myanimelist", "anilist", "shikimori", "anixart", "animego", "yummyanime",
];

function normalizeId(value: string | null | undefined): string | null {
  const normalized = value?.trim();
  return normalized ? normalized : null;
}

function sharedIds(first: AnimeIdentity, second: AnimeIdentity) {
  const matches: Array<{ service: ServiceId; id: string }> = [];
  const firstIds = getIdentityExternalIds(first);
  const secondIds = getIdentityExternalIds(second);
  for (const service of SERVICES) {
    const firstId = normalizeId(firstIds[service]);
    const secondId = normalizeId(secondIds[service]);
    if (firstId && secondId && firstId === secondId) matches.push({ service, id: firstId });
  }
  return matches;
}

function conflicts(first: AnimeIdentity, second: AnimeIdentity): ExternalIdConflict[] {
  const result: ExternalIdConflict[] = [];
  const incomingIds = getIdentityExternalIds(first);
  const existingIds = getIdentityExternalIds(second);
  for (const service of SERVICES) {
    const incomingId = normalizeId(incomingIds[service]);
    const existingId = normalizeId(existingIds[service]);
    if (incomingId && existingId && incomingId !== existingId) {
      result.push({ service, incomingId, existingId });
    }
  }
  return result;
}

/**
 * Resolve identity only from exact, same-provider external IDs or an explicit
 * user-confirmed target. Titles and episode counts are deliberately not keys.
 */
export function resolveExternalId(
  incoming: AnimeIdentity,
  candidates: AnimeIdentity[],
  options: ExternalIdResolverOptions = {},
): ExternalIdResolution {
  if (options.confirmedTargetId) {
    const target = candidates.find((item) => item.id === options.confirmedTargetId);
    if (!target) {
      return {
        status: "review", matchedAnime: null, sharedIds: [], conflicts: [],
        candidateIds: [], reason: "Подтверждённая карточка больше не существует.",
      };
    }
    const mismatches = conflicts(incoming, target);
    if (mismatches.length) {
      return {
        status: "review", matchedAnime: target, sharedIds: sharedIds(incoming, target),
        conflicts: mismatches, candidateIds: [target.id],
        reason: "Подтверждённая связь содержит конфликтующие ID и требует повторной проверки.",
      };
    }
    return {
      status: "matched", matchedAnime: target, sharedIds: sharedIds(incoming, target),
      conflicts: [], candidateIds: [target.id], reason: "Использована явно заданная связь.",
    };
  }

  const matches = candidates
    .map((anime) => ({ anime, shared: sharedIds(incoming, anime) }))
    .filter((item) => item.shared.length > 0);

  if (matches.length === 0) {
    return {
      status: "new", matchedAnime: null, sharedIds: [], conflicts: [],
      candidateIds: [], reason: "Общие точные внешние ID не найдены.",
    };
  }

  if (matches.length > 1) {
    return {
      status: "review", matchedAnime: null, sharedIds: [],
      conflicts: [], candidateIds: matches.map((item) => item.anime.id),
      reason: "Один внешний ID связан с несколькими локальными карточками.",
    };
  }

  const match = matches[0]!;
  const mismatches = conflicts(incoming, match.anime);
  if (mismatches.length) {
    return {
      status: "review", matchedAnime: match.anime, sharedIds: match.shared,
      conflicts: mismatches, candidateIds: [match.anime.id],
      reason: "Найдены общие ID, но другие идентификаторы одного сервиса противоречат друг другу.",
    };
  }

  return {
    status: "matched", matchedAnime: match.anime, sharedIds: match.shared,
    conflicts: [], candidateIds: [match.anime.id],
    reason: "Совпадает точный внешний ID.",
  };
}

/** Return a copy with newly discovered IDs; never overwrite a known ID. */
export function attachResolvedExternalIds(
  target: AnimeIdentity,
  source: AnimeIdentity,
): AnimeIdentity {
  // Legacy records may keep their only provider ID in the primary key
  // (for example "animego:16"). Promote that value into externalIds so every
  // later import, catalogue lookup and sync path sees the same identity.
  const externalIds = { ...getIdentityExternalIds(target) };
  const discoveredIds = getIdentityExternalIds(source);
  for (const service of SERVICES) {
    const current = normalizeId(externalIds[service]);
    const discovered = normalizeId(discoveredIds[service]);
    if (!current && discovered) externalIds[service] = discovered;
  }
  return { ...target, externalIds };
}
