import { useCallback, useEffect, useRef, useState } from "react";
import type { StreamingProviderId } from "../services/streaming-provider.js";
import type { AnimeGoNetworkInspection, AnimeGoWriteInspection, StreamingAccountStatus } from "../services/streaming-account-manager.js";
import type { StreamingRuntime } from "../services/platform/streaming-runtime.js";
import type { AnimeGoAccountListResponse } from "../services/platform/web-streaming-account-manager.js";
import type { AnimeGoConflictChoice, AnimeGoSyncConflict } from "../services/animego-sync-state.js";
import type { AnixartAccountListSnapshot } from "../services/anixart-mobile-api.js";
import { withAccountSyncLock } from "../services/account-sync-lock.js";
import { logDiagnostic, normalizeDiagnosticError } from "../services/diagnostics.js";

type AnimeGoNativeProgressEvent = { stage: string; listType: number | null; page: number | null; itemsFetched: number; message: string };
type AnimeGoTauriEventBridge = { listen?: <T>(event: string, handler: (event: { payload: T }) => void) => Promise<() => void> };

interface ProviderCard {
  id: StreamingProviderId;
  name: string;
  description: string;
  limitation: string;
}

const PROVIDERS: ProviderCard[] = [
  {
    id: "animego",
    name: "AnimeGO",
    description: "Аккаунт и личный список просмотра",
    limitation: "Вход через встроенное окно Windows. Список читается через защищённую нативную сессию. Работают двусторонняя сверка статуса, прогресса и оценки, очередь подтверждаемых записей и выбор версии при конфликте. Сброс оценки и конфликты удаления пока не поддерживаются.",
  },
  {
    id: "anixart",
    name: "Anixart",
    description: "Аккаунт и закладки",
    limitation: "Вход и чтение личных списков через мобильный API, восстановленный по APK Anixart. Протокол недокументированный и может измениться. Запись статусов и оценок пока не реализована.",
  },
];

interface AnimeGoImportProgress {
  stage: "fetching" | "normalizing" | "enriching" | "saving";
  completed?: number;
  total?: number;
  message: string;
}

interface Props {
  onMigrateAnixartMetadata?: () => Promise<{ scanned: number; eligible: number; updated: number; skipped: number; updatedFields: Record<string, number>; errors: Array<{ animeId: string; message: string }> }>;
  runtime: StreamingRuntime | null;
  networkReady?: boolean;
  onRetryRuntime?: () => void | Promise<void>;
  runtimeRefreshing?: boolean;
  runtimeRefreshError?: string;
  onImportAnimeGoList?: (result: AnimeGoAccountListResponse, reportProgress: (progress: Omit<AnimeGoImportProgress, "stage"> & { stage: Exclude<AnimeGoImportProgress["stage"], "fetching"> }) => void) => Promise<void>;
  onSyncAnimeGo?: () => Promise<{ imported: number; queued: number; deleted?: number; conflicts?: number }>;
  failedWriteCount?: number;
  onRetryFailedWrites?: () => Promise<number>;
  onWakeAnimeGoQueue?: () => Promise<void>;
  onGetAnimeGoConflicts?: () => Promise<AnimeGoSyncConflict[]>;
  onResolveAnimeGoConflict?: (conflictId: string, choice: AnimeGoConflictChoice) => Promise<AnimeGoSyncConflict[]>;
  onImportAnixartList?: (result: AnixartAccountListSnapshot) => Promise<void>;
}

