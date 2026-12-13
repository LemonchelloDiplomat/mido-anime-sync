import { useCallback, useEffect, useRef, useState } from "react";
import type { StreamingProviderId } from "../services/streaming-provider.js";
import { translate, type AppLocale } from "../i18n.js";
import type { AnimeGoNetworkInspection, AnimeGoWriteInspection, StreamingAccountStatus } from "../services/streaming-account-manager.js";
import type { StreamingRuntime } from "../services/platform/streaming-runtime.js";
import type { AnimeGoAccountListResponse } from "../services/platform/web-streaming-account-manager.js";
import type { AnimeGoConflictChoice, AnimeGoSyncConflict } from "../services/animego-sync-state.js";
import type { AnixartAccountListSnapshot } from "../services/anixart-mobile-api.js";
import { YummyAnimeConnectionCard } from "./YummyAnimeConnectionCard.js";

interface ProviderCard {
  id: StreamingProviderId;
  name: string;
  descriptionKey: string;
  limitationKey: string;
}

const PROVIDERS: ProviderCard[] = [
  {
    id: "animego",
    name: "AnimeGO",
    descriptionKey: "animeGoAccountDescription",
    limitationKey: "animeGoAccountLimitation",
  },
  {
    id: "anixart",
    name: "Anixart",
    descriptionKey: "anixartAccountDescription",
    limitationKey: "anixartAccountLimitation",
  },
];

interface Props {
  locale: AppLocale;
  view?: "connections" | "actions";
  onMigrateAnixartMetadata?: () => Promise<{ scanned: number; eligible: number; updated: number; skipped: number; updatedFields: Record<string, number>; errors: Array<{ animeId: string; message: string }> }>;
  runtime: StreamingRuntime | null;
  initialStatuses?: Partial<Record<"animego" | "anixart", StreamingAccountStatus>>;
  onRetryRuntime?: () => void | Promise<void>;
  onOpenConnections?: () => void;
  runtimeRefreshing?: boolean;
  runtimeRefreshError?: string;
  onImportAnimeGoList?: (result: AnimeGoAccountListResponse) => Promise<void>;
  onSyncAnimeGo?: () => Promise<{ imported: number; queued: number; deleted?: number; conflicts?: number }>;
  onGetAnimeGoConflicts?: () => Promise<AnimeGoSyncConflict[]>;
  onResolveAnimeGoConflict?: (conflictId: string, choice: AnimeGoConflictChoice) => Promise<AnimeGoSyncConflict[]>;
  onImportAnixartList?: (result: AnixartAccountListSnapshot) => Promise<void>;
}

