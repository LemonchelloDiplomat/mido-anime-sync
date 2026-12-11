import type { AnimeIdentity, AnimeListEntry, AnimeStatus, ServiceId } from "../core/types.js";
import { providerFieldSupports } from "../core/adapter-capabilities-v2.js";
import { getAnimeSeasonEvidence } from "../core/matching.js";
export type TrackerField = "status" | "progress" | "score" | "favorite";
export interface TrackerConflict { animeId: string; field: TrackerField; localValue: unknown; remoteValue: unknown; baselineValue: unknown; }
export interface TrackerChange { animeId: string; externalId: string; fields: TrackerField[]; entry: AnimeListEntry; }
export interface TrackerSyncPlan {
  provider: ServiceId; remoteUpdates: TrackerChange[]; localUpdates: TrackerChange[];
  unsupportedLocalChanges: TrackerChange[];
  conflicts: TrackerConflict[]; unmatchedRemote: AnimeIdentity[]; unmatchedLocal: AnimeIdentity[];
  unchanged: number; deletions: [];
}
const FIELDS: readonly TrackerField[] = ["status", "progress", "score", "favorite"];
const normalize = (value: string) => value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
function variants(anime: AnimeIdentity): string[] {
  return [anime.titles.english, anime.titles.romaji, anime.titles.native, ...anime.titles.synonyms]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0);
}
function similarity(a: string, b: string): number {
  const left = normalize(a); const right = normalize(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  const grams = (value: string) => new Set(Array.from({ length: Math.max(0, value.length - 1) }, (_, i) => value.slice(i, i + 2)));
  const x = grams(" " + left + " "); const y = grams(" " + right + " ");
  let overlap = 0; for (const gram of x) if (y.has(gram)) overlap += 1;
  return x.size + y.size ? 2 * overlap / (x.size + y.size) : 0;
}
export function findExactTrackerMatch(incoming: AnimeIdentity, local: readonly AnimeIdentity[], provider: ServiceId): AnimeIdentity | null {
  const id = incoming.externalIds[provider]; if (!id) return null;
  const matches = local.filter(item => item.externalIds[provider] === id);
  return matches.length === 1 ? matches[0]! : null;
}
export interface TrackerMatchSuggestion {
  anime: AnimeIdentity;
  score: number;
  matchKind: "exact-title" | "similar-title";
  warnings: string[];
}
export function suggestTrackerMatches(incoming: AnimeIdentity, local: readonly AnimeIdentity[], limit = 5): TrackerMatchSuggestion[] {
  return local.map(anime => {
    if (incoming.year != null && anime.year != null && Math.abs(incoming.year - anime.year) > 1) return null;
    if (incoming.format && anime.format && incoming.format !== "UNKNOWN" && anime.format !== "UNKNOWN" && incoming.format !== anime.format) return null;

    // A different ID from the same provider is a hard identity conflict.
    // IDs from different providers are expected to differ and are not compared.
    for (const [service, externalId] of Object.entries(incoming.externalIds)) {
      const candidateId = anime.externalIds[service as keyof AnimeIdentity["externalIds"]];
      if (externalId && candidateId && externalId.trim() !== candidateId.trim()) return null;
    }

    // Never offer a different explicitly numbered season as a merge target.
    if (getAnimeSeasonEvidence(incoming, anime).conflict) return null;

    const incomingVariants = variants(incoming);
    const localVariants = variants(anime);
    const exactTitle = incomingVariants.some(a => localVariants.some(b => normalize(a) === normalize(b)));
    const score = exactTitle ? 1 : Math.max(0, ...incomingVariants.flatMap(a => localVariants.map(b => similarity(a, b))));
    // Manual review can safely show weaker candidates because no merge happens
    // until the user explicitly selects one. Keep the threshold conservative.
    if (!exactTitle && score < 0.62) return null;

    const warnings: string[] = [];
    if (incoming.year == null || anime.year == null) warnings.push("год не указан у одной из записей");
    if (!incoming.format || incoming.format === "UNKNOWN" || !anime.format || anime.format === "UNKNOWN") warnings.push("формат не подтверждён");
    if (incoming.episodes != null && anime.episodes != null && incoming.episodes !== anime.episodes) {
      warnings.push(`число серий различается: ${incoming.episodes} / ${anime.episodes}`);
    }
    if (incoming.durationMinutes != null && anime.durationMinutes != null &&
        Math.abs(incoming.durationMinutes - anime.durationMinutes) >= 5) {
      warnings.push(`длительность серии различается: ${incoming.durationMinutes} / ${anime.durationMinutes} мин`);
    }
    return { anime, score, matchKind: exactTitle ? "exact-title" as const : "similar-title" as const, warnings };
  }).filter((item): item is TrackerMatchSuggestion => item !== null)
    .sort((a,b) => Number(b.matchKind === "exact-title") - Number(a.matchKind === "exact-title") ||
      b.score-a.score || a.anime.id.localeCompare(b.anime.id))
    .slice(0, Math.max(0, limit));
}
/** Conservative field-level three-way plan. It never performs writes or infers deletions. */
export function createStreamingTrackerSyncPlan(
  provider: ServiceId,
  local: readonly { anime: AnimeIdentity; entry?: AnimeListEntry; baseline?: AnimeListEntry }[],
  remote: readonly { anime: AnimeIdentity; entry: AnimeListEntry }[],
  options: { conflictPolicy?: "manual" | "last-modified-wins" } = {},
): TrackerSyncPlan {
  const localById = new Map<string, typeof local[number]>(); const remoteById = new Map<string, typeof remote[number]>();
  for (const item of local) { const id=item.anime.externalIds[provider]; if (!id) continue; if(localById.has(id)) throw new Error("Duplicate local external ID: "+id); localById.set(id,item); }
  for (const item of remote) { const id=item.anime.externalIds[provider]; if (!id) continue; if(remoteById.has(id)) throw new Error("Duplicate remote external ID: "+id); remoteById.set(id,item); }
  const plan: TrackerSyncPlan = { provider, remoteUpdates:[], localUpdates:[], unsupportedLocalChanges:[], conflicts:[], unmatchedRemote:[], unmatchedLocal:[], unchanged:0, deletions:[] };
  for (const [externalId, item] of localById) {
    if (!item.entry) continue;
    const other=remoteById.get(externalId);
    if (!other) { plan.unmatchedLocal.push(item.anime); continue; }
    // Build each side from its own current snapshot. This is important when
    // adapters serialize complete entries: a conflict in one field must not
    // accidentally overwrite that field while applying another field's change.
    const localDesired={...item.entry}; const remoteDesired={...other.entry};
    const toLocal:TrackerField[]=[]; const toRemote:TrackerField[]=[]; const unsupportedLocal:TrackerField[]=[]; let touched=0;
    const localTimestamp=Date.parse(item.entry.updatedAt); const remoteTimestamp=Date.parse(other.entry.updatedAt);
    for (const field of FIELDS) {
      if (!providerFieldSupports(provider, field, "read")) continue;
      const knownKey = field + "Known";
      if (other.entry.sourceMetadata?.[knownKey] === false) continue;
      const canWrite = providerFieldSupports(provider, field, "write");
      const lv=item.entry[field]; const rv=other.entry[field]; if(Object.is(lv,rv)) continue; touched++;
      if(item.baseline && item.baseline.sourceMetadata?.[knownKey] !== false) {
        const bv=item.baseline[field]; const localChanged=!Object.is(lv,bv); const remoteChanged=!Object.is(rv,bv);
        if(localChanged&&remoteChanged) {
          if(options.conflictPolicy==="last-modified-wins"&&
              Number.isFinite(localTimestamp)&&Number.isFinite(remoteTimestamp)&&localTimestamp!==remoteTimestamp) {
            if(remoteTimestamp>localTimestamp) {
              (localDesired as unknown as Record<string,unknown>)[field]=rv;
              toLocal.push(field);
            } else {
              (remoteDesired as unknown as Record<string,unknown>)[field]=lv;
              toRemote.push(field);
            }
            continue;
          }
          plan.conflicts.push({animeId:item.anime.id,field,localValue:lv,remoteValue:rv,baselineValue:bv});
          continue;
        }
        if(remoteChanged) { (localDesired as unknown as Record<string,unknown>)[field]=rv; toLocal.push(field); }
        else if(localChanged) { if(canWrite) { (remoteDesired as unknown as Record<string,unknown>)[field]=lv; toRemote.push(field); } else unsupportedLocal.push(field); }
      } else {
        if(!Number.isFinite(localTimestamp)||!Number.isFinite(remoteTimestamp)||Math.abs(localTimestamp-remoteTimestamp)<=1000) {
          plan.conflicts.push({animeId:item.anime.id,field,localValue:lv,remoteValue:rv,baselineValue:undefined});
        } else if(remoteTimestamp>localTimestamp) {
          (localDesired as unknown as Record<string,unknown>)[field]=rv; toLocal.push(field);
        } else if (canWrite) {
          (remoteDesired as unknown as Record<string,unknown>)[field]=lv; toRemote.push(field);
        } else {
          unsupportedLocal.push(field);
        }
      }
    }
    if(!touched) { plan.unchanged++; continue; }
    if(unsupportedLocal.length) plan.unsupportedLocalChanges.push({animeId:item.anime.id,externalId,fields:unsupportedLocal,entry:{...localDesired,animeId:item.anime.id,source:provider}});
    if(toLocal.length) plan.localUpdates.push({animeId:item.anime.id,externalId,fields:toLocal,entry:{...localDesired,animeId:item.anime.id,source:provider}});
    if(toRemote.length) plan.remoteUpdates.push({animeId:item.anime.id,externalId,fields:toRemote,entry:{...remoteDesired,animeId:item.anime.id,source:provider}});
  }
  for(const [externalId,item] of remoteById) if(!localById.has(externalId)) plan.unmatchedRemote.push(item.anime);
  return plan;
}
export const STREAMING_TRACKER_STATUS_VALUES: readonly AnimeStatus[] = ["PLANNING","WATCHING","COMPLETED","ON_HOLD","DROPPED","REWATCHING"];
