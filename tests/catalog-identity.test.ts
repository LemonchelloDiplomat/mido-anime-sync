import { describe, expect, it } from "vitest";
import { sharesAnimeIdentity } from "../src/core/catalog-identity.js";

describe("sharesAnimeIdentity", () => {
  it("matches the same Mido identity", () => {
    expect(sharesAnimeIdentity(
      { id: "mido:1", externalIds: {} },
      { id: "mido:1", externalIds: {} },
    )).toBe(true);
  });

  it.each(["myanimelist", "anilist", "shikimori", "animego", "anixart", "yummyanime"] as const)(
    "matches a shared %s ID",
    (provider) => {
      expect(sharesAnimeIdentity(
        { id: "candidate", externalIds: { [provider]: "12345" } },
        { id: "existing", externalIds: { [provider]: "12345" } },
      )).toBe(true);
    },
  );

  it("recognizes a legacy provider ID stored only in the primary key", () => {
    expect(sharesAnimeIdentity(
      { id: "mido:canonical", externalIds: { animego: "162" } },
      { id: "animego:162", externalIds: {} },
    )).toBe(true);
  });

  it("maps the legacy mal prefix to the MyAnimeList provider", () => {
    expect(sharesAnimeIdentity(
      { id: "mido:canonical", externalIds: { myanimelist: "123" } },
      { id: "mal:123", externalIds: {} },
    )).toBe(true);
  });

  it("does not infer provider IDs from unknown ID prefixes", () => {
    expect(sharesAnimeIdentity(
      { id: "mido:162", externalIds: { animego: "162" } },
      { id: "custom:162", externalIds: {} },
    )).toBe(false);
  });

  it("does not compare IDs belonging to different providers", () => {
    expect(sharesAnimeIdentity(
      { id: "candidate", externalIds: { anilist: "12345" } },
      { id: "existing", externalIds: { animego: "12345" } },
    )).toBe(false);
  });

  it("does not treat missing or whitespace-only IDs as a match", () => {
    expect(sharesAnimeIdentity(
      { id: "candidate", externalIds: { anilist: " " } },
      { id: "existing", externalIds: { anilist: "" } },
    )).toBe(false);
  });
});
