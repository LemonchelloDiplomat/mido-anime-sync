import type { AnimeStatus } from "../core/types.js";
import { parseYummyAccountSnapshot } from "./yummyanime.js";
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

export async function fetchYummyAnimeHistory(limit = 100, offset = 0): Promise<import("../core/types.js").AnimeSnapshotV4> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  const payload = await request<{ entries: unknown[] }>("/api/yummyanime/history?" + params);
  return parseYummyWatchHistory({ response: payload.entries });
}

export function updateYummyAnimeList(animeId: string, listId: 0 | 1 | 2 | 3 | 5): Promise<{ ok: boolean }> {
  return request("/api/yummyanime/list", {
    method: "POST",
    body: JSON.stringify({ animeId, listId }),
  });
}

export function updateYummyAnimeFavorite(animeId: string, favorite: boolean): Promise<{ ok: boolean }> {
  return request("/api/yummyanime/favorite", {
    method: "POST",
    body: JSON.stringify({ animeId, favorite }),
  });
}

const YUMMY_STATUS_TO_LIST_ID: Partial<Record<AnimeStatus, 0 | 1 | 2 | 3 | 5>> = {
  WATCHING: 0,
  PLANNING: 1,
  COMPLETED: 2,
  DROPPED: 3,
  ON_HOLD: 5,
};

/** Writes only supported personal fields, then verifies them against a fresh account-list read. */
export async function updateYummyAnimePersonalState(
  animeId: string,
  changes: { status?: AnimeStatus; favorite?: boolean },
): Promise<{ verified: true }> {
  if (!/^\\d+$/.test(animeId)) throw new Error("YummyAnime ID must be numeric.");
  if (changes.status !== undefined) {
    const listId = YUMMY_STATUS_TO_LIST_ID[changes.status];
    if (listId === undefined) throw new Error("YummyAnime does not expose a matching list for this status.");
    await updateYummyAnimeList(animeId, listId);
  }
  if (changes.favorite !== undefined) await updateYummyAnimeFavorite(animeId, changes.favorite);

  const lists = await fetchYummyAnimeLists();
  const snapshot = parseYummyAccountSnapshot({ response: lists.entries });
  const anime = snapshot.anime.find((item) => item.externalIds.yummyanime === animeId);
  const entry = anime ? snapshot.entries.find((item) => item.animeId === anime.id) : undefined;
  if (!entry) throw new Error("YummyAnime did not return the updated title in the account list.");
  if (changes.status !== undefined && entry.status !== changes.status) {
    throw new Error("YummyAnime did not confirm the updated list status.");
  }
  if (changes.favorite !== undefined && entry.favorite !== changes.favorite) {
    throw new Error("YummyAnime did not confirm the updated favorite state.");
  }
  return { verified: true };
}

export function updateYummyAnimeProgress(videoId: string, time: number, duration: number): Promise<{ ok: boolean }> {
  return request("/api/yummyanime/progress", {
    method: "POST",
    body: JSON.stringify({ videoId, time, duration }),
  });
}
