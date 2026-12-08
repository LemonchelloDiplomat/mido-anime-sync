import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type {
  CatalogAnimeRecord,
  ProviderLibraryEntry,
  UserLibraryEntry,
} from "../core/catalog-library-model.js";
import type { LegacyMigrationPlan } from "./legacy-migration-mapper.js";

interface CompatibilityDatabase extends DBSchema {
  catalog: { key: string; value: CatalogAnimeRecord };
  libraryEntries: { key: string; value: UserLibraryEntry };
  providerEntries: { key: string; value: ProviderLibraryEntry };
  relations: { key: string; value: LegacyMigrationPlan["relations"][number] };
  conflictResolutions: { key: string; value: LegacyMigrationPlan["conflictResolutions"][number] };
  migrationSidecar: { key: string; value: { key: string; records: unknown[] } };
  migrationMetadata: { key: string; value: { key: string; value: unknown } };
}

const DATABASE_PATTERN =
  /^midahoshi-anime-sync-test-migration-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STORE_NAMES = [
  "catalog",
  "libraryEntries",
  "providerEntries",
  "relations",
  "conflictResolutions",
  "migrationSidecar",
  "migrationMetadata",
] as const;

export interface LegacyMigrationCompatibilityReport {
  valid: boolean;
  databaseName: string;
  schemaVersion: number;
  planDigest: string;
  dataDigest: string;
  storeDigests: Record<(typeof STORE_NAMES)[number], string>;
  counts: Record<(typeof STORE_NAMES)[number], number>;
  checked: {
    catalogReferences: number;
    providerReferences: number;
    relationReferences: number;
    conflictReferences: number;
    sidecarCollections: number;
  };
  issues: string[];
}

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
  if (!globalThis.crypto?.subtle) throw new Error("Web Crypto недоступен для проверки целостности.");
  const bytes = new TextEncoder().encode(stableStringify(value));
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function createStoreDigests(
  records: Record<string, unknown[]>,
): Promise<Record<(typeof STORE_NAMES)[number], string>> {
  const digests = {} as Record<(typeof STORE_NAMES)[number], string>;
  for (const name of STORE_NAMES) {
    const canonicalRows = (records[name] ?? []).map(stableStringify).sort();
    digests[name] = await sha256(canonicalRows);
  }
  return digests;
}

/**
 * Read-only compatibility inspection for the isolated migration schema.
 * It never opens the legacy application database and never writes to IndexedDB.
 */
