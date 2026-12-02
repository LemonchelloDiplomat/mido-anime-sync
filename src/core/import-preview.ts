import type { AnimeIdentity } from "./types.js";
import { resolveExternalId } from "./external-id-resolver.js";

export type ImportPreviewStatus = "new" | "matched";

export interface ImportPreviewItem {
  imported: AnimeIdentity;
  status: ImportPreviewStatus;
  matchedAnime: AnimeIdentity | null;
  reason: string;
}

export interface ImportPreview {
  items: ImportPreviewItem[];
  summary: { total: number; new: number; matched: number };
}

/** Import preview shares the same identity rules as streaming-account sync. */
export function createImportPreview(
  importedAnime: AnimeIdentity[],
  existingAnime: AnimeIdentity[],
): ImportPreview {
  const importedIds = new Set<string>();
  const externalIds = new Set<string>();
  const items: ImportPreviewItem[] = [];

  for (const imported of importedAnime) {
    if (importedIds.has(imported.id)) {
      throw new Error(`В импортируемом файле повторяется внутренний ID: ${imported.id}.`);
    }
    importedIds.add(imported.id);

    for (const [service, externalId] of Object.entries(imported.externalIds)) {
      const normalizedExternalId = externalId?.trim();
      if (!normalizedExternalId) continue;
      const key = `${service}:${normalizedExternalId}`;
      if (externalIds.has(key)) {
        throw new Error(`В импортируемом файле повторяется внешний ID ${key}. Проверь исходный файл.`);
      }
      externalIds.add(key);
    }

    const sameInternalId = existingAnime.filter((existing) => existing.id === imported.id);
    if (sameInternalId.length > 1) {
      throw new Error(`В библиотеке найдено несколько записей с внутренним ID ${imported.id}. Сначала исправь дубли в библиотеке.`);
    }
    const resolution = sameInternalId.length === 1
      ? resolveExternalId(imported, sameInternalId, { confirmedTargetId: imported.id })
      : resolveExternalId(imported, existingAnime);

    if (resolution.status === "review") {
      if (resolution.candidateIds.length > 1) {
        throw new Error(
          `В библиотеке найдено несколько записей с одним и тем же внешним ID для аниме ${imported.titles.english ?? imported.titles.romaji ?? imported.id}. Сначала исправь дубли в библиотеке.`,
        );
      }
      const conflict = resolution.conflicts[0];
      if (conflict) {
        throw new Error(
          `Нельзя объединить записи ${imported.id} и ${resolution.matchedAnime?.id ?? "unknown"}: различаются внешние ID сервисов ${conflict.service}.`,
        );
      }
      throw new Error(
        `Неоднозначная идентичность аниме ${imported.titles.english ?? imported.titles.romaji ?? imported.id}: требуется ручная проверка.`,
      );
    }

    const matchedAnime = resolution.status === "matched" ? resolution.matchedAnime : null;
    items.push({
      imported,
      status: matchedAnime ? "matched" : "new",
      matchedAnime,
      reason: matchedAnime
        ? resolution.reason
        : "Общие точные внешние ID не найдены. Похожие названия не объединяются автоматически.",
    });
  }

  return {
    items,
    summary: {
      total: items.length,
      new: items.filter((item) => item.status === "new").length,
      matched: items.filter((item) => item.status === "matched").length,
    },
  };
}
