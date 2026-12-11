import type { AnimeIdentity, AnimeListEntry, ServiceId } from "../core/types.js";
import { ADAPTER_CAPABILITIES_V2 } from "../core/adapter-capabilities-v2.js";

/** Provider identifiers used by native account integrations. */
export type StreamingProviderId = "animego" | "yummyanime" | "anixart";
/** Providers that currently expose a supported searchable streaming catalog. */
export type StreamingCatalogProviderId = Exclude<StreamingProviderId, "anixart">;

export interface StreamingProviderCapabilities {
  catalogSearch: boolean;
  titleDetails: boolean;
  seasonsAndEpisodes: boolean;
  voiceTracks: boolean;
  accountConnection: boolean;
  listImport: boolean;
  listWrite: boolean;
  ratingWrite: boolean;
  /** Per-video playback position/history, not episode count in the user's list. */
  watchProgressRead: boolean;
  watchProgressWrite: boolean;
  /** Explains unsupported or intentionally unavailable operations to the UI. */
  limitations?: string[];
}


/**
 * Compatibility projection for the streaming runtime.
 *
 * ADAPTER_CAPABILITIES_V2 is the single source of truth. This projection
 * preserves the older runtime shape while preventing UI/runtime drift.
 */
function toStreamingProviderCapabilities(provider: StreamingProviderId): StreamingProviderCapabilities {
  const definition = ADAPTER_CAPABILITIES_V2[provider];
  const fields = Object.values(definition.fields);

  return {
    catalogSearch: definition.catalog.search,
    titleDetails: definition.catalog.details,
    seasonsAndEpisodes: definition.catalog.episodes,
    voiceTracks: definition.catalog.voiceTracks,
    accountConnection: definition.account.connect,
    listImport: definition.account.listRead,
    listWrite:
      definition.account.listCreate ||
      definition.account.listDelete ||
      fields.some((capability) => capability.write),
    ratingWrite: definition.fields.score.write,
    watchProgressRead: definition.playbackProgress.read,
    watchProgressWrite: definition.playbackProgress.write,
    limitations: [...definition.limitations],
  };
}

export const STREAMING_PROVIDER_CAPABILITIES: Record<StreamingProviderId, StreamingProviderCapabilities> = {
  animego: toStreamingProviderCapabilities("animego"),
  yummyanime: toStreamingProviderCapabilities("yummyanime"),
  anixart: toStreamingProviderCapabilities("anixart"),
};

export function getStreamingProviderCapabilities(provider: StreamingProviderId): StreamingProviderCapabilities {
  return structuredClone(STREAMING_PROVIDER_CAPABILITIES[provider]);
}

/** A per-video playback position. It is not the episode count in a personal list. */
export interface StreamingPlaybackProgress {
  provider: StreamingProviderId;
  animeExternalId: string;
  episodeExternalId: string;
  voiceExternalId?: string;
  positionSeconds: number;
  durationSeconds: number;
  updatedAt?: string | null;
}

export interface StreamingSearchQuery {
  query: string;
  page?: number;
  signal?: AbortSignal;
}

export interface StreamingTitle {
  provider: StreamingCatalogProviderId;
  externalId: string;
  url: string;
  title: string;
  alternativeTitles: string[];
  posterUrl?: string | null;
  description?: string | null;
  year?: number | null;
  episodeCount?: number | null;
  /** Source-native catalog rating, normalized to a 0–10 scale when available. */
  rating?: number | null;
  /** Optional canonical identity candidate. Never auto-merge on title alone. */
  identity?: AnimeIdentity;
}

export interface StreamingEpisode {
  externalId: string;
  number: number;
  title?: string | null;
  url: string;
  seasonNumber?: number | null;
  durationSeconds?: number | null;
  /** Provider-specific voice/player variants belonging to this exact episode. */
  voiceTracks?: StreamingVoice[];
}

