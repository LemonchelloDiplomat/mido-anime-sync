import type { AnimeSourceEntry } from "./types.js";

export type LocalEntryFieldChoices = Record<string, "target" | "source">;

export interface LocalEntryFieldConflict {
  key: string;
  label: string;
  targetValue: unknown;
  sourceValue: unknown;
}

export interface LocalEntryMergeResult {
  mergedEntry?: AnimeSourceEntry;
  conflicts: LocalEntryFieldConflict[];
}

function stableValue(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (Array.isArray(value)) return "[" + value.map(stableValue).join(",") + "]";
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).sort().map((key) => JSON.stringify(key) + ":" + stableValue(record[key])).join(",") + "}";
  }
  return JSON.stringify(value) ?? String(value);
}

function sameValue(first: unknown, second: unknown): boolean {
  return stableValue(first) === stableValue(second);
}

function chooseValue(
  key: string,
  label: string,
  targetValue: unknown,
  sourceValue: unknown,
  choices: LocalEntryFieldChoices,
  conflicts: LocalEntryFieldConflict[],
): unknown {
  const targetHasValue = targetValue !== undefined;
  const sourceHasValue = sourceValue !== undefined;
  if (!targetHasValue) return sourceValue;
  if (!sourceHasValue || sameValue(targetValue, sourceValue)) return targetValue;

  const choice = choices[key];
  if (!choice) {
    conflicts.push({ key, label, targetValue, sourceValue });
    return targetValue;
  }
  return choice === "target" ? targetValue : sourceValue;
}

function mergeObjectFields(
  prefix: "sharedMetadata" | "sourceMetadata",
  targetValue: Record<string, unknown> | undefined,
  sourceValue: Record<string, unknown> | undefined,
  choices: LocalEntryFieldChoices,
  conflicts: LocalEntryFieldConflict[],
): Record<string, unknown> | undefined {
  if (!targetValue && !sourceValue) return undefined;
  const merged: Record<string, unknown> = {};
  const keys = [...new Set([
    ...Object.keys(targetValue ?? {}),
    ...Object.keys(sourceValue ?? {}),
  ])].sort();

  for (const key of keys) {
    const value = chooseValue(
      `${prefix}.${key}`,
      `${prefix === "sharedMetadata" ? "Общие данные" : "Данные сервиса"}: ${key}`,
      targetValue?.[key],
      sourceValue?.[key],
      choices,
      conflicts,
    );
    if (value !== undefined) merged[key] = structuredClone(value);
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * Produces a lossless local-entry merge. Equal values and one-sided values are
 * combined automatically; only fields with two different known values need
 * an explicit target/source choice. updatedAt is metadata, so the newest
 * timestamp is retained without creating a user-data conflict.
 */
export function mergeLocalAnimeEntries(
  target: AnimeSourceEntry | undefined,
  source: AnimeSourceEntry | undefined,
  targetAnimeId: string,
  choices: LocalEntryFieldChoices = {},
): LocalEntryMergeResult {
  const conflicts: LocalEntryFieldConflict[] = [];
  if (!target && !source) return { conflicts };
  if (!target || !source) {
    const onlyEntry = target ?? source!;
    return {
      mergedEntry: { ...structuredClone(onlyEntry), animeId: targetAnimeId, source: "local" },
      conflicts,
    };
  }
  if (target.source !== "local" || source.source !== "local") {
    throw new Error("Local-entry merge accepts only local source entries.");
  }

  const merged: AnimeSourceEntry = {
    ...structuredClone(target),
    animeId: targetAnimeId,
    source: "local",
    status: chooseValue("status", "Статус", target.status, source.status, choices, conflicts) as AnimeSourceEntry["status"],
    progress: chooseValue("progress", "Просмотренные серии", target.progress, source.progress, choices, conflicts) as number,
    score: chooseValue("score", "Оценка", target.score, source.score, choices, conflicts) as number | null,
    favorite: chooseValue("favorite", "Избранное", target.favorite, source.favorite, choices, conflicts) as boolean,
    updatedAt: (() => {
      const targetTime = Date.parse(target.updatedAt);
      const sourceTime = Date.parse(source.updatedAt);
      if (!Number.isFinite(targetTime)) return source.updatedAt;
      if (!Number.isFinite(sourceTime)) return target.updatedAt;
      return new Date(Math.max(targetTime, sourceTime)).toISOString();
    })(),
  };

  const sharedMetadata = mergeObjectFields(
    "sharedMetadata",
    target.sharedMetadata as Record<string, unknown> | undefined,
    source.sharedMetadata as Record<string, unknown> | undefined,
    choices,
    conflicts,
  );
  const sourceMetadata = mergeObjectFields(
    "sourceMetadata",
    target.sourceMetadata,
    source.sourceMetadata,
    choices,
    conflicts,
  );
  if (sharedMetadata) merged.sharedMetadata = sharedMetadata as NonNullable<AnimeSourceEntry["sharedMetadata"]>;
  else delete merged.sharedMetadata;
  if (sourceMetadata) merged.sourceMetadata = sourceMetadata;
  else delete merged.sourceMetadata;

  return conflicts.length > 0 ? { conflicts } : { mergedEntry: merged, conflicts };
}
