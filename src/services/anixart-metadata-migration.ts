import type { AnimeIdentity } from "../core/types.js";
import {
  normalizeAnixartAgeRating,
  normalizeAnixartFormat,
  normalizeAnixartReleaseDate,
} from "./anixart-account-import.js";

export interface AnixartMetadataMigrationPatch {
  metadata: AnimeIdentity;
  fields: string[];
}

/**
 * Builds a non-destructive patch only from values already stored in the
 * Anixart provider payload. Existing common metadata is never replaced.
 */
export function createAnixartMetadataMigrationPatch(
  anime: AnimeIdentity,
): AnixartMetadataMigrationPatch | null {
  const raw = anime.providerMetadata?.anixart;
  if (!raw) return null;

  const metadata: AnimeIdentity = {
    id: anime.id,
    titles: { ...anime.titles, synonyms: [...anime.titles.synonyms] },
    externalIds: { ...anime.externalIds },
  };
  const fields: string[] = [];

  if ((!anime.format || anime.format === "UNKNOWN") && typeof raw.category === "string") {
    const format = normalizeAnixartFormat(raw.category);
    if (format) {
      metadata.format = format;
      fields.push("format");
    }
  }

  if (!anime.startDate) {
    const date = normalizeAnixartReleaseDate(raw.releaseDate);
    if (date) {
      metadata.startDate = date;
      const [year, month, day] = date.split("-").map(Number);
      metadata.startDateParts = { year: year ?? null, month: month ?? null, day: day ?? null };
      fields.push("startDate");
    }
  }

  if (!anime.ageRating) {
    const ageRating = normalizeAnixartAgeRating(raw.rawAgeRating);
    if (ageRating) {
      metadata.ageRating = ageRating;
      fields.push("ageRating");
    }
  }

  return fields.length ? { metadata, fields } : null;
}

export interface AnixartMetadataMigrationResult {
  scanned: number;
  eligible: number;
  updated: number;
  skipped: number;
  updatedFields: Record<string, number>;
  errors: Array<{ animeId: string; message: string }>;
}

/** Apply only metadata patches; list entries, source entries and sync state are never touched. */
export async function migrateStoredAnixartMetadata(
  anime: AnimeIdentity[],
  update: (animeId: string, metadata: AnimeIdentity) => Promise<void>,
): Promise<AnixartMetadataMigrationResult> {
  const result: AnixartMetadataMigrationResult = {
    scanned: anime.length,
    eligible: 0,
    updated: 0,
    skipped: 0,
    updatedFields: {},
    errors: [],
  };

  for (const item of anime) {
    const patch = createAnixartMetadataMigrationPatch(item);
    if (!patch) continue;
    result.eligible += 1;
    try {
      await update(item.id, patch.metadata);
      result.updated += 1;
      for (const field of patch.fields) {
        result.updatedFields[field] = (result.updatedFields[field] ?? 0) + 1;
      }
    } catch (error) {
      result.errors.push({
        animeId: item.id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  result.skipped = result.scanned - result.updated;
  return result;
}
