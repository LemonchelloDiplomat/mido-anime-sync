import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

describe("packaged local API security boundary", () => {
  let child: ChildProcess | undefined;
  let dataDir: string | undefined;

  afterEach(async () => {
    if (child && child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    child = undefined;
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  });

  it("requires the launch token and encrypts server token data without a key file", async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), "mido-sidecar-security-"));
    const portServer = createServer();
    await new Promise<void>((resolve) => portServer.listen(0, "127.0.0.1", resolve));
    const address = portServer.address();
    if (!address || typeof address === "string") throw new Error("Could not allocate a test port.");
    const port = address.port;
    await new Promise<void>((resolve, reject) => portServer.close((error) => error ? reject(error) : resolve()));

    const token = "sidecar-test-token-which-is-not-a-user-secret";
    const encryptionKey = Buffer.alloc(32, 7).toString("base64");
    child = spawn(process.execPath, [path.resolve(process.cwd(), "server/index.mjs")], {
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(port),
        MIDO_DATA_DIR: dataDir,
        MIDO_CONFIG_DIR: path.join(dataDir, "config"),
        MIDO_LOCAL_API_TOKEN: token,
        MIDO_TOKEN_ENCRYPTION_KEY: encryptionKey,
        MIDO_REQUIRE_SECURE_TOKEN_KEY: "1",
      },
      stdio: "ignore",
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (child.exitCode !== null) throw new Error("Local API exited before becoming ready.");
      try {
        const response = await fetch(baseUrl + "/api/health", {
          headers: { "X-Mido-Local-Api-Token": token },
          signal: AbortSignal.timeout(500),
        });
        if (response.status === 200) {
          ready = true;
          break;
        }
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    expect(ready).toBe(true);

    const unauthorized = await fetch(baseUrl + "/api/health");
    expect(unauthorized.status).toBe(401);

    const write = await fetch(baseUrl + "/api/integrations/disconnect", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Mido-Local-Api-Token": token,
      },
      body: JSON.stringify({ provider: "mal" }),
    });
    expect(write.status).toBe(200);

    const encryptedStore = await readFile(path.join(dataDir, "tokens.enc.json"), "utf8");
    expect(encryptedStore).toContain('"version": 1');
    await expect(stat(path.join(dataDir, "local.key"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(encryptedStore).not.toContain("sidecar-test-token-which-is-not-a-user-secret");
  }, 20_000);
});