export function StreamingAccountManagerPanel({
  runtime,
  networkReady = true,
  onRetryRuntime,
  runtimeRefreshing = false,
  runtimeRefreshError = "",
  onImportAnimeGoList,
  onSyncAnimeGo,
  failedWriteCount = 0,
  onRetryFailedWrites,
  onWakeAnimeGoQueue,
  onGetAnimeGoConflicts,
  onResolveAnimeGoConflict,
  onImportAnixartList,
  onMigrateAnixartMetadata,
}: Props) {
  const [statuses, setStatuses] = useState<Partial<Record<StreamingProviderId, StreamingAccountStatus>>>({});
  const [loading, setLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState<StreamingProviderId | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [syncLoading, setSyncLoading] = useState(false);
  const [syncMessage, setSyncMessage] = useState("");
  const [retryingWrites, setRetryingWrites] = useState(false);
  const [syncConflicts, setSyncConflicts] = useState<AnimeGoSyncConflict[]>([]);
  const [resolvingConflict, setResolvingConflict] = useState<string | null>(null);
  const syncInFlightRef = useRef(false);
  const [listImporting, setListImporting] = useState(false);
  const [listImportMessage, setListImportMessage] = useState("");
  const [animeGoImportProgress, setAnimeGoImportProgress] = useState<AnimeGoImportProgress | null>(null);
  const [authWindowOpened, setAuthWindowOpened] = useState(false);
  const [listPreview, setListPreview] = useState<AnimeGoAccountListResponse | null>(null);
  const [writeInspection, setWriteInspection] = useState<AnimeGoWriteInspection | null>(null);
  const [inspectionLoading, setInspectionLoading] = useState(false);
  const [networkInspection, setNetworkInspection] = useState<AnimeGoNetworkInspection | null>(null);
  const [networkInspectionLoading, setNetworkInspectionLoading] = useState(false);
  const [networkWindowOpening, setNetworkWindowOpening] = useState(false);
  const [anixartLogin, setAnixartLogin] = useState("");
  const [anixartPassword, setAnixartPassword] = useState("");
  const [anixartListPreview, setAnixartListPreview] = useState<AnixartAccountListSnapshot | null>(null);
  const [anixartImporting, setAnixartImporting] = useState(false);
  const [anixartImportMessage, setAnixartImportMessage] = useState("");
  const [error, setError] = useState("");
  const [metadataMigrationLoading, setMetadataMigrationLoading] = useState(false);
  const [metadataMigrationMessage, setMetadataMigrationMessage] = useState("");

  const refresh = useCallback(async () => {
    if (!runtime) {
      setStatuses({});
      return;
    }

    setLoading(true);
    setError("");
    try {
      const next = await Promise.all(PROVIDERS.map(async ({ id }) => {
        const status = runtime.accounts.hasAdapter(id)
          ? await runtime.accounts.restore(id)
          : runtime.accounts.getStatus(id);
        return [id, status] as const;
      }));
      setStatuses(Object.fromEntries(next));
    } catch {
      setError("Не удалось проверить состояние аккаунтов. Проверь локальный API.");
    } finally {
      setLoading(false);
    }
  }, [runtime]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function beginAnimeGoWebAuth() {
    if (!runtime?.accounts.beginConnect) return;
    setConnecting(true);
    setError("");
    try {
      await runtime.accounts.beginConnect("animego");
      setAuthWindowOpened(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось открыть окно AnimeGO.");
    } finally {
      setConnecting(false);
    }
  }

  async function completeAnimeGoWebAuth() {
    if (!runtime?.accounts.completeConnect) return;
    setConnecting(true);
    setError("");
    try {
      await runtime.accounts.completeConnect("animego");
      setAuthWindowOpened(false);
      setListPreview(null);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "AnimeGO пока не подтвердил вход.");
    } finally {
      setConnecting(false);
    }
  }

  async function connectAnixart() {
    if (!runtime || !anixartLogin.trim() || !anixartPassword) {
      setError("Укажи логин и пароль Anixart.");
      return;
    }
    setConnecting(true);
    setError("");
    try {
      await runtime.accounts.connect("anixart", { login: anixartLogin.trim(), password: anixartPassword });
      setAnixartPassword("");
      setAnixartListPreview(null);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось подключить аккаунт Anixart.");
    } finally {
      setConnecting(false);
    }
  }

  async function loadAnixartList() {
    if (!runtime?.accounts.fetchList) return;
    setListLoading(true);
    setError("");
    try {
      setAnixartListPreview(await runtime.accounts.fetchList("anixart") as AnixartAccountListSnapshot);
      setAnixartImportMessage("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось получить списки Anixart.");
    } finally {
      setListLoading(false);
    }
  }

  async function importAnixartList() {
    if (!anixartListPreview || !onImportAnixartList) return;
    setAnixartImporting(true);
    setError("");
    setAnixartImportMessage("");
    try {
      await onImportAnixartList(anixartListPreview);
      setAnixartImportMessage("Списки Anixart импортированы в локальную библиотеку.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось импортировать список Anixart.");
    } finally {
      setAnixartImporting(false);
    }
  }

  async function disconnect(provider: StreamingProviderId) {
    if (!runtime) return;
    setDisconnecting(provider);
    setError("");
    try {
      await runtime.accounts.disconnect(provider);
      if (provider === "animego") { setListPreview(null); setAuthWindowOpened(false); }
      if (provider === "anixart") { setAnixartListPreview(null); setAnixartPassword(""); }
      await refresh();
    } catch {
      setError("Не удалось отключить аккаунт. Проверь состояние подключения и повтори попытку.");
    } finally {
      setDisconnecting(null);
    }
  }

  async function loadAnimeGoList() {
    if (!runtime?.accounts.fetchList) return;
    setListLoading(true);
    setError("");
    let unlisten: (() => void) | null = null;
    try {
      const eventBridge = (window as Window & { __TAURI__?: { event?: AnimeGoTauriEventBridge } }).__TAURI__?.event;
      if (runtime.platform === "windows-native" && eventBridge?.listen) {
        unlisten = await eventBridge.listen<AnimeGoNativeProgressEvent>("animego-account-list-progress", ({ payload }) => {
          if (!payload || typeof payload.message !== "string") return;
          setAnimeGoImportProgress({
            stage: "fetching",
            completed: Number.isFinite(payload.itemsFetched) ? payload.itemsFetched : 0,
            message: payload.message,
          });
        });
      }
      const result = await runtime.accounts.fetchList("animego") as AnimeGoAccountListResponse;
      setListPreview(result);
      setWriteInspection(null);
      setListImportMessage("");
    } catch (cause) {
      const message = typeof cause === "string"
        ? cause
        : cause instanceof Error
          ? cause.message
          : cause && typeof cause === "object" && "message" in cause && typeof cause.message === "string"
            ? cause.message
            : "Не удалось загрузить личный список AnimeGO.";
      setError(message);
    } finally {
      setListLoading(false);
    }
  }

  async function inspectAnimeGoWriteCapabilities() {
    const firstItem = listPreview?.items[0];
    if (!firstItem || !runtime?.accounts.inspectWriteCapabilities) return;
    setInspectionLoading(true);
    setError("");
    setWriteInspection(null);
    try {
      const result = await runtime.accounts.inspectWriteCapabilities("animego", firstItem.url);
      setWriteInspection(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось исследовать формы AnimeGO.");
    } finally {
      setInspectionLoading(false);
    }
  }

  async function openAnimeGoSessionWindow() {
    if (!runtime?.accounts.openSessionWindow) return;
    setNetworkWindowOpening(true);
    setError("");
    setNetworkInspection(null);
    try {
      await runtime.accounts.openSessionWindow("animego");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось открыть окно AnimeGO.");
    } finally {
      setNetworkWindowOpening(false);
    }
  }

  async function inspectAnimeGoNetwork() {
    if (!runtime?.accounts.inspectNetwork) return;
    setNetworkInspectionLoading(true);
    setError("");
    setNetworkInspection(null);
    try {
      const result = await runtime.accounts.inspectNetwork("animego");
      setNetworkInspection(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось собрать сетевые метаданные AnimeGO.");
    } finally {
      setNetworkInspectionLoading(false);
    }
  }

  async function syncAnimeGo() {
    if (!networkReady) {
      setError("Сначала дождись применения выбранного DNS-сервера в настройках подключения.");
      return;
    }
    if (!onSyncAnimeGo || syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    setSyncLoading(true);
    setError("");
    setSyncMessage("");
    try {
      await logDiagnostic({ level: "INFO", category: "AnimeGO", operation: "account-sync", message: "Начата синхронизация аккаунта.", details: { trigger: "manual" } });
      const result = await withAccountSyncLock(onSyncAnimeGo);
      await logDiagnostic({ level: "INFO", category: "AnimeGO", operation: "account-sync", message: "Синхронизация завершена.", details: { trigger: "manual", imported: result.imported, queued: result.queued, deleted: result.deleted ?? 0, conflicts: result.conflicts ?? 0 } });
      if ((result.conflicts ?? 0) === 0) await onWakeAnimeGoQueue?.();
      if (onGetAnimeGoConflicts) setSyncConflicts(await onGetAnimeGoConflicts());
      setSyncMessage(
        `Синхронизация завершена. Получено/обновлено: ${result.imported}. Удалено из библиотеки: ${result.deleted ?? 0}. В очереди отправки: ${result.queued}. Конфликты: ${result.conflicts === undefined ? "пока не проверяются" : result.conflicts}.`,
      );
    } catch (cause) {
      const normalized = normalizeDiagnosticError(cause);
      await logDiagnostic({ level: "ERROR", category: "AnimeGO", operation: "account-sync", message: normalized.message, details: { trigger: "manual", errorName: normalized.name, ...(normalized.stack ? { stack: normalized.stack } : {}) } });
      setError(normalized.message || "Не удалось синхронизировать AnimeGO.");
    } finally {
      syncInFlightRef.current = false;
      setSyncLoading(false);
    }
  }

  useEffect(() => {
    if (!onGetAnimeGoConflicts) return;
    void onGetAnimeGoConflicts().then(setSyncConflicts).catch(() => undefined);
  }, [onGetAnimeGoConflicts]);

  async function resolveConflict(conflictId: string, choice: AnimeGoConflictChoice) {
    if (!onResolveAnimeGoConflict || resolvingConflict) return;
    setResolvingConflict(conflictId);
    setError("");
    try {
      const remaining = await onResolveAnimeGoConflict(conflictId, choice);
      setSyncConflicts(remaining);
      if (remaining.length === 0) await onWakeAnimeGoQueue?.();
      setSyncMessage(choice === "local"
        ? "Выбрана локальная версия. Изменение отправлено в очередь AnimeGO."
        : "Применена версия AnimeGO к локальной библиотеке.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось разрешить конфликт.");
    } finally {
      setResolvingConflict(null);
    }
  }


  async function retryFailedWrites() {
    if (!onRetryFailedWrites || failedWriteCount === 0 || retryingWrites) return;
    setRetryingWrites(true);
    setError("");
    try {
      const count = await onRetryFailedWrites();
      setSyncMessage("Повторно поставлено в очередь операций AnimeGO: " + count + ".");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось повторить операции AnimeGO.");
    } finally {
      setRetryingWrites(false);
    }
  }

  async function migrateAnixartMetadata() {
    if (!onMigrateAnixartMetadata || metadataMigrationLoading) return;
    setMetadataMigrationLoading(true);
    setMetadataMigrationMessage("");
    setError("");
    try {
      const result = await onMigrateAnixartMetadata();
      const fields = Object.entries(result.updatedFields)
        .map(([field, count]) => field + ": " + count)
        .join(", ");
      setMetadataMigrationMessage(
        "Проверено: " + result.scanned +
        ". Обновлено карточек: " + result.updated +
        ". Без изменений: " + (result.scanned - result.updated) +
        (fields ? ". Заполнены поля: " + fields : "") +
        (result.errors.length ? ". Ошибок: " + result.errors.length : ""),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось обновить метаданные Anixart.");
    } finally {
      setMetadataMigrationLoading(false);
    }
  }

  async function importAnimeGoList() {
    if (!runtime?.accounts.fetchList || !onImportAnimeGoList || listImporting) return;
    setListImporting(true);
    setListLoading(true);
    setError("");
    setListImportMessage("");
    setSyncMessage("");
    setAnimeGoImportProgress({ stage: "fetching", message: "Запрашиваем личный список AnimeGO. Ожидаем ответ сайта..." });
    try {
      const result = await runtime.accounts.fetchList("animego") as AnimeGoAccountListResponse;
      setListPreview(result);
      setAnimeGoImportProgress({
        stage: "normalizing",
        completed: 0,
        total: result.items.length,
        message: "Получено записей: " + result.items.length + ". Подготавливаем импорт...",
      });
      await onImportAnimeGoList(result, (progress) => setAnimeGoImportProgress(progress));
      setListImportMessage(
        "Импортировано из AnimeGO: " + result.items.length +
        " записей. Данные на сайте не изменялись.",
      );
      setAnimeGoImportProgress(null);
    } catch (cause) {
      setAnimeGoImportProgress(null);
      setError(cause instanceof Error ? cause.message : "Не удалось импортировать список AnimeGO.");
    } finally {
      unlisten?.();
      setListLoading(false);
      setListImporting(false);
    }
  }

  return (
    <section className="native-account-manager">
      <div className="section-heading">
        <div>
          <div className="eyebrow">STREAMING ACCOUNT MANAGER</div>
          <h2>Аккаунты AnimeGO и Anixart</h2>
          <p>Сессии хранятся отдельно от локальной библиотеки и не попадают в экспорт данных.</p>
        </div>
        <button
          className="secondary-button"
          type="button"
          onClick={() => runtime ? void refresh() : void onRetryRuntime?.()}
          disabled={loading || runtimeRefreshing}
        >
          {loading || runtimeRefreshing ? "Проверяем..." : "Обновить"}
        </button>
      </div>

      <div className="native-account-runtime-note">
        <span className={"native-account-runtime-dot" + (runtime ? " is-ready" : "")} />
        {runtime
          ? runtime.platform === "windows-native"
            ? "Windows Credential Manager подключён. Секреты хранятся в системном хранилище."
            : runtime.platform === "capacitor-android"
              ? "Android Keystore подключён. Секреты хранятся в системном хранилище."
              : "Веб-режим: локальный API доступен. Сессия хранится на стороне локального сервера, отдельно от браузера и библиотеки."
          : runtimeRefreshError || "Локальный API недоступен. В браузере аккаунты не подключаются."}
      </div>

      {error && <div className="error-message" role="alert">{error}</div>}

      {onMigrateAnixartMetadata && (
        <div className="native-account-list-preview">
          <h4>Обновление метаданных Anixart</h4>
          <p>Заполнит отсутствующие общие поля из данных Anixart, уже сохранённых в библиотеке. Прогресс, статусы, оценки и избранное не изменяются. Новые карточки не создаются.</p>
          <button className="secondary-button" type="button" onClick={() => void migrateAnixartMetadata()} disabled={metadataMigrationLoading}>
            {metadataMigrationLoading ? "Обновляем метаданные..." : "Обогатить существующую библиотеку"}
          </button>
          {metadataMigrationMessage && <p role="status">{metadataMigrationMessage}</p>}
        </div>
      )}

      <div className="native-account-list">
        {PROVIDERS.map((provider) => {
          const supported = runtime?.accounts.hasAdapter(provider.id) ?? false;
          const status = statuses[provider.id];
          const connected = status?.state === "connected" && status.connected;
          const stateLabel = !runtime
            ? "Недоступно в браузере"
            : !supported
              ? "Авторизация не реализована"
              : connected
                ? "Подключён"
                : authWindowOpened && provider.id === "animego"
                  ? "Ожидаем вход на сайте"
                  : status?.state === "expired"
                  ? "Сессия истекла"
                  : status?.state === "error"
                    ? "Ошибка проверки"
                    : "Не подключён";

          return (
            <article className="native-account-card" key={provider.id}>
              <div className={"native-account-logo native-account-logo--" + provider.id}>
                {provider.id === "animego" ? "AG" : "AX"}
              </div>
              <div className="native-account-info">
                <div className="native-account-title-row">
                  <h3>{provider.name}</h3>
                  <span className={"integration-state" + (connected ? " connected" : "")}>{stateLabel}</span>
                </div>
                <p>{provider.description}</p>
                <small>{connected && status?.accountLabel ? "Аккаунт: " + status.accountLabel : status?.errorMessage || provider.limitation}</small>

                {provider.id === "animego" && runtime?.platform === "windows-native" && supported && !connected && (
                  <div className="native-account-connect-form">
                    {!authWindowOpened ? (
                      <>
                        <button className="secondary-button" type="button" onClick={() => void beginAnimeGoWebAuth()} disabled={connecting}>
                          {connecting ? "Открываем сайт..." : "Войти через сайт AnimeGO"}
                        </button>
                        <small>Откроется встроенное окно AnimeGO. Введи данные непосредственно на сайте, приложение не увидит пароль.</small>
                      </>
                    ) : (
                      <>
                        <p>Заверши вход в открывшемся окне AnimeGO, затем подтверди его здесь.</p>
                        <button className="secondary-button" type="button" onClick={() => void completeAnimeGoWebAuth()} disabled={connecting}>
                          {connecting ? "Проверяем сессию..." : "Я вошёл, проверить авторизацию"}
                        </button>
                        <button className="secondary-button" type="button" onClick={() => void beginAnimeGoWebAuth()} disabled={connecting}>
                          Открыть окно входа снова
                        </button>
                        <small>Сессия проверяется и сохраняется в Windows Credential Manager. Cookies не передаются в интерфейс.</small>
                      </>
                    )}
                  </div>
                )}
                {provider.id === "animego" && runtime?.platform === "web-local" && !connected && (
                  <small>Вход через встроенное окно доступен в Windows-приложении. Запусти его командой npm run tauri:dev.</small>
                )}
                {provider.id === "anixart" && !connected && supported && (
                  <div className="native-account-connect-form">
                    <label>
                      <span>Логин или email Anixart</span>
                      <input type="text" autoComplete="username" value={anixartLogin} onChange={(event) => setAnixartLogin(event.target.value)} placeholder="Логин" disabled={connecting} />
                    </label>
                    <label>
                      <span>Пароль</span>
                      <input type="password" autoComplete="current-password" value={anixartPassword} onChange={(event) => setAnixartPassword(event.target.value)} placeholder="Пароль Anixart" disabled={connecting} />
                    </label>
                    <button className="secondary-button" type="button" onClick={() => void connectAnixart()} disabled={connecting || !anixartLogin.trim() || !anixartPassword}>
                      {connecting ? "Подключаем..." : "Подключить Anixart"}
                    </button>
                    <small>Пароль используется только для входа и не сохраняется. Токен сессии хранится в системном защищённом хранилище.</small>
                  </div>
                )}
              </div>

              {connected && runtime ? (
                <>
                <div className="native-account-actions">
                  {provider.id === "anixart" && runtime.accounts.fetchList && (
                    <button className="secondary-button" type="button" onClick={() => void loadAnixartList()} disabled={listLoading || disconnecting !== null}>
                      {listLoading ? "Загружаем..." : "Получить списки"}
                    </button>
                  )}
                  {provider.id === "animego" && onImportAnimeGoList && runtime.accounts.fetchList && (
                    <button
                      className="secondary-button"
                      type="button"
                      onClick={() => void importAnimeGoList()}
                      disabled={listImporting || syncLoading || listLoading || disconnecting !== null}
                    >
                      {listImporting ? "Импортируем..." : "Импорт"}
                    </button>
                  )}
                  {provider.id === "animego" && onSyncAnimeGo && (
                    <button
                      className="primary-button"
                      type="button"
                      onClick={() => void syncAnimeGo()}
                      disabled={syncLoading || listLoading || disconnecting !== null}
                    >
                      {syncLoading ? "Синхронизируем..." : "Синхронизировать"}
                    </button>
                  )}
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => void disconnect(provider.id)}
                    disabled={disconnecting !== null || listLoading}
                  >
                    {disconnecting === provider.id ? "Отключаем..." : "Отключить"}
                  </button>
                </div>
                {provider.id === "anixart" && anixartListPreview && (
                  <div className="native-account-list-preview">
                    <h4>Личные списки Anixart получены</h4>
                    <p>Аккаунт: <strong>{anixartListPreview.accountLabel}</strong>. Всего записей: <strong>{anixartListPreview.total}</strong>.</p>
                    <div className="native-account-list-counts">
                      {anixartListPreview.lists.map((list) => (
                        <span key={list.status}>{({ 1: "Смотрю", 2: "В планах", 3: "Просмотрено", 4: "Отложено", 5: "Брошено" } as Record<number, string>)[list.status]}: {list.items.length}</span>
                      ))}
                    </div>
                    <small>Статусы и доступные личные оценки будут импортированы. Отсутствующий прогресс не будет обнулён.</small>
                    {onImportAnixartList && (
                      <button className="secondary-button" type="button" onClick={() => void importAnixartList()} disabled={anixartImporting || listLoading}>
                        {anixartImporting ? "Импортируем..." : "Импортировать в локальную библиотеку"}
                      </button>
                    )}
                    {anixartImportMessage && <p role="status">{anixartImportMessage}</p>}
                  </div>
                )}
                {provider.id === "animego" && animeGoImportProgress && (
                  <div className="native-account-list-preview" role="status" aria-live="polite">
                    <strong>{animeGoImportProgress.message}</strong>
                    {animeGoImportProgress.total !== undefined && animeGoImportProgress.total > 0 ? (
                      <>
                        <progress value={animeGoImportProgress.completed ?? 0} max={animeGoImportProgress.total} />
                        <small>{animeGoImportProgress.completed ?? 0} / {animeGoImportProgress.total}</small>
                      </>
                    ) : animeGoImportProgress.stage === "fetching" && animeGoImportProgress.completed !== undefined ? (
                      <small>Уникальных записей получено на данный момент: {animeGoImportProgress.completed}</small>
                    ) : null}
                  </div>
                )}
                {provider.id === "animego" && listImportMessage && <small role="status">{listImportMessage}</small>}
                                {provider.id === "animego" && syncMessage && <small role="status">{syncMessage}</small>}
                {provider.id === "animego" && failedWriteCount > 0 && (
                  <div className="native-account-actions">
                    <small role="alert">Не удалось выполнить операций: {failedWriteCount}. Они сохранены и не будут потеряны.</small>
                    <button className="secondary-button" type="button" onClick={() => void retryFailedWrites()} disabled={retryingWrites || !onRetryFailedWrites}>
                      {retryingWrites ? "Повторяем..." : "Повторить неудачные операции"}
                    </button>
                  </div>
                )}
                {provider.id === "animego" && syncConflicts.length > 0 && (
                  <div className="animego-sync-conflicts" aria-live="polite">
                    <h4>Конфликты синхронизации ({syncConflicts.length})</h4>
                    {syncConflicts.map((conflict) => (
                      <div className="animego-sync-conflict" key={conflict.id}>
                        <strong>{conflict.title}</strong>
                        <small>
                          {conflict.field === "status" ? "Статус" : conflict.field === "progress" ? "Прогресс" : "Оценка"}:
                          {" "}локально: {String(conflict.localValue ?? "нет")}; AnimeGO: {String(conflict.remoteValue ?? "нет")}
                        </small>
                        <div className="native-account-actions">
                          <button className="secondary-button" type="button" onClick={() => void resolveConflict(conflict.id, "local")} disabled={resolvingConflict !== null}>
                            {resolvingConflict === conflict.id ? "Сохраняем..." : "Оставить локальную"}
                          </button>
                          <button className="secondary-button" type="button" onClick={() => void resolveConflict(conflict.id, "remote")} disabled={resolvingConflict !== null}>
                            {resolvingConflict === conflict.id ? "Сохраняем..." : "Принять AnimeGO"}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {provider.id === "animego" && runtime.platform === "windows-native" && (
                  <small>Синхронизация запускается вручную кнопкой выше. Автоматический запуск временно отключён. Очередь локальных изменений сохраняется офлайн.</small>
                )}
                </>
              ) : null}
            </article>
          );
        })}
      </div>

    </section>
  );
}
