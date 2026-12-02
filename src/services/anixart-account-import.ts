import type { AnimeIdentity, AnimeListEntry, AnimeSnapshotV4, AnimeStatus } from "../core/types.js";
import type { AnixartAccountListSnapshot, AnixartListStatus } from "./anixart-mobile-api.js";

export interface AnixartAccountImportResult {
  snapshot: AnimeSnapshotV4;
  skipped: number;
  statusCounts: Record<AnimeStatus, number>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
function text(value: unknown, max = 500): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}
export function anixartStatusToAnimeStatus(status: AnixartListStatus): AnimeStatus {
  switch (status) {
    case 1: return "WATCHING";
    case 2: return "PLANNING";
    case 3: return "COMPLETED";
    case 4: return "ON_HOLD";
    case 5: return "DROPPED";
  }
}
function safePoster(value: unknown): string | null {
  const candidate = text(value, 2048);
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch { return null; }
}
function normalizeItem(raw: unknown, listStatus: AnixartListStatus, now: string): { anime: AnimeIdentity; entry: AnimeListEntry } | null {
  if (!isRecord(raw)) return null;
  const externalId = positiveInteger(raw.id);
  const russian = text(raw.title_ru, 300);
  const original = text(raw.title_original, 300);
  const alternatives = text(raw.title_alt, 2000).split(/[\n;|]+/).map((item) => item.trim()).filter(Boolean).slice(0, 20);
  const primaryTitle = russian || original || alternatives[0] || "";
  if (!externalId || !primaryTitle) return null;

  const synonyms = [...new Set([russian, original, ...alternatives].filter((value) => value && value !== primaryTitle))];
  const yearText = text(raw.year, 8);
  const year = /^\d{4}$/.test(yearText) ? Number(yearText) : null;
  const episodes = positiveInteger(raw.episodes_total);
  const episodesAired = positiveInteger(raw.episodes_released);
  const durationMinutes = positiveInteger(raw.duration);
  const genres = text(raw.genres, 1000).split(",").map((value) => value.trim()).filter(Boolean);
  const studio = text(raw.studio, 200);
  const author = text(raw.author, 200);
  const director = text(raw.director, 200);
  const category = isRecord(raw.category) ? text(raw.category.name, 80) : "";
  const userVote = typeof raw.your_vote === "number" && Number.isFinite(raw.your_vote) ? raw.your_vote : 0;
  const scoreKnown = userVote > 0 && userVote <= 5;
  const score = scoreKnown ? Math.round(userVote * 2) : null;
  const favoriteKnown = typeof raw.is_favorite === "boolean";
  const favorite = favoriteKnown ? raw.is_favorite as boolean : false;

  const anime: AnimeIdentity = {
    id: "anixart:" + externalId,
    year,
    titles: { ...(original ? { romaji: original } : {}), ...(russian ? { english: russian } : {}), synonyms },
    externalIds: { anixart: String(externalId) },
    episodes,
    episodesAired,
    durationMinutes,
    synopsis: text(raw.description, 12000) || null,
    countryOfOrigin: text(raw.country, 100) || null,
    sourceMaterial: text(raw.source, 100) || null,
    genres,
    studios: studio ? [{ name: studio }] : [],
    staff: [
      ...(author ? [{ name: author, role: "author" }] : []),
      ...(director ? [{ name: director, role: "director" }] : []),
    ],
    posterUrl: safePoster(raw.image) ?? safePoster(raw.poster),
    ...(typeof raw.grade === "number" && Number.isFinite(raw.grade) && raw.grade > 0
      ? { providerScores: { anixart: { averageScore: {
          value: raw.grade, scale: 5, normalizedValue: Math.max(0, Math.min(100, raw.grade * 20)),
          kind: "average" as const, voteCount: positiveInteger(raw.vote_count),
        } } } }
      : {}),
    providerMetadata: { anixart: {
      category,
      seasonNumber: positiveInteger(raw.season),
      releaseDate: text(raw.release_date, 100),
      ageRating: raw.age_rating ?? null,
      statusId: isRecord(raw.status) ? raw.status.id ?? null : null,
    } },
  };
  const entry: AnimeListEntry = {
    animeId: anime.id,
    status: anixartStatusToAnimeStatus(listStatus),
    progress: 0,
    score,
    favorite,
    updatedAt: now,
    source: "anixart",
    sourceMetadata: {
      progressKnown: false,
      statusKnown: true,
      scoreKnown,
      favoriteKnown,
      importedFrom: "anixart-account-api",
      anixartListStatus: listStatus,
      anixartLastViewEpisode: positiveInteger(raw.last_view_episode),
      anixartIsViewed: typeof raw.is_viewed === "boolean" ? raw.is_viewed : null,
    },
  };
  return { anime, entry };
}

/** Convert the authenticated Anixart account lists into a local-first snapshot. */
export function normalizeAnixartAccountList(payload: AnixartAccountListSnapshot): AnixartAccountImportResult {
  const now = payload.fetchedAt || new Date().toISOString();
  const rows = new Map<string, { anime: AnimeIdentity; entry: AnimeListEntry }>();
  let skipped = 0;
  for (const list of payload.lists) {
    for (const raw of list.items) {
      const normalized = normalizeItem(raw, list.status, now);
      if (!normalized) { skipped += 1; continue; }
      const previous = rows.get(normalized.anime.id);
      if (previous) {
        if (previous.entry.status !== normalized.entry.status) {
          throw new Error("Anixart returned the same title in multiple status lists: " + normalized.anime.externalIds.anixart);
        }
        continue;
      }
      rows.set(normalized.anime.id, normalized);
    }
  }
  const values = [...rows.values()];
  const statusCounts: Record<AnimeStatus, number> = { WATCHING: 0, PLANNING: 0, COMPLETED: 0, ON_HOLD: 0, DROPPED: 0, REWATCHING: 0 };
  for (const row of values) statusCounts[row.entry.status] += 1;
  return {
    snapshot: {
      schemaVersion: 4, exportedAt: now,
      anime: values.map((row) => row.anime), entries: [],
      sourceEntries: values.map((row) => row.entry),
      conflictResolutions: [], animeRelations: [],
    },
    skipped, statusCounts,
  };
}
