import { useEffect, useState } from "react";
import { ADAPTER_CAPABILITIES_V2 } from "../core/adapter-capabilities-v2.js";
import type { ServiceId, SyncOperation, SyncProvider, SyncSession } from "../core/types.js";
import type { IntegrationStatus } from "../services/integrations-api.js";
import type { StreamingRuntime } from "../services/platform/streaming-runtime.js";
import type { StreamingAccountStatus } from "../services/streaming-account-manager.js";
import { yummyTrackerApi, type YummyAccountStatus } from "../services/streaming-tracker-api.js";

type QueueSummary = { pending: number; processing: number; failed: number; conflicts: number };

type Props = {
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
) {
  if (id === "myanimelist") {
    const status = integration?.myanimelist;
    return !status ? "Состояние не проверено" : status.connected ? "Подключён" : status.configured ? "Не подключён" : "Не настроен";
  }
  if (id === "anilist") {
    const status = integration?.anilist;
    return !status ? "Состояние не проверено" : status.connected ? "Подключён" : status.configured ? "Не подключён" : "Не настроен";
  }
  if (id === "shikimori") {
    const status = integration?.shikimori;
    return !status ? "Состояние не проверено" : status.connected ? "Подключён" : status.configured ? "Не подключён" : "Не настроен";
  }
  if (id === "yummyanime") {
    return !yummy ? "Состояние не проверено" : yummy.connected ? "Подключён" : yummy.configured ? "Не подключён" : "Не настроен";
  }
  const status = streaming[id];
  if (!status) return "Состояние не проверено";
  if (status.state === "connected" && status.connected) return "Подключён";
  if (status.state === "expired") return "Сессия истекла";
  if (status.state === "error") return "Ошибка подключения";
  if (status.state === "unsupported") return "Не поддерживается";
  return "Не подключён";
}

function capabilitySummary(id: ServiceId) {
  const capability = ADAPTER_CAPABILITIES_V2[id];
  const writable = (Object.entries(capability.fields) as Array<[string, { read: boolean; write: boolean }]>)
    .filter(([, value]) => value.write)
    .map(([field]) => field === "status" ? "статус" : field === "progress" ? "прогресс" : field === "score" ? "оценка" : "избранное");
  const readable = (Object.entries(capability.fields) as Array<[string, { read: boolean; write: boolean }]>)
    .filter(([, value]) => value.read)
    .map(([field]) => field === "status" ? "статус" : field === "progress" ? "прогресс" : field === "score" ? "оценка" : "избранное");
  return {
    readable: readable.length ? readable.join(" · ") : "данные списка недоступны",
    writable: writable.length ? writable.join(" · ") : "запись не поддерживается",
    limitations: capability.limitations,
    listRead: capability.account.listRead,
  };
}

