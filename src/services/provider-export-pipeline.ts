import type { AnimeListEntry, AnimeStatus, ServiceId } from "../core/types.js";
import { providerFieldSupports } from "../core/adapter-capabilities-v2.js";

export type ProviderExportField = "status" | "progress" | "score" | "favorite";
export type ProviderExportFieldValue = AnimeStatus | number | boolean | null;

export interface ProviderExportPayload {
  provider: ServiceId;
  externalId: string;
  fields: Partial<Record<ProviderExportField, ProviderExportFieldValue>>;
  unsupportedFields: ProviderExportField[];
}

export interface ProviderExportMapper {
  status?: (value: AnimeStatus) => unknown;
  progress?: (episodes: number) => unknown;
  score?: (normalizedScore: number | null) => unknown;
  favorite?: (value: boolean) => unknown;
}

/**
 * The shared export boundary emits only personal-list fields explicitly
 * writable by a provider. Catalog metadata, playback position and provider
 * snapshots are never included. Provider adapters can map normalized values
 * to their own enums/scales before transport.
 */
export function buildProviderExportPayload(
  provider: ServiceId,
  externalId: string,
  entry: AnimeListEntry,
  mapper: ProviderExportMapper = {},
): ProviderExportPayload {
  if (!externalId.trim()) throw new Error("Provider export requires an external ID.");
  const fields: ProviderExportPayload["fields"] = {};
  const unsupportedFields: ProviderExportField[] = [];

  if (providerFieldSupports(provider, "status", "write")) {
    fields.status = mapper.status ? mapper.status(entry.status) as AnimeStatus : entry.status;
  } else if (providerFieldSupports(provider, "status", "read")) unsupportedFields.push("status");

  if (providerFieldSupports(provider, "progress", "write")) {
    if (!Number.isSafeInteger(entry.progress) || entry.progress < 0) throw new Error("Episode progress must be a non-negative integer.");
    fields.progress = mapper.progress ? mapper.progress(entry.progress) as number : entry.progress;
  } else if (providerFieldSupports(provider, "progress", "read")) unsupportedFields.push("progress");

  if (providerFieldSupports(provider, "score", "write")) {
    if (entry.score !== null && (!Number.isFinite(entry.score) || entry.score < 0 || entry.score > 100)) {
      throw new Error("Normalized score must be between 0 and 100.");
    }
    fields.score = mapper.score ? mapper.score(entry.score) as number | null : entry.score;
  } else if (providerFieldSupports(provider, "score", "read")) unsupportedFields.push("score");

  if (providerFieldSupports(provider, "favorite", "write")) {
    fields.favorite = mapper.favorite ? mapper.favorite(entry.favorite) as boolean : entry.favorite;
  } else if (providerFieldSupports(provider, "favorite", "read")) unsupportedFields.push("favorite");

  return { provider, externalId, fields, unsupportedFields };
}

export interface ProviderExportAdapter<TPayload> {
  readonly provider: ServiceId;
  buildPayload(input: ProviderExportPayload): TPayload;
  write(payload: TPayload, signal?: AbortSignal): Promise<void>;
  verify(externalId: string, expected: ProviderExportPayload, signal?: AbortSignal): Promise<boolean>;
}
