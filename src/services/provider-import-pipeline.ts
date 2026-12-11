import type { AnimeIdentity, AnimeListEntry, AnimeSnapshotV4, ServiceId } from "../core/types.js";
import { isSafeAutomaticExactTitleMatch } from "../core/identity-reconciliation.js";
import { mergeAnimeMetadata } from "../core/anime-metadata.js";
import { attachResolvedExternalIds, resolveExternalId } from "../core/external-id-resolver.js";
import { providerFieldSupports } from "../core/adapter-capabilities-v2.js";

export interface ProviderImportRow {
  anime: AnimeIdentity;
  entry: AnimeListEntry;
}

export interface ProviderImportAdapter<TPayload = unknown> {
  readonly provider: ServiceId;
  fetch(signal?: AbortSignal): Promise<TPayload>;
  parse(payload: TPayload, signal?: AbortSignal): Promise<readonly ProviderImportRow[]> | readonly ProviderImportRow[];
}

export type ProviderImportField = "status" | "progress" | "score" | "favorite";

export interface ProviderImportWarning {
  code: "identity-review" | "ambiguous-title" | "invalid-row";
  externalId: string;
  message: string;
  candidateIds: string[];
}

export interface ProviderImportBatch {
  provider: ServiceId;
  fetchedAt: string;
  snapshot: AnimeSnapshotV4;
  warnings: ProviderImportWarning[];
  fieldCoverage: Record<ProviderImportField, { known: number; unknown: number }>;
  summary: { received: number; accepted: number; linkedById: number; linkedBySafeTitle: number; newRecords: number };
}

function hasExternalId(anime: AnimeIdentity, provider: ServiceId): string | null {
  const value = anime.externalIds[provider]?.trim();
  return value || null;
}

function isRootOnlyPoster(url: string | null | undefined): boolean {
  if (!url) return true;
  try {
    const parsed = new URL(url);
    return parsed.pathname === "/" && !parsed.search && !parsed.hash;
  } catch {
    return false;
  }
}

function fieldKnown(provider: ServiceId, entry: AnimeListEntry, field: ProviderImportField): boolean {
  if (!providerFieldSupports(provider, field, "read")) return false;
  const key = field + "Known";
  return entry.sourceMetadata?.[key] !== false;
}

/**
 * Canonical import boundary shared by account and file adapters.
 * It validates provider ownership, rejects duplicate provider IDs, links only
 * exact IDs or a unique safe exact-title/year/format match, and leaves
 * ambiguous identity candidates separate for manual review.
 */
