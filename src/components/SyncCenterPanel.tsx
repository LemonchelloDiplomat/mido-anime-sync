import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { translate, type AppLocale } from "../i18n.js";
import { ADAPTER_CAPABILITIES_V2 } from "../core/adapter-capabilities-v2.js";
import type { ServiceId, SyncOperation, SyncProvider, SyncSession } from "../core/types.js";
import type { IntegrationStatus } from "../services/integrations-api.js";
import type { StreamingRuntime } from "../services/platform/streaming-runtime.js";
import type { StreamingAccountStatus } from "../services/streaming-account-manager.js";
import { yummyTrackerApi, type YummyAccountStatus } from "../services/streaming-tracker-api.js";

type QueueSummary = { pending: number; processing: number; failed: number; conflicts: number };

type Props = {
  locale: AppLocale;
  libraryCount: number;
  integrationStatus: IntegrationStatus | null;
  integrationStatusError: string;
  runtime: StreamingRuntime | null;
  accountSyncing: SyncProvider | null;
  animeGoSyncing: boolean;
  sessions: SyncSession[];
  operations: SyncOperation[];
  queue: QueueSummary;
  queueLoading: boolean;
  children?: ReactNode;
  providerImporting?: SyncProvider | null;
  onImportProvider: (provider: SyncProvider) => void;
  onSyncProvider: (provider: SyncProvider) => void;
  onSyncAnimeGo: () => void;
  onRefresh: () => void;
  onOpenConnections: () => void;
  onOpenHistory: () => void;
};

const PROVIDERS: Array<{
  id: ServiceId;
  label: string;
  syncProvider?: SyncProvider;
  family: "catalog-account" | "streaming-account";
}> = [
  { id: "myanimelist", label: "MyAnimeList", syncProvider: "mal", family: "catalog-account" },
  { id: "anilist", label: "AniList", syncProvider: "anilist", family: "catalog-account" },
  { id: "shikimori", label: "Shikimori", syncProvider: "shikimori", family: "catalog-account" },
  { id: "animego", label: "AnimeGO", family: "streaming-account" },
  { id: "anixart", label: "Anixart", family: "streaming-account" },
  { id: "yummyanime", label: "YummyAnime", family: "streaming-account" },
];

function providerConnectionLabel(
  id: ServiceId,
  integration: IntegrationStatus | null,
  streaming: Partial<Record<"animego" | "anixart", StreamingAccountStatus>>,
  yummy: YummyAccountStatus | null,
  locale: AppLocale,
) {
  const label = (key: string) => translate(locale, "sync", key);
  const catalogStatus = (status: { connected: boolean; configured: boolean } | undefined) =>
    !status ? label("notChecked") : status.connected ? label("connected") : status.configured ? label("notConnected") : label("notConfigured");
  if (id === "myanimelist") return catalogStatus(integration?.myanimelist);
  if (id === "anilist") return catalogStatus(integration?.anilist);
  if (id === "shikimori") return catalogStatus(integration?.shikimori);
  if (id === "yummyanime") return !yummy ? label("notChecked") : yummy.connected ? label("connected") : yummy.configured ? label("notConnected") : label("notConfigured");
  const status = streaming[id];
  if (!status) return label("notChecked");
  if (status.state === "connected" && status.connected) return label("connected");
  if (status.state === "expired") return label("expired");
  if (status.state === "error") return label("connectionError");
  if (status.state === "unsupported") return label("unsupported");
  return label("notConnected");
}

function capabilitySummary(id: ServiceId, locale: AppLocale) {
  const capability = ADAPTER_CAPABILITIES_V2[id];
  const fieldLabel = (field: string) => translate(locale, "sync", field === "status" ? "statusField" : field === "progress" ? "progressField" : field === "score" ? "scoreField" : "favoriteField");
  const writable = (Object.entries(capability.fields) as Array<[string, { read: boolean; write: boolean }] >)
    .filter(([, value]) => value.write)
    .map(([field]) => fieldLabel(field));
  const readable = (Object.entries(capability.fields) as Array<[string, { read: boolean; write: boolean }] >)
    .filter(([, value]) => value.read)
    .map(([field]) => fieldLabel(field));
  return {
    readable: readable.length ? readable.join(" · ") : translate(locale, "sync", "readableUnavailable"),
    writable: writable.length ? writable.join(" · ") : translate(locale, "sync", "writeUnsupported"),
    limitations: (capability.limitations ?? []).map((original, index) => {
      const key = id + "Limitation" + (index + 1);
      const translated = translate(locale, "sync", key);
      return translated === key ? original : translated;
    }),
    listRead: capability.account.listRead,
  };
}

