import { deleteDB, openDB, type DBSchema, type IDBPDatabase } from "idb";
import type {
  CatalogAnimeRecord,
  ProviderLibraryEntry,
  UserLibraryEntry,
} from "../core/catalog-library-model.js";
import type { LegacyMigrationPlan } from "./legacy-migration-mapper.js";
import { createLegacyMigrationTestDatabaseName } from "./legacy-migration-test-store.js";
import { inspectLegacyMigrationTestDatabase } from "./legacy-migration-compatibility.js";

const STORE_NAMES = [
  "catalog",
  "libraryEntries",
  "providerEntries",
  "relations",
  "conflictResolutions",
  "migrationSidecar",
  "migrationMetadata",
] as const;
type StoreName = (typeof STORE_NAMES)[number];

interface SnapshotDatabase extends DBSchema {
  catalog: { key: string; value: CatalogAnimeRecord };
  libraryEntries: { key: string; value: UserLibraryEntry };
  providerEntries: { key: string; value: ProviderLibraryEntry };
  relations: { key: string; value: LegacyMigrationPlan["relations"][number] };
  conflictResolutions: { key: string; value: LegacyMigrationPlan["conflictResolutions"][number] };
  migrationSidecar: { key: string; value: { key: string; records: unknown[] } };
  migrationMetadata: { key: string; value: { key: string; value: unknown } };
}

export interface LegacyMigrationSnapshot {
  format: "mido-legacy-migration-snapshot";
  formatVersion: 1;
  createdAt: string;
  sourceDatabaseName: string;
  schemaVersion: 1;
  planDigest: string;
  dataDigest: string;
  storeDigests: Record<StoreName, string>;
  counts: Record<StoreName, number>;
  stores: Record<StoreName, unknown[]>;
}

export interface LegacyMigrationSnapshotRestoreResult {
  databaseName: string;
  schemaVersion: 1;
  planDigest: string;
  dataDigest: string;
  counts: Record<StoreName, number>;
  verifiedStores: StoreName[];
  compatibilityValid: boolean;
}

const DATABASE_PATTERN =
  /^midahoshi-anime-sync-test-migration-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function sha256(value: unknown): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error("Web Crypto is required for migration snapshots.");
  const bytes = new TextEncoder().encode(stableStringify(value));
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fingerprint(stores: Record<StoreName, unknown[]>) {
  const storeDigests = {} as Record<StoreName, string>;
  const counts = {} as Record<StoreName, number>;
  for (const name of STORE_NAMES) {
    const canonicalRows = stores[name].map(stableStringify).sort();
    storeDigests[name] = await sha256(canonicalRows);
    counts[name] = stores[name].length;
  }
  return { storeDigests, dataDigest: await sha256(storeDigests), counts };
}

function assertSnapshot(value: unknown): asserts value is LegacyMigrationSnapshot {
  if (!isRecord(value) || value.format !== "mido-legacy-migration-snapshot" || value.formatVersion !== 1) {
    throw new Error("Unsupported migration snapshot format.");
  }
  if (value.schemaVersion !== 1 || typeof value.sourceDatabaseName !== "string" ||
      !DATABASE_PATTERN.test(value.sourceDatabaseName)) {
    throw new Error("Snapshot source is not a recognized isolated migration test database.");
  }
  if (typeof value.planDigest !== "string" || !/^[a-f0-9]{64}$/i.test(value.planDigest) ||
      typeof value.dataDigest !== "string" || !/^[a-f0-9]{64}$/i.test(value.dataDigest)) {
    throw new Error("Snapshot digest metadata is invalid.");
  }
  if (!isRecord(value.stores) || !isRecord(value.storeDigests) || !isRecord(value.counts)) {
    throw new Error("Snapshot is missing stores or integrity metadata.");
  }
  for (const name of STORE_NAMES) {
    if (!Array.isArray(value.stores[name])) throw new Error(`Snapshot store "${name}" is missing or invalid.`);
    if (typeof value.storeDigests[name] !== "string" || !/^[a-f0-9]{64}$/i.test(value.storeDigests[name] as string)) {
      throw new Error(`Snapshot digest for "${name}" is invalid.`);
    }
    if (value.counts[name] !== (value.stores[name] as unknown[]).length) {
      throw new Error(`Snapshot count for "${name}" does not match its records.`);
    }
  }
  const actualStoreNames = Object.keys(value.stores).sort();
  if (JSON.stringify(actualStoreNames) !== JSON.stringify([...STORE_NAMES].sort())) {
    throw new Error("Snapshot contains unexpected or missing stores.");
  }
}

