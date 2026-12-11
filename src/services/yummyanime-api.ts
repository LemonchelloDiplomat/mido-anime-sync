import type { StreamingSearchResult, StreamingTitleDetails } from "./streaming-provider.js";
import { parseYummyDetails, parseYummySearch, parseYummyWatchHistory } from "./yummyanime.js";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const { signal, ...rest } = init ?? {};
  const response = await fetch(path, {
    ...rest,
    ...(signal ? { signal } : {}),
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || "Локальный сервер YummyAnime: HTTP " + response.status);
    Object.assign(error, { status: response.status, captchaRequired: Boolean(payload.captchaRequired), siteKey: payload.siteKey });
    throw error;
  }
  return payload as T;
}

export interface YummyAnimeConnectionStatus {
  configured: boolean;
  connected: boolean;
  username: string | null;
  userId: number | null;
  refreshedAt: number | null;
}

export function getYummyAnimeStatus(): Promise<YummyAnimeConnectionStatus> {
  return request("/api/yummyanime/status");
}

export function loginYummyAnime(login: string, password: string, captcha?: string): Promise<{ ok: boolean; username: string }> {
  return request("/api/yummyanime/login", {
    method: "POST",
    body: JSON.stringify({ login, password, ...(captcha ? { captcha } : {}) }),
  });
}

export function logoutYummyAnime(): Promise<{ ok: boolean }> {
  return request("/api/yummyanime/logout", { method: "POST" });
}

export async function searchYummyAnime(query: string, page = 1, signal?: AbortSignal): Promise<StreamingSearchResult> {
  const params = new URLSearchParams({
    q: query.trim(),
    limit: "20",
    offset: String(Math.max(0, page - 1) * 20),
  });
  const payload = await request<unknown>("/api/yummyanime/search?" + params, signal ? { signal } : undefined);
  return parseYummySearch(payload, page);
}

export async function getYummyAnimeTitle(externalId: string, signal?: AbortSignal): Promise<StreamingTitleDetails> {
  const payload = await request<{ detail: unknown; videos: unknown }>(
    "/api/yummyanime/anime/" + encodeURIComponent(externalId),
    signal ? { signal } : undefined,
  );
  return parseYummyDetails(payload.detail, payload.videos);
}

export function fetchYummyAnimeLists(): Promise<{ profile: unknown; lists: unknown[]; entries: unknown[]; count: number }> {
  return request("/api/yummyanime/lists");
}

async function fetchYummyAnimeHistoryPage(
  limit: number,
  offset: number,
): Promise<{ snapshot: import("../core/types.js").AnimeSnapshotV4; fetchedRows: number }> {
  const params = new URLSearchParams({
    limit: String(Math.max(1, Math.min(500, limit))),
    offset: String(Math.max(0, Math.floor(offset))),
  });
  const payload = await request<{ entries: unknown[] }>("/api/yummyanime/history?" + params);
  const rows = Array.isArray(payload.entries) ? payload.entries : [];
  return { snapshot: parseYummyWatchHistory({ response: rows }), fetchedRows: rows.length };
}

export async function fetchYummyAnimeHistory(limit = 500, offset = 0): Promise<import("../core/types.js").AnimeSnapshotV4> {
  return (await fetchYummyAnimeHistoryPage(limit, offset)).snapshot;
}

export async function fetchAllYummyAnimeHistory(): Promise<import("../core/types.js").AnimeSnapshotV4> {
  const animeById = new Map<string, import("../core/types.js").AnimeIdentity>();
  const entriesById = new Map<string, import("../core/types.js").AnimeListEntry>();
  const exportedAt = new Date().toISOString();
  const pageSize = 500;
  const maxPages = 200;
  let complete = false;
  for (let page = 0; page < maxPages; page++) {
    const pageResult = await fetchYummyAnimeHistoryPage(pageSize, page * pageSize);
    const snapshot = pageResult.snapshot;
    for (const anime of snapshot.anime) animeById.set(anime.id, anime);
    for (const entry of snapshot.entries) {
      const previous = entriesById.get(entry.animeId);
      if (!previous) entriesById.set(entry.animeId, entry);
      else entriesById.set(entry.animeId, {
        ...previous,
        progress: Math.max(previous.progress, entry.progress),
        updatedAt: Date.parse(entry.updatedAt) > Date.parse(previous.updatedAt) ? entry.updatedAt : previous.updatedAt,
        sourceMetadata: {
          ...previous.sourceMetadata,
          ...entry.sourceMetadata,
          videoIds: [...new Set([
            ...((previous.sourceMetadata?.videoIds as string[] | undefined) ?? []),
            ...((entry.sourceMetadata?.videoIds as string[] | undefined) ?? []),
          ])],
        },
      });
    }
    // Decide pagination from raw API rows, not parsed rows: malformed or
    // newly-shaped events must not make a full page look like the final page.
    if (pageResult.fetchedRows < pageSize) {
      complete = true;
      break;
    }
  }
  if (!complete) {
    throw new Error("История YummyAnime превысила безопасный предел страниц; неполный снимок нельзя использовать для синхронизации прогресса.");
  }
  const anime = [...animeById.values()];
  const entries = [...entriesById.values()];
  return {
    schemaVersion: 4,
    exportedAt,
    anime,
    entries,
    sourceEntries: structuredClone(entries),
    conflictResolutions: [],
    animeRelations: [],
  };
}

export interface YummyAnimeProgressSyncResult {
  ok: boolean;
  animeId: string;
  previousProgress: number;
  progress: number;
  actions: Array<{ action: "watched" | "unwatched"; episode: number; season?: number; videoId: string }>;
}

export function updateYummyAnimeRating(animeId: string, rating: number | null): Promise<{ ok: boolean }> {
  if (!/^\d+$/.test(animeId)) throw new Error("Некорректный YummyAnime ID.");
  if (rating !== null && (!Number.isInteger(rating) || rating < 1 || rating > 10)) {
    throw new Error("Оценка YummyAnime должна быть от 1 до 10 или null для удаления.");
  }
  return request("/api/yummyanime/rating", {
    method: "POST",
    body: JSON.stringify({ animeId, rating }),
  });
}

export function syncYummyAnimeProgress(animeId: string, targetProgress: number): Promise<YummyAnimeProgressSyncResult> {
  if (!/^\d+$/.test(animeId)) throw new Error("Некорректный YummyAnime ID.");
  if (!Number.isSafeInteger(targetProgress) || targetProgress < 0) {
    throw new Error("Целевой прогресс должен быть целым неотрицательным числом.");
  }
  return request("/api/yummyanime/progress/sync", {
    method: "POST",
    body: JSON.stringify({ animeId, targetProgress }),
  });
}

export function removeYummyAnimeProgress(videoId: string): Promise<{ ok: boolean; videoId: string }> {
  if (!/^\d+$/.test(videoId)) throw new Error("Некорректный YummyAnime video ID.");
  return request("/api/yummyanime/progress/remove", {
    method: "POST",
    body: JSON.stringify({ videoId }),
  });
}


export function updateYummyAnimeList(animeId: string, listId: 0 | 1 | 2 | 3 | 5): Promise<{ ok: boolean }> {
  return request("/api/yummyanime/list", {
    method: "POST",
    body: JSON.stringify({ animeId, listId }),
  });
}

export function updateYummyAnimeProgress(videoId: string, time: number, duration: number): Promise<{ ok: boolean }> {
  return request("/api/yummyanime/progress", {
    method: "POST",
    body: JSON.stringify({ videoId, time, duration }),
  });
}
