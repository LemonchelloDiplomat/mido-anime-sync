import { deleteDB, openDB, type DBSchema, type IDBPDatabase } from "idb";
import type {
  CatalogAnimeRecord,
  ProviderLibraryEntry,
  UserLibraryEntry,
} from "../core/catalog-library-model.js";
import { validateLegacyMigrationPlan } from "./legacy-migration-validator.js";
import type { LegacyMigrationPlan } from "./legacy-migration-mapper.js";

interface MigrationSandboxDB extends DBSchema {
  catalog: { key: string; value: CatalogAnimeRecord };
  libraryEntries: { key: string; value: UserLibraryEntry };
  providerEntries: { key: string; value: ProviderLibraryEntry };
  relations: { key: string; value: LegacyMigrationPlan["relations"][number] };
  conflictResolutions: { key: string; value: LegacyMigrationPlan["conflictResolutions"][number] };
  migrationSidecar: { key: string; value: { key: string; records: unknown[] } };
  migrationMetadata: { key: string; value: { key: string; value: unknown } };
}

export interface LegacyMigrationTestStoreResult {
  databaseName: string;
  schemaVersion: 1;
  planDigest: string;
  counts: Record<string, number>;
  verifiedStores: string[];
}

const TEST_DATABASE_PREFIX = "midahoshi-anime-sync-test-migration-";
const TEST_DATABASE_NAME_PATTERN =
  /^midahoshi-anime-sync-test-migration-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function sha256(value: unknown): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Web Crypto is required to verify the migration test database.");
  }
  const bytes = new TextEncoder().encode(stableStringify(value));
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function sortedRecords(records: unknown[]): string[] {
  return records.map(stableStringify).sort();
}

function assertSameRecords(name: string, expected: unknown[], actual: unknown[]): void {
  if (expected.length !== actual.length) {
    throw new Error(`Migration test store "${name}" count mismatch: expected ${expected.length}, received ${actual.length}.`);
  }
  const expectedSerialized = sortedRecords(expected);
  const actualSerialized = sortedRecords(actual);
  if (stableStringify(expectedSerialized) !== stableStringify(actualSerialized)) {
    throw new Error(`Migration test store "${name}" content verification failed.`);
  }
}

export function createLegacyMigrationTestDatabaseName(): string {
  if (!globalThis.crypto?.randomUUID) {
    throw new Error("Secure UUID generation is required to name the migration test database.");
  }
  return `${TEST_DATABASE_PREFIX}${globalThis.crypto.randomUUID()}`;
}

function buildSidecar(plan: LegacyMigrationPlan): Array<{ key: string; records: unknown[] }> {
  const sidecar: Array<{ key: string; records: unknown[] }> = [
    { key: "localSourceEntries", records: plan.preserved.localSourceEntries },
    { key: "unresolvedProviderEntries", records: plan.preserved.unresolvedProviderEntries },
    { key: "deletionIntents", records: plan.preserved.deletionIntents },
  ];
  for (const [storeName, records] of Object.entries(plan.preserved.otherStores)) {
    sidecar.push({ key: `otherStore:${storeName}`, records });
  }
  return sidecar;
}

/**
 * Creates a fresh, isolated IndexedDB containing the mapped records.
 *
 * The source database is never opened. Existing databases are never reused.
 * All plan records are written in one transaction, then read back and compared
 * before this function reports success. A failed database created by this call
 * is removed; an existing database is never deleted.
 */
export async function createLegacyMigrationTestDatabase(
  plan: LegacyMigrationPlan,
  databaseName: string,
): Promise<LegacyMigrationTestStoreResult> {
  const validation = validateLegacyMigrationPlan(plan);
  if (!validation.valid) {
    throw new Error(`Cannot apply an invalid migration plan (${validation.issueCount} issue(s)).`);
  }
  if (!TEST_DATABASE_NAME_PATTERN.test(databaseName)) {
    throw new Error("Migration test database name is outside the reserved test namespace.");
  }
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") {
    throw new Error("This browser does not support safe IndexedDB database enumeration.");
  }

  const existing = await indexedDB.databases();
  if (existing.some((database) => database.name === databaseName)) {
    throw new Error(`Target database already exists: ${databaseName}. Existing data was not opened or changed.`);
  }

  const sidecar = buildSidecar(plan);
  const planDigest = await sha256(plan);
  const metadata = [{
    key: "migration",
    value: {
      schemaVersion: 1,
      migrationNamespace: plan.migrationNamespace,
      migratedAt: plan.migratedAt,
      ownerId: plan.ownerId,
      counts: structuredClone(plan.counts),
      planDigest,
    },
  }];
  const storeNames = [
    "catalog",
    "libraryEntries",
    "providerEntries",
    "relations",
    "conflictResolutions",
    "migrationSidecar",
    "migrationMetadata",
  ] as const;
  type MigrationSandboxStoreName = (typeof storeNames)[number];

  const expected: Record<MigrationSandboxStoreName, unknown[]> = {
    catalog: plan.catalog,
    libraryEntries: plan.libraryEntries,
    providerEntries: plan.providerEntries,
    relations: plan.relations,
    conflictResolutions: plan.conflictResolutions,
    migrationSidecar: sidecar,
    migrationMetadata: metadata,
  };
  let database: IDBPDatabase<MigrationSandboxDB> | undefined;
  let createdByThisRun = false;

  try {
    database = await openDB<MigrationSandboxDB>(databaseName, 1, {
      upgrade(db, oldVersion) {
        if (oldVersion !== 0) {
          throw new Error("Target database was not empty. No records were written.");
        }
        db.createObjectStore("catalog", { keyPath: "id" });
        db.createObjectStore("libraryEntries", { keyPath: "id" });
        db.createObjectStore("providerEntries", { keyPath: "id" });
        db.createObjectStore("relations", { keyPath: "id" });
        db.createObjectStore("conflictResolutions", { keyPath: "catalogAnimeId" });
        db.createObjectStore("migrationSidecar", { keyPath: "key" });
        db.createObjectStore("migrationMetadata", { keyPath: "key" });
        createdByThisRun = true;
      },
      blocked() {
        throw new Error("Creation of the isolated migration database was blocked by another tab.");
      },
    });

    if (!createdByThisRun) {
      throw new Error("Target database existed before this run. It was not modified.");
    }

    const writeTransaction = database.transaction(storeNames, "readwrite");
    const writeDone = writeTransaction.done;
    const writeRequests = Promise.all(storeNames.flatMap((name) =>
      expected[name].map((record) =>
        writeTransaction.objectStore(name).add(structuredClone(record) as never),
      ),
    ));
    await Promise.all([writeRequests, writeDone]);

    const readTransaction = database.transaction(storeNames, "readonly");
    const readDone = readTransaction.done;
    const readRequests = Promise.all(storeNames.map(async (name) => [
      name,
      await readTransaction.objectStore(name).getAll(),
    ] as const));
    const [readRows] = await Promise.all([readRequests, readDone]);
    const actual = Object.fromEntries(readRows) as Record<string, unknown[]>;

    for (const name of storeNames) {
      assertSameRecords(name, expected[name], actual[name] ?? []);
    }

    const counts = Object.fromEntries(storeNames.map((name) => [name, actual[name]?.length ?? 0]));
    return {
      databaseName,
      schemaVersion: 1,
      planDigest,
      counts,
      verifiedStores: [...storeNames],
    };
  } catch (error) {
    if (database) {
      database.close();
      database = undefined;
    }
    if (createdByThisRun) {
      await deleteDB(databaseName).catch(() => undefined);
    }
    throw error;
  } finally {
    database?.close();
  }
}
