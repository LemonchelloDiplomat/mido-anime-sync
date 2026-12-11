import {describe,expect,it} from "vitest";
import type {AnimeIdentity,AnimeListEntry} from "../src/core/types.js";
import {createStreamingTrackerSyncPlan,findExactTrackerMatch,suggestTrackerMatches} from "../src/services/streaming-tracker-sync.js";
function anime(id:string,title:string,externalId?:string):AnimeIdentity{return{id,titles:{english:title,synonyms:[]},externalIds:externalId?{yummyanime:externalId}:{},year:2020,format:"TV"};}
function entry(animeId:string,progress:number,updatedAt="2026-01-01T00:00:00.000Z"):AnimeListEntry{return{animeId,status:"WATCHING",progress,score:null,favorite:false,updatedAt,source:"yummyanime"};}
describe("streaming tracker sync",()=>{
 it("automatically matches only unique exact provider IDs",()=>{const local=[anime("local:1","Example","77")];expect(findExactTrackerMatch(anime("remote:1","Other","77"),local,"yummyanime")?.id).toBe("local:1");expect(findExactTrackerMatch(anime("remote:2","Example"),local,"yummyanime")).toBeNull();expect(findExactTrackerMatch(anime("remote:3","Example","77"),[...local,anime("local:2","Duplicate","77")],"yummyanime")).toBeNull();});
 it("suggests title candidates for manual review",()=>{const found=suggestTrackerMatches(anime("r","Fullmetal Alchemist"),[anime("l1","Fullmetal Alchemist"),anime("l2","Naruto")]);expect(found).toHaveLength(1);expect(found[0]?.anime.id).toBe("l1");});
 it("offers exact title matches when the imported year is missing and warns about missing evidence",()=>{const incoming:AnimeIdentity={...anime("r","91 Days"),year:null,episodes:null};const local:AnimeIdentity={...anime("l","91 Days"),year:2016,episodes:12};const found=suggestTrackerMatches(incoming,[local]);expect(found).toHaveLength(1);expect(found[0]?.matchKind).toBe("exact-title");expect(found[0]?.warnings).toContain("год не указан у одной из записей");});
 it("shows episode-count differences as a manual-review warning instead of silently hiding an exact title",()=>{const incoming:AnimeIdentity={...anime("r","Example"),episodes:120};const local:AnimeIdentity={...anime("l","Example"),episodes:24};const found=suggestTrackerMatches(incoming,[local]);expect(found[0]?.warnings).toContain("число серий различается: 120 / 24");});
 it("does not suggest a different explicitly numbered season",()=>{const incoming=anime("r","Kuroko no Basuke TV-2");const local=anime("l","Kuroko no Basuke");expect(suggestTrackerMatches(incoming,[local])).toHaveLength(0);});
 it("does not suggest a candidate with a conflicting ID from the same provider",()=>{const incoming=anime("r","Fullmetal Alchemist","remote-2");const local=anime("l","Fullmetal Alchemist","local-1");expect(suggestTrackerMatches(incoming,[local])).toHaveLength(0);});
 it("allows different IDs belonging to different providers",()=>{const incoming:AnimeIdentity={...anime("r","Fullmetal Alchemist"),externalIds:{anixart:"22"}};const local:AnimeIdentity={...anime("l","Fullmetal Alchemist"),externalIds:{animego:"55"}};expect(suggestTrackerMatches(incoming,[local])).toHaveLength(1);});
 it("keeps exact title candidates ahead of approximate title candidates",()=>{const incoming=anime("r","Fullmetal Alchemist");const exact=anime("z","Fullmetal Alchemist");const approximate=anime("a","Fullmetal Alchemist Brotherhood");const found=suggestTrackerMatches(incoming,[approximate,exact]);expect(found[0]?.anime.id).toBe("z");});
 it("plans a local-only status change as a remote update when the provider supports status writes",()=>{const a=anime("l","Example","77");const baseline={...entry("l",4),status:"WATCHING" as const};const localEntry={...entry("l",4),status:"COMPLETED" as const};const remoteEntry={...entry("r",4),status:"WATCHING" as const};const plan=createStreamingTrackerSyncPlan("yummyanime",[{anime:a,entry:localEntry,baseline}],[{anime:anime("r","Example","77"),entry:remoteEntry}]);expect(plan.remoteUpdates[0]?.entry.status).toBe("COMPLETED");expect(plan.conflicts).toHaveLength(0);});
 it("synchronizes YummyAnime status, episode count and score with a field-level baseline",()=>{
  const a=anime("l","Example","77");
  const baseline={...entry("l",4),"score":60};
  const localEntry={...entry("l",6),"score":80};
  const remoteEntry={...entry("r",4),"score":60};
  const localOnly=createStreamingTrackerSyncPlan("yummyanime",[{anime:a,entry:localEntry,baseline}],[{anime:anime("r","Example","77"),entry:remoteEntry}]);
  expect(localOnly.remoteUpdates[0]?.fields).toEqual(["progress","score"]);
  expect(localOnly.remoteUpdates[0]?.entry.progress).toBe(6);
  expect(localOnly.remoteUpdates[0]?.entry.score).toBe(80);
  expect(localOnly.unsupportedLocalChanges).toHaveLength(0);
  const remoteChanged=createStreamingTrackerSyncPlan("yummyanime",[
    {anime:a,entry:entry("l",4),baseline:entry("l",4)},
  ],[{anime:anime("r","Example","77"),entry:entry("r",5)}]);
  expect(remoteChanged.localUpdates[0]?.fields).toEqual(["progress"]);
  expect(remoteChanged.remoteUpdates).toHaveLength(0);
 });

 it("treats Anixart as read-only and does not plan remote writes",()=>{
  const a:AnimeIdentity={...anime("l","Example"),externalIds:{anixart:"77"}};
  const baseline:AnimeListEntry={...entry("l",4),source:"anixart",status:"WATCHING"};
  const localEntry:AnimeListEntry={...baseline,status:"COMPLETED",updatedAt:"2026-01-03T00:00:00.000Z"};
  const remoteEntry:AnimeListEntry={...baseline,animeId:"r",status:"WATCHING"};
  const plan=createStreamingTrackerSyncPlan("anixart",[{anime:a,entry:localEntry,baseline}],[{anime:{...a,id:"r"},entry:remoteEntry}]);
  expect(plan.remoteUpdates).toHaveLength(0);
  expect(plan.unsupportedLocalChanges[0]?.fields).toEqual(["status"]);
 });

 it("never infers a deletion from a missing remote row",()=>{const a=anime("l","Example","77");const plan=createStreamingTrackerSyncPlan("yummyanime",[{anime:a,entry:entry("l",2),baseline:entry("l",2)}],[]);expect(plan.deletions).toEqual([]);expect(plan.unmatchedLocal).toHaveLength(1);expect(plan.remoteUpdates).toHaveLength(0);});
 it("uses last-modified-wins for YummyAnime concurrent field changes",()=>{
  const a=anime("l","Example","77");
  const baseline=entry("l",4,"2026-01-01T00:00:00.000Z");
  const localNewer=entry("l",6,"2026-01-03T00:00:00.000Z");
  const remoteOlder=entry("r",5,"2026-01-02T00:00:00.000Z");
  const localWins=createStreamingTrackerSyncPlan("yummyanime",[
    {anime:a,entry:localNewer,baseline},
  ],[{anime:anime("r","Example","77"),entry:remoteOlder}],{conflictPolicy:"last-modified-wins"});
  expect(localWins.remoteUpdates[0]?.entry.progress).toBe(6);
  expect(localWins.localUpdates).toHaveLength(0);
  expect(localWins.conflicts).toHaveLength(0);

  const localOlder=entry("l",6,"2026-01-02T00:00:00.000Z");
  const remoteNewer=entry("r",5,"2026-01-03T00:00:00.000Z");
  const remoteWins=createStreamingTrackerSyncPlan("yummyanime",[
    {anime:a,entry:localOlder,baseline},
  ],[{anime:anime("r","Example","77"),entry:remoteNewer}],{conflictPolicy:"last-modified-wins"});
  expect(remoteWins.localUpdates[0]?.entry.progress).toBe(5);
  expect(remoteWins.remoteUpdates).toHaveLength(0);
  expect(remoteWins.conflicts).toHaveLength(0);
 });
 it("reports concurrent changes on the same field",()=>{const a=anime("l","Example","77");const plan=createStreamingTrackerSyncPlan("yummyanime",[{anime:a,entry:entry("l",6),baseline:entry("l",4)}],[{anime:anime("r","Example","77"),entry:entry("r",5)}]);expect(plan.conflicts[0]?.field).toBe("progress");expect(plan.remoteUpdates).toHaveLength(0);});
 it("applies independent fields while keeping conflicting fields untouched on both sides",()=>{
  const a=anime("l","Example","77");
  const baseline={...entry("l",4),"status":"WATCHING" as const,"favorite":false};
  const localEntry={...entry("l",4),"status":"COMPLETED" as const,"favorite":true};
  const remoteEntry={...entry("r",4),"status":"DROPPED" as const,"favorite":false};
  const plan=createStreamingTrackerSyncPlan("yummyanime",[{anime:a,entry:localEntry,baseline}],[{anime:anime("r","Example","77"),entry:remoteEntry}]);
  expect(plan.conflicts).toEqual([{animeId:"l",field:"status",localValue:"COMPLETED",remoteValue:"DROPPED",baselineValue:"WATCHING"}]);
  expect(plan.localUpdates).toHaveLength(0);
  expect(plan.remoteUpdates[0]?.fields).toEqual(["favorite"]);
  expect(plan.remoteUpdates[0]?.entry.status).toBe("DROPPED");
  expect(plan.remoteUpdates[0]?.entry.favorite).toBe(true);
 });
 it("keeps each outgoing entry based on its own side when independent fields change in both directions",()=>{
  const a=anime("l","Example","77");
  const baseline={...entry("l",4),"status":"WATCHING" as const,"favorite":false};
  const localEntry={...entry("l",4),"status":"WATCHING" as const,"favorite":true};
  const remoteEntry={...entry("r",4),"status":"COMPLETED" as const,"favorite":false};
  const plan=createStreamingTrackerSyncPlan("yummyanime",[{anime:a,entry:localEntry,baseline}],[{anime:anime("r","Example","77"),entry:remoteEntry}]);
  expect(plan.localUpdates[0]?.fields).toEqual(["status"]);
  expect(plan.localUpdates[0]?.entry.favorite).toBe(true);
  expect(plan.remoteUpdates[0]?.fields).toEqual(["favorite"]);
  expect(plan.remoteUpdates[0]?.entry.status).toBe("COMPLETED");
  expect(plan.remoteUpdates[0]?.entry.favorite).toBe(true);
 });
});
