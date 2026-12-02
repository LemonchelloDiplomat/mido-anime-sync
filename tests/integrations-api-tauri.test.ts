import { afterEach, describe, expect, it, vi } from "vitest";
import { connectIntegration, getIntegrationStatus } from "../src/services/integrations-api.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Tauri local API bridge", () => {
  it("sends integration requests to the sidecar with its per-launch token", async () => {
    const invoke = vi.fn(async () => ({
      baseUrl: "http://127.0.0.1:3001",
      token: "ephemeral-test-token",
    }));
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      server: { ok: true, mode: "local" },
      myanimelist: { configured: true, connected: false, username: null },
      anilist: { configured: false, connected: false, username: null },
      shikimori: { configured: false, connected: false, username: null },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));

    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    vi.stubGlobal("fetch", fetchMock);

    const result = await getIntegrationStatus();

    expect(result.server.ok).toBe(true);
    expect(invoke).toHaveBeenCalledWith("local_api_config_get");
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:3001/api/integrations/status",
      expect.objectContaining({
        headers: expect.objectContaining({
          "X-Mido-Local-Api-Token": "ephemeral-test-token",
        }),
      }),
    );
  });

  it("opens OAuth in the system browser without navigating the Tauri WebView", async () => {
    const invoke = vi.fn(async () => undefined);
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });

    connectIntegration("mal");
    await Promise.resolve();

    expect(invoke).toHaveBeenCalledWith("local_api_oauth_open", { provider: "mal" });
  });
});
