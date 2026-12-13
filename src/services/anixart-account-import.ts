import type { AnimeAgeRating, AnimeFormat, AnimeIdentity, AnimeListEntry, AnimeSnapshotV4, AnimeStatus } from "../core/types.js";
import type { AnixartAccountListSnapshot, AnixartListStatus } from "./anixart-mobile-api.js";
import { mergeAnimeMetadata } from "../core/anime-metadata.js";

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
export function normalizeAnixartFormat(value: unknown): AnimeFormat | undefined {
  const category = text(value, 80).toLocaleLowerCase("ru").replace(/[ё]/g, "е").replace(/[._-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!category) return undefined;
  if (/^(tv|сериал|телесериал|аниме сериал|anime series)$/.test(category)) return "TV";
  if (/^(короткий сериал|tv short|tv короткий|короткометражный сериал)$/.test(category)) return "TV_SHORT";
  if (/^(фильм|полнометражный фильм|movie|theatrical movie)$/.test(category)) return "MOVIE";
  if (/^(ова|ova)$/.test(category)) return "OVA";
  if (/^(она|ona|web)$/.test(category)) return "ONA";
  if (/^(спешл|спецвыпуск|special|тв спецвыпуск|tv special)$/.test(category)) return "SPECIAL";
  if (/^(музыкальное видео|music|music video)$/.test(category)) return "MUSIC";
  return undefined;
}
export function normalizeAnixartAgeRating(value: unknown): AnimeAgeRating | null {
  const raw = (typeof value === "number" ? String(value) : text(value, 40))
    .toLocaleUpperCase("ru").replace(/\s+/g, "").replace(/Ё/g, "Е");
  if (!raw) return null;
  if (/^(G|0\+|0|ВСЕ|ДЛЯВСЕХ)$/.test(raw)) return "G";
  if (/^(PG|6\+|6)$/.test(raw)) return "PG";
  if (/^(PG-?13|12\+|13\+|12|13)$/.test(raw)) return "PG13";
  if (/^(R-?17|16\+|17\+|16|17|18-)$/.test(raw)) return "R17";
  if (/^(R\+|18\+|18|21\+)$/.test(raw)) return "R+";
  if (/^(RX|XXX)$/.test(raw)) return "RX";
  return null;
}
export function normalizeAnixartReleaseDate(value: unknown): string | null {
  const raw = text(value, 100);
  if (!raw) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(raw);
  if (iso) {
    const date = new Date(raw.slice(0, 10) + "T00:00:00.000Z");
    if (date.getUTCFullYear() === Number(iso[1]) && date.getUTCMonth() + 1 === Number(iso[2]) &&
        date.getUTCDate() === Number(iso[3])) return raw.slice(0, 10);
  }
  const localized = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(raw);
  if (localized) {
    const date = new Date(Number(localized[3]), Number(localized[2]) - 1, Number(localized[1]));
    if (date.getFullYear() === Number(localized[3]) && date.getMonth() + 1 === Number(localized[2]) &&
        date.getDate() === Number(localized[1])) return `${localized[3]}-${localized[2]}-${localized[1]}`;
  }
  return null;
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
  const category = isRecord(raw.category) ? text(raw.category.name, 80) : text(raw.category, 80);
  const format = normalizeAnixartFormat(category);
  const releaseDate = normalizeAnixartReleaseDate(raw.release_date);
  const ageRating = normalizeAnixartAgeRating(raw.age_rating);
  const userVote = typeof raw.your_vote === "number" && Number.isFinite(raw.your_vote) ? raw.your_vote : 0;
  const scoreKnown = userVote > 0 && userVote <= 5;
  const score = scoreKnown ? Math.round(userVote * 2) : null;
  const favoriteKnown = typeof raw.is_favorite === "boolean";
  const favorite = favoriteKnown ? raw.is_favorite as boolean : false;
  const posterUrl = safePoster(raw.image) ?? safePoster(raw.poster);

  const anime: AnimeIdentity = {
    id: "anixart:" + externalId,
    year,
    ...(format ? { format } : {}),
    ...(releaseDate ? { startDate: releaseDate, startDateParts: { year: Number(releaseDate.slice(0, 4)), month: Number(releaseDate.slice(5, 7)), day: Number(releaseDate.slice(8, 10)) } } : {}),
    ...(ageRating ? { ageRating } : {}),
    titles: { ...(original ? { romaji: original } : {}), ...(russian ? { russian } : {}), synonyms },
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
    posterUrl,
    posterSource: posterUrl ? "Anixart" : null,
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
      rawAgeRating: raw.age_rating ?? null,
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
      updatedAtKnown: false,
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

function mergeDuplicateAnixartRows(
  existing: { anime: AnimeIdentity; entry: AnimeListEntry },
  incoming: { anime: AnimeIdentity; entry: AnimeListEntry },
): { anime: AnimeIdentity; entry: AnimeListEntry } {
  const existingMetadata = existing.entry.sourceMetadata ?? {};
  const incomingMetadata = incoming.entry.sourceMetadata ?? {};
  const isKnown = (metadata: Record<string, unknown>, field: string): boolean => metadata[field] === true;
  const selectKnown = <T,>(field: "progress" | "score" | "favorite"): { value: T; known: boolean } => {
    const incomingKnown = isKnown(incomingMetadata, field + "Known");
    const existingKnown = isKnown(existingMetadata, field + "Known");
    return {
      value: (incomingKnown ? incoming.entry[field] : existing.entry[field]) as T,
      known: incomingKnown || existingKnown,
    };
  };
  const progress = selectKnown<number>("progress");
  const score = selectKnown<number | null>("score");
  const favorite = selectKnown<boolean>("favorite");
  const sourceMetadata = {
    ...existingMetadata,
    ...incomingMetadata,
    progressKnown: progress.known,
    scoreKnown: score.known,
    favoriteKnown: favorite.known,
    statusKnown: true,
    updatedAtKnown: existingMetadata.updatedAtKnown === true || incomingMetadata.updatedAtKnown === true,
  };
  return {
    anime: mergeAnimeMetadata(existing.anime, incoming.anime, { preferIncoming: false }),
    entry: {
      ...existing.entry,
      ...incoming.entry,
      progress: progress.value,
      score: score.value,
      favorite: favorite.value,
      sourceMetadata,
      updatedAt: incoming.entry.updatedAt || existing.entry.updatedAt,
    },
  };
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
        rows.set(normalized.anime.id, mergeDuplicateAnixartRows(previous, normalized));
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
