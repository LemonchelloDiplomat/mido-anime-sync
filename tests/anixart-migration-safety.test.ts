import { describe, expect, it } from "vitest";
import type { AnimeIdentity, AnimeSourceEntry, ServiceId } from "../src/core/types.js";
import {
  chooseSafeAutomaticLocalMergeEntry,
  isSafeAutomaticAnixartMergeMatch,
  type VerifiedCatalogueMergeEvidence,
} from "../src/core/identity-reconciliation.js";

function anime(id: string, externalIds: AnimeIdentity["externalIds"] = {}): AnimeIdentity {
  return {
    id,
    titles: { english: "Hell's Paradise", romaji: "Jigokuraku", synonyms: ["地獄楽"] },
    externalIds,
    year: 2023,
    format: "TV",
    episodes: 13,
  };
}

function evidence(service: ServiceId = "anilist"): VerifiedCatalogueMergeEvidence {
  return {
    score: 92,
    providers: [service],
    sharedExternalIds: [{ service, id: "128893" }],
    strongEvidenceProviders: [service],
  };
}

function localEntry(animeId: string, overrides: Partial<AnimeSourceEntry> = {}): AnimeSourceEntry {
  return {
    animeId,
    source: "local",
    status: "WATCHING",
    progress: 5,
    score: 8,
    favorite: true,
    updatedAt: "2026-12-09T10:00:00.000Z",
    ...overrides,
  };
}

describe("Anixart automatic migration safety", () => {
  it("accepts one exact shared canonical catalogue ID when metadata has no contradictions", () => {
    const source = anime("anixart:17853", { anixart: "17853" });
    const target = anime("mido:46d69", { myanimelist: "46569", anilist: "128893" });

    expect(isSafeAutomaticAnixartMergeMatch(source, target, evidence())).toBe(true);
  });

  it("rejects catalogue names without an exact shared external ID", () => {
    const source = anime("anixart:17853", { anixart: "17853" });
    const target = anime("mido:46d69", { myanimelist: "46569" });
    const unverified = { ...evidence(), sharedExternalIds: [] };

    expect(isSafeAutomaticAnixartMergeMatch(source, target, unverified)).toBe(false);
  });

  it("rejects known year and format contradictions", () => {
    const source = anime("anixart:17853", { anixart: "17853" });
    const target = anime("mido:46d69", { anilist: "128893" });
    target.year = 2021;
    expect(isSafeAutomaticAnixartMergeMatch(source, target, evidence())).toBe(false);

    target.year = 2023;
    target.format = "MOVIE";
    expect(isSafeAutomaticAnixartMergeMatch(source, target, evidence())).toBe(false);
  });

  it("rejects conflicting IDs for the same provider", () => {
    const source = anime("anixart:17853", { anixart: "17853", anilist: "111" });
    const target = anime("mido:46d69", { anilist: "222" });
    expect(isSafeAutomaticAnixartMergeMatch(source, target, evidence())).toBe(false);
  });

  it("requires a useful confidence score", () => {
    const source = anime("anixart:17853", { anixart: "17853" });
    const target = anime("mido:46d69", { anilist: "128893" });
    expect(isSafeAutomaticAnixartMergeMatch(source, target, { ...evidence(), score: 74 })).toBe(false);
  });
});

describe("safe local-entry selection during automatic duplicate merge", () => {
  it("keeps the source local entry when only the Anixart card has one", () => {
    expect(chooseSafeAutomaticLocalMergeEntry([localEntry("anixart:1")], [])).toBe("source");
  });

  it("keeps the target local entry when only the canonical card has one", () => {
    expect(chooseSafeAutomaticLocalMergeEntry([], [localEntry("mido:1")])).toBe("target");
  });

  it("chooses the target when both local entries contain identical user data", () => {
    expect(chooseSafeAutomaticLocalMergeEntry(
      [localEntry("anixart:1")],
      [localEntry("mido:1")],
    )).toBe("target");
  });

  it("blocks the merge when both cards contain different local user data", () => {
    expect(chooseSafeAutomaticLocalMergeEntry(
      [localEntry("anixart:1", { progress: 5 })],
      [localEntry("mido:1", { progress: 9 })],
    )).toBe("conflict");
  });

  it("returns none when neither card has a local list entry", () => {
    const remoteSource: AnimeSourceEntry = { ...localEntry("anixart:1"), source: "anixart" };
    const remoteTarget: AnimeSourceEntry = { ...localEntry("mido:1"), source: "myanimelist" };
    expect(chooseSafeAutomaticLocalMergeEntry([remoteSource], [remoteTarget])).toBe("none");
  });
});
