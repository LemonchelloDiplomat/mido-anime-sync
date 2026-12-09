import type { AnimeIdentity, AnimeSourceEntry, AnimeListEntry, ServiceId } from "../core/types.js";
import { normalizeAnimeTitle, getAnimeSeasonEvidence } from "../core/matching.js";

export type DuplicateAuditPair = {
  firstId: string;
  secondId: string;
  sharedTitles: string[];
  sharedExternalIds: Array<{ service: ServiceId; id: string }>;
  conflicts: string[];
};

export type DuplicateAuditGroup = {
  id: string;
  animeIds: string[];
  pairs: DuplicateAuditPair[];
  sharedTitles: string[];
  sharedExternalIds: Array<{ service: ServiceId; id: string }>;
  classification: "title-and-id" | "exact-title" | "external-id";
};

export type DuplicateAuditResult = {
  createdAt: string;
  databaseName: string;
  databaseVersion: number;
  animeCount: number;
  sourceEntryCount: number;
  legacyEntryCount: number;
  groups: DuplicateAuditGroup[];
  exactTitlePairs: number;
  externalIdPairs: number;
  recordsInGroups: number;
  orphanSourceEntries: number;
  logs: Array<{ time: string; level: "info" | "warn"; message: string; details?: unknown }>;
  records: Array<{
    id: string;
    title: string;
    titles: string[];
    year: number | null;
    format: string | null;
    episodes: number | null;
    externalIds: Partial<Record<ServiceId, string>>;
    sourceEntries: AnimeSourceEntry[];
    legacyEntry?: AnimeListEntry;
  }>;
};

function titleVariants(anime: AnimeIdentity): string[] {
  return [...new Set([
    anime.titles?.english,
    anime.titles?.romaji,
    anime.titles?.native,
    ...(anime.titles?.synonyms ?? []),
  ].filter((value): value is string => typeof value === "string" && value.trim().length > 0))];
}

function displayTitle(anime: AnimeIdentity): string {
  return anime.titles?.english || anime.titles?.romaji || anime.titles?.native || anime.id;
}

function pairKey(first: string, second: string): string {
  return [first, second].sort().join("\u0000");
}

function getIdentityConflicts(first: AnimeIdentity, second: AnimeIdentity): string[] {
  const conflicts: string[] = [];
  const firstYear = first.year ?? first.seasonYear ?? null;
  const secondYear = second.year ?? second.seasonYear ?? null;
  if (firstYear != null && secondYear != null && firstYear !== secondYear) {
    conflicts.push(`Разные годы: ${firstYear} / ${secondYear}`);
  }
  if (first.format && first.format !== "UNKNOWN" && second.format &&
      second.format !== "UNKNOWN" && first.format !== second.format) {
    conflicts.push(`Разные форматы: ${first.format} / ${second.format}`);
  }
  const season = getAnimeSeasonEvidence(first, second);
  if (season.partConflict) conflicts.push("Возможный конфликт номеров частей");
  else if (season.conflict) conflicts.push("Возможный конфликт номеров сезонов");
  if (season.ambiguous) conflicts.push("Неоднозначные маркеры сезона");
  for (const service of Object.keys({
    ...first.externalIds,
    ...second.externalIds,
  }) as ServiceId[]) {
    const firstId = first.externalIds[service]?.trim();
    const secondId = second.externalIds[service]?.trim();
    if (firstId && secondId && firstId !== secondId) {
      conflicts.push(`Разные внешние ID ${service}: ${firstId} / ${secondId}`);
    }
  }
  return conflicts;
}

