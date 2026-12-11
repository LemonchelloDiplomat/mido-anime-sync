import type { ServiceId, SyncProvider } from "./types.js";

export type ProviderField = "status" | "progress" | "score" | "favorite";
export type ProviderFamily = "catalog-account" | "streaming-account";

export interface ProviderFieldCapability {
  /** Value can be fetched from the provider's account/list API. */
  read: boolean;
  /** Value can be written to the provider's account/list API. */
  write: boolean;
  /** Value can be imported into Mido's personal library. */
  import: boolean;
  /** Value can be exported from Mido to the provider. */
  export: boolean;
  /** Score scale used by the provider. Omit when configurable or not applicable. */
  scoreScale?: number | "provider-configured";
  /** Meaning/unit of the provider value. */
  unit?: "episodes" | "provider-native";
  semantics?: string;
}

export interface ProviderCapabilitiesV2 {
  id: ServiceId;
  label: string;
  family: ProviderFamily;
  catalog: {
    search: boolean;
    details: boolean;
    episodes: boolean;
    voiceTracks: boolean;
  };
  account: {
    connect: boolean;
    listRead: boolean;
    listCreate: boolean;
    listDelete: boolean;
    fileImport: boolean;
    fileExport: boolean;
  };
  /** Per-title list fields, measured in episode count where applicable. */
  fields: Record<ProviderField, ProviderFieldCapability>;
  /** Per-video playback position/history. Separate from list episode count. */
  playbackProgress: {
    read: boolean;
    write: boolean;
    semantics?: string;
  };
  limitations: readonly string[];
}

const field = (
  read: boolean,
  write: boolean,
  options: Omit<ProviderFieldCapability, "read" | "write" | "import" | "export"> = {},
): ProviderFieldCapability => ({
  read,
  write,
  import: read,
  export: write,
  ...options,
});

const noCatalog = { search: false, details: false, episodes: false, voiceTracks: false } as const;
const streamingCatalog = { search: true, details: true, episodes: true, voiceTracks: true } as const;

/**
 * Canonical capability registry for all six external services.
 *
 * "read/write" describe provider account API support.
 * "import/export" describe the corresponding direction into/out of Mido.
 * Capabilities are conservative: an operation is enabled only when the
 * current adapter has an implementation, not merely because a website UI
 * appears to support it.
 */
export const ADAPTER_CAPABILITIES_V2: Record<ServiceId, ProviderCapabilitiesV2> = {
  myanimelist: {
    id: "myanimelist", label: "MyAnimeList", family: "catalog-account",
    catalog: noCatalog,
    account: { connect: true, listRead: true, listCreate: true, listDelete: true, fileImport: true, fileExport: true },
    playbackProgress: { read: false, write: false },
    fields: {
      status: field(true, true, { semantics: "MAL status enum mapped to Mido AnimeStatus." }),
      progress: field(true, true, { unit: "episodes" }),
      score: field(true, true, { scoreScale: 10, semantics: "Integer score from 1 to 10; zero means unscored." }),
      favorite: field(false, false, { semantics: "MAL list has no synchronized favorite field." }),
    },
    limitations: ["Favorites are not synchronized."],
  },
  anilist: {
    id: "anilist", label: "AniList", family: "catalog-account",
    catalog: noCatalog,
    account: { connect: true, listRead: true, listCreate: true, listDelete: true, fileImport: true, fileExport: true },
    playbackProgress: { read: false, write: false },
    fields: {
      status: field(true, true),
      progress: field(true, true, { unit: "episodes" }),
      score: field(true, true, { scoreScale: "provider-configured", semantics: "AniList score format depends on the user's account settings." }),
      favorite: field(true, true),
    },
    limitations: ["Score conversion must respect the account's configured AniList score format."],
  },
  shikimori: {
    id: "shikimori", label: "Shikimori", family: "catalog-account",
    catalog: noCatalog,
    account: { connect: true, listRead: true, listCreate: true, listDelete: true, fileImport: false, fileExport: false },
    playbackProgress: { read: false, write: false },
    fields: {
      status: field(true, true),
      progress: field(true, true, { unit: "episodes" }),
      score: field(true, true, { scoreScale: 10 }),
      favorite: field(false, false, { semantics: "Favorites are not synchronized by the current adapter." }),
    },
    limitations: ["No file import/export adapter.", "Favorites are not synchronized."],
  },
  animego: {
    id: "animego", label: "AnimeGO", family: "streaming-account",
    catalog: streamingCatalog,
    account: { connect: true, listRead: true, listCreate: true, listDelete: true, fileImport: false, fileExport: false },
    playbackProgress: { read: true, write: false, semantics: "Playback events can be observed; per-video position writes are not exposed by the account adapter." },
    fields: {
      status: field(true, true),
      progress: field(true, true, { unit: "episodes", semantics: "Watched episode count, verified through provider read-back." }),
      score: field(true, true, { scoreScale: 10 }),
      favorite: field(false, false),
    },
    limitations: [
      "Account access uses the authenticated website session, not a documented public account API.",
      "Favorite synchronization is not exposed by the current account adapter.",
    ],
  },
  anixart: {
    id: "anixart", label: "Anixart", family: "streaming-account",
    catalog: noCatalog,
    account: { connect: true, listRead: true, listCreate: false, listDelete: false, fileImport: true, fileExport: false },
    playbackProgress: { read: false, write: false },
    fields: {
      status: field(true, false),
      progress: field(false, false, { unit: "episodes", semantics: "Last-view metadata is not treated as confirmed watch progress." }),
      score: field(true, false, { scoreScale: 5, semantics: "Personal vote is imported on a 5-point provider scale." }),
      favorite: field(true, false, { semantics: "Imported from account list data; remote writes are not implemented." }),
    },
    limitations: [
      "Uses an undocumented mobile account protocol.",
      "Account list import is supported; remote status, rating and favorite writes are not implemented.",
      "Playback progress is not imported as a confirmed value.",
    ],
  },
  yummyanime: {
    id: "yummyanime", label: "YummyAnime", family: "streaming-account",
    catalog: streamingCatalog,
    account: { connect: true, listRead: true, listCreate: true, listDelete: false, fileImport: false, fileExport: false },
    playbackProgress: { read: true, write: true, semantics: "Per-video watch position/history; distinct from the episode count in the personal list." },
    fields: {
      status: field(true, true, { semantics: "Writes require an explicit provider list ID; no guessed status mapping." }),
      progress: field(true, true, { unit: "episodes", semantics: "Episode-count writes use the verified progress reconciliation endpoint; playback position remains separate." }),
      score: field(true, true, { scoreScale: 10 }),
      favorite: field(true, true),
    },
    limitations: [
      "API is documented for personal use; commercial distribution requires permission.",
      "Status writes require an explicit target list ID.",
      "Score writes use the provider 10-point scale; episode-count writes reconcile per-video history and require successful read-back.",
    ],
  },
};

export const SYNC_PROVIDER_TO_SERVICE: Record<SyncProvider, ServiceId> = {
  mal: "myanimelist",
  anilist: "anilist",
  shikimori: "shikimori",
};

export function getAdapterCapabilitiesV2(service: ServiceId): ProviderCapabilitiesV2 {
  return structuredClone(ADAPTER_CAPABILITIES_V2[service]);
}

export function providerFieldSupports(
  service: ServiceId,
  fieldName: ProviderField,
  direction: "read" | "write" | "import" | "export",
): boolean {
  return ADAPTER_CAPABILITIES_V2[service].fields[fieldName][direction];
}
