import { describe, expect, it } from "vitest";
import type { AnimeIdentity } from "./types.js";
import { attachResolvedExternalIds, resolveExternalId } from "./external-id-resolver.js";

function anime(id: string, externalIds: AnimeIdentity["externalIds"] = {}, overrides: Partial<AnimeIdentity> = {}): AnimeIdentity {
  return {
    id,
    titles: { romaji: "Example", synonyms: [] },
    externalIds,
    year: 2024,
    episodes: 12,
    ...overrides,
  };
}

describe("Unified External ID Resolver", () => {
  it("matches records through any exact shared provider ID", () => {
    const incoming = anime("anixart:1952", { anixart: "1952", myanimelist: "123" });
    const local = anime("animego:214", { animego: "214", myanimelist: "123" });
    const result = resolveExternalId(incoming, [local]);
    expect(result.status).toBe("matched");
    expect(result.matchedAnime?.id).toBe("animego:214");
    expect(result.sharedIds).toEqual([{ service: "myanimelist", id: "123" }]);
  });

  it("does not merge identical titles without a shared external ID", () => {
    const result = resolveExternalId(anime("anixart:1952", { anixart: "1952" }), [
      anime("animego:214", { animego: "214" }),
    ]);
    expect(result.status).toBe("new");
  });

  it("does not treat a different episode count as an identity conflict", () => {
    const result = resolveExternalId(
      anime("anixart:1952", { myanimelist: "123" }, { episodes: 24 }),
      [anime("animego:214", { myanimelist: "123" }, { episodes: 120 })],
    );
    expect(result.status).toBe("matched");
  });

  it("routes duplicate external-ID targets to review", () => {
    const incoming = anime("anixart:1952", { myanimelist: "123" });
    const result = resolveExternalId(incoming, [
      anime("local:1", { myanimelist: "123" }),
      anime("local:2", { myanimelist: "123" }),
    ]);
    expect(result.status).toBe("review");
    expect(result.candidateIds).toEqual(["local:1", "local:2"]);
  });

  it("blocks cross-provider matches when same-provider IDs conflict", () => {
    const result = resolveExternalId(
      anime("anixart:1952", { myanimelist: "123", animego: "999" }),
      [anime("animego:214", { myanimelist: "123", animego: "214" })],
    );
    expect(result.status).toBe("review");
    expect(result.conflicts).toEqual([{ service: "animego", incomingId: "999", existingId: "214" }]);
  });

  it("accepts only an existing explicitly confirmed target", () => {
    const incoming = anime("anixart:1952", { anixart: "1952" });
    const local = anime("animego:214", { animego: "214" });
    expect(resolveExternalId(incoming, [local], { confirmedTargetId: "animego:214" }).status).toBe("matched");
    expect(resolveExternalId(incoming, [local], { confirmedTargetId: "missing" }).status).toBe("review");
  });

  it("resolves legacy provider IDs stored only in the primary key", () => {
    const incoming = anime("anilist:999", { anilist: "999", animego: "214" });
    const legacyLocal = anime("animego:214", {});
    const result = resolveExternalId(incoming, [legacyLocal]);
    expect(result.status).toBe("matched");
    expect(result.sharedIds).toEqual([{ service: "animego", id: "214" }]);
  });

  it("promotes a legacy primary-key ID when attaching newly discovered IDs", () => {
    const result = attachResolvedExternalIds(
      anime("animego:214", {}),
      anime("anilist:999", { anilist: "999", myanimelist: "123" }),
    );
    expect(result.externalIds).toEqual({
      animego: "214",
      anilist: "999",
      myanimelist: "123",
    });
  });

  it("fills missing IDs without overwriting existing IDs", () => {
    const result = attachResolvedExternalIds(
      anime("animego:214", { animego: "214", anilist: "old" }),
      anime("anixart:1952", { anixart: "1952", anilist: "new", myanimelist: "123" }),
    );
    expect(result.externalIds).toEqual({ animego: "214", anilist: "old", anixart: "1952", myanimelist: "123" });
  });
});