export function SyncCenterPanel({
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
          <div className="eyebrow">SYNC CONTROL CENTER</div>
          <h1>Центр синхронизации</h1>
          <p>Состояние сервисов, запуск обмена данными и контроль очередей в одном месте.</p>
        </div>
        <button className="secondary-button" type="button" onClick={onRefresh} disabled={queueLoading || streamingLoading}>
          {queueLoading || streamingLoading ? "Обновляем..." : "↻ Обновить состояние"}
        </button>
      </header>

      {integrationStatusError && <div className="error-message" role="alert">{integrationStatusError}</div>}

      <div className="sync-center-metrics">
        <article><span>Личная библиотека</span><strong>{libraryCount.toLocaleString("ru-RU")}</strong><small>локальных тайтлов</small></article>
        <article><span>Ожидают отправки</span><strong>{queue.pending + pendingOperations}</strong><small>очередь и журнал операций</small></article>
        <article><span>Ошибки</span><strong className={queue.failed + failedOperations > 0 ? "sync-metric-warning" : ""}>{queue.failed + failedOperations}</strong><small>требуют проверки</small></article>
        <article><span>Конфликты AnimeGO</span><strong className={queue.conflicts > 0 ? "sync-metric-warning" : ""}>{queue.conflicts}</strong><small>нужно выбрать версию</small></article>
      </div>

      <section className="sync-center-section">
        <div className="sync-center-section-heading">
          <div><h2>Подключённые сервисы</h2><p>Возможности отображаются по текущему реестру адаптеров.</p></div>
          <button className="text-button" type="button" onClick={onOpenConnections}>Управление аккаунтами →</button>
        </div>
        <div className="sync-provider-grid">
          {PROVIDERS.map((provider) => {
            const capability = capabilitySummary(provider.id);
            const statusLabel = providerConnectionLabel(provider.id, integrationStatus, streamingStatuses, yummyStatus);
            const connected = statusLabel === "Подключён";
            const busy = Boolean(provider.syncProvider && accountSyncing === provider.syncProvider) ||
              (provider.id === "animego" && animeGoSyncing);
            const syncSupported = Boolean(provider.syncProvider) || provider.id === "animego";
            const buttonLabel = provider.id === "anixart"
              ? "Получить списки в подключениях"
              : provider.id === "yummyanime"
                ? "Настроить синхронизацию"
                : !connected
                  ? "Подключить аккаунт"
                  : busy
                    ? "Синхронизируем..."
                    : "Синхронизировать сейчас";
            return (
              <article className="sync-provider-card" key={provider.id}>
                <div className="sync-provider-card-top">
                  <div className={"sync-provider-mark sync-provider-mark--" + provider.id}>{provider.label.slice(0, 2).toUpperCase()}</div>
                  <span className={"sync-provider-state" + (connected ? " is-connected" : "")}>{streamingLoading && provider.family === "streaming-account" ? "Проверяем..." : statusLabel}</span>
                </div>
                <h3>{provider.label}</h3>
                <p className="sync-provider-capability"><span>Получение:</span> {capability.readable}</p>
                <p className="sync-provider-capability"><span>Отправка:</span> {capability.writable}</p>
                <p className="sync-provider-note">{capability.limitations[0] ?? (capability.listRead ? "Чтение личного списка доступно." : "Личный список недоступен.")}</p>
                <div className="sync-provider-actions">
                  {provider.syncProvider && connected ? (
                    <button className="primary-button" type="button" disabled={busy || accountSyncing !== null} onClick={() => onSyncProvider(provider.syncProvider!)}>
                      {buttonLabel}
                    </button>
                  ) : provider.id === "animego" && connected ? (
                    <button className="primary-button" type="button" disabled={busy || accountSyncing !== null} onClick={onSyncAnimeGo}>{buttonLabel}</button>
                  ) : (
                    <button className="secondary-button" type="button" onClick={onOpenConnections}>{buttonLabel}</button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section className="sync-center-section">
        <div className="sync-center-section-heading">
          <div><h2>Состояние синхронизации</h2><p>Сеансы, незавершённые операции и результаты последних запусков.</p></div>
          <button className="text-button" type="button" onClick={onOpenHistory}>Полная история →</button>
        </div>
        <div className="sync-center-last-run">
          {latestSession ? (
            <>
              <div><span>Последний сеанс</span><strong>{latestSession.provider.toUpperCase()}</strong><small>{new Date(latestSession.startedAt).toLocaleString("ru-RU")}</small></div>
              <span className={"history-session-status " + latestSession.status}>{latestSession.status === "running" ? "Выполняется" : latestSession.status === "succeeded" ? "Успешно" : "failed" === latestSession.status ? "Ошибка" : "Отменено"}</span>
              <div className="sync-center-last-counts"><span>Успешно: {latestSession.succeededCount}</span><span>Ошибки: {latestSession.failedCount}</span><span>Ожидают: {latestSession.pendingCount}</span></div>
            </>
          ) : <p>Сеансов пока нет. Запусти синхронизацию подключённого сервиса, чтобы здесь появилась сводка.</p>}
        </div>
        <div className="sync-center-footnote">
          {queue.processing > 0 ? queue.processing + " операций сейчас выполняются." : "Очередь AnimeGO не выполняет операции прямо сейчас."}
          {" "}{queue.failed > 0 ? "Есть операции, которые требуют повторной проверки." : "Ошибок в очереди AnimeGO нет."}
        </div>
      </section>
    </section>
  );
}