export function buildProviderImportBatch(
  provider: ServiceId,
  rows: readonly ProviderImportRow[],
  existingAnime: readonly AnimeIdentity[],
  fetchedAt = new Date().toISOString(),
): ProviderImportBatch {
  if (!Number.isFinite(Date.parse(fetchedAt))) throw new Error("Provider import timestamp is invalid.");

  const existingById = new Map(existingAnime.map((anime) => [anime.id, anime]));
  const seenExternalIds = new Set<string>();
  const seenIncomingAnimeIds = new Set<string>();
  const claimedTargetIds = new Map<string, string>();
  const animeById = new Map<string, AnimeIdentity>();
  const sourceEntries: AnimeListEntry[] = [];
  const warnings: ProviderImportWarning[] = [];
  const fieldCoverage: ProviderImportBatch["fieldCoverage"] = {
    status: { known: 0, unknown: 0 },
    progress: { known: 0, unknown: 0 },
    score: { known: 0, unknown: 0 },
    favorite: { known: 0, unknown: 0 },
  };
  let linkedById = 0;
  let linkedBySafeTitle = 0;
  let newRecords = 0;

  for (const row of rows) {
    const externalId = row?.anime ? hasExternalId(row.anime, provider) : null;
    if (!row || !row.anime || !row.entry || !externalId ||
        row.entry.source !== provider || row.entry.animeId !== row.anime.id) {
      warnings.push({
        code: "invalid-row",
        externalId: externalId ?? "",
        message: "Запись не содержит согласованный внешний ID и источник провайдера.",
        candidateIds: [],
      });
      continue;
    }
    if (seenExternalIds.has(externalId) || seenIncomingAnimeIds.has(row.anime.id)) {
      throw new Error("Provider import contains duplicate identity: " + provider + ":" + externalId);
    }
    seenExternalIds.add(externalId);
    seenIncomingAnimeIds.add(row.anime.id);

    const resolution = resolveExternalId(row.anime, [...existingAnime]);
    let target = resolution.status === "matched" ? resolution.matchedAnime : null;
    let linkKind: "id" | "safe-title" | null = target ? "id" : null;

    if (resolution.status === "review") {
      warnings.push({
        code: "identity-review",
        externalId,
        message: resolution.reason,
        candidateIds: resolution.candidateIds,
      });
    } else if (resolution.status === "new") {
      const titleMatches = existingAnime.filter((candidate) =>
        isSafeAutomaticExactTitleMatch(row.anime, candidate),
      );
      if (titleMatches.length === 1) {
        target = titleMatches[0]!;
        linkKind = "safe-title";
      } else if (titleMatches.length > 1) {
        warnings.push({
          code: "ambiguous-title",
          externalId,
          message: "Найдено несколько безопасных совпадений по названию, году и формату.",
          candidateIds: titleMatches.map((candidate) => candidate.id),
        });
      }
    }

    if (target && claimedTargetIds.has(target.id)) {
      warnings.push({
        code: "identity-review",
        externalId,
        message: "Несколько записей провайдера претендуют на одну локальную карточку. Автоматическая связь отменена.",
        candidateIds: [target.id],
      });
      target = null;
      linkKind = null;
    }

    const targetId = target?.id ?? row.anime.id;
    if (target) claimedTargetIds.set(target.id, row.anime.id);
    const previous = target ?? animeById.get(targetId) ?? existingById.get(targetId);
    const identity = previous
      ? {
          ...mergeAnimeMetadata(previous, row.anime, { preferIncoming: false }),
          id: targetId,
          ...(isRootOnlyPoster(previous.posterUrl) && row.anime.posterUrl && !isRootOnlyPoster(row.anime.posterUrl)
            ? { posterUrl: row.anime.posterUrl }
            : {}),
          externalIds: attachResolvedExternalIds(previous, row.anime).externalIds,
        }
      : { ...structuredClone(row.anime), id: targetId };
    animeById.set(targetId, identity);
    sourceEntries.push({ ...structuredClone(row.entry), animeId: targetId, source: provider });

    if (linkKind === "id") linkedById++;
    else if (linkKind === "safe-title") linkedBySafeTitle++;
    else newRecords++;

    for (const field of Object.keys(fieldCoverage) as ProviderImportField[]) {
      fieldCoverage[field][fieldKnown(provider, row.entry, field) ? "known" : "unknown"]++;
    }
  }

  const snapshot: AnimeSnapshotV4 = {
    schemaVersion: 4,
    exportedAt: fetchedAt,
    anime: [...animeById.values()],
    entries: [],
    sourceEntries,
    conflictResolutions: [],
    animeRelations: [],
  };

  return {
    provider,
    fetchedAt,
    snapshot,
    warnings,
    fieldCoverage,
    summary: {
      received: rows.length,
      accepted: sourceEntries.length,
      linkedById,
      linkedBySafeTitle,
      newRecords,
    },
  };
}

/** Executes the common Fetch → Parse → Validate → Resolve pipeline. */
export async function fetchProviderImportBatch<TPayload>(
  adapter: ProviderImportAdapter<TPayload>,
  existingAnime: readonly AnimeIdentity[],
  options: { signal?: AbortSignal; now?: () => string } = {},
): Promise<ProviderImportBatch> {
  if (options.signal?.aborted) throw new DOMException("Import cancelled.", "AbortError");
  const payload = await adapter.fetch(options.signal);
  if (options.signal?.aborted) throw new DOMException("Import cancelled.", "AbortError");
  const rows = await adapter.parse(payload, options.signal);
  if (options.signal?.aborted) throw new DOMException("Import cancelled.", "AbortError");
  return buildProviderImportBatch(
    adapter.provider,
    rows,
    existingAnime,
    (options.now ?? (() => new Date().toISOString()))(),
  );
}
