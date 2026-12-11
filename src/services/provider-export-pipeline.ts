import type { AnimeListEntry, AnimeStatus, ServiceId } from "../core/types.js";
import { providerFieldSupports } from "../core/adapter-capabilities-v2.js";

export type ProviderExportField = "status" | "progress" | "score" | "favorite";
export interface ProviderExportFields {
  status?: AnimeStatus;
  progress?: number;
  score?: number | null;
  favorite?: boolean;
}

export interface ProviderExportPayload {
  provider: ServiceId;
  externalId: string;
  fields: ProviderExportFields;
  unsupportedFields: ProviderExportField[];
}

export interface ProviderExportMapper {
  status?: (value: AnimeStatus) => AnimeStatus;
  progress?: (episodes: number) => number;
  score?: (normalizedScore: number | null) => number | null;
  favorite?: (value: boolean) => boolean;
}

/**
 * The shared export boundary emits only personal-list fields explicitly
 * writable by a provider. Catalog metadata, playback position and provider
 * snapshots are never included. Provider adapters can map normalized values
 * to their own enums/scales before transport.
 */
/**
 * Full-entry account endpoints replace all writable personal fields at once.
 * Refuse that write when the latest provider snapshot explicitly omitted a
 * writable field, otherwise a default null/zero could erase remote user data.
 */
export function getUnknownProviderExportFields(
  provider: ServiceId,
  entry: AnimeListEntry,
): ProviderExportField[] {
  return (["status", "progress", "score", "favorite"] as const).filter((field) =>
    providerFieldSupports(provider, field, "write") &&
    entry.sourceMetadata?.[field + "Known"] === false
  );
}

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
    fields.status = mapper.status ? mapper.status(entry.status) : entry.status;
  } else if (providerFieldSupports(provider, "status", "read")) unsupportedFields.push("status");

  if (providerFieldSupports(provider, "progress", "write")) {
    if (!Number.isSafeInteger(entry.progress) || entry.progress < 0) throw new Error("Episode progress must be a non-negative integer.");
    fields.progress = mapper.progress ? mapper.progress(entry.progress) : entry.progress;
  } else if (providerFieldSupports(provider, "progress", "read")) unsupportedFields.push("progress");

  if (providerFieldSupports(provider, "score", "write")) {
    if (entry.score !== null && (!Number.isFinite(entry.score) || entry.score < 0 || entry.score > 100)) {
      throw new Error("Normalized score must be between 0 and 100.");
    }
    fields.score = mapper.score ? mapper.score(entry.score) : entry.score;
  } else if (providerFieldSupports(provider, "score", "read")) unsupportedFields.push("score");

  if (providerFieldSupports(provider, "favorite", "write")) {
    fields.favorite = mapper.favorite ? mapper.favorite(entry.favorite) : entry.favorite;
  } else if (providerFieldSupports(provider, "favorite", "read")) unsupportedFields.push("favorite");

  return { provider, externalId, fields, unsupportedFields };
}

export interface ProviderExportAdapter<TPayload> {
  readonly provider: ServiceId;
  buildPayload(input: ProviderExportPayload): TPayload;
  write(payload: TPayload, signal?: AbortSignal): Promise<void>;
  verify(externalId: string, expected: ProviderExportPayload, signal?: AbortSignal): Promise<boolean>;
}
