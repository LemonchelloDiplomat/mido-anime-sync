import type { AdapterCapabilities, ServiceId, SyncProvider } from "./types.js";
import {
  ADAPTER_CAPABILITIES_V2,
  SYNC_PROVIDER_TO_SERVICE,
} from "./adapter-capabilities-v2.js";

export interface SyncProviderDefinition {
  service: ServiceId;
  label: string;
  capabilities: AdapterCapabilities;
}

/**
 * Backward-compatible view for the existing MAL/AniList/Shikimori sync UI.
 * The canonical source of truth is ADAPTER_CAPABILITIES_V2.
 */
export const SYNC_PROVIDER_DEFINITIONS: Record<SyncProvider, SyncProviderDefinition> =
  Object.fromEntries(
    (Object.keys(SYNC_PROVIDER_TO_SERVICE) as SyncProvider[]).map((provider) => {
      const service = SYNC_PROVIDER_TO_SERVICE[provider];
      const definition = ADAPTER_CAPABILITIES_V2[service];
      return [provider, {
        service,
        label: definition.label,
        capabilities: {
          read: definition.fields.status.read,
          create: definition.account.listCreate,
          updateStatus: definition.fields.status.write,
          updateProgress: definition.fields.progress.write,
          updateScore: definition.fields.score.write,
          updateFavorite: definition.fields.favorite.write,
          delete: definition.account.listDelete,
          importFile: definition.account.fileImport,
          exportFile: definition.account.fileExport,
          ...(definition.limitations.length
            ? { notes: definition.limitations.join(" ") }
            : {}),
        },
      }];
    }),
  ) as Record<SyncProvider, SyncProviderDefinition>;

const LEGACY_PROVIDER_LABELS: Readonly<Record<string, string>> = {
  mal: "MyAnimeList",
  myanimelist: "MyAnimeList",
  anilist: "AniList",
  shikimori: "Shikimori",
  animego: "AnimeGO",
  yummyanime: "YummyAnime",
  anixart: "Anixart",
};

export function isSyncProvider(provider: unknown): provider is SyncProvider {
  return typeof provider === "string"
    && Object.prototype.hasOwnProperty.call(SYNC_PROVIDER_DEFINITIONS, provider);
}

export function getProviderServiceId(provider: SyncProvider): ServiceId {
  return SYNC_PROVIDER_DEFINITIONS[provider].service;
}

/**
 * History is persisted across app versions, so old or partially migrated
 * records can contain provider IDs that are not part of the current sync
 * provider union. Rendering must never crash because of such a record.
 */
export function getProviderLabel(provider: SyncProvider | string | null | undefined): string {
  if (typeof provider !== "string" || provider.length === 0) {
    return "Неизвестный сервис";
  }

  const definition = SYNC_PROVIDER_DEFINITIONS[provider as SyncProvider];
  if (definition?.label) return definition.label;

  const legacyLabel = LEGACY_PROVIDER_LABELS[provider.toLowerCase()];
  return legacyLabel ?? "Неизвестный сервис";
}

export function providerSupportsFavorite(provider: SyncProvider): boolean {
  return SYNC_PROVIDER_DEFINITIONS[provider].capabilities.updateFavorite;
}

export function providerUsesTenPointScore(provider: SyncProvider): boolean {
  return ADAPTER_CAPABILITIES_V2[SYNC_PROVIDER_TO_SERVICE[provider]].fields.score.scoreScale === 10;
}
