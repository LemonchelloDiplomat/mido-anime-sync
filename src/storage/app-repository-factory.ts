import { BrowserAnimeRepository } from "./browser-repository.js";
import { CatalogLibraryRepository } from "./catalog-library-repository.js";
import { CatalogLibraryAnimeRepositoryAdapter } from "./catalog-library-anime-repository-adapter.js";
import type { AnimeRepositoryPort } from "./anime-repository-port.js";
import { DEFAULT_DATABASE_NAME, isIsolatedTestDatabaseName } from "./database-name.js";

/**
 * Opens the repository implementation selected by the already-resolved
 * database name. Production uses the dedicated catalog/library database;
 * the legacy v10 database is never selected implicitly or modified.
 *
 * Isolated databases are strictly inspected before opening: missing databases
 * are never created, and unsupported schema versions are rejected.
 */
export async function openAnimeRepository(databaseName: string): Promise<AnimeRepositoryPort> {
  if (databaseName === DEFAULT_DATABASE_NAME) {
    const storage = await CatalogLibraryRepository.openProduction(DEFAULT_DATABASE_NAME);
    return new CatalogLibraryAnimeRepositoryAdapter(storage);
  }

  if (!isIsolatedTestDatabaseName(databaseName)) {
    throw new Error("Недопустимое имя тестовой базы данных.");
  }

  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") {
    throw new Error("Безопасное перечисление IndexedDB недоступно. Тестовая база не открыта.");
  }

  const databases = await indexedDB.databases();
  const target = databases.find((database) => database.name === databaseName);
  if (!target) {
    throw new Error(
      "Тестовая база не найдена: " + databaseName +
      ". Сначала создай и проверь её в соответствующем инструменте. Никакая база не создана.",
    );
  }

  if (target.version === 10) {
    return BrowserAnimeRepository.open(databaseName);
  }

  if (target.version === 1 && databaseName.startsWith("midahoshi-anime-sync-test-migration-")) {
    const storage = await CatalogLibraryRepository.openExistingMigrationSandbox(databaseName);
    return new CatalogLibraryAnimeRepositoryAdapter(storage);
  }

  throw new Error(
    "Неподдерживаемая схема тестовой базы " + databaseName +
    ": версия " + String(target.version) +
    ". Открытие остановлено без обновления базы.",
  );
}
