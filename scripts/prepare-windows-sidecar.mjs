import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, copyFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (process.platform !== "win32") {
  console.log("Skipping Windows Node.js sidecar preparation on non-Windows host.");
  process.exit(0);
}

const version = "v22.23.5";
const baseUrl = `https://nodejs.org/dist/${version}/win-x64`;
const resources = path.join(root, "src-tauri", "resources");
const serverOutput = path.join(resources, "server");
const publicOutput = path.join(resources, "public");
const nodeOutput = path.join(resources, "node.exe");

async function fetchText(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
  return response.text();
}

async function downloadVerifiedNode() {
  const [checksums, response] = await Promise.all([
    fetchText(`https://nodejs.org/dist/${version}/SHASUMS256.txt`),
    fetch(`${baseUrl}/node.exe`, { signal: AbortSignal.timeout(120_000) }),
  ]);
  if (!response.ok || !response.body) throw new Error("Could not download the official Node.js Windows runtime.");
  const line = checksums.split(/\r?\n/).find((item) => item.trim().endsWith("win-x64/node.exe"));
  const expected = line?.trim().split(/\s+/)[0]?.toLowerCase();
  if (!expected || !/^[a-f0-9]{64}$/.test(expected)) throw new Error("Official Node.js SHA-256 entry was not found.");
  const temporary = nodeOutput + ".download";
  await pipeline(response.body, createWriteStream(temporary));
  const bytes = await readFile(temporary);
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expected) {
    await rm(temporary, { force: true });
    throw new Error("Node.js runtime SHA-256 verification failed.");
  }
  await rm(nodeOutput, { force: true });
  const { rename } = await import("node:fs/promises");
  await rename(temporary, nodeOutput);
}

await mkdir(resources, { recursive: true });
await rm(serverOutput, { recursive: true, force: true });
await rm(publicOutput, { recursive: true, force: true });
await mkdir(serverOutput, { recursive: true });
await mkdir(publicOutput, { recursive: true });

for (const entry of await readdir(path.join(root, "server"), { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith(".mjs")) {
    await copyFile(path.join(root, "server", entry.name), path.join(serverOutput, entry.name));
  }
}
await copyFile(
  path.join(root, "public", "anilist-oauth-callback.html"),
  path.join(publicOutput, "anilist-oauth-callback.html"),
);
if (!(await readdir(serverOutput)).includes("index.mjs")) {
  throw new Error("The packaged API entry point server/index.mjs is missing.");
}
await downloadVerifiedNode();
console.log(`Prepared verified Node.js ${version} runtime and local API resources.`);