export function StreamingAccountManagerPanel({
  locale,
  view = "connections",
  runtime,
  initialStatuses,
  onRetryRuntime,
  onOpenConnections,
  runtimeRefreshing = false,
  runtimeRefreshError = "",
  onImportAnimeGoList,
  onSyncAnimeGo,
  onGetAnimeGoConflicts,
  onResolveAnimeGoConflict,
  onImportAnixartList,
  onMigrateAnixartMetadata,
}: Props) {
  const showConnections = view === "connections";
  const showActions = view === "actions";
  const tr = (key: string) => translate(locale, "settings", key);
  const fmt = (key: string, values: Record<string, string | number>) => Object.entries(values).reduce((message, [name, value]) => message.replaceAll(`{{${name}}}`, String(value)), tr(key));
  const [statuses, setStatuses] = useState<Partial<Record<StreamingProviderId, StreamingAccountStatus>>>(initialStatuses ?? {});
  const [loading, setLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState<StreamingProviderId | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [syncLoading, setSyncLoading] = useState(false);
  const [syncMessage, setSyncMessage] = useState("");
  const [syncConflicts, setSyncConflicts] = useState<AnimeGoSyncConflict[]>([]);
  const [resolvingConflict, setResolvingConflict] = useState<string | null>(null);
  const syncCallbackRef = useRef(onSyncAnimeGo);
  const syncInFlightRef = useRef(false);
  const [listImporting, setListImporting] = useState(false);
  const [listImportMessage, setListImportMessage] = useState("");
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
      setError(tr("accountStatusCheckFailed"));
    } finally {
      setLoading(false);
    }
  }, [runtime]);

  useEffect(() => {
    if (initialStatuses) setStatuses(initialStatuses);
  }, [initialStatuses]);

  useEffect(() => {
    // Show startup-restored state immediately, then verify it again when the
    // user opens Account Manager. This also catches sessions that expired later.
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
      setError(cause instanceof Error ? cause.message : tr("animeGoWindowOpenFailed"));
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
      setError(cause instanceof Error ? cause.message : tr("animeGoLoginNotConfirmed"));
    } finally {
      setConnecting(false);
    }
  }

  async function connectAnixart() {
    if (!runtime || !anixartLogin.trim() || !anixartPassword) {
      setError(tr("anixartCredentialsRequired"));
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
      setError(cause instanceof Error ? cause.message : tr("anixartConnectFailed"));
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
      setError(cause instanceof Error ? cause.message : tr("anixartListsFetchFailed"));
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
      setAnixartImportMessage(tr("anixartListsImported"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("anixartImportFailed"));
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
      setError(tr("accountDisconnectFailed"));
    } finally {
      setDisconnecting(null);
    }
  }

  async function loadAnimeGoList() {
    if (!runtime?.accounts.fetchList) return;
    setListLoading(true);
    setError("");
    try {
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
            : tr("animeGoListLoadFailed");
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
      setError(cause instanceof Error ? cause.message : tr("animeGoFormInspectionFailed"));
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
      setError(cause instanceof Error ? cause.message : tr("animeGoWindowOpenFailed"));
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
      setError(cause instanceof Error ? cause.message : tr("animeGoNetworkInspectionFailed"));
    } finally {
      setNetworkInspectionLoading(false);
    }
  }

  async function syncAnimeGo() {
    if (!onSyncAnimeGo || syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    setSyncLoading(true);
    setError("");
    setSyncMessage("");
    try {
      const result = await onSyncAnimeGo();
      if (onGetAnimeGoConflicts) setSyncConflicts(await onGetAnimeGoConflicts());
      setSyncMessage(
        fmt("animeGoSyncSummary", { imported: result.imported, deleted: result.deleted ?? 0, queued: result.queued, conflicts: result.conflicts === undefined ? tr("notCheckedYet") : result.conflicts }),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("animeGoSyncFailed"));
    } finally {
      syncInFlightRef.current = false;
      setSyncLoading(false);
    }
  }

  useEffect(() => { syncCallbackRef.current = onSyncAnimeGo; }, [onSyncAnimeGo]);

  useEffect(() => {
    if (!onGetAnimeGoConflicts) return;
    void onGetAnimeGoConflicts().then(setSyncConflicts).catch(() => undefined);
  }, [onGetAnimeGoConflicts]);

  async function resolveConflict(conflictId: string, choice: AnimeGoConflictChoice) {
    if (!onResolveAnimeGoConflict || resolvingConflict) return;
    setResolvingConflict(conflictId);
    setError("");
    try {
      setSyncConflicts(await onResolveAnimeGoConflict(conflictId, choice));
      setSyncMessage(choice === "local"
        ? tr("localVersionQueued")
        : tr("animeGoVersionApplied"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("conflictResolutionFailed"));
    } finally {
      setResolvingConflict(null);
    }
  }

  useEffect(() => {
    if (!onSyncAnimeGo || !statuses.animego?.connected) return;
    let disposed = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    const run = () => {
      if (disposed || document.visibilityState !== "visible" || !navigator.onLine) return;
      if (syncInFlightRef.current) return;
      syncInFlightRef.current = true;
      void syncCallbackRef.current?.()
        .then(async () => {
          if (onGetAnimeGoConflicts) setSyncConflicts(await onGetAnimeGoConflicts());
        })
        .catch(() => undefined)
        .finally(() => { syncInFlightRef.current = false; });
    };
    timer = setInterval(run, 5 * 60 * 1000);
    window.addEventListener("online", run);
    document.addEventListener("visibilitychange", run);
    run();
    return () => {
      disposed = true;
      if (timer) clearInterval(timer);
      window.removeEventListener("online", run);
      document.removeEventListener("visibilitychange", run);
    };
  }, [Boolean(onSyncAnimeGo), statuses.animego?.connected, onGetAnimeGoConflicts]);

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
      setMetadataMigrationMessage(fmt("anixartMetadataMigrationSummary", {
        scanned: result.scanned,
        updated: result.updated,
        unchanged: result.scanned - result.updated,
        fields: fields ? fmt("fieldsFilled", { fields }) : "",
        errors: result.errors.length ? fmt("errorsCount", { count: result.errors.length }) : "",
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("anixartMetadataMigrationFailed"));
    } finally {
      setMetadataMigrationLoading(false);
    }
  }

  async function importAnimeGoList() {
    if (!listPreview || !onImportAnimeGoList) return;
    setListImporting(true);
    setError("");
    setListImportMessage("");
    try {
      await onImportAnimeGoList(listPreview);
      setListImportMessage(tr("animeGoListImported"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("animeGoListImportFailed"));
    } finally {
      setListImporting(false);
    }
  }

  return (
    <section className={"native-account-manager native-account-manager--" + view}>
      <div className="section-heading">
        <div>
          <div className="eyebrow">{showConnections ? "ACCOUNT CONNECTIONS" : "PROVIDER ACTIONS"}</div>
          <h2>{tr("accountManagerTitle")}</h2>
          <p>{tr("accountSessionsPrivacyNote")}</p>
        </div>
        <button
          className="secondary-button"
          type="button"
          onClick={() => runtime ? void refresh() : void onRetryRuntime?.()}
          disabled={loading || runtimeRefreshing}
        >
          {loading || runtimeRefreshing ? tr("checking") : tr("refresh")}
        </button>
      </div>

      {showConnections && <div className="native-account-runtime-note">
        <span className={"native-account-runtime-dot" + (runtime ? " is-ready" : "")} />
        {runtime
          ? runtime.platform === "windows-native"
            ? tr("windowsCredentialManagerConnected")
            : runtime.platform === "capacitor-android"
              ? tr("androidKeystoreConnected")
              : tr("webSessionStorageNote")
          : runtimeRefreshError || tr("localApiUnavailable")}
      </div>}

      {error && <div className="error-message" role="alert">{error}</div>}

      {showActions && onMigrateAnixartMetadata && (
        <div className="native-account-list-preview">
          <h4>{tr("anixartMetadataTitle")}</h4>
          <p>{tr("anixartMetadataDescription")}</p>
          <button className="secondary-button" type="button" onClick={() => void migrateAnixartMetadata()} disabled={metadataMigrationLoading}>
            {metadataMigrationLoading ? tr("updatingMetadata") : tr("enrichExistingLibrary")}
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
            ? tr("notAvailableInBrowser")
            : !supported
              ? tr("authorizationNotImplemented")
              : connected
                ? tr("connected")
                : authWindowOpened && provider.id === "animego"
                  ? tr("waitingForWebsiteLogin")
                  : status?.state === "expired"
                  ? tr("sessionExpired")
                  : status?.state === "error"
                    ? tr("checkFailed")
                    : tr("notConnected");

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
                <p>{tr(provider.descriptionKey)}</p>
                <small>{connected && status?.accountLabel ? tr("accountLabel").replace("{{account}}", status.accountLabel) : tr(provider.limitationKey)}</small>

                {showConnections && provider.id === "animego" && runtime?.platform === "windows-native" && supported && !connected && (
                  <div className="native-account-connect-form">
                    {!authWindowOpened ? (
                      <>
                        <button className="secondary-button" type="button" onClick={() => void beginAnimeGoWebAuth()} disabled={connecting}>
                          {connecting ? tr("openingWebsite") : tr("loginViaAnimeGoWebsite")}
                        </button>
                        <small>{tr("animeGoLoginPrivacyNote")}</small>
                      </>
                    ) : (
                      <>
                        <p>{tr("finishAnimeGoLogin")}</p>
                        <button className="secondary-button" type="button" onClick={() => void completeAnimeGoWebAuth()} disabled={connecting}>
                          {connecting ? tr("checkingSession") : tr("confirmLogin")}
                        </button>
                        <button className="secondary-button" type="button" onClick={() => void beginAnimeGoWebAuth()} disabled={connecting}>
                          {tr("reopenLoginWindow")}
                        </button>
                        <small>{tr("credentialManagerCookieNote")}</small>
                      </>
                    )}
                  </div>
                )}
                {showConnections && provider.id === "animego" && runtime?.platform === "web-local" && !connected && (
                  <small>{tr("windowsLoginOnlyNote")}</small>
                )}
                {showConnections && provider.id === "anixart" && !connected && supported && (
                  <div className="native-account-connect-form">
                    <label>
                      <span>{tr("anixartLoginLabel")}</span>
                      <input type="text" autoComplete="username" value={anixartLogin} onChange={(event) => setAnixartLogin(event.target.value)} placeholder={tr("login")} disabled={connecting} />
                    </label>
                    <label>
                      <span>{tr("password")}</span>
                      <input type="password" autoComplete="current-password" value={anixartPassword} onChange={(event) => setAnixartPassword(event.target.value)} placeholder={tr("anixartPassword")} disabled={connecting} />
                    </label>
                    <button className="secondary-button" type="button" onClick={() => void connectAnixart()} disabled={connecting || !anixartLogin.trim() || !anixartPassword}>
                      {connecting ? tr("connecting") : tr("connectAnixart")}
                    </button>
                    <small>{tr("anixartPasswordPrivacyNote")}</small>
                  </div>
                )}
              </div>

              {connected && runtime && showActions ? (
                <>
                <div className="native-account-actions">
                  {provider.id === "animego" && runtime.accounts.fetchList && (
                    <button className="secondary-button" type="button" onClick={() => void loadAnimeGoList()} disabled={listLoading || disconnecting !== null}>
                      {listLoading ? tr("loading") : tr("getLists")}
                    </button>
                  )}
                  {provider.id === "animego" && listPreview && onImportAnimeGoList && (
                    <button className="secondary-button" type="button" onClick={() => void importAnimeGoList()} disabled={listImporting || listLoading}>
                      {listImporting ? tr("importing") : tr("importToLocalLibrary")}
                    </button>
                  )}
                  {provider.id === "anixart" && runtime.accounts.fetchList && (
                    <button className="secondary-button" type="button" onClick={() => void loadAnixartList()} disabled={listLoading || disconnecting !== null}>
                      {listLoading ? tr("loading") : tr("getLists")}
                    </button>
                  )}
                  {provider.id === "animego" && onSyncAnimeGo && (
                    <button
                      className="primary-button"
                      type="button"
                      onClick={() => void syncAnimeGo()}
                      disabled={syncLoading || listLoading || disconnecting !== null}
                    >
                      {syncLoading ? tr("syncing") : tr("syncNow")}
                    </button>
                  )}

                </div>
                {provider.id === "anixart" && anixartListPreview && (
                  <div className="native-account-list-preview">
                    <h4>{tr("anixartListsReceived")}</h4>
                    <p>{tr("accountLabel")}: <strong>{anixartListPreview.accountLabel}</strong>. {tr("totalEntries")}: <strong>{anixartListPreview.total}</strong>.</p>
                    <div className="native-account-list-counts">
                      {anixartListPreview.lists.map((list) => (
                        <span key={list.status}>{tr(({ 1: "statusWatching", 2: "statusPlanning", 3: "statusCompleted", 4: "statusOnHold", 5: "statusDropped" } as Record<number, string>)[list.status] ?? "statusUnknown")}: {list.items.length}</span>
                      ))}
                    </div>
                    <small>{tr("anixartImportSafetyNote")}</small>
                    {onImportAnixartList && (
                      <button className="secondary-button" type="button" onClick={() => void importAnixartList()} disabled={anixartImporting || listLoading}>
                        {anixartImporting ? tr("importing") : tr("importToLocalLibrary")}
                      </button>
                    )}
                    {anixartImportMessage && <p role="status">{anixartImportMessage}</p>}
                  </div>
                )}
                {provider.id === "animego" && syncMessage && <small role="status">{syncMessage}</small>}
                {provider.id === "animego" && syncConflicts.length > 0 && (
                  <div className="animego-sync-conflicts" aria-live="polite">
                    <h4>{tr("syncConflicts")} ({syncConflicts.length})</h4>
                    {syncConflicts.map((conflict) => (
                      <article className="animego-sync-conflict" key={conflict.id}>
                        <header className="animego-sync-conflict-heading">
                          <div>
                            <span className="animego-sync-conflict-eyebrow">{tr("syncConflicts")}</span>
                            <h5>{conflict.title}</h5>
                          </div>
                          <span className="animego-sync-conflict-field">{tr(conflict.field === "status" ? "statusLabel" : conflict.field === "progress" ? "progressLabel" : "ratingLabel")}</span>
                        </header>
                        <div className="animego-conflict-comparison" role="group" aria-label={tr("syncConflicts")}>
                          <div className="animego-conflict-value">
                            <span>{tr("localValue")}</span>
                            <strong>{String(conflict.localValue ?? tr("none"))}</strong>
                          </div>
                          <div className="animego-conflict-value animego-conflict-value--remote">
                            <span>AnimeGO</span>
                            <strong>{String(conflict.remoteValue ?? tr("none"))}</strong>
                          </div>
                        </div>
                        <div className="animego-conflict-actions">
                          <button className="secondary-button" type="button" onClick={() => void resolveConflict(conflict.id, "local")} disabled={resolvingConflict !== null}>
                            {resolvingConflict === conflict.id ? tr("saving") : tr("keepLocal")}
                          </button>
                          <button className="primary-button" type="button" onClick={() => void resolveConflict(conflict.id, "remote")} disabled={resolvingConflict !== null}>
                            {resolvingConflict === conflict.id ? tr("saving") : tr("acceptAnimeGo")}
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
                {provider.id === "animego" && runtime.platform === "windows-native" && (
                  <small>{tr("autoSyncScheduleNote")}</small>
                )}
                </>
              ) : null}
              {showActions && !connected && (
                <div className="native-account-actions">
                  <button className="secondary-button" type="button" onClick={onOpenConnections} disabled={!onOpenConnections}>
                    {tr("connect")}
                  </button>
                </div>
              )}
              {connected && runtime && showConnections && (
                <div className="native-account-actions">
                  <button className="secondary-button" type="button" onClick={() => void disconnect(provider.id)} disabled={disconnecting !== null}>
                    {disconnecting === provider.id ? tr("disconnecting") : tr("disconnect")}
                  </button>
                </div>
              )}
            </article>
          );
        })}
        {showConnections && <YummyAnimeConnectionCard locale={locale} />}
      </div>
    </section>
  );
}