export interface StreamingSeason {
  number: number;
  title?: string | null;
  episodes: StreamingEpisode[];
}

export interface StreamingVoice {
  externalId: string;
  name: string;
  episodeIds?: string[];
  /** Temporary provider player URL; kept in memory and never persisted to the local library. */
  playerUrl?: string | null;
  playerName?: string | null;
}

export interface StreamingTitleDetails extends StreamingTitle {
  seasons: StreamingSeason[];
  voices: StreamingVoice[];
}

export interface StreamingSearchResult {
  items: StreamingTitle[];
  page: number;
  hasNextPage: boolean;
}

export type StreamingCatalogSort = "source" | "title" | "rating" | "year";

/** Sort a copy of provider results; unknown metadata always stays at the end. */
export function sortStreamingTitles(items: readonly StreamingTitle[], sort: StreamingCatalogSort, locale = "ru"): StreamingTitle[] {
  if (sort === "source") return [...items];
  return items.map((item, index) => ({ item, index })).sort((left, right) => {
    let comparison = 0;
    if (sort === "title") {
      comparison = left.item.title.localeCompare(right.item.title, locale, { numeric: true, sensitivity: "base" });
    } else {
      const leftValue = sort === "rating" ? left.item.rating : left.item.year;
      const rightValue = sort === "rating" ? right.item.rating : right.item.year;
      const leftKnown = typeof leftValue === "number" && Number.isFinite(leftValue);
      const rightKnown = typeof rightValue === "number" && Number.isFinite(rightValue);
      if (leftKnown !== rightKnown) return leftKnown ? -1 : 1;
      if (leftKnown && rightKnown) comparison = rightValue! - leftValue!;
    }
    return comparison || left.index - right.index;
  }).map(({ item }) => item);
}

export interface StreamingCatalogProvider {
  readonly id: StreamingCatalogProviderId;
  readonly name: string;
  readonly capabilities: Pick<
    StreamingProviderCapabilities,
    "catalogSearch" | "titleDetails" | "seasonsAndEpisodes" | "voiceTracks"
  >;
  search(query: StreamingSearchQuery): Promise<StreamingSearchResult>;
  getTitle(externalId: string, signal?: AbortSignal): Promise<StreamingTitleDetails>;
}

/** Account operations are separate from browsing. Credentials/tokens stay out of UI state. */
export interface StreamingAccountProvider {
  readonly id: StreamingProviderId;
  readonly capabilities: Pick<
    StreamingProviderCapabilities,
    "accountConnection" | "listImport" | "listWrite" | "ratingWrite" |
    "watchProgressRead" | "watchProgressWrite"
  >;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): Promise<boolean>;
  importList(signal?: AbortSignal): Promise<AnimeListEntry[]>;
  updateListEntry?(entry: AnimeListEntry): Promise<void>;
  updateRating?(entry: AnimeListEntry): Promise<void>;
  importWatchProgress?(signal?: AbortSignal): Promise<StreamingPlaybackProgress[]>;
  updateWatchProgress?(progress: StreamingPlaybackProgress): Promise<void>;
}

/**
 * A website integration may expose catalog, account, or both.
 * The registry must not claim a capability until its implementation is verified.
 */
export interface StreamingProvider {
  readonly id: StreamingProviderId;
  readonly name: string;
  readonly websiteUrl: string;
  readonly capabilities: StreamingProviderCapabilities;
  readonly catalog?: StreamingCatalogProvider;
  readonly account?: StreamingAccountProvider;
}

export const STREAMING_PROVIDER_IDS: readonly StreamingProviderId[] = [
  "animego",
  "yummyanime",
  "anixart",
] as const;

export function isStreamingProviderId(value: unknown): value is StreamingProviderId {
  return value === "animego" || value === "yummyanime" || value === "anixart";
}

/** Keep streaming source IDs compatible with the existing local source-entry model. */
export function toStreamingServiceId(provider: StreamingProviderId): ServiceId {
  return provider;
}