export async function inspectLegacyMigrationTestDatabase(
  databaseName: string,
  expectedPlanDigest?: string,
  expectedDataDigest?: string,
): Promise<LegacyMigrationCompatibilityReport> {
  if (!DATABASE_PATTERN.test(databaseName)) {
    throw new Error("Разрешено проверять только базу в namespace midahoshi-anime-sync-test-migration-*.");
  }
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") {
    throw new Error("Браузер не поддерживает безопасную проверку списка IndexedDB.");
  }

  const existing = await indexedDB.databases();
  if (!existing.some((database) => database.name === databaseName)) {
    throw new Error("Тестовая база не найдена. Новая база не создавалась.");
  }

  let database: IDBPDatabase<CompatibilityDatabase> | undefined;
  try {
    database = await openDB<CompatibilityDatabase>(databaseName, 1, {
      upgrade(_db, oldVersion, _newVersion, transaction) {
        if (oldVersion === 0) transaction.abort();
      },
    });
    if (database.version !== 1) {
      throw new Error(`Неподдерживаемая версия тестовой схемы: ${database.version}.`);
    }

    const actualStoreNames = Array.from(database.objectStoreNames).sort();
    const expectedStoreNames = [...STORE_NAMES].sort();
    if (JSON.stringify(actualStoreNames) !== JSON.stringify(expectedStoreNames)) {
      throw new Error("Набор IndexedDB stores не соответствует тестовой схеме v1.");
    }

    const transaction = database.transaction(STORE_NAMES, "readonly");
    const done = transaction.done;
    const rowsPromise = Promise.all(STORE_NAMES.map(async (name) => [
      name,
      await transaction.objectStore(name).getAll(),
    ] as const));
    const [rows] = await Promise.all([rowsPromise, done]);
    const records = Object.fromEntries(rows) as Record<string, unknown[]>;
    const catalog = records.catalog as CatalogAnimeRecord[];
    const libraryEntries = records.libraryEntries as UserLibraryEntry[];
    const providerEntries = records.providerEntries as ProviderLibraryEntry[];
    const relations = records.relations as LegacyMigrationPlan["relations"];
    const conflictResolutions = records.conflictResolutions as LegacyMigrationPlan["conflictResolutions"];
    const sidecar = records.migrationSidecar as Array<{ key: string; records: unknown[] }>;
    const metadataRows = records.migrationMetadata as Array<{ key: string; value: unknown }>;
    const issues: string[] = [];
    const add = (message: string) => issues.push(message);
    const storeDigests = await createStoreDigests(records);
    const dataDigest = await sha256(storeDigests);
    if (expectedDataDigest && dataDigest !== expectedDataDigest) {
      add("SHA-256 содержимого тестовой базы не совпадает с контрольным отпечатком.");
    }

    const metadata = metadataRows.find((record) => record.key === "migration")?.value;
    if (!isRecord(metadata)) {
      add("Отсутствует migration metadata.");
    }
    const planDigest = isRecord(metadata) && typeof metadata.planDigest === "string"
      ? metadata.planDigest
      : "";
    if (!/^[a-f0-9]{64}$/i.test(planDigest)) add("Некорректная SHA-256 контрольная сумма плана.");
    if (expectedPlanDigest && planDigest !== expectedPlanDigest) {
      add("SHA-256 в тестовой базе не совпадает с ожидаемой контрольной суммой.");
    }
    if (!isRecord(metadata) || metadata.schemaVersion !== 1) {
      add("Версия схемы в migration metadata не равна 1.");
    }

    const ownerId = isRecord(metadata) && typeof metadata.ownerId === "string"
      ? metadata.ownerId
      : "";
    if (!ownerId) add("В migration metadata отсутствует ownerId.");

    const catalogIds = new Set<string>();
    for (const record of catalog) {
      if (!record?.id || catalogIds.has(record.id)) add(`Пустой или повторяющийся catalog ID: ${record?.id ?? "(empty)"}.`);
      if (record?.id) catalogIds.add(record.id);
    }

    const libraryIds = new Set<string>();
    for (const entry of libraryEntries) {
      if (!entry?.id || libraryIds.has(entry.id)) add(`Пустой или повторяющийся library entry ID: ${entry?.id ?? "(empty)"}.`);
      if (entry?.id) libraryIds.add(entry.id);
      if (!catalogIds.has(entry.catalogAnimeId)) add(`Library entry ${entry.id} ссылается на отсутствующий catalog ID.`);
      if (entry.userId !== ownerId) add(`Library entry ${entry.id} имеет несовпадающего владельца.`);
      if (!Number.isInteger(entry.progress) || entry.progress < 0) add(`Некорректный progress у library entry ${entry.id}.`);
      if (entry.score !== null && (!Number.isFinite(entry.score) || entry.score < 0 || entry.score > 100)) {
        add(`Некорректный score у library entry ${entry.id}.`);
      }
    }

    const providerIds = new Set<string>();
    const providerIdentities = new Set<string>();
    for (const entry of providerEntries) {
      if (!entry?.id || providerIds.has(entry.id)) add(`Пустой или повторяющийся provider entry ID: ${entry?.id ?? "(empty)"}.`);
      if (entry?.id) providerIds.add(entry.id);
      if (!catalogIds.has(entry.catalogAnimeId)) add(`Provider entry ${entry.id} ссылается на отсутствующий catalog ID.`);
      if (entry.userId !== ownerId) add(`Provider entry ${entry.id} имеет несовпадающего владельца.`);
      const externalIdentity = JSON.stringify([entry.provider, entry.externalId]);
      if (!entry.externalId?.trim() || providerIdentities.has(externalIdentity)) {
        add(`Пустая или повторяющаяся внешняя идентичность у provider entry ${entry.id}.`);
      }
      providerIdentities.add(externalIdentity);
      for (const field of ["status", "progress", "score", "favorite"] as const) {
        if (typeof entry.fieldKnowledge?.[field] !== "boolean") {
          add(`Отсутствует fieldKnowledge.${field} у provider entry ${entry.id}.`);
        } else if (!entry.fieldKnowledge[field] && entry[field] !== null) {
          add(`Неизвестное поле ${field} не равно null у provider entry ${entry.id}.`);
        }
      }
    }

    const relationIds = new Set<string>();
    for (const relation of relations) {
      if (!relation?.id || relationIds.has(relation.id)) add(`Пустой или повторяющийся relation ID: ${relation?.id ?? "(empty)"}.`);
      if (relation?.id) relationIds.add(relation.id);
      if (!catalogIds.has(relation.sourceCatalogAnimeId) || !catalogIds.has(relation.targetCatalogAnimeId)) {
        add(`Relation ${relation.id} ссылается на отсутствующую catalog запись.`);
      }
    }
    for (const record of catalog) {
      for (const relationId of record.relationIds ?? []) {
        if (!relationIds.has(relationId)) add(`Catalog ${record.id} ссылается на отсутствующую relation ${relationId}.`);
      }
    }

    const conflictCatalogIds = new Set<string>();
    for (const resolution of conflictResolutions) {
      if (!catalogIds.has(resolution.catalogAnimeId)) add(`Conflict resolution ссылается на отсутствующий catalog ID ${resolution.catalogAnimeId}.`);
      if (conflictCatalogIds.has(resolution.catalogAnimeId)) add(`Повторный conflict resolution для catalog ID ${resolution.catalogAnimeId}.`);
      conflictCatalogIds.add(resolution.catalogAnimeId);
    }

    const sidecarKeys = new Set<string>();
    for (const item of sidecar) {
      if (!item?.key || sidecarKeys.has(item.key)) add(`Пустой или повторяющийся sidecar key: ${item?.key ?? "(empty)"}.`);
      if (item?.key) sidecarKeys.add(item.key);
      if (!Array.isArray(item.records)) add(`Sidecar collection ${item.key} не является массивом.`);
    }
    for (const requiredKey of ["localSourceEntries", "unresolvedProviderEntries", "deletionIntents"]) {
      if (!sidecarKeys.has(requiredKey)) add(`В sidecar отсутствует обязательная коллекция ${requiredKey}.`);
    }

    const counts = Object.fromEntries(STORE_NAMES.map((name) => [name, records[name]?.length ?? 0])) as LegacyMigrationCompatibilityReport["counts"];
    if (isRecord(metadata) && isRecord(metadata.counts)) {
      const expectedCounts: Array<[string, number]> = [
        ["catalog", counts.catalog],
        ["libraryEntries", counts.libraryEntries],
        ["providerEntries", counts.providerEntries],
        ["relations", counts.relations],
        ["conflictResolutions", counts.conflictResolutions],
      ];
      for (const [key, actual] of expectedCounts) {
        if (metadata.counts[key] !== actual) add(`Количество ${key} не совпадает с migration metadata.`);
      }
    } else {
      add("В migration metadata отсутствуют исходные количества записей.");
    }

    return {
      valid: issues.length === 0,
      databaseName,
      schemaVersion: database.version,
      planDigest,
      dataDigest,
      storeDigests,
      counts,
      checked: {
        catalogReferences: libraryEntries.length,
        providerReferences: providerEntries.length,
        relationReferences: relations.length,
        conflictReferences: conflictResolutions.length,
        sidecarCollections: sidecar.length,
      },
      issues,
    };
  } finally {
    database?.close();
  }
}
