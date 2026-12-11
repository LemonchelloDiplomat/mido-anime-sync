import { describe, expect, it } from "vitest";
import {
  ADAPTER_CAPABILITIES_V2,
  getAdapterCapabilitiesV2,
  providerFieldSupports,
} from "../src/core/adapter-capabilities-v2.js";
import {
  SYNC_PROVIDER_DEFINITIONS,
  getProviderLabel,
  getProviderServiceId,
  providerSupportsFavorite,
  providerUsesTenPointScore,
} from "../src/core/provider-capabilities.js";

describe("AdapterCapabilities v2", () => {
  it("contains exactly the six supported external services", () => {
    expect(Object.keys(ADAPTER_CAPABILITIES_V2).sort()).toEqual([
      "anilist", "animego", "anixart", "myanimelist", "shikimori", "yummyanime",
    ]);
  });

  it("keeps field read/write/import/export capabilities explicit", () => {
    for (const definition of Object.values(ADAPTER_CAPABILITIES_V2)) {
      for (const capability of Object.values(definition.fields)) {
        expect(typeof capability.read).toBe("boolean");
        expect(typeof capability.write).toBe("boolean");
        expect(capability.import).toBe(capability.read);
        expect(capability.export).toBe(capability.write);
      }
    }
  });

  it("describes verified streaming account capabilities without overclaiming", () => {
    expect(ADAPTER_CAPABILITIES_V2.animego.fields.progress).toMatchObject({
      read: true, write: true, import: true, export: true, unit: "episodes",
    });
    expect(ADAPTER_CAPABILITIES_V2.animego.fields.score).toMatchObject({
      read: true, write: true, scoreScale: 10,
    });
    expect(ADAPTER_CAPABILITIES_V2.anixart.catalog).toEqual({ search: false, details: false, episodes: false, voiceTracks: false });
    expect(ADAPTER_CAPABILITIES_V2.anixart.account).toMatchObject({ connect: true, listRead: true, fileImport: true, fileExport: false });
    expect(ADAPTER_CAPABILITIES_V2.anixart.fields).toMatchObject({
      status: { read: true, write: false, import: true, export: false },
      progress: { read: false, write: false, import: false, export: false },
      score: { read: true, write: false, scoreScale: 5 },
      favorite: { read: true, write: false },
    });
    expect(ADAPTER_CAPABILITIES_V2.yummyanime.fields).toMatchObject({
      status: { read: true, write: true },
      progress: { read: true, write: false, unit: "episodes" },
      score: { read: true, write: false, scoreScale: 10 },
      favorite: { read: true, write: true },
    });
  });

  it("keeps episode counts separate from per-video playback progress", () => {
    expect(ADAPTER_CAPABILITIES_V2.animego.fields.progress).toMatchObject({
      read: true, write: true, unit: "episodes",
    });
    expect(ADAPTER_CAPABILITIES_V2.animego.playbackProgress).toMatchObject({
      read: true, write: false,
    });
    expect(ADAPTER_CAPABILITIES_V2.yummyanime.fields.progress).toMatchObject({
      read: true, write: false, unit: "episodes",
    });
    expect(ADAPTER_CAPABILITIES_V2.yummyanime.playbackProgress).toMatchObject({
      read: true, write: true,
    });
  });

  it("does not confuse provider-native score scales", () => {
    expect(ADAPTER_CAPABILITIES_V2.myanimelist.fields.score.scoreScale).toBe(10);
    expect(ADAPTER_CAPABILITIES_V2.shikimori.fields.score.scoreScale).toBe(10);
    expect(ADAPTER_CAPABILITIES_V2.anixart.fields.score.scoreScale).toBe(5);
    expect(ADAPTER_CAPABILITIES_V2.anilist.fields.score.scoreScale).toBe("provider-configured");
  });

  it("returns defensive copies and answers per-field direction queries", () => {
    const copy = getAdapterCapabilitiesV2("animego");
    (copy.limitations as string[]).push("mutated");
    expect(ADAPTER_CAPABILITIES_V2.animego.limitations).not.toContain("mutated");
    expect(providerFieldSupports("animego", "progress", "write")).toBe(true);
    expect(providerFieldSupports("anixart", "progress", "import")).toBe(false);
  });

  it("keeps the legacy sync-provider API as a projection of v2", () => {
    expect(getProviderServiceId("mal")).toBe("myanimelist");
    expect(getProviderServiceId("anilist")).toBe("anilist");
    expect(getProviderServiceId("shikimori")).toBe("shikimori");
    expect(getProviderLabel("shikimori")).toBe("Shikimori");
    expect(providerSupportsFavorite("anilist")).toBe(true);
    expect(providerSupportsFavorite("mal")).toBe(false);
    expect(providerUsesTenPointScore("mal")).toBe(true);
    expect(providerUsesTenPointScore("shikimori")).toBe(true);
    expect(SYNC_PROVIDER_DEFINITIONS.shikimori.capabilities).toMatchObject({
      read: true, create: true, updateStatus: true, updateProgress: true,
      updateScore: true, updateFavorite: false, delete: true,
      importFile: false, exportFile: false,
    });
  });
});
