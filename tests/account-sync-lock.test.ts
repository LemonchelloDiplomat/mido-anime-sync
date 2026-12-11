import { afterEach, describe, expect, it, vi } from "vitest";
import { withAccountSyncLock } from "../src/services/account-sync-lock.js";

describe("account sync lock", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("runs the provider operation under the shared exclusive lock", async () => {
    const request = vi.fn(async (_name: string, _options: unknown, callback: (lock: object | null) => Promise<number>) =>
      callback({}));
    vi.stubGlobal("navigator", { locks: { request } });
    await expect(withAccountSyncLock(async () => 42)).resolves.toBe(42);
    expect(request).toHaveBeenCalledWith(
      "midahoshi-anime-sync:account-sync",
      { mode: "exclusive", ifAvailable: true },
      expect.any(Function),
    );
  });

  it("rejects instead of overlapping another provider sync", async () => {
    const request = vi.fn(async (_name: string, _options: unknown, callback: (lock: object | null) => Promise<unknown>) =>
      callback(null));
    vi.stubGlobal("navigator", { locks: { request } });
    await expect(withAccountSyncLock(async () => undefined))
      .rejects.toThrow("Синхронизация уже выполняется");
  });

  it("continues when Web Locks are unavailable", async () => {
    vi.stubGlobal("navigator", {});
    const operation = vi.fn(async () => "completed");
    await expect(withAccountSyncLock(operation)).resolves.toBe("completed");
    expect(operation).toHaveBeenCalledOnce();
  });
});
