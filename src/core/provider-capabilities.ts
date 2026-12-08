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

export function getProviderServiceId(provider: SyncProvider): ServiceId {
  return SYNC_PROVIDER_DEFINITIONS[provider].service;
}

export function getProviderLabel(provider: SyncProvider): string {
  return SYNC_PROVIDER_DEFINITIONS[provider].label;
}

export function providerSupportsFavorite(provider: SyncProvider): boolean {
  return SYNC_PROVIDER_DEFINITIONS[provider].capabilities.updateFavorite;
}

export function providerUsesTenPointScore(provider: SyncProvider): boolean {
  return ADAPTER_CAPABILITIES_V2[SYNC_PROVIDER_TO_SERVICE[provider]].fields.score.scoreScale === 10;
}
