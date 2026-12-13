import { describe, expect, it, vi } from "vitest";
import type { IntegrationStatus } from "../src/services/integrations-api.js";
import type { StreamingAccountStatus } from "../src/services/streaming-account-manager.js";
import type { StreamingRuntime } from "../src/services/platform/streaming-runtime.js";
import type { YummyAnimeConnectionStatus } from "../src/services/yummyanime-api.js";
import { restoreProviderConnections } from "../src/services/provider-connection-bootstrap.js";

const integrations: IntegrationStatus = {
  server: { ok: true, mode: "local" },
  myanimelist: { configured: true, connected: true, username: "mal-user" },
  anilist: { configured: true, connected: true, username: "ani-user" },
  shikimori: { configured: true, connected: true, username: "shiki-user" },
};

const yummyAnime: YummyAnimeConnectionStatus = {
  configured: true,
  connected: true,
  username: "yummy-user",
  userId: 42,
  refreshedAt: 1_800_000_000_000,
};

function accountStatus(provider: "animego" | "anixart", connected = true): StreamingAccountStatus {
  return {
    provider,
    connected,
    connectedAt: null,
    expiresAt: null,
    accountLabel: connected ? provider + "-user" : null,
    state: connected ? "connected" : "disconnected",
    errorMessage: null,
  };
}

function createRuntime(availableProviders: readonly string[] = ["animego", "anixart"]): {
  runtime: StreamingRuntime;
  restore: ReturnType<typeof vi.fn>;
  getStatus: ReturnType<typeof vi.fn>;
  hasAdapter: ReturnType<typeof vi.fn>;
} {
  const restore = vi.fn(async (provider: "animego" | "anixart") => accountStatus(provider));
  const getStatus = vi.fn((provider: "animego" | "anixart") => accountStatus(provider, false));
  const hasAdapter = vi.fn((provider: string) => availableProviders.includes(provider));
  const runtime = {
    platform: "windows-native",
    accounts: { hasAdapter, restore, getStatus },
  } as unknown as StreamingRuntime;
  return { runtime, restore, getStatus, hasAdapter };
}

describe("startup provider connection restoration", () => {
  it("restores native accounts and checks all six provider connections in parallel", async () => {
    const { runtime, restore } = createRuntime();
    const getIntegrationStatus = vi.fn(async () => integrations);
    const getYummyAnimeStatus = vi.fn(async () => yummyAnime);

    const result = await restoreProviderConnections(runtime, {
      getIntegrationStatus,
      getYummyAnimeStatus,
    });

    expect(getIntegrationStatus).toHaveBeenCalledOnce();
    expect(getYummyAnimeStatus).toHaveBeenCalledOnce();
    expect(restore).toHaveBeenCalledTimes(2);
    expect(restore).toHaveBeenCalledWith("animego");
    expect(restore).toHaveBeenCalledWith("anixart");
    expect(result.integrations).toEqual(integrations);
    expect(result.yummyAnime).toEqual(yummyAnime);
    expect(result.streamingAccounts).toEqual({
      animego: accountStatus("animego"),
      anixart: accountStatus("anixart"),
    });
    expect(result.errors).toEqual({});
  });

  it("isolates provider failures so one expired or unreachable session does not block others", async () => {
    const { runtime, restore } = createRuntime();
    restore.mockImplementation(async (provider) => {
      if (provider === "animego") throw new Error("AnimeGO unavailable");
      return accountStatus("anixart");
    });

    const result = await restoreProviderConnections(runtime, {
      getIntegrationStatus: async () => integrations,
      getYummyAnimeStatus: async () => { throw new Error("YummyAnime unavailable"); },
      statusRetryAttempts: 1,
    });

    expect(result.integrations).toEqual(integrations);
    expect(result.yummyAnime).toBeNull();
    expect(result.streamingAccounts.animego).toMatchObject({ state: "disconnected" });
    expect(result.streamingAccounts.anixart).toMatchObject({ state: "connected" });
    expect(result.errors).toMatchObject({
      yummyanime: "YummyAnime unavailable",
      animego: "AnimeGO unavailable",
    });
  });

  it("still checks OAuth and YummyAnime when no native streaming runtime exists", async () => {
    const getIntegrationStatus = vi.fn(async () => integrations);
    const getYummyAnimeStatus = vi.fn(async () => yummyAnime);

    const result = await restoreProviderConnections(null, {
      getIntegrationStatus,
      getYummyAnimeStatus,
    });

    expect(getIntegrationStatus).toHaveBeenCalledOnce();
    expect(getYummyAnimeStatus).toHaveBeenCalledOnce();
    expect(result.integrations).toEqual(integrations);
    expect(result.yummyAnime).toEqual(yummyAnime);
    expect(result.streamingAccounts).toEqual({});
  });


  it("retries local status checks while the Node sidecar is starting", async () => {
    const getIntegrationStatus = vi.fn()
      .mockRejectedValueOnce(new Error("API not ready"))
      .mockResolvedValue(integrations);
    const getYummyAnimeStatus = vi.fn()
      .mockRejectedValueOnce(new Error("API not ready"))
      .mockRejectedValueOnce(new Error("API not ready"))
      .mockResolvedValue(yummyAnime);

    const result = await restoreProviderConnections(null, {
      getIntegrationStatus,
      getYummyAnimeStatus,
      statusRetryAttempts: 3,
      statusRetryDelayMs: 0,
    });

    expect(getIntegrationStatus).toHaveBeenCalledTimes(2);
    expect(getYummyAnimeStatus).toHaveBeenCalledTimes(3);
    expect(result.integrations).toEqual(integrations);
    expect(result.yummyAnime).toEqual(yummyAnime);
    expect(result.errors).toEqual({});
  });

  it("reports missing native adapters without attempting unsupported restores", async () => {
    const { runtime, restore, getStatus, hasAdapter } = createRuntime(["animego"]);

    const result = await restoreProviderConnections(runtime, {
      getIntegrationStatus: async () => integrations,
      getYummyAnimeStatus: async () => yummyAnime,
    });

    expect(hasAdapter).toHaveBeenCalledWith("animego");
    expect(hasAdapter).toHaveBeenCalledWith("anixart");
    expect(restore).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledWith("animego");
    expect(getStatus).toHaveBeenCalledWith("anixart");
    expect(result.streamingAccounts.anixart).toMatchObject({ state: "disconnected" });
  });
});
