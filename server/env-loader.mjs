import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Loads the local development environment without overwriting variables
 * already supplied by the parent process. Returns false only when the file
 * does not exist; malformed lines are ignored rather than crashing startup.
 */
export async function loadLocalEnv({ root = process.cwd(), env = process.env } = {}) {
  let content;
  try {
    content = await readFile(path.join(root, ".env.local"), "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }

  for (const line of content.replace(/^\uFEFF/, "").split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const assignment = trimmed.replace(/^export\s+/u, "");
    const separator = assignment.indexOf("=");
    if (separator < 1) continue;

    const key = assignment.slice(0, separator).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) || Object.hasOwn(env, key)) continue;

    let value = assignment.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/u, "").trim();
    }
    env[key] = value;
  }
  return true;
}