/** Exports an existing isolated test database using a readonly transaction only. */
export async function createLegacyMigrationSnapshot(databaseName: string): Promise<LegacyMigrationSnapshot> {
  if (!DATABASE_PATTERN.test(databaseName)) {
    throw new Error("Only an isolated migration test database can be snapshotted.");
  }
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") {
    throw new Error("Safe IndexedDB database enumeration is unavailable.");
  }
  const existing = await indexedDB.databases();
  if (!existing.some((database) => database.name === databaseName)) {
    throw new Error("The isolated migration test database does not exist.");
  }

  let database: IDBPDatabase<SnapshotDatabase> | undefined;
  try {
    database = await openDB<SnapshotDatabase>(databaseName, 1, {
      upgrade(_db, oldVersion, _newVersion, transaction) {
        if (oldVersion === 0) transaction.abort();
      },
    });
    if (database.version !== 1 ||
        JSON.stringify(Array.from(database.objectStoreNames).sort()) !== JSON.stringify([...STORE_NAMES].sort())) {
      throw new Error("The database schema does not match migration test schema v1.");
    }
    const transaction = database.transaction(STORE_NAMES, "readonly");
    const done = transaction.done;
    const rows = await Promise.all(STORE_NAMES.map(async (name) => [
      name,
      await transaction.objectStore(name).getAll(),
    ] as const));
    await done;
    const stores = Object.fromEntries(rows) as Record<StoreName, unknown[]>;
    const integrity = await fingerprint(stores);
    const report = await inspectLegacyMigrationTestDatabase(databaseName);
    if (!report.valid || report.dataDigest !== integrity.dataDigest) {
      throw new Error("The source test database failed compatibility or integrity checks. Snapshot was not created.");
    }
    return {
      format: "mido-legacy-migration-snapshot",
      formatVersion: 1,
      createdAt: new Date().toISOString(),
      sourceDatabaseName: databaseName,
      schemaVersion: 1,
      planDigest: report.planDigest,
      dataDigest: integrity.dataDigest,
      storeDigests: integrity.storeDigests,
      counts: integrity.counts,
      stores,
    };
  } finally {
    database?.close();
  }
}

/**
 * Restores a verified snapshot only into a newly generated isolated test database.
 * The source database and the main application database are never opened for writing.
 */
export async function restoreLegacyMigrationSnapshot(
  rawSnapshot: unknown,
): Promise<LegacyMigrationSnapshotRestoreResult> {
  assertSnapshot(rawSnapshot);
  const snapshot = rawSnapshot;
  const integrity = await fingerprint(snapshot.stores);
  if (integrity.dataDigest !== snapshot.dataDigest ||
      stableStringify(integrity.storeDigests) !== stableStringify(snapshot.storeDigests)) {
    throw new Error("Snapshot integrity verification failed. No database was created.");
  }

  const databaseName = createLegacyMigrationTestDatabaseName();
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") {
    throw new Error("Safe IndexedDB database enumeration is unavailable.");
  }
  if ((await indexedDB.databases()).some((database) => database.name === databaseName)) {
    throw new Error("Generated restore target unexpectedly already exists. No data was changed.");
  }

  let database: IDBPDatabase<SnapshotDatabase> | undefined;
  let createdByThisRun = false;
  try {
    database = await openDB<SnapshotDatabase>(databaseName, 1, {
      upgrade(db, oldVersion) {
        if (oldVersion !== 0) throw new Error("Restore target was not empty.");
        db.createObjectStore("catalog", { keyPath: "id" });
        db.createObjectStore("libraryEntries", { keyPath: "id" });
        db.createObjectStore("providerEntries", { keyPath: "id" });
        db.createObjectStore("relations", { keyPath: "id" });
        db.createObjectStore("conflictResolutions", { keyPath: "catalogAnimeId" });
        db.createObjectStore("migrationSidecar", { keyPath: "key" });
        db.createObjectStore("migrationMetadata", { keyPath: "key" });
        createdByThisRun = true;
      },
    });
    if (!createdByThisRun) throw new Error("Restore target was not newly created.");

    const write = database.transaction(STORE_NAMES, "readwrite");
    const writeDone = write.done;
    const writes = Promise.all(STORE_NAMES.flatMap((name) =>
      snapshot.stores[name].map((record) => write.objectStore(name).add(structuredClone(record) as never)),
    ));
    await Promise.all([writes, writeDone]);

    const read = database.transaction(STORE_NAMES, "readonly");
    const readDone = read.done;
    const readRows = await Promise.all(STORE_NAMES.map(async (name) => [
      name,
      await read.objectStore(name).getAll(),
    ] as const));
    await readDone;
    const restoredStores = Object.fromEntries(readRows) as Record<StoreName, unknown[]>;
    const restoredIntegrity = await fingerprint(restoredStores);
    if (restoredIntegrity.dataDigest !== snapshot.dataDigest ||
        stableStringify(restoredIntegrity.storeDigests) !== stableStringify(snapshot.storeDigests)) {
      throw new Error("Restored database does not match the snapshot fingerprints.");
    }

    database.close();
    database = undefined;
    const compatibility = await inspectLegacyMigrationTestDatabase(databaseName, snapshot.planDigest, snapshot.dataDigest);
    if (!compatibility.valid) {
      throw new Error("Restored database failed compatibility checks: " + compatibility.issues.join("; "));
    }

    return {
      databaseName,
      schemaVersion: 1,
      planDigest: snapshot.planDigest,
      dataDigest: restoredIntegrity.dataDigest,
      counts: restoredIntegrity.counts,
      verifiedStores: [...STORE_NAMES],
      compatibilityValid: true,
    };
  } catch (error) {
    database?.close();
    database = undefined;
    if (createdByThisRun) await deleteDB(databaseName).catch(() => undefined);
    throw error;
  } finally {
    database?.close();
  }
}
