import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadLocalEnv } from "../server/env-loader.mjs";

const temporaryDirectories: string[] = [];
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true }),
  ));
});

async function createRoot() {
  const root = await mkdtemp(path.join(tmpdir(), "mido-env-"));
  temporaryDirectories.push(root);
  return root;
}

describe("local .env.local loading", () => {
  it("loads provider settings before server configuration and supports export/quotes/comments", async () => {
    const root = await createRoot();
    await writeFile(path.join(root, ".env.local"), [
      "export PORT=3456",
      'MAL_CLIENT_ID="mal-client"',
      "ANILIST_CLIENT_SECRET=anilist-secret # local only",
      "SHIKIMORI_USER_AGENT=mido-test/1.0",
      "YUMMY_APPLICATION_TOKEN=yummy-token",
    ].join("\n"), "utf8");
    const env = {};

    await expect(loadLocalEnv({ root, env })).resolves.toBe(true);
    expect(env).toEqual({
      PORT: "3456",
      MAL_CLIENT_ID: "mal-client",
      ANILIST_CLIENT_SECRET: "anilist-secret",
      SHIKIMORI_USER_AGENT: "mido-test/1.0",
      YUMMY_APPLICATION_TOKEN: "yummy-token",
    });
  });

  it("does not overwrite environment variables supplied by the parent process", async () => {
    const root = await createRoot();
    await writeFile(path.join(root, ".env.local"), "PORT=3456\nMAL_CLIENT_ID=file-value\n", "utf8");
    const env = { PORT: "4567", MAL_CLIENT_ID: "process-value" };

    await loadLocalEnv({ root, env });
    expect(env).toEqual({ PORT: "4567", MAL_CLIENT_ID: "process-value" });
  });

  it("returns false when .env.local is absent", async () => {
    const root = await createRoot();
    await expect(loadLocalEnv({ root, env: {} })).resolves.toBe(false);
  });
});
