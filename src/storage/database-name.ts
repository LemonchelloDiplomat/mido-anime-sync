const LEGACY_DATABASE_NAME = "midahoshi-anime-sync";
const DEFAULT_DATABASE_NAME = "midahoshi-anime-sync-catalog";
const TEST_DATABASE_PREFIXES = [
  "midahoshi-anime-sync-test-",
  "midahoshi-anime-sync-restore-test-",
] as const;
const TEST_DATABASE_PATTERN =
  /^midahoshi-anime-sync-(?:test|restore-test)-[a-z0-9-]{1,48}$/i;

/** True only for names reserved for isolated development databases. */
export function isIsolatedTestDatabaseName(name: string): boolean {
  return TEST_DATABASE_PREFIXES.some((prefix) => name.startsWith(prefix)) &&
    TEST_DATABASE_PATTERN.test(name);
}

/**
 * Allows opting into an isolated IndexedDB database only on the Vite dev server.
 * Production builds use the separate catalog database; the legacy database is
 * retained under LEGACY_DATABASE_NAME and is never selected implicitly.
 */
export function resolveLibraryDatabaseName(
  search: string,
  isDevelopment: boolean,
): string {
  if (!isDevelopment) return DEFAULT_DATABASE_NAME;

  const params = new URLSearchParams(search);
  const values = params.getAll("database");
  if (values.length !== 1) return DEFAULT_DATABASE_NAME;

  const candidate = values[0];
  return candidate && isIsolatedTestDatabaseName(candidate)
    ? candidate
    : DEFAULT_DATABASE_NAME;
}

export { DEFAULT_DATABASE_NAME, LEGACY_DATABASE_NAME };
