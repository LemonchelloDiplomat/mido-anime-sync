import type { AnimeIdentity, AnimeListEntry, AnimeStatus } from "../core/types.js";
import type { StreamingProviderId } from "./streaming-provider.js";
export type TrackerField = "status" | "progress" | "score" | "favorite";
export interface TrackerConflict { animeId: string; field: TrackerField; localValue: unknown; remoteValue: unknown; baselineValue: unknown; }
export interface TrackerChange { animeId: string; externalId: string; fields: TrackerField[]; entry: AnimeListEntry; }
export interface TrackerSyncPlan {
  provider: StreamingProviderId; remoteUpdates: TrackerChange[]; localUpdates: TrackerChange[];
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
export function findExactTrackerMatch(incoming: AnimeIdentity, local: readonly AnimeIdentity[], provider: StreamingProviderId): AnimeIdentity | null {
  const id = incoming.externalIds[provider]; if (!id) return null;
  const matches = local.filter(item => item.externalIds[provider] === id);
  return matches.length === 1 ? matches[0]! : null;
}
export interface TrackerMatchSuggestion { anime: AnimeIdentity; score: number; }
export function suggestTrackerMatches(incoming: AnimeIdentity, local: readonly AnimeIdentity[], limit = 5): TrackerMatchSuggestion[] {
  return local.map(anime => {
    if (incoming.year != null && anime.year != null && Math.abs(incoming.year - anime.year) > 1) return { anime, score: 0 };
    if (incoming.format && anime.format && incoming.format !== "UNKNOWN" && anime.format !== "UNKNOWN" && incoming.format !== anime.format) return { anime, score: 0 };
    return { anime, score: Math.max(0, ...variants(incoming).flatMap(a => variants(anime).map(b => similarity(a, b)))) };
  }).filter(item => item.score >= 0.72).sort((a,b) => b.score-a.score).slice(0, Math.max(0, limit));
}
/** Conservative field-level three-way plan. It never performs writes or infers deletions. */
export function createStreamingTrackerSyncPlan(
  provider: StreamingProviderId,
  local: readonly { anime: AnimeIdentity; entry?: AnimeListEntry; baseline?: AnimeListEntry }[],
  remote: readonly { anime: AnimeIdentity; entry: AnimeListEntry }[],
): TrackerSyncPlan {
  const localById = new Map<string, typeof local[number]>(); const remoteById = new Map<string, typeof remote[number]>();
  for (const item of local) { const id=item.anime.externalIds[provider]; if (!id) continue; if(localById.has(id)) throw new Error("Duplicate local external ID: "+id); localById.set(id,item); }
  for (const item of remote) { const id=item.anime.externalIds[provider]; if (!id) continue; if(remoteById.has(id)) throw new Error("Duplicate remote external ID: "+id); remoteById.set(id,item); }
  const plan: TrackerSyncPlan = { provider, remoteUpdates:[], localUpdates:[], conflicts:[], unmatchedRemote:[], unmatchedLocal:[], unchanged:0, deletions:[] };
  for (const [externalId, item] of localById) {
    if (!item.entry) continue;
    const other=remoteById.get(externalId);
    if (!other) { plan.unmatchedLocal.push(item.anime); continue; }
    const desired={...item.entry}; const toLocal:TrackerField[]=[]; const toRemote:TrackerField[]=[]; let touched=0;
    for (const field of FIELDS) {
      const remoteFieldKnown =
        (field === "status" && other.entry.sourceMetadata?.statusKnown === false) ||
        (field === "progress" && other.entry.sourceMetadata?.progressKnown === false) ||
        (field === "score" && other.entry.sourceMetadata?.scoreKnown === false) ||
        (field === "favorite" && other.entry.sourceMetadata?.favoriteKnown === false);
      const lv=item.entry[field]; const rv=other.entry[field];
      if (remoteFieldKnown) {
        // An omitted field in the provider response is not a remote value of
        // zero/null/false. But it must not suppress a known local edit either:
        // compare the local value with the last provider baseline and push only
        // when the canonical local library has actually changed.
        const localChanged = item.baseline
          ? !Object.is(lv, item.baseline[field])
          : true;
        if (localChanged) {
          touched++;
          toRemote.push(field);
        }
        continue;
      }
      if(Object.is(lv,rv)) continue; touched++;
      if(item.baseline) {
        const bv=item.baseline[field]; const lc=!Object.is(lv,bv); const rc=!Object.is(rv,bv);
        if(lc&&rc) {
          const localTime=Date.parse(item.entry.updatedAt);
          const remoteTime=Date.parse(other.entry.updatedAt);
          if(!Number.isFinite(localTime)||!Number.isFinite(remoteTime)||Math.abs(localTime-remoteTime)<=1000) {
            plan.conflicts.push({animeId:item.anime.id,field,localValue:lv,remoteValue:rv,baselineValue:bv});
          } else if(remoteTime>localTime) {
            (desired as unknown as Record<string,unknown>)[field]=rv;
            toLocal.push(field);
          } else {
            toRemote.push(field);
          }
          continue;
        }
        if(rc) { (desired as unknown as Record<string,unknown>)[field]=rv; toLocal.push(field); } else if(lc) toRemote.push(field);
      } else {
        const lt=Date.parse(item.entry.updatedAt); const rt=Date.parse(other.entry.updatedAt);
        // On first sync there is no baseline. The newest timestamp wins;
        // missing/equal timestamps fall back to the canonical local library.
        if(Number.isFinite(lt)&&Number.isFinite(rt)&&rt>lt+1000) {
          (desired as unknown as Record<string,unknown>)[field]=rv;
          toLocal.push(field);
        } else {
          toRemote.push(field);
        }
      }
    }
    if(!touched) { plan.unchanged++; continue; }
    if(toLocal.length) plan.localUpdates.push({animeId:item.anime.id,externalId,fields:toLocal,entry:{...desired,animeId:item.anime.id,source:provider}});
    if(toRemote.length) plan.remoteUpdates.push({animeId:item.anime.id,externalId,fields:toRemote,entry:{...desired,animeId:item.anime.id,source:provider}});
  }
  for(const [externalId,item] of remoteById) if(!localById.has(externalId)) plan.unmatchedRemote.push(item.anime);
  return plan;
}
export const STREAMING_TRACKER_STATUS_VALUES: readonly AnimeStatus[] = ["PLANNING","WATCHING","COMPLETED","ON_HOLD","DROPPED","REWATCHING"];


/** Counts field-level writes, not merely the number of affected anime titles. */
export function countTrackerSyncOperations(plan: TrackerSyncPlan): number {
  return [...plan.localUpdates, ...plan.remoteUpdates]
    .reduce((total, change) => total + change.fields.length, 0);
}