export function SyncCenterPanel({
  locale,
  libraryCount,
  integrationStatus,
  integrationStatusError,
  runtime,
  accountSyncing,
  animeGoSyncing,
  sessions,
  operations,
  queue,
  queueLoading,
  children,
  providerImporting,
  onImportProvider,
  onSyncProvider,
  onSyncAnimeGo,
  onRefresh,
  onOpenConnections,
  onOpenHistory,
}: Props) {
  const [streamingStatuses, setStreamingStatuses] = useState<Partial<Record<"animego" | "anixart", StreamingAccountStatus>>>({});
  const [yummyStatus, setYummyStatus] = useState<YummyAccountStatus | null>(null);
  const [streamingLoading, setStreamingLoading] = useState(false);

  useEffect(() => {
    let active = true;
    setStreamingLoading(true);
    const loadStreaming = async () => {
      const next: Partial<Record<"animego" | "anixart", StreamingAccountStatus>> = {};
      if (runtime) {
        for (const id of ["animego", "anixart"] as const) {
          try {
            next[id] = runtime.accounts.hasAdapter(id)
              ? await runtime.accounts.restore(id)
              : runtime.accounts.getStatus(id);
          } catch {
            next[id] = runtime.accounts.getStatus(id);
          }
        }
      }
      const [yummy] = await Promise.allSettled([yummyTrackerApi.status()]);
      if (!active) return;
      setStreamingStatuses(next);
      if (yummy.status === "fulfilled") setYummyStatus(yummy.value);
      setStreamingLoading(false);
    };
    void loadStreaming();
    return () => { active = false; };
  }, [runtime]);

  const latestSession = sessions.slice().sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  const failedOperations = operations.filter((operation) => operation.status === "failed").length;
  const pendingOperations = operations.filter((operation) => operation.status === "pending" || operation.status === "in_progress").length;

  return (
    <section className="sync-center-page">
      <header className="sync-center-heading">
        <div>
          <div className="eyebrow">{translate(locale, "common", "syncControlCenter")}</div>
          <h1>{translate(locale, "sync", "title")}</h1>
          <p>{translate(locale, "sync", "description")}</p>
        </div>
        <button className="secondary-button" type="button" onClick={onRefresh} disabled={queueLoading || streamingLoading}>
          {queueLoading || streamingLoading ? translate(locale, "sync", "refreshing") : translate(locale, "sync", "refresh")}
        </button>
      </header>

      {integrationStatusError && <div className="error-message" role="alert">{integrationStatusError}</div>}

      <div className="sync-center-metrics">
        <article><span>{translate(locale, "sync", "library")}</span><strong>{libraryCount.toLocaleString(locale === "ru" ? "ru-RU" : locale === "ja" ? "ja-JP" : "en-US")}</strong><small>{translate(locale, "sync", "localTitles")}</small></article>
        <article><span>{translate(locale, "sync", "pending")}</span><strong>{queue.pending + pendingOperations}</strong><small>{translate(locale, "sync", "queueAndJournal")}</small></article>
        <article><span>{translate(locale, "sync", "errors")}</span><strong className={queue.failed + failedOperations > 0 ? "sync-metric-warning" : ""}>{queue.failed + failedOperations}</strong><small>{translate(locale, "sync", "needReview")}</small></article>
        <article><span>{translate(locale, "sync", "animegoConflicts")}</span><strong className={queue.conflicts > 0 ? "sync-metric-warning" : ""}>{queue.conflicts}</strong><small>{translate(locale, "sync", "chooseVersion")}</small></article>
      </div>

      <section className="sync-center-section">
        <div className="sync-center-section-heading">
          <div><h2>{translate(locale, "sync", "providers")}</h2><p>{translate(locale, "sync", "adapterInfo")}</p></div>
          <button className="text-button" type="button" onClick={onOpenConnections}>{translate(locale, "sync", "manageAccounts")}</button>
        </div>
        <div className="sync-provider-grid">
          {PROVIDERS.map((provider) => {
            const capability = capabilitySummary(provider.id, locale);
            const statusLabel = providerConnectionLabel(provider.id, integrationStatus, streamingStatuses, yummyStatus, locale);
            const connected = statusLabel === translate(locale, "sync", "connected");
            const busy = Boolean(provider.syncProvider && accountSyncing === provider.syncProvider) ||
              (provider.id === "animego" && animeGoSyncing);
            const syncSupported = Boolean(provider.syncProvider) || provider.id === "animego";
            const buttonLabel = !connected
              ? translate(locale, "sync", "connectAccount")
              : busy
                ? translate(locale, "sync", "syncing")
                : translate(locale, "sync", "syncNow");
            const importing = Boolean(provider.syncProvider && providerImporting === provider.syncProvider);
            return (
              <article className="sync-provider-card" key={provider.id}>
                <div className="sync-provider-card-top">
                  <div className={"sync-provider-mark sync-provider-mark--" + provider.id}>{provider.label.slice(0, 2).toUpperCase()}</div>
                  <span className={"sync-provider-state" + (connected ? " is-connected" : "")}>{streamingLoading && provider.family === "streaming-account" ? translate(locale, "sync", "checking") : statusLabel}</span>
                </div>
                <h3>{provider.label}</h3>
                <p className="sync-provider-capability"><span>{translate(locale, "sync", "receive")}</span> {capability.readable}</p>
                <p className="sync-provider-capability"><span>{translate(locale, "sync", "send")}</span> {capability.writable}</p>
                <p className="sync-provider-note">{capability.limitations[0] ?? (capability.listRead ? translate(locale, "sync", "listAvailable") : translate(locale, "sync", "listUnavailable"))}</p>
                <div className="sync-provider-actions">
                  {provider.syncProvider && connected ? (
                    <>
                      <button className="secondary-button" type="button" disabled={importing || accountSyncing !== null} onClick={() => onImportProvider(provider.syncProvider!)}>
                        {importing ? translate(locale, "common", "loading") : translate(locale, "common", "importList")}
                      </button>
                      <button className="primary-button" type="button" disabled={busy || accountSyncing !== null} onClick={() => onSyncProvider(provider.syncProvider!)}>
                        {buttonLabel}
                      </button>
                    </>
                  ) : provider.id === "animego" && connected ? (
                    <button className="primary-button" type="button" disabled={busy || accountSyncing !== null} onClick={onSyncAnimeGo}>{buttonLabel}</button>
                  ) : (
                    <button className="secondary-button" type="button" onClick={onOpenConnections}>
                      {connected ? translate(locale, "sync", "manageAccounts") : buttonLabel}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
        {children && <div className="sync-center-extra-actions">{children}</div>}
      </section>

      <section className="sync-center-section">
        <div className="sync-center-section-heading">
          <div><h2>{translate(locale, "sync", "syncState")}</h2><p>{translate(locale, "sync", "sessions")}</p></div>
          <button className="text-button" type="button" onClick={onOpenHistory}>{translate(locale, "sync", "fullHistory")}</button>
        </div>
        <div className="sync-center-last-run">
          {latestSession ? (
            <>
              <div><span>{translate(locale, "sync", "lastSession")}</span><strong>{latestSession.provider.toUpperCase()}</strong><small>{new Date(latestSession.startedAt).toLocaleString(locale === "ru" ? "ru-RU" : locale === "ja" ? "ja-JP" : "en-US")}</small></div>
              <span className={"history-session-status " + latestSession.status}>{latestSession.status === "running" ? translate(locale, "sync", "running") : latestSession.status === "succeeded" ? translate(locale, "sync", "success") : "failed" === latestSession.status ? translate(locale, "sync", "failed") : translate(locale, "sync", "cancelled")}</span>
              <div className="sync-center-last-counts"><span>{translate(locale, "sync", "successCount")} {latestSession.succeededCount}</span><span>{translate(locale, "sync", "errorCount")} {latestSession.failedCount}</span><span>{translate(locale, "sync", "waitingCount")} {latestSession.pendingCount}</span></div>
            </>
          ) : <p>{translate(locale, "sync", "noSessions")}</p>}
        </div>
        <div className="sync-center-footnote">
          {queue.processing > 0 ? queue.processing + " " + translate(locale, "sync", "queueRunning") : translate(locale, "sync", "queueIdle")}
          {" "}{queue.failed > 0 ? translate(locale, "sync", "retryNeeded") : translate(locale, "sync", "noQueueErrors")}
        </div>
      </section>
    </section>
  );
}
