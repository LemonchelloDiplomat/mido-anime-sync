import type { IntegrationStatus } from "./integrations-api.js";
import { getIntegrationStatus } from "./integrations-api.js";
import type { StreamingAccountStatus } from "./streaming-account-manager.js";
import type { StreamingRuntime } from "./platform/streaming-runtime.js";
import type { YummyAnimeConnectionStatus } from "./yummyanime-api.js";
import { getYummyAnimeStatus } from "./yummyanime-api.js";

export type NativeAccountProvider = "animego" | "anixart";

export interface ProviderConnectionBootstrapResult {
  integrations: IntegrationStatus | null;
  yummyAnime: YummyAnimeConnectionStatus | null;
  streamingAccounts: Partial<Record<NativeAccountProvider, StreamingAccountStatus>>;
  errors: Partial<Record<"integrations" | "yummyanime" | NativeAccountProvider, string>>;
}

export interface ProviderConnectionBootstrapDependencies {
  getIntegrationStatus?: () => Promise<IntegrationStatus>;
  getYummyAnimeStatus?: () => Promise<YummyAnimeConnectionStatus>;
  /** Local Node sidecar may become ready shortly after the native UI. */
  statusRetryAttempts?: number;
  statusRetryDelayMs?: number;
}

const NATIVE_ACCOUNT_PROVIDERS: readonly NativeAccountProvider[] = ["animego", "anixart"];

/**
 * Restore every persisted provider connection after the library is already
 * visible. Each provider is isolated: one expired session or unreachable site
 * must not prevent the remaining services from becoming available.
 *
 * This only validates/restores authentication state. It never imports lists,
 * changes library entries, or starts provider synchronization.
 */
export async function restoreProviderConnections(
  runtime: StreamingRuntime | null,
  dependencies: ProviderConnectionBootstrapDependencies = {},
): Promise<ProviderConnectionBootstrapResult> {
  const result: ProviderConnectionBootstrapResult = {
    integrations: null,
    yummyAnime: null,
    streamingAccounts: {},
    errors: {},
  };

  const tasks: Promise<void>[] = [];
  const loadIntegrations = dependencies.getIntegrationStatus ?? getIntegrationStatus;
  const loadYummyAnime = dependencies.getYummyAnimeStatus ?? getYummyAnimeStatus;
  const retryAttempts = Math.max(1, Math.floor(dependencies.statusRetryAttempts ?? 12));
  const retryDelayMs = Math.max(0, dependencies.statusRetryDelayMs ?? 400);

  // Tauri can compose its native runtime before the local Node sidecar has
  // finished binding its HTTP port. Retry only local status reads; the UI and
  // native account restore remain non-blocking and provider-isolated.
  tasks.push(withStartupRetry(loadIntegrations, retryAttempts, retryDelayMs)
    .then((status) => { result.integrations = status; })
    .catch((error: unknown) => { result.errors.integrations = safeMessage(error); }));

  tasks.push(withStartupRetry(loadYummyAnime, retryAttempts, retryDelayMs)
    .then((status) => { result.yummyAnime = status; })
    .catch((error: unknown) => { result.errors.yummyanime = safeMessage(error); }));

  if (runtime) {
    for (const provider of NATIVE_ACCOUNT_PROVIDERS) {
      tasks.push((async () => {
        try {
          result.streamingAccounts[provider] = runtime.accounts.hasAdapter(provider)
            ? await runtime.accounts.restore(provider)
            : runtime.accounts.getStatus(provider);
        } catch (error) {
          result.errors[provider] = safeMessage(error);
          result.streamingAccounts[provider] = runtime.accounts.getStatus(provider);
        }
      })());
    }
  }

  await Promise.all(tasks);
  return result;
}

function safeMessage(error: unknown): string {
  return error instanceof Error && error.message.trim()
    ? error.message
    : "Не удалось проверить подключение сервиса.";
}


async function withStartupRetry<T>(
  operation: () => Promise<T>,
  attempts: number,
  delayMs: number,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt + 1 < attempts && delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}