export function auditLocalDuplicates(input: {
  anime: AnimeIdentity[];
  sourceEntries: AnimeSourceEntry[];
  legacyEntries: AnimeListEntry[];
  databaseName: string;
  databaseVersion: number;
  elapsedMs?: number;
}): DuplicateAuditResult {
  const auditStartedAt = Date.now();
  const startedAt = new Date().toISOString();
  const byId = new Map(input.anime.map((item) => [item.id, item]));
  const sourceEntriesById = new Map<string, AnimeSourceEntry[]>();
  for (const entry of input.sourceEntries) {
    const bucket = sourceEntriesById.get(entry.animeId) ?? [];
    bucket.push(entry);
    sourceEntriesById.set(entry.animeId, bucket);
  }
  const legacyEntriesById = new Map(input.legacyEntries.map((entry) => [entry.animeId, entry]));

  const titleIndex = new Map<string, Map<string, string[]>>();
  const idIndex = new Map<string, Map<string, string>>();
  const pairEvidence = new Map<string, {
    firstId: string;
    secondId: string;
    sharedTitles: Set<string>;
    sharedExternalIds: Map<string, { service: ServiceId; id: string }>;
  }>();

  const getPair = (firstId: string, secondId: string) => {
    const key = pairKey(firstId, secondId);
    const existing = pairEvidence.get(key);
    if (existing) return existing;
    const sortedIds = [firstId, secondId].sort();
    const pair = {
      firstId: sortedIds[0] ?? firstId,
      secondId: sortedIds[1] ?? secondId,
      sharedTitles: new Set<string>(),
      sharedExternalIds: new Map<string, { service: ServiceId; id: string }>(),
    };
    pairEvidence.set(key, pair);
    return pair;
  };

  for (const item of input.anime) {
    const normalizedVariants = new Map<string, string>();
    for (const original of titleVariants(item)) {
      const normalized = normalizeAnimeTitle(original);
      if (normalized.length >= 2 && !normalizedVariants.has(normalized)) {
        normalizedVariants.set(normalized, original);
      }
    }
    for (const [normalized, original] of normalizedVariants) {
      const bucket = titleIndex.get(normalized) ?? new Map<string, string[]>();
      bucket.set(item.id, [...(bucket.get(item.id) ?? []), original]);
      titleIndex.set(normalized, bucket);
    }

    for (const [service, rawId] of Object.entries(item.externalIds ?? {})) {
      const externalId = rawId?.trim();
      if (!externalId) continue;
      const indexKey = `${service.toLowerCase()}\u0000${externalId}`;
      const bucket = idIndex.get(indexKey) ?? new Map<string, string>();
      bucket.set(item.id, externalId);
      idIndex.set(indexKey, bucket);
    }
  }

  let exactTitlePairs = 0;
  for (const [normalized, bucket] of titleIndex) {
    const ids = [...bucket.keys()];
    if (ids.length < 2) continue;
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const firstId = ids[i]!;
        const secondId = ids[j]!;
        const pair = getPair(firstId, secondId);
        pair.sharedTitles.add(normalized);
        exactTitlePairs += 1;
      }
    }
  }

  let externalIdPairs = 0;
  for (const [indexKey, bucket] of idIndex) {
    const ids = [...bucket.keys()];
    if (ids.length < 2) continue;
    const separator = indexKey.indexOf("\u0000");
    const service = indexKey.slice(0, separator) as ServiceId;
    const externalId = indexKey.slice(separator + 1);
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const pair = getPair(ids[i]!, ids[j]!);
        pair.sharedExternalIds.set(`${service}:${externalId}`, { service, id: externalId });
        externalIdPairs += 1;
      }
    }
  }

  // Connected components keep overlapping aliases together without comparing
  // every possible pair in the library. Complexity is close to O(records + matches).
  const parent = new Map<string, string>(input.anime.map((item) => [item.id, item.id]));
  const find = (id: string): string => {
    const current = parent.get(id) ?? id;
    if (current === id) return id;
    const root = find(current);
    parent.set(id, root);
    return root;
  };
  const union = (first: string, second: string) => {
    const a = find(first);
    const b = find(second);
    if (a !== b) parent.set(b, a);
  };
  for (const pair of pairEvidence.values()) union(pair.firstId, pair.secondId);

  const componentIds = new Map<string, Set<string>>();
  for (const pair of pairEvidence.values()) {
    const root = find(pair.firstId);
    const ids = componentIds.get(root) ?? new Set<string>([pair.firstId]);
    ids.add(pair.secondId);
    componentIds.set(root, ids);
  }

  const groups: DuplicateAuditGroup[] = [];
  for (const [root, idsSet] of componentIds) {
    const animeIds = [...idsSet].sort((a, b) =>
      displayTitle(byId.get(a)!).localeCompare(displayTitle(byId.get(b)!)),
    );
    const pairs = [...pairEvidence.values()]
      .filter((pair) => find(pair.firstId) === root)
      .map((pair) => {
        const first = byId.get(pair.firstId)!;
        const second = byId.get(pair.secondId)!;
        return {
          firstId: pair.firstId,
          secondId: pair.secondId,
          sharedTitles: [...pair.sharedTitles].sort(),
          sharedExternalIds: [...pair.sharedExternalIds.values()],
          conflicts: getIdentityConflicts(first, second),
        };
      });
    const sharedTitles = [...new Set(pairs.flatMap((pair) => pair.sharedTitles))].sort();
    const sharedExternalIds = [...new Map(
      pairs.flatMap((pair) => pair.sharedExternalIds).map((item) => [`${item.service}:${item.id}`, item]),
    ).values()];
    groups.push({
      id: animeIds.join("|"),
      animeIds,
      pairs,
      sharedTitles,
      sharedExternalIds,
      classification: sharedTitles.length && sharedExternalIds.length
        ? "title-and-id"
        : sharedTitles.length ? "exact-title" : "external-id",
    });
  }
  groups.sort((a, b) => b.animeIds.length - a.animeIds.length ||
    a.sharedTitles[0]?.localeCompare(b.sharedTitles[0] ?? "") || a.id.localeCompare(b.id));

  const records = input.anime.map((item) => ({
    id: item.id,
    title: displayTitle(item),
    titles: titleVariants(item),
    year: item.year ?? item.seasonYear ?? null,
    format: item.format ?? null,
    episodes: item.episodes ?? null,
    externalIds: item.externalIds ?? {},
    sourceEntries: sourceEntriesById.get(item.id) ?? [],
    ...(legacyEntriesById.has(item.id) ? { legacyEntry: legacyEntriesById.get(item.id)! } : {}),
  }));
  const orphanSourceEntries = input.sourceEntries.filter((entry) => !byId.has(entry.animeId)).length;
  const groupLogs: DuplicateAuditResult["logs"] = groups.flatMap((group, index) => {
    const groupTitle = group.sharedTitles.join(" | ") || "совпадение внешнего ID";
    const heading = {
      time: new Date().toISOString(),
      level: "info" as const,
      message: `Группа ${index + 1}: ${group.animeIds.length} карточки; ${groupTitle}; тип=${group.classification}.`,
      details: group.animeIds,
    };
    const pairLogs = group.pairs.map((pair) => ({
      time: new Date().toISOString(),
      level: pair.conflicts.length > 0 ? "warn" as const : "info" as const,
      message: `Пара ${pair.firstId} ↔ ${pair.secondId}; названия=[${pair.sharedTitles.join(" | ")}]; общие ID=[${pair.sharedExternalIds.map((item) => `${item.service}:${item.id}`).join(", ")}]; ${pair.conflicts.length ? `проверить: ${pair.conflicts.join("; ")}` : "явных конфликтов не выявлено"}.`,
    }));
    return [heading, ...pairLogs];
  });
  const logs: DuplicateAuditResult["logs"] = [
    { time: startedAt, level: "info", message: "Аудит запущен в режиме только чтения." },
    { time: new Date().toISOString(), level: "info", message: `Прочитано карточек: ${input.anime.length}; source entries: ${input.sourceEntries.length}; legacy entries: ${input.legacyEntries.length}.` },
    { time: new Date().toISOString(), level: "info", message: `Построено индексов: названия ${titleIndex.size}; внешние ID ${idIndex.size}. Сетевых запросов: 0.` },
    { time: new Date().toISOString(), level: "info", message: `Найдено групп: ${groups.length}; пар по точным названиям: ${exactTitlePairs}; пар по одинаковым внешним ID: ${externalIdPairs}.` },
    ...groupLogs,
    ...(orphanSourceEntries ? [{ time: new Date().toISOString(), level: "warn" as const, message: `Найдено source entries без карточки: ${orphanSourceEntries}.` }] : []),
    { time: new Date().toISOString(), level: "info", message: `Аудит завершён за ${Math.max(0, input.elapsedMs ?? (Date.now() - auditStartedAt))} мс. База не изменялась.` },
  ];

  return {
    createdAt: startedAt,
    databaseName: input.databaseName,
    databaseVersion: input.databaseVersion,
    animeCount: input.anime.length,
    sourceEntryCount: input.sourceEntries.length,
    legacyEntryCount: input.legacyEntries.length,
    groups,
    exactTitlePairs,
    externalIdPairs,
    recordsInGroups: new Set(groups.flatMap((group) => group.animeIds)).size,
    orphanSourceEntries,
    logs,
    records,
  };
}
