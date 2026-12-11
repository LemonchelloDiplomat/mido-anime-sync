import { describe, expect, it } from "vitest";
import type { AnimeIdentity } from "../src/core/types.js";
import { shareAnimeIdentity } from "../src/core/anime-identity.js";

function anime(id: string, externalIds: Partial<AnimeIdentity["externalIds"]> = {}): AnimeIdentity {
  return { id, externalIds } as AnimeIdentity;
}

describe("shareAnimeIdentity", () => {
  it("matches the same local identity", () => {
    expect(shareAnimeIdentity(anime("local-1"), anime("local-1"))).toBe(true);
  });

  it.each([
    "myanimelist",
    "anilist",
    "shikimori",
    "animego",
    "yummyanime",
    "anixart",
  ] as const)("matches a shared %s ID", (provider) => {
    expect(shareAnimeIdentity(
      anime("left", { [provider]: "123" }),
      anime("right", { [provider]: "123" }),
    )).toBe(true);
  });

  it("normalizes harmless whitespace around external IDs", () => {
    expect(shareAnimeIdentity(
      anime("left", { anixart: " 1952 " }),
      anime("right", { anixart: "1952" }),
    )).toBe(true);
  });

  it("does not match records without a shared identity", () => {
    expect(shareAnimeIdentity(
      anime("left", { anixart: "1952" }),
      anime("right", { animego: "214" }),
    )).toBe(false);
  });

  it("rejects a partial match when another provider ID conflicts", () => {
    expect(shareAnimeIdentity(
      anime("left", { anilist: "100", anixart: "1952" }),
      anime("right", { anilist: "100", anixart: "1953" }),
    )).toBe(false);
  });
});
