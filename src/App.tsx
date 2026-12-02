import { useEffect, useMemo, useRef, useState } from "react";
import { getAppLocale, saveAppLocale, type AppLocale, t } from "./i18n.js";
import type { ChangeEvent } from "react";

import type {
  AnimeIdentity,
  AnimeListEntry,
  AnimeSnapshot,
  AnimeSnapshotV4,
  AnimeStatus,
  SyncOperation,
  SyncSession,
  SyncJournalProvider,
  SyncDeletionIntent,
  SyncProvider,
} from "./core/types.js";

import { BrowserAnimeRepository } from "./storage/browser-repository.js";
import { resolveLibraryDatabaseName } from "./storage/database-name.js";
import { validateSnapshot } from "./storage/snapshot-validation.js";
import { DEFAULT_LIBRARY_FILTERS, filterLibrary, type LibraryFilters } from "./core/library-filter.js";
import { aniListMetadataProvider, fetchAniListAnimeDetails, getAniListMetadataCandidates, searchAniListAnime, type AniListAnimeDetails } from "./services/anilist.js";
import { parseMyAnimeListXml, readMyAnimeListExport } from "./services/myanimelist-import.js";
import { connectIntegration, disconnectIntegration, getIntegrationStatus, fetchAccountList, updateAccountEntry, deleteAccountEntry, type IntegrationStatus } from "./services/integrations-api.js";
import { parseMyAnimeListApiList } from "./services/myanimelist-account.js";
import { parseAniListAccountList, type AniListScoreFormat } from "./services/anilist-account.js";
import { parseShikimoriAccountList } from "./services/shikimori-account.js";
import { StreamingCatalogPanel } from "./components/StreamingCatalogPanel.js";
import { StreamingTrackerPanel } from "./components/StreamingTrackerPanel.js";
import { StreamingAccountManagerPanel } from "./components/StreamingAccountManagerPanel.js";
import type { StreamingRuntime } from "./services/platform/streaming-runtime.js";
import { getTauriNativeInvoke } from "./services/platform/native-platform-adapters.js";
import type { AnimeGoAccountListResponse } from "./services/platform/web-streaming-account-manager.js";
import { initializeStreamingRuntimeFromHost } from "./services/platform/runtime-bootstrap.js";
import { reconcileStreamingAccountSnapshot } from "./services/streaming-account-import.js";
import { mergeAnimeGoTitleMetadata, normalizeAnimeGoAccountList, normalizeAnimeGoFetchedAt, type AnimeGoAccountListPayload } from "./services/animego-account-import.js";
import { AnimeGoCatalogProvider } from "./services/animego.js";
import { animeGoProviderWriteQueue, ProviderWriteQueueRunner } from "./services/durable-provider-write-queue.js";
import { parseAnixartBookmarkExport } from "./services/anixart-export-import.js";
import { normalizeAnixartAccountList } from "./services/anixart-account-import.js";
import type { AnixartAccountListSnapshot } from "./services/anixart-mobile-api.js";
import { canAdvanceSyncBaseline, createBidirectionalSyncPlan, verifyProviderEntry } from "./core/bidirectional-sync.js";
import { countTrackerSyncOperations, suggestTrackerMatches, type TrackerMatchSuggestion } from "./services/streaming-tracker-sync.js";
import { detectRemoteDeletions } from "./core/safe-deletions.js";
import { executeRemoteDeletions, resolvePendingRemoteDeletionIntents } from "./core/remote-deletion.js";
import { reconcileUnfinishedSyncOperations } from "./core/sync-recovery.js";
import { mergeSharedMetadataIntoProviderMetadata } from "./core/shared-entry-metadata.js";
import { reconcileInterruptedSyncSessions } from "./core/sync-session-recovery.js";
import { summarizeSyncOperations } from "./core/sync-journal.js";
import { applyYummyAnimeLibrarySync, prepareYummyAnimeLibrarySync } from "./services/yummyanime-bidirectional-sync.js";
import { getYummyAnimeStatus } from "./services/yummyanime-api.js";
import { findAnixartTitleDuplicatePairs, findExactIdentityDuplicatePairs } from "./core/identity-reconciliation.js";
import { mergeAnimeMetadata } from "./core/anime-metadata.js";
import { getProviderLabel, getProviderServiceId } from "./core/provider-capabilities.js";
import { createWatchSourceEntry, findExactAnimeTitleMatches, validateWatchEvent, type WatchEvent } from "./core/watch-events.js";

import {
  createImportPreview,
  type ImportPreview,
} from "./core/import-preview.js";
import {
  createRestorePreview,
  type RestorePreview,
} from "./core/restore-preview.js";

type LibraryItem = {
  anime: AnimeIdentity;
  entry: AnimeListEntry | undefined;
  inLibrary: boolean;
};

type MetadataEnrichmentProgress = {
  provider: string;
  completed: number;
  total: number;
  matched: number;
  missing: number;
};

type NetworkLogEntry = {
  timestamp: number;
  level: string;
  area: string;
  message: string;
};

type ImportIdentityDiagnostics = {
  provider: SyncProvider;
  total: number;
  withMyAnimeListId: number;
  withoutMyAnimeListId: number;
  apiReportedWithMyAnimeListId: number | null;
  matchedInLibrary: number;
  withMyAnimeListIdNotInLibrary: number;
  sampleMissingAnimeIds: number[];
  sampleUnmatchedTitles: string[];
};

const statusLabels: Record<AnimeStatus, string> = {
  PLANNING: "В планах",
  WATCHING: "Смотрю",
  COMPLETED: "Просмотрено",
  ON_HOLD: "Отложено",
  DROPPED: "Брошено",
  REWATCHING: "Пересматриваю",
};

function getProgressOptions(totalEpisodes: number | null | undefined, currentProgress: number): number[] {
  const maximum = typeof totalEpisodes === "number" && totalEpisodes > 0
    ? Math.max(totalEpisodes, currentProgress)
    : Math.max(100, currentProgress);
  return Array.from({ length: maximum + 1 }, (_, episode) => episode);
}

function AnimeCover({ url, score }: { url?: string | null; score?: number | null }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  return (
    <div className="anime-cover purple">
      {url && !failed ? (
        <img src={url} alt="" loading="lazy" onError={() => setFailed(true)} />
      ) : (
        <>
          <span>✦</span>
          <small>ANIME</small>
        </>
      )}
      {score != null && (
        <span className={`poster-score ${score >= 8 ? "excellent" : score >= 7 ? "good" : score >= 5 ? "average" : "poor"}`}>
          {score.toFixed(1)}
        </span>
      )}
    </div>
  );
}

function App({ streamingRuntime }: { streamingRuntime: StreamingRuntime | null }) {
  const [activeStreamingRuntime, setActiveStreamingRuntime] = useState(streamingRuntime);
  const [runtimeRefreshing, setRuntimeRefreshing] = useState(false);
  const [runtimeRefreshError, setRuntimeRefreshError] = useState("");
  const animeGoQueueRunnerRef = useRef<ProviderWriteQueueRunner | null>(null);
  const yummyAutoSyncInProgressRef = useRef(false);
  const yummyAutoSyncRequestedRef = useRef(false);
  const yummyAutoSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const yummyLargeBatchStartedAtRef = useRef<number | null>(null);

  useEffect(() => {
    const accounts = activeStreamingRuntime?.accounts;
    if (!accounts?.setRating && !accounts?.setProgress && !accounts?.setStatus && !accounts?.deleteFromList) return;
    const runner = new ProviderWriteQueueRunner(animeGoProviderWriteQueue, async (job) => {
      if (job.kind === "rating" && typeof job.payload.rating === "number" && accounts.setRating) {
        const result = await accounts.setRating("animego", job.titleUrl, job.payload.rating);
        if (!result.verified) throw new Error("AnimeGO has not confirmed the saved rating yet.");
        return;
      }
      if (job.kind === "progress" && typeof job.payload.progress === "number" && accounts.setProgress) {
        const result = await accounts.setProgress("animego", job.titleUrl, job.payload.progress);
        if (!result.verified) throw new Error("AnimeGO has not confirmed the saved episode progress yet.");
        return;
      }
      if (job.kind === "status" && job.payload.status && accounts.setStatus) {
        const result = await accounts.setStatus("animego", job.titleUrl, job.payload.status);
        if (!result.verified) throw new Error("AnimeGO has not confirmed the saved list status yet.");
        return;
      }
      if (job.kind === "delete" && accounts.deleteFromList) {
        const result = await accounts.deleteFromList("animego", job.titleUrl);
        if (!result.verified) throw new Error("AnimeGO has not confirmed the list deletion yet.");
        return;
      }
      throw new Error("This AnimeGO write operation is unavailable in the current runtime.");
    }, (job, message) => {
      setError(`AnimeGO не применил операцию «${job.kind}» для тайтла ${job.externalId}: ${message}`);
    });
    animeGoQueueRunnerRef.current = runner;
    void runner.start();
    return () => {
      runner.stop();
      if (animeGoQueueRunnerRef.current === runner) animeGoQueueRunnerRef.current = null;
    };
  }, [activeStreamingRuntime]);

  async function retryStreamingRuntime() {
    if (runtimeRefreshing || activeStreamingRuntime) return;
    setRuntimeRefreshing(true);
    setRuntimeRefreshError("");
    try {
      const nextRuntime = await initializeStreamingRuntimeFromHost();
      setActiveStreamingRuntime(nextRuntime);
      if (!nextRuntime) {
        setRuntimeRefreshError("API отвечает, но приложение не смогло создать веб-сеанс. Повтори проверку или перезапусти приложение.");
      }
    } catch (runtimeError) {
      setRuntimeRefreshError(runtimeError instanceof Error
        ? runtimeError.message
        : "Не удалось повторно подключить локальный API.");
    } finally {
      setRuntimeRefreshing(false);
    }
  }
  const [repository, setRepository] = useState<BrowserAnimeRepository | null>(
    null,
  );

  const [library, setLibrary] = useState<LibraryItem[]>([]);
  const [pendingWatchEvent, setPendingWatchEvent] = useState<WatchEvent | null>(null);
  const [pendingAnimeGoImportId, setPendingAnimeGoImportId] = useState("");
  const requestedAnimeGoImports = useRef(new Set<string>());
  const [pendingWatchEventId, setPendingWatchEventId] = useState("");
  const [watchEventTargetId, setWatchEventTargetId] = useState("");
  const [watchEventSaving, setWatchEventSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  // Shared guard used by destructive library operations and backup restore.
  const [saving] = useState(false);
  const [error, setError] = useState("");

  const [filters, setFilters] = useState<LibraryFilters>(DEFAULT_LIBRARY_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [searchPageOpen, setSearchPageOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [catalogResults, setCatalogResults] = useState<AnimeIdentity[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [hideAnimeInMyLists, setHideAnimeInMyLists] = useState(false);
  const [addingCatalogId, setAddingCatalogId] = useState<string | null>(null);
  const [catalogActionMessage, setCatalogActionMessage] = useState("");
  const [selectedAnime, setSelectedAnime] = useState<AnimeIdentity | null>(null);
  const [animeDetails, setAnimeDetails] = useState<AniListAnimeDetails | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState("");


  const [importSnapshot, setImportSnapshot] = useState<AnimeSnapshot | null>(
    null,
  );

  const [importAnalysis, setImportAnalysis] = useState<ImportPreview | null>(
    null,
  );
  const [importSuggestions, setImportSuggestions] = useState<Record<string, TrackerMatchSuggestion[]>>({});
  const [importManualMappings, setImportManualMappings] = useState<Record<string, string>>({});

  const [importFormat, setImportFormat] = useState("");
  const [importIdentityDiagnostics, setImportIdentityDiagnostics] = useState<ImportIdentityDiagnostics | null>(null);

  const [importing, setImporting] = useState(false);
  const [restoreBackup, setRestoreBackup] = useState<AnimeSnapshotV4 | null>(null);
  const [restorePreview, setRestorePreview] = useState<RestorePreview | null>(null);
  const [restoreFormat, setRestoreFormat] = useState("");
  const [restoring, setRestoring] = useState(false);
  const [deletingLibrary, setDeletingLibrary] = useState(false);
  const [reconcilingDuplicates, setReconcilingDuplicates] = useState(false);
  const restoreInProgressRef = useRef(false);
  const restoreFileInputRef = useRef<HTMLInputElement | null>(null);
  const syncInProgressRef = useRef(false);
  const [metadataEnriching, setMetadataEnriching] = useState(false);
  const [metadataProgress, setMetadataProgress] = useState<MetadataEnrichmentProgress | null>(null);
  const [metadataEnrichmentError, setMetadataEnrichmentError] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dnsProvider, setDnsProvider] = useState<"cloudflare" | "google">(() => {
    try { return window.localStorage.getItem("mido-anime-sync:dns-provider") === "google" ? "google" : "cloudflare"; }
    catch { return "cloudflare"; }
  });
  const [dnsApplyState, setDnsApplyState] = useState<"pending" | "applied" | "error" | "unavailable">("pending");
  const [dnsApplyError, setDnsApplyError] = useState("");
  const [proxyMode, setProxyMode] = useState<"system" | "direct">(() => {
    try { return window.localStorage.getItem("mido-anime-sync:proxy-mode") === "direct" ? "direct" : "system"; }
    catch { return "system"; }
  });
  const [proxyApplyState, setProxyApplyState] = useState<"pending" | "applied" | "error" | "unavailable">("pending");
  const [proxyApplyError, setProxyApplyError] = useState("");
  const [networkLogs, setNetworkLogs] = useState<NetworkLogEntry[]>([]);
  const [networkLogsLoading, setNetworkLogsLoading] = useState(false);
  const [networkLogsError, setNetworkLogsError] = useState("");
  const [appLocale, setAppLocale] = useState<AppLocale>(() => getAppLocale());
  const [integrationStatus, setIntegrationStatus] = useState<IntegrationStatus | null>(null);
  const [integrationStatusLoading, setIntegrationStatusLoading] = useState(false);
  const [integrationStatusError, setIntegrationStatusError] = useState("");
  const [accountSyncing, setAccountSyncing] = useState<SyncProvider | null>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyOperations, setHistoryOperations] = useState<SyncOperation[]>([]);
  const [historySessionRecords, setHistorySessionRecords] = useState<SyncSession[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [historyProviderFilter, setHistoryProviderFilter] = useState<"all" | SyncJournalProvider>("all");
  const [historyStatusFilter, setHistoryStatusFilter] = useState<"all" | SyncOperation["status"]>("all");

  useEffect(() => {
    try { window.localStorage.setItem("mido-anime-sync:dns-provider", dnsProvider); }
    catch { /* Keep the native setting even if browser storage is unavailable. */ }
    let invoke: ReturnType<typeof getTauriNativeInvoke>;
    try { invoke = getTauriNativeInvoke(); }
    catch { setDnsApplyState("unavailable"); setDnsApplyError(""); return; }
    let active = true;
    setDnsApplyState("pending");
    setDnsApplyError("");
    void invoke<string>("network_dns_set", { provider: dnsProvider })
      .then(() => { if (active) setDnsApplyState("applied"); })
      .catch((error: unknown) => {
        if (active) {
          setDnsApplyState("error");
          setDnsApplyError(
            error instanceof Error ? error.message
              : typeof error === "string" ? error
                : error && typeof error === "object" && "message" in error
                  ? String((error as { message: unknown }).message)
                  : "Не удалось применить DNS-сервер."
          );
        }
      });
    return () => { active = false; };
  }, [dnsProvider]);

  useEffect(() => {
    try { window.localStorage.setItem("mido-anime-sync:proxy-mode", proxyMode); }
    catch { /* Keep the native setting even if browser storage is unavailable. */ }
    let invoke: ReturnType<typeof getTauriNativeInvoke>;
    try { invoke = getTauriNativeInvoke(); }
    catch { setProxyApplyState("unavailable"); setProxyApplyError(""); return; }
    let active = true;
    setProxyApplyState("pending");
    setProxyApplyError("");
    void invoke<string>("network_proxy_set", { mode: proxyMode })
      .then(() => { if (active) setProxyApplyState("applied"); })
      .catch((error: unknown) => {
        if (active) {
          setProxyApplyState("error");
          setProxyApplyError(error instanceof Error ? error.message : typeof error === "string" ? error : "Не удалось применить режим прокси.");
        }
      });
    return () => { active = false; };
  }, [proxyMode]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const importId = params.get("animegoImportId") || "";
    if (/^[0-9a-f-]{36}$/i.test(importId)) setPendingAnimeGoImportId(importId);
  }, []);

  useEffect(() => {
    if (!pendingAnimeGoImportId || !repository || loading) return;
    if (requestedAnimeGoImports.current.has(pendingAnimeGoImportId)) return;
    requestedAnimeGoImports.current.add(pendingAnimeGoImportId);

    const importId = pendingAnimeGoImportId;
    const handleMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const data = event.data;
      if (data?.source !== "mido-anime-extension" ||
          data?.type !== "ANIMEGO_IMPORT_RESULT" || data.importId !== importId) return;
      if (!data.result?.ok || !data.result.payload) {
        setError(data.result?.error || "Не удалось получить список AnimeGO из расширения.");
        return;
      }
      void importAnimeGoAccountList(data.result.payload as AnimeGoAccountListPayload)
        .then(() => {
          window.postMessage({ source: "mido-anime-app", type: "ACK_ANIMEGO_IMPORT", importId }, window.location.origin);
          const params = new URLSearchParams(window.location.search);
          params.delete("animegoImportId");
          const query = params.toString();
          window.history.replaceState({}, "", window.location.pathname + (query ? "?" + query : "") + window.location.hash);
          setPendingAnimeGoImportId("");
        })
        .catch((error: unknown) => {
          setError(error instanceof Error ? error.message : "Не удалось импортировать список AnimeGO.");
        });
    };
    window.addEventListener("message", handleMessage);
    window.postMessage({ source: "mido-anime-app", type: "REQUEST_ANIMEGO_IMPORT", importId }, window.location.origin);
    return () => window.removeEventListener("message", handleMessage);
  }, [pendingAnimeGoImportId, repository, loading]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const rawEvent = params.get("watchEvent");
    if (!rawEvent) return;
    try {
      const parsedEvent = JSON.parse(rawEvent) as Record<string, unknown>;
      const event = validateWatchEvent(parsedEvent);
      setPendingWatchEvent(event);
      setPendingWatchEventId(typeof parsedEvent.eventId === "string" ? parsedEvent.eventId : "");
      params.delete("watchEvent");
      const query = params.toString();
      window.history.replaceState(
        {},
        "",
        window.location.pathname + (query ? "?" + query : "") + window.location.hash,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось прочитать событие просмотра.");
    }
  }, []);

  useEffect(() => {
    if (!pendingWatchEvent || watchEventTargetId || library.length === 0) return;
    const matches = findExactAnimeTitleMatches(
      library.map((item) => item.anime),
      pendingWatchEvent.title,
    );
    if (matches.length === 1) setWatchEventTargetId(matches[0]!.id);
  }, [pendingWatchEvent, watchEventTargetId, library]);

  useEffect(() => {
    let cancelled = false;
    let openedRepository: BrowserAnimeRepository | null = null;

    async function initialize() {
      try {
        const databaseName = resolveLibraryDatabaseName(
          window.location.search,
          import.meta.env.DEV,
        );
        const db = await BrowserAnimeRepository.open(databaseName);

        if (cancelled) {
          db.close();
          return;
        }

        openedRepository = db;
        setRepository(db);

        const items = await db.getAll();

        if (!cancelled) {
          setLibrary(items);
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Не удалось открыть библиотеку.",
          );
          setLoading(false);
        }
      }
    }

    void initialize();

    return () => {
      cancelled = true;
      openedRepository?.close();
    };
  }, []);

  useEffect(() => {
    if (!historyOpen || !repository) return;
    let active = true;
    setHistoryLoading(true);
    setHistoryError("");
    void Promise.all([repository.getSyncOperations(), repository.getSyncSessions()])
      .then(([operations, sessions]) => {
        if (active) {
          setHistoryOperations(operations);
          setHistorySessionRecords(sessions);
        }
      })
      .catch((err: unknown) => {
        if (active) setHistoryError(err instanceof Error ? err.message : "Не удалось загрузить историю синхронизации.");
      })
      .finally(() => {
        if (active) setHistoryLoading(false);
      });
    return () => { active = false; };
  }, [historyOpen, repository]);

  useEffect(() => {
    if (!settingsOpen) return;
    let active = true;
    setIntegrationStatusLoading(true);
    setIntegrationStatusError("");
    void getIntegrationStatus()
      .then((status) => { if (active) setIntegrationStatus(status); })
      .catch((err: unknown) => {
        if (active) setIntegrationStatusError(err instanceof Error ? err.message : "Не удалось получить состояние подключений.");
      })
      .finally(() => { if (active) setIntegrationStatusLoading(false); });
    return () => { active = false; };
  }, [settingsOpen]);

  useEffect(() => {
    if (!searchPageOpen) return;

    function handleSearchKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (selectedAnime) {
          setSelectedAnime(null);
        } else {
          setSearchPageOpen(false);
        }
      }
    }

    window.addEventListener("keydown", handleSearchKeyDown);
    return () => window.removeEventListener("keydown", handleSearchKeyDown);
  }, [searchPageOpen, selectedAnime]);

  useEffect(() => {
    const query = searchQuery.trim();
    if (!searchPageOpen || query.length < 2) {
      setCatalogResults([]);
      setCatalogLoading(false);
      setCatalogError("");
      return;
    }

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => {
      setCatalogLoading(true);
      setCatalogError("");
      void searchAniListAnime(query, controller.signal)
        .then((results) => {
          setCatalogResults(results);
        })
        .catch((err: unknown) => {
          if (err instanceof Error && err.name === "AbortError") return;
          setCatalogError(err instanceof Error ? err.message : "Не удалось выполнить поиск в AniList.");
          setCatalogResults([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setCatalogLoading(false);
        });
    }, 350);

    return () => {
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [searchPageOpen, searchQuery]);

  useEffect(() => {
    const externalId = selectedAnime?.externalIds.anilist;
    if (!selectedAnime) {
      setAnimeDetails(null);
      setDetailsLoading(false);
      setDetailsError("");
      return;
    }
    if (!externalId) {
      setAnimeDetails(null);
      const malId = selectedAnime.externalIds.myanimelist;
      const isStoredTitle = library.some((item) => item.anime.id === selectedAnime.id);
      if (!repository || !isStoredTitle || !malId || !/^\\d+$/.test(malId)) {
        setDetailsLoading(false);
        setDetailsError("");
        return;
      }

      const controller = new AbortController();
      setDetailsLoading(true);
      setDetailsError("");
      void aniListMetadataProvider.enrich([selectedAnime], {
        signal: controller.signal,
        onBatch: async (batch) => {
          for (const match of batch.matches) {
            await repository.updateAnimeMetadata(match.animeId, match.metadata);
          }
        },
      })
        .then(async () => {
          if (controller.signal.aborted) return;
          const refreshed = await repository.getAnime(selectedAnime.id);
          await refreshLibrary();
          if (refreshed?.externalIds.anilist) {
            setSelectedAnime(refreshed);
          } else {
            setDetailsError("AniList не нашёл подтверждённое совпадение по MAL ID. Показаны сохранённые данные каталога.");
          }
        })
        .catch((err: unknown) => {
          if (err instanceof Error && err.name === "AbortError") return;
          setDetailsError(err instanceof Error ? err.message : "Не удалось дополнить данные тайтла.");
        })
        .finally(() => {
          if (!controller.signal.aborted) setDetailsLoading(false);
        });
      return () => controller.abort();
    }

    const controller = new AbortController();
    setDetailsLoading(true);
    setDetailsError("");
    setAnimeDetails(null);

    void fetchAniListAnimeDetails(Number(externalId), controller.signal)
      .then(setAnimeDetails)
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") return;
        setDetailsError(err instanceof Error ? err.message : "Не удалось загрузить информацию об аниме.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailsLoading(false);
      });

    return () => controller.abort();
  }, [selectedAnime, repository]);

  function openAnimeDetails(anime: AnimeIdentity) {
    setSelectedAnime(anime);
  }

  async function addCatalogAnime(anime: AnimeIdentity, selectedStatus: AnimeStatus = "PLANNING") {
    if (!repository || addingCatalogId) return;

    setAddingCatalogId(anime.id);
    setCatalogActionMessage("");
    setCatalogError("");

    try {
      const currentItems = await repository.getAll();
      const existing = currentItems.find(({ anime: current }) =>
        current.id === anime.id ||
        (anime.externalIds.myanimelist != null &&
          current.externalIds.myanimelist === anime.externalIds.myanimelist) ||
        (anime.externalIds.anilist != null &&
          current.externalIds.anilist === anime.externalIds.anilist) ||
        (anime.externalIds.shikimori != null &&
          current.externalIds.shikimori === anime.externalIds.shikimori) ||
        (anime.externalIds.yummyanime != null &&
          current.externalIds.yummyanime === anime.externalIds.yummyanime)
      );

      const targetId = existing?.anime.id ?? anime.id;
      const currentAnime = existing?.anime;
      const mergedAnime: AnimeIdentity = {
        ...mergeAnimeMetadata(anime, currentAnime ?? anime),
        id: targetId,
        externalIds: {
          ...anime.externalIds,
          ...(currentAnime?.externalIds ?? {}),
        },
      };

      await repository.saveAnime(mergedAnime);
      await repository.setLibraryMembership(targetId, true);

      if (!existing?.entry) {
        const newEntry: AnimeListEntry = {
          animeId: targetId,
          status: selectedStatus,
          progress: 0,
          score: null,
          favorite: false,
          updatedAt: new Date().toISOString(),
          source: "local",
        };
        await repository.saveEntry(newEntry);
      }

      await refreshLibrary();
      scheduleYummyAnimeAutoSync();
      if (pendingWatchEvent) {
        setWatchEventTargetId(targetId);
        setSearchPageOpen(false);
        setSelectedAnime(null);
        setCatalogActionMessage("Аниме добавлено и выбрано для события просмотра. Теперь подтверди обновление прогресса.");
      } else {
        setCatalogActionMessage(existing
          ? "Информация об аниме обновлена. Твоя запись и статус просмотра сохранены."
          : "Аниме добавлено в список «В планах».");
      }
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : "Не удалось добавить аниме.");
    } finally {
      setAddingCatalogId(null);
    }
  }

  function acknowledgePendingWatchEvent() {
    if (pendingWatchEventId) {
      window.postMessage({
        source: "mido-anime-app",
        type: "ACK_WATCH_EVENT",
        eventId: pendingWatchEventId,
      }, window.location.origin);
    }
    setPendingWatchEvent(null);
    setPendingWatchEventId("");
    setWatchEventTargetId("");
  }

  async function applyPendingWatchEvent() {
    if (!repository || !pendingWatchEvent || !watchEventTargetId || watchEventSaving) return;
    const target = library.find((item) => item.anime.id === watchEventTargetId);
    if (!target) {
      setError("Выбранный тайтл больше не найден в библиотеке.");
      return;
    }
    setWatchEventSaving(true);
    setError("");
    try {
      const sourceEntries = await repository.getSourceEntries(target.anime.id);
      const existing = sourceEntries.find((entry) => entry.source === pendingWatchEvent.service);
      const nextEntry = createWatchSourceEntry(target.anime, pendingWatchEvent, existing);
      await repository.saveSourceEntry(nextEntry);
      await refreshLibrary();
      acknowledgePendingWatchEvent();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось обновить прогресс просмотра.");
    } finally {
      setWatchEventSaving(false);
    }
  }

  async function importStreamingAccountSnapshot(snapshot: AnimeSnapshotV4, provider: "animego" | "yummyanime" | "anixart") {
    if (!repository) throw new Error("Локальная библиотека ещё не готова.");
    const currentItems = await repository.getAll();
    const existingAnimeIds = new Set(currentItems.map((item) => item.anime.id));
    const reconciled = reconcileStreamingAccountSnapshot(
      snapshot,
      currentItems.map((item) => item.anime),
      provider,
    );
    const matchedCount = reconciled.sourceEntries.filter((entry) => existingAnimeIds.has(entry.animeId)).length;
    const addedCount = reconciled.anime.filter((anime) => !existingAnimeIds.has(anime.id)).length;
    // Account-list endpoints often omit progress, score or favorite. Preserve
    // the last known provider value instead of interpreting omission as zero/null/false.
    const sourceEntries = await Promise.all(reconciled.sourceEntries.map(async (entry) => {
      const previous = (await repository!.getSourceEntries(entry.animeId))
        .find((item) => item.source === provider);
      if (!previous) return entry;
      return {
        ...entry,
        ...(entry.sourceMetadata?.progressKnown === false ? { progress: previous.progress } : {}),
        ...(entry.sourceMetadata?.scoreKnown === false ? { score: previous.score } : {}),
        ...(entry.sourceMetadata?.favoriteKnown === false ? { favorite: previous.favorite } : {}),
      };
    }));
    const importStartedAt = new Date().toISOString();
    const sessionId = `import-${provider}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const existingExternalIds = new Set(
      currentItems
        .map((item) => item.anime.externalIds[provider])
        .filter((id): id is string => Boolean(id)),
    );
    const animeById = new Map(reconciled.anime.map((anime) => [anime.id, anime]));
    const journalOperations: SyncOperation[] = sourceEntries.flatMap((entry, index) => {
      const anime = animeById.get(entry.animeId);
      if (!anime) return [];
      const externalId = anime.externalIds[provider];
      const exists = externalId
        ? existingExternalIds.has(externalId)
        : currentItems.some((item) => item.anime.id === entry.animeId);
      return [{
        id: `${sessionId}-${index}`,
        sessionId,
        provider,
        direction: "local" as const,
        kind: exists ? "update" as const : "create" as const,
        animeId: entry.animeId,
        ...(externalId ? { externalId } : {}),
        entry: structuredClone(entry),
        anime: structuredClone(anime),
        status: "pending" as const,
        attempts: 1,
        createdAt: importStartedAt,
        updatedAt: importStartedAt,
      }];
    });

    try {
      await repository.mergeSnapshot({ ...reconciled, sourceEntries });
    } catch (error) {
      const finishedAt = new Date().toISOString();
      const message = error instanceof Error ? error.message : "Не удалось применить импортированный список.";
      await repository.saveSyncJournal({
        sessionId,
        provider,
        status: "failed",
        startedAt: importStartedAt,
        finishedAt,
        operationCount: journalOperations.length,
        succeededCount: 0,
        failedCount: journalOperations.length,
        pendingCount: 0,
        unchangedCount: 0,
        conflictCount: 0,
        recoveredCount: 0,
        error: message,
      }, journalOperations.map((operation) => ({
        ...operation,
        status: "failed" as const,
        error: message,
        updatedAt: finishedAt,
      })));
      throw error;
    }

    const importFinishedAt = new Date().toISOString();
    await repository.saveSyncJournal({
      sessionId,
      provider,
      status: "succeeded",
      startedAt: importStartedAt,
      finishedAt: importFinishedAt,
      operationCount: journalOperations.length,
      succeededCount: journalOperations.length,
      failedCount: 0,
      pendingCount: 0,
      unchangedCount: 0,
      conflictCount: 0,
      recoveredCount: 0,
    }, journalOperations.map((operation) => ({
      ...operation,
      status: "succeeded" as const,
      updatedAt: importFinishedAt,
    })));

    // YummyAnime does not publish an exact premiere date in its anime-card schema.
    // When it supplies an exact MAL ID, resolve missing catalog fields by that ID
    // through AniList rather than guessing dates from the year or title.
    if (provider === "yummyanime") {
      const metadataCandidates = getAniListMetadataCandidates(reconciled.anime);
      if (metadataCandidates.length > 0) {
        setMetadataEnriching(true);
        setMetadataEnrichmentError("");
        setMetadataProgress({
          provider: aniListMetadataProvider.name,
          completed: 0,
          total: metadataCandidates.length,
          matched: 0,
          missing: 0,
        });
        try {
          await aniListMetadataProvider.enrich(reconciled.anime, {
            onBatch: async (batch) => {
              for (const match of batch.matches) {
                await repository!.updateAnimeMetadata(match.animeId, match.metadata);
              }
              setMetadataProgress({
                provider: aniListMetadataProvider.name,
                completed: batch.completed,
                total: batch.total,
                matched: batch.matched,
                missing: batch.missing,
              });
            },
          });
        } catch (metadataError) {
          setMetadataEnrichmentError(
            metadataError instanceof Error
              ? "Импорт YummyAnime выполнен, но часть метаданных AniList не обновлена: " + metadataError.message
              : "Импорт YummyAnime выполнен, но метаданные AniList не удалось обновить.",
          );
        } finally {
          setMetadataEnriching(false);
        }
      }
    }

    await refreshLibrary();
    return { matchedCount, addedCount };
  }

  async function importAnixartAccountList(payload: AnixartAccountListSnapshot) {
    const normalized = normalizeAnixartAccountList(payload);
    const result = await importStreamingAccountSnapshot(normalized.snapshot, "anixart");
    window.alert(
      "Импорт Anixart завершён.\n" +
      "Совпадений с существующей библиотекой: " + result.matchedCount + ".\n" +
      "Новых записей: " + result.addedCount + ".\n" +
      "Пропущено некорректных записей: " + normalized.skipped + ".\n" +
      "Статусы списков импортированы. Личный прогресс и оценки без подтверждённых значений не изменялись.",
    );
  }

  async function importYummyAnimeSnapshot(snapshot: AnimeSnapshotV4) {
    await importStreamingAccountSnapshot(snapshot, "yummyanime");
    scheduleYummyAnimeAutoSync(500);
  }

  async function importAnimeGoAccountList(payload: AnimeGoAccountListPayload) {
    const normalized = normalizeAnimeGoAccountList(payload);
    const snapshot: AnimeSnapshotV4 = {
      schemaVersion: 4,
      exportedAt: new Date().toISOString(),
      anime: normalized.rows.map((row) => row.anime),
      entries: [],
      sourceEntries: normalized.rows.map((row) => row.entry),
      conflictResolutions: [],
      animeRelations: [],
    };
    await importStreamingAccountSnapshot(snapshot, "animego");
    scheduleYummyAnimeAutoSync(500);
    window.alert(
      "Импорт AnimeGO завершён. Добавлено или обновлено записей: " +
      normalized.rows.length + ". Пропущено некорректных строк: " + normalized.skipped +
      ". Прогресс и избранное не изменялись.",
    );
  }


  async function importAnimeGoAccountLists(payload: AnimeGoAccountListResponse) {
    const rows: Array<{ anime: AnimeIdentity; entry: AnimeListEntry }> = [];
    let skipped = 0;
    for (const list of payload.lists) {
      const normalized = normalizeAnimeGoAccountList({
        listType: list.listType,
        sourceUrl: "https://animego.me/profile/" + payload.account.userId + "?type=" + list.listType,
        entries: payload.items
          .filter((item) => item.listType === list.listType)
          .map((item) => ({
            animeId: item.animeId ?? "",
            title: item.title,
            originalTitle: item.alternativeTitle,
            posterUrl: item.posterUrl,
            href: item.url,
            episodesWatched: item.episodesWatched,
            episodesTotal: item.episodesTotal,
            score: item.score,
          })),
      });
      rows.push(...normalized.rows);
      skipped += normalized.skipped;
    }

    const seenAnimeIds = new Set<string>();
    const uniqueRows = rows.filter((row) => {
      const externalId = row.anime.externalIds.animego;
      if (!externalId || seenAnimeIds.has(externalId)) {
        skipped += 1;
        return false;
      }
      seenAnimeIds.add(externalId);
      return true;
    });

    const localItems = repository ? await repository.getAll() : [];
    const localByAnimeGoId = new Map(
      localItems
        .filter((item) => item.anime.externalIds.animego)
        .map((item) => [item.anime.externalIds.animego!, item.anime]),
    );
    const itemByAnimeId = new Map(
      payload.items
        .filter((item) => item.animeId)
        .map((item) => [item.animeId!, item]),
    );
    const metadataTargets = uniqueRows.flatMap((row) => {
      const externalId = row.anime.externalIds.animego;
      const slug = externalId ? itemByAnimeId.get(externalId)?.animeSlug : undefined;
      const identity = (externalId ? localByAnimeGoId.get(externalId) : undefined) ?? row.anime;
      const missingCoreFields = [
        identity.year == null,
        identity.format == null,
        !identity.genres?.length,
        identity.averageScore == null,
      ].filter(Boolean).length;
      const posterUrl = identity.posterUrl;
      let posterMissing = !posterUrl;
      if (posterUrl) {
        try {
          const url = new URL(posterUrl);
          posterMissing = (url.protocol !== "https:" && url.protocol !== "http:") || url.pathname.length <= 1;
        } catch {
          posterMissing = true;
        }
      }
      return slug && (posterMissing || missingCoreFields >= 1) ? [{ row, slug }] : [];
    });

    let metadataCompleted = 0;
    let metadataMatched = 0;
    let metadataFailed = 0;
    const metadataFailureReasons = new Map<string, number>();
    if (metadataTargets.length > 0) {
      setMetadataEnriching(true);
      setMetadataEnrichmentError("");
      setMetadataProgress({
        provider: "AnimeGO",
        completed: 0,
        total: metadataTargets.length,
        matched: 0,
        missing: 0,
      });
      const metadataProvider = new AnimeGoCatalogProvider();
      let cursor = 0;
      const worker = async () => {
        while (cursor < metadataTargets.length) {
          const target = metadataTargets[cursor++];
          if (!target) continue;
          try {
            const details = await metadataProvider.getMetadata(target.slug);
            target.row.anime = mergeAnimeGoTitleMetadata(target.row.anime, details.identity);
            metadataMatched += 1;
          } catch (error) {
            metadataFailed += 1;
            const message = error instanceof Error ? error.message : String(error);
            const reason = message.match(/HTTP \d{3}/i)?.[0]?.toUpperCase() ??
              (message.toLowerCase().includes("timeout") || message.toLowerCase().includes("тайм-аут") ? "TIMEOUT" :
                message.toLowerCase().includes("dns") ? "DNS" :
                  message.toLowerCase().includes("network") || message.toLowerCase().includes("fetch") ? "NETWORK" :
                    message.slice(0, 72) || "UNKNOWN");
            metadataFailureReasons.set(reason, (metadataFailureReasons.get(reason) ?? 0) + 1);
          }
          metadataCompleted += 1;
          setMetadataProgress({
            provider: "AnimeGO",
            completed: metadataCompleted,
            total: metadataTargets.length,
            matched: metadataMatched,
            missing: metadataFailed,
          });
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
      };
      try {
        await Promise.all(Array.from(
          { length: Math.min(3, metadataTargets.length) },
          () => worker(),
        ));
      } finally {
        setMetadataEnriching(false);
        setMetadataProgress(null);
      }
    }

    const snapshot: AnimeSnapshotV4 = {
      schemaVersion: 4,
      exportedAt: normalizeAnimeGoFetchedAt(payload.fetchedAt),
      anime: uniqueRows.map((row) => row.anime),
      entries: [],
      sourceEntries: uniqueRows.map((row) => row.entry),
      conflictResolutions: [],
      animeRelations: [],
    };
    await importStreamingAccountSnapshot(snapshot, "animego");
    scheduleYummyAnimeAutoSync(500);
    const progressCount = uniqueRows.filter((row) => row.entry.sourceMetadata?.progressKnown === true).length;
    const scoreCount = uniqueRows.filter((row) => row.entry.sourceMetadata?.scoreKnown === true).length;
    window.alert(
      "Импорт AnimeGO завершён. Добавлено или обновлено записей: " +
      uniqueRows.length + ". Пропущено некорректных или повторных строк: " + skipped +
      ". Прогресс эпизодов получен для " + progressCount + " записей, личные оценки для " + scoreCount +
      ". Метаданные карточек получены для " + metadataMatched + " тайтлов, ошибок загрузки: " + metadataFailed +
      (metadataFailureReasons.size
        ? ". Причины ошибок: " + [...metadataFailureReasons.entries()]
            .sort((left, right) => right[1] - left[1])
            .slice(0, 3)
            .map(([reason, count]) => reason + " (" + count + ")")
            .join(", ")
        : "") +
      ". Данные на AnimeGO не изменялись.",
    );
  }

  async function prepareAnixartExportImport(file: File): Promise<{ imported: number; skipped: number }> {
    if (!repository) throw new Error("Локальная библиотека ещё не готова.");
    if (file.size > 25 * 1024 * 1024) throw new Error("Файл Anixart слишком большой. Максимум 25 МБ.");
    const result = parseAnixartBookmarkExport(await file.text(), file.name);
    const localAnime = library.map((item) => item.anime);
    const analysis = createImportPreview(result.snapshot.anime, localAnime);
    const suggestions = Object.fromEntries(analysis.items
      .filter((item) => item.status === "new")
      .map((item) => [item.imported.id, suggestTrackerMatches(item.imported, localAnime, 5)])
      .filter(([, matches]) => (matches as TrackerMatchSuggestion[]).length > 0));
    setImportSnapshot(result.snapshot);
    setImportIdentityDiagnostics(null);
    setImportFormat("Anixart export");
    setImportAnalysis(analysis);
    setImportSuggestions(suggestions);
    setImportManualMappings({});
    setError("");
    return { imported: result.snapshot.anime.length, skipped: result.skipped };
  }

  async function refreshLibrary() {
    if (!repository) return;
    setLibrary(await repository.getAll());
  }

  async function runMetadataEnrichment() {
    if (!repository || metadataEnriching) return;

    const db = repository;
    setMetadataEnriching(true);
    setMetadataEnrichmentError("");

    try {
      const currentItems = await db.getAll();
      const identities = currentItems.map((item) => item.anime);
      const validMalIds = new Set(
        identities
          .map((anime) => anime.externalIds.myanimelist)
          .filter((id): id is string => Boolean(id && /^\d+$/.test(id))),
      );
      if (validMalIds.size === 0) {
        setMetadataProgress(null);
        setMetadataEnrichmentError("В библиотеке нет записей с корректным MAL ID для поиска в AniList.");
        return;
      }

      const total = getAniListMetadataCandidates(identities).length;
      if (total === 0) {
        setMetadataProgress({
          provider: aniListMetadataProvider.name,
          completed: 0,
          total: 0,
          matched: 0,
          missing: 0,
        });
        await refreshLibrary();
        return;
      }

      setMetadataProgress({
        provider: aniListMetadataProvider.name,
        completed: 0,
        total,
        matched: 0,
        missing: 0,
      });

      await aniListMetadataProvider.enrich(identities, {
        onBatch: async (batch) => {
          for (const match of batch.matches) {
            await db.updateAnimeMetadata(match.animeId, match.metadata);
          }

          setMetadataProgress((previous) => ({
            provider: aniListMetadataProvider.name,
            completed: batch.completed,
            total: batch.total,
            matched: (previous?.matched ?? 0) + batch.matched,
            missing: (previous?.missing ?? 0) + batch.missing,
          }));
        },
      });

      await refreshLibrary();
    } catch (err) {
      setMetadataEnrichmentError(
        err instanceof Error ? err.message : "Не удалось обновить данные каталога.",
      );
      await refreshLibrary();
    } finally {
      setMetadataEnriching(false);
    }
  }

  function downloadSnapshot(snapshot: AnimeSnapshot) {
    const json = JSON.stringify(snapshot, null, 2);

    const blob = new Blob([json], {
      type: "application/json",
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");

    link.href = url;
    link.download = `midahoshi-backup-${timestamp}.json`;

    document.body.appendChild(link);
    link.click();
    link.remove();

    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function downloadSyncHistory(sessions: SyncSession[], operations: SyncOperation[]) {
    const exportedAt = new Date().toISOString();
    const payload = {
      format: "midahoshi-sync-history",
      schemaVersion: 2,
      exportedAt,
      sessions,
      operations,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const timestamp = exportedAt.replace(/[:.]/g, "-");

    link.href = url;
    link.download = `midahoshi-sync-history-${timestamp}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handleExport() {
    if (!repository) return;

    try {
      const snapshot = await repository.snapshot();

      downloadSnapshot(snapshot);

      setError("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Не удалось создать резервную копию.",
      );
    }
  }

  async function handleImportFile(event: ChangeEvent<HTMLInputElement>) {
    setImportSuggestions({});
    setImportManualMappings({});
    const input = event.currentTarget;
    const file = input.files?.[0];

    if (!file) return;

    try {
      if (file.size > 25 * 1024 * 1024) {
        throw new Error("Файл слишком большой. Максимальный размер: 25 МБ.");
      }

      const isMyAnimeListXml = /\.xml(?:\.gz)?$/i.test(file.name);
      const text = isMyAnimeListXml
        ? await readMyAnimeListExport(file)
        : await file.text();
      const parsed: unknown = isMyAnimeListXml
        ? parseMyAnimeListXml(text)
        : JSON.parse(text);
      const validated = validateSnapshot(parsed);

      const analysis = createImportPreview(
        validated.anime,
        library.map((item) => item.anime),
      );

      setImportSnapshot(validated);
      setImportIdentityDiagnostics(null);
      setImportFormat(isMyAnimeListXml ? "MyAnimeList XML" : `JSON v${validated.schemaVersion}`);
      setImportAnalysis(analysis);
      setError("");
    } catch (err) {
      setImportSnapshot(null);
      setImportAnalysis(null);
      setImportFormat("");
      setImportIdentityDiagnostics(null);

      setError(
        err instanceof Error ? err.message : "Не удалось прочитать файл.",
      );
    } finally {
      input.value = "";
    }
  }

  async function handleRestoreFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;

    try {
      if (!repository) throw new Error("Библиотека ещё не готова.");
      if (syncInProgressRef.current || accountSyncing) {
        throw new Error("Дождись завершения синхронизации перед восстановлением.");
      }
      if (restoreInProgressRef.current || metadataEnriching || importing || restoring || saving || addingCatalogId) {
        throw new Error("Сейчас выполняется другая операция с библиотекой. Попробуй позже.");
      }
      if (file.size > 25 * 1024 * 1024) {
        throw new Error("Файл слишком большой. Максимальный размер: 25 МБ.");
      }

      const parsed: unknown = JSON.parse(await file.text());
      const validated = validateSnapshot(parsed);
      const current = await repository.snapshot();
      const preview = createRestorePreview(validated, current);

      setRestoreBackup(validated);
      setRestorePreview(preview);
      setRestoreFormat(`JSON v${validated.schemaVersion}`);
      setError("");
    } catch (err) {
      setRestoreBackup(null);
      setRestorePreview(null);
      setRestoreFormat("");
      setError(err instanceof Error ? err.message : "Не удалось прочитать резервную копию.");
    } finally {
      input.value = "";
    }
  }

  async function handleConfirmRestore() {
    if (!repository || !restoreBackup || !restorePreview || restoring || restoreInProgressRef.current) return;
    if (syncInProgressRef.current || accountSyncing || metadataEnriching || importing || saving || addingCatalogId) {
      setError("Перед восстановлением дождись завершения синхронизации и других операций с библиотекой.");
      return;
    }

    restoreInProgressRef.current = true;
    setRestoring(true);
    setError("");

    try {
      // Re-check the preview immediately before replacing anything. If the
      // library changed since file selection, require the user to review again.
      const current = await repository.snapshot();
      const freshPreview = createRestorePreview(restoreBackup, current);
      if (JSON.stringify(freshPreview) !== JSON.stringify(restorePreview)) {
        setRestorePreview(freshPreview);
        throw new Error("Библиотека изменилась после предварительного просмотра. Проверь обновлённые изменения и подтверди восстановление ещё раз.");
      }

      // The current library is downloaded as a safety backup before any write.
      downloadSnapshot(current);
      await repository.restoreSnapshot(restoreBackup);
      await refreshLibrary();

      const [operations, sessions] = await Promise.all([
        repository.getSyncOperations(),
        repository.getSyncSessions(),
      ]);
      setHistoryOperations(operations);
      setHistorySessionRecords(sessions);
      setRestoreBackup(null);
      setRestorePreview(null);
      setRestoreFormat("");
      window.alert("Восстановление завершено. Перед заменой библиотеки скачана её предыдущая резервная копия.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось восстановить резервную копию.");
    } finally {
      restoreInProgressRef.current = false;
      setRestoring(false);
    }
  }

  async function handleReconcileIdentityDuplicates() {
    if (!repository || reconcilingDuplicates) return;
    const activeRepository = repository;

    if (syncInProgressRef.current || accountSyncing || restoreInProgressRef.current || metadataEnriching || importing || restoring || saving || addingCatalogId || deletingLibrary) {
      setError("Сначала дождись завершения всех операций с библиотекой и синхронизации.");
      return;
    }

    const identities = library.map((item) => item.anime);
    const pairs = [...findExactIdentityDuplicatePairs(identities), ...findAnixartTitleDuplicatePairs(identities)];
    if (pairs.length === 0) {
      window.alert("Безопасных дублей по внешним ID или данным Anixart не найдено.");
      return;
    }

    const confirmed = window.confirm(
      `Найдено ${pairs.length} пар с совпадающими внешними ID или подтверждёнными названиями Anixart. Приложение объединит только однозначные пары без конфликтующих записей одного сервиса. Перед изменениями скачается резервная копия. Продолжить?`,
    );
    if (!confirmed) return;

    setReconcilingDuplicates(true);
    setError("");

    const reconcile = async () => {
      if (syncInProgressRef.current || accountSyncing || restoreInProgressRef.current || metadataEnriching || importing || restoring || saving || addingCatalogId || deletingLibrary) {
        throw new Error("Появилась другая операция с библиотекой. Объединение отменено.");
      }
      const backup = await activeRepository.snapshot();
      downloadSnapshot(backup);
      const result = await activeRepository.reconcileExactIdentityDuplicates();
      await refreshLibrary();
      window.alert(
        `Объединение завершено. Объединено пар: ${result.mergedPairs}. Пропущено для ручной проверки: ${result.skippedPairs}. Резервная копия скачана.`,
      );
    };

    try {
      if (typeof navigator !== "undefined" && "locks" in navigator) {
        await navigator.locks.request(
          "midahoshi-anime-sync:account-sync",
          { mode: "exclusive", ifAvailable: true },
          async (lock) => {
            if (!lock) {
              throw new Error("Синхронизация выполняется в другой вкладке. Дождись её завершения и повтори объединение.");
            }
            await reconcile();
          },
        );
      } else {
        await reconcile();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось объединить дубли библиотеки.");
    } finally {
      setReconcilingDuplicates(false);
    }
  }

  async function handleClearLocalLibrary() {
    if (!repository || deletingLibrary) return;
    const activeRepository = repository;
    if (syncInProgressRef.current || accountSyncing || restoreInProgressRef.current || metadataEnriching || importing || restoring || saving || addingCatalogId) {
      setError("Сначала дождись завершения всех операций с библиотекой и синхронизации.");
      return;
    }

    const count = library.length;
    const confirmed = window.confirm(
      `Удалить всю локальную библиотеку? Будет удалено аниме и все локальные записи (${count} тайтлов), исходные записи сервисов, связи, решения конфликтов и ожидающие удаления. Данные на MyAnimeList и AniList НЕ изменятся. История синхронизации и подключения аккаунтов сохранятся. Перед очисткой приложение скачает резервную копию.`,
    );
    if (!confirmed) return;

    const phrase = window.prompt('Это действие нельзя отменить. Введи УДАЛИТЬ для подтверждения:');
    if (phrase !== "УДАЛИТЬ") return;

    setDeletingLibrary(true);
    setError("");

    const clear = async () => {
      if (syncInProgressRef.current || accountSyncing || restoreInProgressRef.current || metadataEnriching || importing || restoring || saving || addingCatalogId) {
        throw new Error("Появилась другая операция с библиотекой. Очистка отменена.");
      }
      const backup = await activeRepository.snapshot();
      downloadSnapshot(backup);
      await activeRepository.clearLibrary();
      await refreshLibrary();

      const [operations, sessions] = await Promise.all([
        activeRepository.getSyncOperations(),
        activeRepository.getSyncSessions(),
      ]);
      setHistoryOperations(operations);
      setHistorySessionRecords(sessions);
      setImportSnapshot(null);
      setImportAnalysis(null);
      setImportFormat("");
      setRestoreBackup(null);
      setRestorePreview(null);
      setRestoreFormat("");
      window.alert("Локальная библиотека очищена. Резервная копия скачана. Данные на MAL и AniList не затронуты.");
    };

    try {
      if (typeof navigator !== "undefined" && "locks" in navigator) {
        await navigator.locks.request(
          "midahoshi-anime-sync:account-sync",
          { mode: "exclusive", ifAvailable: true },
          async (lock) => {
            if (!lock) {
              throw new Error("Синхронизация выполняется в другой вкладке. Дождись её завершения и повтори очистку.");
            }
            await clear();
          },
        );
      } else {
        await clear();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось очистить локальную библиотеку.");
    } finally {
      setDeletingLibrary(false);
    }
  }

  async function handleImportFromAccount(provider: SyncProvider) {
    if (!repository || importing) return;
    setImportSuggestions({});
    setImportManualMappings({});
    setImporting(true);
    setError("");
    try {
      const payload = await fetchAccountList(provider);
      const snapshot = provider === "mal"
        ? parseMyAnimeListApiList(payload.data)
        : provider === "anilist"
          ? parseAniListAccountList(payload.data, payload.scoreFormat as AniListScoreFormat)
          : parseShikimoriAccountList(payload.data);
      const currentLibrary = await repository.getAll();
      const analysis = createImportPreview(
        snapshot.anime,
        currentLibrary.map((item) => item.anime),
      );
      setImportSnapshot(snapshot);
      setImportFormat(getProviderLabel(provider) + " account");
      setImportAnalysis(analysis);

      if (provider === "shikimori") {
        const importedWithMalId = snapshot.anime.filter((anime) => Boolean(anime.externalIds.myanimelist?.trim()));
        const localMalIds = new Set(
          currentLibrary
            .map((item) => item.anime.externalIds.myanimelist?.trim())
            .filter((id): id is string => Boolean(id)),
        );
        const matchedInLibrary = importedWithMalId.filter((anime) =>
          localMalIds.has(anime.externalIds.myanimelist!.trim()),
        );
        const unmatched = importedWithMalId.filter((anime) =>
          !localMalIds.has(anime.externalIds.myanimelist!.trim()),
        );
        setImportIdentityDiagnostics({
          provider,
          total: snapshot.anime.length,
          withMyAnimeListId: importedWithMalId.length,
          withoutMyAnimeListId: snapshot.anime.length - importedWithMalId.length,
          apiReportedWithMyAnimeListId: payload.identityCoverage?.withMyAnimeListId ?? null,
          matchedInLibrary: matchedInLibrary.length,
          withMyAnimeListIdNotInLibrary: unmatched.length,
          sampleMissingAnimeIds: payload.identityCoverage?.sampleMissingAnimeIds ?? [],
          sampleUnmatchedTitles: unmatched.slice(0, 5).map((anime) =>
            (anime.titles.english ?? anime.titles.romaji ?? anime.titles.native ?? anime.id) +
            " (MAL " + anime.externalIds.myanimelist + ")",
          ),
        });
      } else {
        setImportIdentityDiagnostics(null);
      }
      setSettingsOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось получить список из аккаунта.");
    } finally {
      setImporting(false);
    }
  }

  async function handleSyncToAccount(provider: SyncProvider) {
    if (!repository || accountSyncing || syncInProgressRef.current || restoreInProgressRef.current) return;

    // Web Locks prevents another tab from running an account sync while this
    // tab reconciles old sessions. Without it, sync remains available but stale
    // sessions are deliberately not auto-finalized.
    if (typeof navigator === "undefined" || !("locks" in navigator)) {
      await runSyncToAccount(provider, false);
      return;
    }

    try {
      await navigator.locks.request(
        "midahoshi-anime-sync:account-sync",
        { mode: "exclusive", ifAvailable: true },
        async (lock) => {
          if (!lock) {
            setIntegrationStatusError("Синхронизация уже выполняется в другой вкладке. Дождись её завершения.");
            return;
          }
          await runSyncToAccount(provider, true);
        },
      );
    } catch (err) {
      setIntegrationStatusError(
        err instanceof Error ? err.message : "Не удалось получить блокировку синхронизации.",
      );
    }
  }

  async function runSyncToAccount(
    provider: SyncProvider,
    recoverInterruptedSessions: boolean,
  ) {
    if (!repository || accountSyncing || syncInProgressRef.current || restoreInProgressRef.current) return;
    const activeRepository = repository;
    syncInProgressRef.current = true;
    const sessionId = `sync-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const sessionStartedAt = new Date().toISOString();
    setAccountSyncing(provider);
    setIntegrationStatusError("");
    try {
      await activeRepository.saveSyncSession({
        sessionId,
        provider,
        status: "running",
        startedAt: sessionStartedAt,
        operationCount: 0,
        succeededCount: 0,
        failedCount: 0,
        pendingCount: 0,
        unchangedCount: 0,
        conflictCount: 0,
        recoveredCount: 0,
      });
      const payload = await fetchAccountList(provider);
      const remoteSnapshot = provider === "mal"
        ? parseMyAnimeListApiList(payload.data)
        : provider === "anilist"
          ? parseAniListAccountList(payload.data, payload.scoreFormat as AniListScoreFormat)
          : parseShikimoriAccountList(payload.data);
      if (payload.count !== remoteSnapshot.entries.length) {
        throw new Error("Количество записей в ответе сервиса не совпадает с разобранным списком. Синхронизация и удаления заблокированы.");
      }
      if (provider === "anilist" && payload.count >= 11000) {
        throw new Error("AniList ограничивает полный MediaListCollection 11 000 записями. Нельзя безопасно определять удаления на таком размере списка.");
      }
      const pendingDeletionIntents = await activeRepository.getDeletionIntents(provider);
      if (pendingDeletionIntents.length > 0 && remoteSnapshot.entries.length === 0) {
        throw new Error("Удалённый сервис вернул пустой список при наличии ожидающих удалений. Запросы на удаление сохранены, синхронизация остановлена.");
      }

      // Reconcile unfinished journal records against the freshly fetched provider
      // snapshot and local source entries before constructing a new sync plan.
      const unfinishedOperations = await activeRepository.getUnfinishedSyncOperations(provider);
      const { recoveredOperations } = await reconcileUnfinishedSyncOperations(
        unfinishedOperations,
        provider,
        remoteSnapshot,
        {
          getSourceEntries: (animeId) => activeRepository.getSourceEntries(animeId),
          updateSyncOperation: (id, update) => activeRepository.updateSyncOperation(id, update),
        },
      );

      const recoveredSessionIds = [...new Set(unfinishedOperations.map((operation) => operation.sessionId))];
      if (recoveredSessionIds.length > 0) {
        const [allJournalOperations, knownSessions] = await Promise.all([
          activeRepository.getSyncOperations(),
          activeRepository.getSyncSessions(),
        ]);
        const knownSessionIds = new Set(knownSessions.map((session) => session.sessionId));
        for (const recoveredSessionId of recoveredSessionIds) {
          // Older journal versions did not persist session metadata.
          if (!knownSessionIds.has(recoveredSessionId)) continue;
          const sessionOperations = allJournalOperations.filter((operation) => operation.sessionId === recoveredSessionId);
          const counts = summarizeSyncOperations(sessionOperations);
          await activeRepository.updateSyncSession(recoveredSessionId, {
            status: counts.pendingCount > 0 ? "running" : counts.failedCount > 0 ? "failed" : "succeeded",
            ...(counts.pendingCount === 0 ? { finishedAt: new Date().toISOString() } : {}),
            ...counts,
          });
        }
      }

      if (recoverInterruptedSessions) {
        const [sessions, journalOperations] = await Promise.all([
          activeRepository.getSyncSessions(),
          activeRepository.getSyncOperations(),
        ]);
        await reconcileInterruptedSyncSessions(
          sessionId,
          sessions,
          journalOperations,
          {
            updateSyncSession: (id, update) => activeRepository.updateSyncSession(id, update),
          },
        );
      }

      const baseItems = await activeRepository.getAll();
      const providerSource = getProviderServiceId(provider);
      const localItems = await Promise.all(baseItems.map(async (item) => {
        const sourceEntries = await activeRepository.getSourceEntries(item.anime.id);
        return {
          ...item,
          baseline: sourceEntries.find((entry) => entry.source === providerSource),
        };
      }));
      const plan = createBidirectionalSyncPlan(localItems, remoteSnapshot, provider);
      const deletionDetection = detectRemoteDeletions(localItems, remoteSnapshot, provider);
      if (deletionDetection.blockedReason) throw new Error(deletionDetection.blockedReason);

      const remoteDeletionCandidates = await resolvePendingRemoteDeletionIntents(
        pendingDeletionIntents,
        remoteSnapshot,
        provider,
        (id) => activeRepository.deleteDeletionIntent(id),
      );

      async function saveProviderBaseline(
        snapshot: AnimeSnapshot,
        additionalItems: Array<{ anime: AnimeIdentity }> = [],
      ) {
        const canonicalByExternalId = new Map<string, string>();
        for (const item of [...localItems, ...additionalItems]) {
          const externalId = item.anime.externalIds[providerSource];
          if (externalId) canonicalByExternalId.set(externalId, item.anime.id);
        }
        const baselines: AnimeListEntry[] = [];
        for (const remoteAnime of snapshot.anime) {
          const externalId = remoteAnime.externalIds[providerSource];
          const remoteEntry = snapshot.entries.find((entry) => entry.animeId === remoteAnime.id);
          const canonicalId = externalId ? canonicalByExternalId.get(externalId) : undefined;
          if (!remoteEntry || !canonicalId) continue;
          baselines.push({
            ...remoteEntry,
            animeId: canonicalId,
            source: providerSource,
          });
        }
        await activeRepository.saveSourceEntries(baselines);
      }

      const remoteCreates = [...plan.remoteCreates];
      const remoteUpdates = [...plan.remoteUpdates];
      const pendingDeletionExternalIds = new Set(pendingDeletionIntents.map((intent) => intent.externalId));
      const localCreates = plan.localCreates.filter((change) => !pendingDeletionExternalIds.has(change.anime.externalIds[providerSource] ?? ""));
      const localUpdates = [...plan.localUpdates];

      // Timestamp conflicts are resolved automatically by the sync planner.
      const conflictAnimeIds: string[] = [];
      const resolvedConflictAnimeIds = new Set<string>();

      // A locally modified entry is restored remotely instead of prompting.
      for (const conflict of deletionDetection.conflicts) {
        remoteCreates.push({
          externalId: conflict.externalId,
          entry: structuredClone(conflict.localEntry),
        });
      }
      deletionDetection.conflicts.splice(0, deletionDetection.conflicts.length);

      const remoteChanges = remoteCreates.length + remoteUpdates.length + remoteDeletionCandidates.length;
      const localChanges = localCreates.length + localUpdates.length + deletionDetection.localRemovals.length;
      const unresolvedDeletionConflicts = deletionDetection.conflicts.length;
      if (remoteChanges === 0 && localChanges === 0) {
        const unresolved = conflictAnimeIds.filter(
          (id) => !resolvedConflictAnimeIds.has(id),
        ).length + unresolvedDeletionConflicts;
        let baselineMessage = "";
        if (canAdvanceSyncBaseline(0, unresolved)) {
          try {
            // No writes were needed, so the first remote snapshot is still current.
            await saveProviderBaseline(remoteSnapshot);
            baselineMessage = "\nБазовый снимок сервиса обновлён.";
          } catch (err) {
            baselineMessage = "\nНе удалось обновить базовый снимок: " +
              (err instanceof Error ? err.message : "ошибка");
          }
        } else {
          baselineMessage = "\nБазовый снимок не обновлён: остались пропущенные конфликты.";
        }
        await activeRepository.updateSyncSession(sessionId, {
          status: "succeeded",
          finishedAt: new Date().toISOString(),
          unchangedCount: plan.unchanged,
          conflictCount: plan.conflicts.length + unresolvedDeletionConflicts,
          recoveredCount: recoveredOperations,
        });
        window.alert(
          "Синхронизация завершена без изменений.\n" +
          "Без изменений: " + plan.unchanged +
          "\nВосстановлено по журналу: " + recoveredOperations +
          "\nКонфликтных полей: " + plan.conflicts.length +
          "\nКонфликтов удаления: " + unresolvedDeletionConflicts +
          "\nПропущено записей без внешнего ID: " + plan.skippedWithoutExternalId +
          baselineMessage,
        );
        return;
      }

      const serviceName = getProviderLabel(provider);
      const deletionNames = [
        ...deletionDetection.localRemovals.map((item) => "• " + item.title + " (удалено на сервисе, будет удалена локальная запись)"),
        ...remoteDeletionCandidates.map((item) => "• " + (item.intent.anime.titles.english || item.intent.anime.titles.romaji || item.intent.animeId) + " (удалено локально, будет удалена запись на сервисе)"),
      ];
      const deletionPreview = deletionNames.length
        ? "\n\nСПИСОК УДАЛЕНИЙ (" + deletionNames.length + "):\n" +
          deletionNames.slice(0, 20).join("\n") +
          (deletionNames.length > 20 ? "\n…и ещё " + (deletionNames.length - 20) : "")
        : "";
      const deletionConflictPreview = deletionDetection.conflicts.length
        ? "\n\nКОНФЛИКТЫ УДАЛЕНИЯ (оставлены без изменений):\n" +
          deletionDetection.conflicts.slice(0, 10).map((item) => "• " + item.title + " (локальная запись изменена после базового снимка)").join("\n") +
          (deletionDetection.conflicts.length > 10 ? "\n…и ещё " + (deletionDetection.conflicts.length - 10) : "")
        : "";
      const confirmed = window.confirm(
        "План синхронизации с " + serviceName + ":" +
        "\nНовые записи на сервисе: " + remoteCreates.length +
        "\nОбновления на сервисе: " + remoteUpdates.length +
        "\nНовые записи в локальной библиотеке: " + localCreates.length +
        "\nОбновления локальной библиотеки: " + localUpdates.length +
        "\nУдаления на сервисе по твоему запросу: " + remoteDeletionCandidates.length +
        "\nУдаления локальных записей после удаления на сервисе: " + deletionDetection.localRemovals.length +
        "\nНеразрешённых конфликтных тайтлов пропущено: " +
          conflictAnimeIds.filter((id) => !resolvedConflictAnimeIds.has(id)).length +
        "\nКонфликтов удаления: " + deletionDetection.conflicts.length +
        (unfinishedOperations.length
          ? "\nНезавершённых операций из прошлых запусков: " + unfinishedOperations.length +
            "\nУже подтверждено сверкой: " + recoveredOperations
          : "") +
        deletionPreview + deletionConflictPreview +
        "\n\nПеред изменениями будет скачана резервная копия. Продолжить?"
      );
      if (!confirmed) {
        await activeRepository.updateSyncSession(sessionId, {
          status: "cancelled",
          finishedAt: new Date().toISOString(),
          unchangedCount: plan.unchanged,
          conflictCount: plan.conflicts.length + unresolvedDeletionConflicts,
          recoveredCount: recoveredOperations,
        });
        return;
      }
      const deletionCount = deletionDetection.localRemovals.length + remoteDeletionCandidates.length;
      const deletionDenominator = remoteSnapshot.entries.length + deletionDetection.localRemovals.length;
      const requiresBulkConfirmation = deletionCount >= 10 ||
        (deletionDenominator > 0 && deletionCount / deletionDenominator >= 0.25);
      if (requiresBulkConfirmation) {
        const phrase = window.prompt(
          "Обнаружено большое количество удалений (" + deletionCount + "). Для дополнительной защиты введи слово УДАЛИТЬ. Иначе удаление не будет выполнено.",
        );
        if (phrase !== "УДАЛИТЬ") {
          await activeRepository.updateSyncSession(sessionId, {
            status: "cancelled",
            finishedAt: new Date().toISOString(),
            unchangedCount: plan.unchanged,
            conflictCount: plan.conflicts.length + unresolvedDeletionConflicts,
            recoveredCount: recoveredOperations,
          });
          return;
        }
      }

      // Backup is created before the first write to either side.
      downloadSnapshot(await activeRepository.snapshot());

      const journalCreatedAt = new Date().toISOString();
      const remoteChangesToApply = [...remoteCreates, ...remoteUpdates];
      const localChangesToApply = [
        ...localCreates.map((change) => ({
          kind: "create" as const,
          animeId: change.anime.id,
          entry: change.entry,
          anime: change.anime,
        })),
        ...localUpdates.map((change) => ({
          kind: "update" as const,
          animeId: change.animeId,
          entry: change.entry,
        })),
        ...deletionDetection.localRemovals.map((change) => ({
          kind: "delete" as const,
          animeId: change.animeId,
          entry: change.baseline,
          anime: localItems.find((item) => item.anime.id === change.animeId)!.anime,
        })),
      ];
      const remoteJournalOperations: SyncOperation[] = remoteChangesToApply.map((change, index) => {
        const localMatch = localItems.find(
          (item) => item.anime.externalIds[providerSource] === change.externalId,
        );
        const existingRemoteAnime = remoteSnapshot.anime.find(
          (anime) => anime.externalIds[providerSource] === change.externalId,
        );
        const existingRemoteEntry = existingRemoteAnime
          ? remoteSnapshot.entries.find((entry) => entry.animeId === existingRemoteAnime.id)
          : undefined;
        const entryForJournal = structuredClone(change.entry);
        entryForJournal.sourceMetadata = mergeSharedMetadataIntoProviderMetadata(
          provider,
          change.entry.sharedMetadata,
          existingRemoteEntry?.sourceMetadata ?? {},
        );
        return {
          id: `${sessionId}-remote-${index}`,
          sessionId,
          provider,
          direction: "remote",
          kind: index < remoteCreates.length ? "create" : "update",
          animeId: localMatch?.anime.id ?? change.entry.animeId,
          externalId: change.externalId,
          entry: entryForJournal,
          status: "pending",
          attempts: 0,
          createdAt: journalCreatedAt,
          updatedAt: journalCreatedAt,
        };
      });
      const remoteDeletionJournalOperations: SyncOperation[] = remoteDeletionCandidates.map((candidate, index) => ({
        id: `${sessionId}-remote-delete-${index}`,
        sessionId,
        provider,
        direction: "remote",
        kind: "delete",
        animeId: candidate.intent.animeId,
        externalId: candidate.intent.externalId,
        entry: structuredClone(candidate.entry),
        anime: structuredClone(candidate.intent.anime),
        status: "pending",
        attempts: 0,
        createdAt: journalCreatedAt,
        updatedAt: journalCreatedAt,
      }));
      const localJournalOperations: SyncOperation[] = localChangesToApply.map((change, index) => ({
        id: `${sessionId}-local-${index}`,
        sessionId,
        provider,
        direction: "local",
        kind: change.kind,
        animeId: change.animeId,
        entry: structuredClone(change.entry),
        ...(change.kind === "create" || change.kind === "delete" ? { anime: structuredClone(change.anime) } : {}),
        status: "pending",
        attempts: 0,
        createdAt: journalCreatedAt,
        updatedAt: journalCreatedAt,
      }));
      // The entire plan is durable before the first write starts.
      await activeRepository.saveSyncOperations([
        ...remoteJournalOperations,
        ...remoteDeletionJournalOperations,
        ...localJournalOperations,
      ]);
      await activeRepository.updateSyncSession(sessionId, {
        operationCount: remoteJournalOperations.length + remoteDeletionJournalOperations.length + localJournalOperations.length,
        pendingCount: remoteJournalOperations.length + remoteDeletionJournalOperations.length + localJournalOperations.length,
        unchangedCount: plan.unchanged,
        conflictCount: plan.conflicts.length + unresolvedDeletionConflicts,
        recoveredCount: recoveredOperations,
      });

      let remoteSucceeded = 0;
      let localSucceeded = 0;
      let remoteDeleted = 0;
      let localRemoved = 0;
      const failures: string[] = [];

      for (let index = 0; index < remoteChangesToApply.length; index += 1) {
        const change = remoteChangesToApply[index]!;
        const operation = remoteJournalOperations[index]!;
        await activeRepository.updateSyncOperation(operation.id, {
          status: "in_progress",
          attempts: operation.attempts + 1,
        });
        try {
          const existingRemoteAnime = remoteSnapshot.anime.find(
            (anime) => anime.externalIds[providerSource] === change.externalId,
          );
          const existingRemoteEntry = existingRemoteAnime
            ? remoteSnapshot.entries.find((entry) => entry.animeId === existingRemoteAnime.id)
            : undefined;
          const shikimoriRateId = provider === "shikimori"
            ? Number(existingRemoteEntry?.sourceMetadata?.shikimoriRateId)
            : undefined;
          if (provider === "shikimori" && existingRemoteAnime &&
              (!Number.isSafeInteger(shikimoriRateId) || shikimoriRateId! <= 0)) {
            throw new Error("Не удалось определить Shikimori rate ID для обновления записи. Синхронизация не создаст дубликат.");
          }
          await updateAccountEntry(provider, {
            externalId: change.externalId,
            status: change.entry.status,
            progress: change.entry.progress,
            score: change.entry.score,
            ...(provider === "anilist" ? { favorite: change.entry.favorite } : {}),
            sourceMetadata: mergeSharedMetadataIntoProviderMetadata(
              provider,
              change.entry.sharedMetadata,
              existingRemoteEntry?.sourceMetadata ?? {},
            ),
            ...(shikimoriRateId !== undefined ? { entryId: shikimoriRateId } : {}),
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : "ошибка записи";
          await activeRepository.updateSyncOperation(operation.id, {
            status: "failed",
            error: message,
          });
          failures.push("ID " + change.externalId + " (" + message + ")");
          continue;
        }
        // If this journal update itself fails, the operation remains in_progress.
        // The next run will verify the provider state before deciding what happened.
        await activeRepository.updateSyncOperation(operation.id, { status: "succeeded" });
        remoteSucceeded += 1;
      }

      const deletionResult = await executeRemoteDeletions(
        provider,
        remoteDeletionCandidates,
        remoteDeletionJournalOperations,
        {
          deleteAccountEntry,
          deleteDeletionIntent: (id) => activeRepository.deleteDeletionIntent(id),
          updateSyncOperation: (id, update) => activeRepository.updateSyncOperation(id, update),
        },
      );
      remoteSucceeded += deletionResult.succeeded;
      remoteDeleted += deletionResult.deleted;
      failures.push(...deletionResult.failures);

      // HTTP success is not enough for a bidirectional sync: read the account
      // again and verify every remote mutation before marking the session clean
      // or advancing the shared baseline.
      try {
        const verificationPayload = await fetchAccountList(provider);
        const verifiedSnapshot = provider === "mal"
          ? parseMyAnimeListApiList(verificationPayload.data)
          : provider === "anilist"
            ? parseAniListAccountList(verificationPayload.data, verificationPayload.scoreFormat as AniListScoreFormat)
            : parseShikimoriAccountList(verificationPayload.data);
        if (verificationPayload.count !== verifiedSnapshot.entries.length) {
          throw new Error("Количество записей в ответе проверки не совпадает с разобранным списком.");
        }
        const verifiedEntryByAnimeId = new Map(
          verifiedSnapshot.entries.map((entry) => [entry.animeId, entry]),
        );
        const operationsAfterWrites = await activeRepository.getSyncOperations();

        for (let index = 0; index < remoteChangesToApply.length; index += 1) {
          const operation = remoteJournalOperations[index]!;
          const storedOperation = operationsAfterWrites.find((item) => item.id === operation.id);
          if (storedOperation?.status !== "succeeded") continue;

          const change = remoteChangesToApply[index]!;
          const remoteAnime = verifiedSnapshot.anime.find(
            (anime) => anime.externalIds[providerSource] === change.externalId,
          );
          const actualEntry = remoteAnime
            ? verifiedEntryByAnimeId.get(remoteAnime.id)
            : undefined;
          const mismatches = actualEntry
            ? verifyProviderEntry(provider, change.entry, actualEntry)
            : ["entry is missing from the refreshed provider list"];

          if (mismatches.length > 0) {
            const message = "Read-back verification failed: " + mismatches.join("; ");
            await activeRepository.updateSyncOperation(operation.id, {
              status: "failed",
              error: message,
            });
            failures.push("ID " + change.externalId + " (" + message + ")");
          }
        }

        const operationsAfterUpdates = await activeRepository.getSyncOperations();
        for (let index = 0; index < remoteDeletionCandidates.length; index += 1) {
          const operation = remoteDeletionJournalOperations[index]!;
          const storedOperation = operationsAfterUpdates.find((item) => item.id === operation.id);
          if (storedOperation?.status !== "succeeded") continue;

          const candidate = remoteDeletionCandidates[index]!;
          const stillExists = verifiedSnapshot.anime.some(
            (anime) => anime.externalIds[providerSource] === candidate.intent.externalId,
          );
          if (stillExists) {
            const message = "Read-back verification failed: deleted entry is still present on the provider.";
            await activeRepository.updateSyncOperation(operation.id, {
              status: "failed",
              error: message,
            });
            failures.push("ID " + candidate.intent.externalId + " (" + message + ")");
          }
        }
      } catch (error) {
        const message = "Не удалось проверить результат записи на сервисе: " +
          (error instanceof Error ? error.message : "неизвестная ошибка");
        const operationsAfterWrites = await activeRepository.getSyncOperations();
        for (const operation of [...remoteJournalOperations, ...remoteDeletionJournalOperations]) {
          const storedOperation = operationsAfterWrites.find((item) => item.id === operation.id);
          if (storedOperation?.status !== "succeeded") continue;
          await activeRepository.updateSyncOperation(operation.id, {
            status: "failed",
            error: message,
          });
        }
        failures.push(message);
      }

      const verifiedJournal = await activeRepository.getSyncOperations();
      remoteSucceeded = verifiedJournal.filter(
        (operation) => operation.sessionId === sessionId &&
          operation.direction === "remote" && operation.status === "succeeded",
      ).length;
      remoteDeleted = verifiedJournal.filter(
        (operation) => operation.sessionId === sessionId &&
          operation.direction === "remote" && operation.kind === "delete" &&
          operation.status === "succeeded",
      ).length;

      for (let index = 0; index < localChangesToApply.length; index += 1) {
        const change = localChangesToApply[index]!;
        const operation = localJournalOperations[index]!;
        await activeRepository.updateSyncOperation(operation.id, {
          status: "in_progress",
          attempts: operation.attempts + 1,
        });
        try {
          if (change.kind === "create") {
            await activeRepository.saveAnimeWithEntry(change.anime, change.entry);
          } else if (change.kind === "update") {
            await activeRepository.saveEntry(change.entry);
          } else {
            await activeRepository.deleteSourceEntry(change.animeId, providerSource);
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : "ошибка";
          await activeRepository.updateSyncOperation(operation.id, {
            status: "failed",
            error: message,
          });
          failures.push(
            change.animeId +
            (change.kind === "create" ? " (локальное добавление: " : change.kind === "delete" ? " (локальное удаление: " : " (локальное обновление: ") +
            message + ")",
          );
          continue;
        }
        await activeRepository.updateSyncOperation(operation.id, { status: "succeeded" });
        localSucceeded += 1;
        if (change.kind === "delete") localRemoved += 1;
      }

      // A baseline is only safe when every planned write succeeded and no
      // conflict was intentionally skipped. Otherwise the next sync must
      // compare against the previous common state and retry/reconcile safely.
      const unresolvedConflictCount = conflictAnimeIds.filter(
        (id) => !resolvedConflictAnimeIds.has(id),
      ).length + deletionDetection.conflicts.length;
      const warnings: string[] = [];

      if (canAdvanceSyncBaseline(failures.length, unresolvedConflictCount)) {
        // Refresh the provider snapshot and persist it as the next three-way merge baseline.
        try {
          const refreshedPayload = await fetchAccountList(provider);
          const refreshedSnapshot = provider === "mal"
            ? parseMyAnimeListApiList(refreshedPayload.data)
            : provider === "anilist"
              ? parseAniListAccountList(refreshedPayload.data, refreshedPayload.scoreFormat as AniListScoreFormat)
              : parseShikimoriAccountList(refreshedPayload.data);
          if (refreshedPayload.count !== refreshedSnapshot.entries.length) {
            throw new Error("Количество записей в повторном ответе сервиса не совпадает с разобранным списком.");
          }
          if (provider === "anilist" && refreshedPayload.count >= 11000) {
            throw new Error("AniList достиг лимита полного списка в 11 000 записей.");
          }
          await saveProviderBaseline(
            refreshedSnapshot,
            localCreates.map((change) => ({ anime: change.anime })),
          );
        } catch (err) {
          failures.push("Не удалось обновить базовый снимок сервиса: " + (err instanceof Error ? err.message : "ошибка"));
        }
      } else {
        warnings.push(
          "Базовый снимок не обновлён: есть ошибки записи или нерешённые конфликты. Повтори синхронизацию после их устранения.",
        );
      }

      await refreshLibrary();
      const completedOperations = await activeRepository.getSyncOperations();
      const currentSessionOperations = completedOperations.filter((operation) => operation.sessionId === sessionId);
      await activeRepository.updateSyncSession(sessionId, {
        status: failures.length > 0 ? "failed" : "succeeded",
        finishedAt: new Date().toISOString(),
        operationCount: currentSessionOperations.length,
        succeededCount: currentSessionOperations.filter((operation) => operation.status === "succeeded").length,
        failedCount: currentSessionOperations.filter((operation) => operation.status === "failed").length,
        pendingCount: currentSessionOperations.filter((operation) => operation.status === "pending" || operation.status === "in_progress").length,
        unchangedCount: plan.unchanged,
        conflictCount: plan.conflicts.length + deletionDetection.conflicts.length,
        recoveredCount: recoveredOperations,
        ...(failures.length > 0 ? { error: failures.slice(0, 8).join("; ") } : {}),
      });
      window.alert(
        "Двусторонняя синхронизация с " + serviceName + " завершена." +
        "\nУспешно записано на сервис: " + remoteSucceeded +
        "\nУспешно обновлено локально: " + localSucceeded +
        "\nБез изменений: " + plan.unchanged +
        "\nКонфликтных полей: " + plan.conflicts.length +
        "\nКонфликтов удаления: " + deletionDetection.conflicts.length +
        "\nУдалено записей на сервисе: " + remoteDeleted +
        "\nУдалено локальных записей сервиса: " + localRemoved +
        "\nВосстановлено по журналу: " + recoveredOperations +
        "\nОшибок: " + failures.length +
        (failures.length ? "\n" + failures.slice(0, 8).join("\n") : "") +
        (warnings.length ? "\n" + warnings.join("\n") : "") +
        "\n\nРезервная копия скачана."
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Не удалось выполнить двустороннюю синхронизацию.";
      setIntegrationStatusError(message);
      try {
        const allOperations = await activeRepository.getSyncOperations();
        const sessionOperations = allOperations.filter((operation) => operation.sessionId === sessionId);
        await activeRepository.updateSyncSession(sessionId, {
          status: "failed",
          finishedAt: new Date().toISOString(),
          ...summarizeSyncOperations(sessionOperations),
          error: message,
        });
      } catch {
        // Preserve the original sync error if the session journal cannot be updated.
      }
    } finally {
      syncInProgressRef.current = false;
      setAccountSyncing(null);
      void Promise.all([activeRepository.getSyncOperations(), activeRepository.getSyncSessions()])
        .then(([operations, sessions]) => {
          setHistoryOperations(operations);
          setHistorySessionRecords(sessions);
        })
        .catch((err: unknown) => {
          setHistoryError(err instanceof Error ? err.message : "Не удалось обновить историю после синхронизации.");
        });
    }
  }

  async function handleConfirmImport() {
    if (!repository || !importSnapshot || importing) return;
    if (
      importIdentityDiagnostics?.provider === "shikimori" &&
      importIdentityDiagnostics.matchedInLibrary === 0
    ) {
      setError("Импорт Shikimori заблокирован: ни один MAL ID не совпал с локальной библиотекой. Сначала проверь сопоставление идентификаторов.");
      return;
    }

    setImporting(true);
    setError("");

    try {
      const currentLibrary = await repository.getAll();
      const freshAnalysis = createImportPreview(
        importSnapshot.anime,
        currentLibrary.map((item) => item.anime),
      );

      setImportAnalysis(freshAnalysis);

      const mappings: Record<string, string> = {};
      const mappedTargets = new Set<string>();
      let manualMappedCount = 0;

      for (const item of freshAnalysis.items) {
        const selectedTargetId = importManualMappings[item.imported.id];
        const selectedTarget = selectedTargetId
          ? currentLibrary.find((candidate) => candidate.anime.id === selectedTargetId)?.anime
          : null;
        if (selectedTargetId && !selectedTarget) {
          throw new Error("Выбранная запись для ручного сопоставления больше не существует.");
        }
        const match = item.matchedAnime ?? selectedTarget;
        if (!match || match.id === item.imported.id) continue;

        for (const [service, externalId] of Object.entries(item.imported.externalIds)) {
          const existingExternalId = match.externalIds[service as keyof AnimeIdentity["externalIds"]];
          if (existingExternalId && externalId && existingExternalId !== externalId) {
            throw new Error("Нельзя объединить записи: внешний ID " + service + " различается.");
          }
        }
        if (mappedTargets.has(match.id)) {
          throw new Error(
            `Несколько импортируемых записей указывают на один и тот же тайтл в библиотеке: ${match.titles.english ?? match.titles.romaji ?? match.id}.`,
          );
        }

        mappedTargets.add(match.id);
        mappings[item.imported.id] = match.id;
        if (!item.matchedAnime && selectedTarget) manualMappedCount += 1;
      }

      // Автоматически создаём резервную копию перед безопасным добавлением/слиянием.
      const backup = await repository.snapshot();
      downloadSnapshot(backup);

      let snapshotToMerge = importSnapshot;
      if (importSnapshot.schemaVersion === 4) {
        const sourceEntries = await Promise.all(importSnapshot.sourceEntries.map(async (entry) => {
          const targetId = mappings[entry.animeId] ?? entry.animeId;
          const previous = (await repository!.getSourceEntries(targetId))
            .find((existing) => existing.source === entry.source);
          if (!previous) return entry;
          return {
            ...entry,
            ...(entry.sourceMetadata?.progressKnown === false ? { progress: previous.progress } : {}),
            ...(entry.sourceMetadata?.statusKnown === false ? { status: previous.status } : {}),
            ...(entry.sourceMetadata?.scoreKnown === false ? { score: previous.score } : {}),
            ...(entry.sourceMetadata?.favoriteKnown === false ? { favorite: previous.favorite } : {}),
          };
        }));
        snapshotToMerge = { ...importSnapshot, sourceEntries };
      }
      await repository.mergeSnapshotWithMappings(snapshotToMerge, mappings);
      await refreshLibrary();

      const importedCount = freshAnalysis.summary.new - manualMappedCount;
      const matchedCount = freshAnalysis.summary.matched + manualMappedCount;

      setImportSnapshot(null);
      setImportAnalysis(null);
      setImportFormat("");
      setImportSuggestions({});
      setImportManualMappings({});

      window.alert(
        `Импорт завершён! Новых тайтлов добавлено: ${importedCount}. Совпадений объединено: ${matchedCount} (включая ручные сопоставления). Резервная копия скачана.`,
      );
      if (freshAnalysis.items.some((item) => item.imported.externalIds.myanimelist)) {
        void runMetadataEnrichment();
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Не удалось импортировать библиотеку.",
      );
    } finally {
      setImporting(false);
    }
  }

  async function removeFromLibrary(id: string) {
    if (!repository) return;
    if (syncInProgressRef.current || restoreInProgressRef.current || accountSyncing) {
      setError("Нельзя менять библиотеку во время синхронизации или восстановления.");
      return;
    }
    const confirmed = window.confirm("Убрать тайтл из библиотеки? Его страница, оценка и прогресс останутся в каталоге.");
    if (!confirmed) {
      await refreshLibrary();
      return;
    }
    try {
      const anime = await repository.getAnime(id);
      await repository.setLibraryMembership(id, false);
      // Local-first: reflect the removal immediately. Remote AnimeGO work runs
      // independently and must never hold the library UI open.
      await refreshLibrary();

      let remoteDeleteJobId: string | null = null;
      const titleUrl = anime?.providerMetadata?.animego?.titleUrl;
      const externalId = anime?.externalIds.animego;
      if (externalId && typeof titleUrl === "string") {
        try {
          const job = await animeGoProviderWriteQueue.enqueue({
            provider: "animego",
            kind: "delete",
            externalId,
            titleUrl,
            payload: {},
          });
          remoteDeleteJobId = job.id;
          void animeGoQueueRunnerRef.current?.wake().catch((queueError: unknown) => {
            setError("Тайтл убран локально, но очередь AnimeGO не смогла выполнить удаление: " +
              (queueError instanceof Error ? queueError.message : "неизвестная ошибка"));
          });
        } catch (queueError) {
          setError(
            "Тайтл убран локально, оценка и прогресс сохранены, но удаление из AnimeGO не удалось поставить в очередь: " +
            (queueError instanceof Error ? queueError.message : "неизвестная ошибка"),
          );
        }
      }

      if (remoteDeleteJobId) {
        setCatalogActionMessage("Тайтл сразу убран из библиотеки. Удаление из AnimeGO выполняется в фоне; оценка и прогресс сохранены локально.");
      } else if (!externalId || typeof titleUrl !== "string") {
        setCatalogActionMessage("Тайтл убран из библиотеки. Оценка и прогресс сохранены, но связь с записью AnimeGO не найдена.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось убрать тайтл из библиотеки.");
    }
  }

  async function restoreToLibrary(id: string, selectedStatus: AnimeStatus = "PLANNING") {
    if (!repository || syncInProgressRef.current || restoreInProgressRef.current || accountSyncing) return;
    try {
      const anime = await repository.getAnime(id);
      const [aggregate, sources] = await Promise.all([
        repository.getEntry(id),
        repository.getSourceEntries(id),
      ]);
      const savedEntry = sources.find((entry) => entry.source === "local") ?? aggregate;
      await repository.setLibraryMembership(id, true);
      const restoredEntry: AnimeListEntry = savedEntry
        ? { ...savedEntry, status: selectedStatus, source: "local", updatedAt: new Date().toISOString() }
        : {
            animeId: id,
            status: selectedStatus,
            progress: 0,
            score: null,
            favorite: false,
            updatedAt: new Date().toISOString(),
            source: "local",
          };
      await repository.saveEntry(restoredEntry);
      await refreshLibrary();
      scheduleYummyAnimeAutoSync();

      let remoteRestoreQueued = false;
      const titleUrl = anime?.providerMetadata?.animego?.titleUrl;
      const externalId = anime?.externalIds.animego;
      if (externalId && typeof titleUrl === "string") {
        try {
          await animeGoProviderWriteQueue.enqueue({
            provider: "animego",
            kind: "status",
            externalId,
            titleUrl,
            payload: { status: selectedStatus },
          });
          if (savedEntry?.score != null) {
            const rating = Math.round(savedEntry.score / 10);
            if (rating >= 1 && rating <= 10) {
              await animeGoProviderWriteQueue.enqueue({
                provider: "animego",
                kind: "rating",
                externalId,
                titleUrl,
                payload: { rating },
              });
            }
          }
          if (savedEntry && savedEntry.progress > 0) {
            await animeGoProviderWriteQueue.enqueue({
              provider: "animego",
              kind: "progress",
              externalId,
              titleUrl,
              payload: { progress: savedEntry.progress },
            });
          }
          remoteRestoreQueued = true;
          void animeGoQueueRunnerRef.current?.wake().catch((queueError: unknown) => {
            setError("Тайтл восстановлен локально, но очередь AnimeGO не смогла отправить изменения: " +
              (queueError instanceof Error ? queueError.message : "неизвестная ошибка"));
          });
        } catch (queueError) {
          setError(
            "Тайтл восстановлен локально с прежней оценкой и прогрессом, но синхронизацию с AnimeGO не удалось поставить в очередь: " +
            (queueError instanceof Error ? queueError.message : "неизвестная ошибка"),
          );
        }
      }

      if (remoteRestoreQueued) {
        setCatalogActionMessage("Тайтл снова добавлен в библиотеку. Прежняя оценка и прогресс восстановлены; данные AnimeGO поставлены в очередь.");
      } else if (!externalId || typeof titleUrl !== "string") {
        setCatalogActionMessage("Тайтл снова добавлен в библиотеку. Прежняя оценка и прогресс восстановлены.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось добавить тайтл в библиотеку.");
    }
  }

  async function updatePersonalEntry(
    animeId: string,
    patch: Partial<Pick<AnimeListEntry, "status" | "progress" | "score" | "favorite">>,
  ) {
    if (!repository) return;
    const anime = await repository.getAnime(animeId);
    if (!anime) {
      setError("Тайтл больше не найден в каталоге.");
      return;
    }
    try {
      const [aggregate, sources] = await Promise.all([
        repository.getEntry(animeId),
        repository.getSourceEntries(animeId),
      ]);
      const local = sources.find((entry) => entry.source === "local");
      const base: AnimeListEntry = local ?? aggregate ?? {
        animeId,
        status: "PLANNING",
        progress: 0,
        score: null,
        favorite: false,
        updatedAt: new Date().toISOString(),
        source: "local",
      };
      const next: AnimeListEntry = {
        ...base,
        ...patch,
        animeId,
        source: "local",
        updatedAt: new Date().toISOString(),
      };
      if (patch.progress !== undefined) {
        const maximum = anime.episodes ?? Number.MAX_SAFE_INTEGER;
        if (!Number.isSafeInteger(patch.progress) || patch.progress < 0 || patch.progress > maximum) {
          throw new Error("Прогресс должен быть целым числом в пределах количества эпизодов.");
        }
      }
      if (patch.score !== undefined && patch.score !== null &&
          (!Number.isFinite(patch.score) || patch.score < 0 || patch.score > 100)) {
        throw new Error("Оценка должна быть от 0 до 100.");
      }
      await repository.saveEntry(next);
      // Commit and render the local value before any remote request starts.
      await refreshLibrary();
      setError("");

      const titleUrl = anime.providerMetadata?.animego?.titleUrl;
      const externalId = anime.externalIds.animego;
      if (externalId && typeof titleUrl === "string") {
        try {
          if (patch.status !== undefined) {
            await animeGoProviderWriteQueue.enqueue({
              provider: "animego", kind: "status", externalId, titleUrl, payload: { status: patch.status },
            });
          }
          if (patch.progress !== undefined) {
            await animeGoProviderWriteQueue.enqueue({
              provider: "animego", kind: "progress", externalId, titleUrl, payload: { progress: patch.progress },
            });
          }
          if (patch.score !== undefined && patch.score !== null) {
            const rating = Math.round(patch.score / 10);
            if (rating >= 1 && rating <= 10) {
              await animeGoProviderWriteQueue.enqueue({
                provider: "animego", kind: "rating", externalId, titleUrl, payload: { rating },
              });
            }
          }
          void animeGoQueueRunnerRef.current?.wake().catch((queueError: unknown) => {
            setError("Изменение сохранено локально, но отправка в AnimeGO не удалась: " +
              (queueError instanceof Error ? queueError.message : "неизвестная ошибка"));
          });
        } catch (queueError) {
          setError("Изменение сохранено локально, но не удалось поставить его в очередь AnimeGO: " +
            (queueError instanceof Error ? queueError.message : "неизвестная ошибка"));
        }
      }
      scheduleYummyAnimeAutoSync();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сохранить личные данные тайтла.");
    }
  }

  const pendingWatchEventMatches = pendingWatchEvent
    ? findExactAnimeTitleMatches(library.map((item) => item.anime), pendingWatchEvent.title)
    : [];

  const filteredLibrary = useMemo(
    () => filterLibrary(library.filter((item) => item.inLibrary), filters).sort((a, b) => {
      const titleA = a.anime.titles.english ?? a.anime.titles.romaji ?? "";
      const titleB = b.anime.titles.english ?? b.anime.titles.romaji ?? "";
      return titleA.localeCompare(titleB);
    }),
    [library, filters],
  );
  const selectedManualImportTargets = Object.values(importManualMappings).filter(Boolean);
  const hasDuplicateManualImportTargets = new Set(selectedManualImportTargets).size !== selectedManualImportTargets.length;
  const manualImportMappingCount = selectedManualImportTargets.length;

  const searchResults = useMemo(
    () => filterLibrary(library, { ...filters, query: searchQuery }).sort((a, b) => {
      const titleA = a.anime.titles.english ?? a.anime.titles.romaji ?? "";
      const titleB = b.anime.titles.english ?? b.anime.titles.romaji ?? "";
      return titleA.localeCompare(titleB);
    }),
    [library, filters, searchQuery],
  );

  const selectedLibraryItem = useMemo(() => {
    if (!selectedAnime) return undefined;
    return library.find(({ anime }) =>
      anime.id === selectedAnime.id ||
      Object.entries(selectedAnime.externalIds).some(([service, externalId]) =>
        Boolean(externalId && anime.externalIds[service as keyof AnimeIdentity["externalIds"]] === externalId),
      ),
    );
  }, [selectedAnime, library]);

  const genres = [
    "CGDCT", "Авангард", "Антропоморфизм", "Боевые искусства", "Вампиры", "Взрослые персонажи", "Видеоигры", "Военное", "Выживание", "Гарем", "Гонки", "Городское фэнтези", "Гурман", "Гэг-юмор", "Детектив", "Детское", "Дзёсей", "Драма", "Жестокость", "Забота о детях", "Злодейка", "Игра с высокими ставками", "Идолы (Жен.)", "Идолы (Муж.)", "Изобразительное искусство", "Исполнительское искусство", "Исторический", "Исэкай", "Иясикэй", "Командный спорт", "Комедия", "Космос", "Кроссдрессинг", "Культура отаку", "Любовный многоугольник", "Магическая смена пола", "Махо-сёдзё", "Медицина", "Меха", "Мифология", "Музыка", "Образовательное", "Организованная преступность", "Пародия", "Питомцы", "Повседневность", "Приключения", "Психологическое", "Путешествие во времени", "Работа", "Реверс-гарем", "Реинкарнация", "Романтика", "Романтический подтекст", "Самураи", "Сверхъестественное", "Сёдзё", "Сёдзё-ай", "Сёнен", "Сёнен-ай", "Спорт", "Спортивные единоборства", "Стратегические игры", "Супер сила", "Сэйнэн", "Тайна", "Триллер", "Ужасы", "Фантастика", "Фэнтези", "Хентай", "Хулиганы", "Школа", "Шоу-бизнес", "Экшен", "Эротика", "Этти",
  ];

  function toggleArrayFilter<K extends "formats" | "releaseStatuses" | "ageRatings" | "episodeRanges">(
    key: K,
    value: LibraryFilters[K] extends Array<infer T> ? T : never,
  ) {
    setFilters((current) => {
      const values = current[key] as unknown[];
      const next = values.includes(value)
        ? values.filter((item) => item !== value)
        : [...values, value];
      return { ...current, [key]: next };
    });
  }

  function cycleGenre(genre: string) {
    setFilters((current) => {
      const next = { ...current.genres };
      const mode = next[genre];
      if (!mode) next[genre] = "include";
      else if (mode === "include") next[genre] = "exclude";
      else delete next[genre];
      return { ...current, genres: next };
    });
  }

  const activeLibrary = library.filter((item) => item.inLibrary);
  const watching = activeLibrary.filter((item) => item.entry?.status === "WATCHING");

  const completed = activeLibrary.filter(
    (item) => item.entry?.status === "COMPLETED",
  );

  const favorites = activeLibrary.filter((item) => item.entry?.favorite);

  const filteredHistoryOperations = historyOperations.filter((operation) =>
    (historyProviderFilter === "all" || operation.provider === historyProviderFilter) &&
    (historyStatusFilter === "all" || operation.status === historyStatusFilter),
  );
  const historySessions = useMemo(() => {
    const operationsBySession = new Map<string, SyncOperation[]>();
    for (const operation of historyOperations) {
      const current = operationsBySession.get(operation.sessionId) ?? [];
      current.push(operation);
      operationsBySession.set(operation.sessionId, current);
    }

    const knownSessionIds = new Set(historySessionRecords.map((session) => session.sessionId));
    const sessions = historySessionRecords
      .filter((session) => historyProviderFilter === "all" || session.provider === historyProviderFilter)
      .map((session) => {
        const allOperations = operationsBySession.get(session.sessionId) ?? [];
        const operations = allOperations
          .filter((operation) => historyStatusFilter === "all" || operation.status === historyStatusFilter)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        return {
          ...session,
          createdAt: session.startedAt,
          totalOperationCount: allOperations.length,
          operations,
        };
      })
      .filter((session) => historyStatusFilter === "all" || session.operations.length > 0);

    // Keep operations created by older app versions visible even though they have no session record.
    const legacyGroups = new Map<string, SyncOperation[]>();
    for (const operation of filteredHistoryOperations) {
      if (knownSessionIds.has(operation.sessionId)) continue;
      const current = legacyGroups.get(operation.sessionId) ?? [];
      current.push(operation);
      legacyGroups.set(operation.sessionId, current);
    }
    for (const [sessionId, operations] of legacyGroups) {
      sessions.push({
        sessionId,
        provider: operations[0]!.provider,
        status: operations.some((item) => item.status === "cancelled")
          ? "cancelled" as const
          : operations.some((item) => item.status === "failed")
          ? "failed" as const
          : operations.some((item) => item.status === "pending" || item.status === "in_progress")
            ? "running" as const
            : "succeeded" as const,
        startedAt: operations[0]!.createdAt,
        createdAt: operations[0]!.createdAt,
        operationCount: operations.length,
        succeededCount: operations.filter((item) => item.status === "succeeded").length,
        failedCount: operations.filter((item) => item.status === "failed").length,
        pendingCount: operations.filter((item) => item.status === "pending" || item.status === "in_progress").length,
        unchangedCount: 0,
        conflictCount: 0,
        recoveredCount: 0,
        totalOperationCount: operations.length,
        operations,
      });
    }
    return sessions.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [historyOperations, historySessionRecords, filteredHistoryOperations, historyProviderFilter, historyStatusFilter]);

  function historyProviderLabel(provider: SyncJournalProvider) {
    if (provider === "animego") return "AnimeGO";
    if (provider === "yummyanime") return "YummyAnime";
    if (provider === "anixart") return "Anixart";
    return getProviderLabel(provider);
  }

  function formatHistoryDate(value: string) {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? value
      : date.toLocaleString("ru-RU", { dateStyle: "medium", timeStyle: "short" });
  }

  function historyStatusLabel(status: SyncOperation["status"]) {
    return ({
      pending: "Ожидает",
      in_progress: "Выполняется",
      succeeded: "Успешно",
      failed: "Ошибка",
      cancelled: "Прервана",
    })[status];
  }

  function historyAnimeTitle(operation: SyncOperation) {
    const anime = operation.anime ?? library.find((item) => item.anime.id === operation.animeId)?.anime;
    return anime?.titles.english ?? anime?.titles.romaji ?? anime?.titles.native ?? `Аниме ID: ${operation.animeId}`;
  }

  function refreshHistory() {
    if (!repository) return;
    setHistoryLoading(true);
    setHistoryError("");
    void Promise.all([repository.getSyncOperations(), repository.getSyncSessions()])
      .then(([operations, sessions]) => {
        setHistoryOperations(operations);
        setHistorySessionRecords(sessions);
      })
      .catch((err: unknown) => setHistoryError(err instanceof Error ? err.message : "Не удалось обновить историю."))
      .finally(() => setHistoryLoading(false));
  }

  async function runYummyAnimeAutoSync() {
    if (!repository || loading || restoring || importing || !navigator.onLine) return;
    if (yummyAutoSyncInProgressRef.current) {
      yummyAutoSyncRequestedRef.current = true;
      return;
    }
    yummyAutoSyncInProgressRef.current = true;
    try {
      const connection = await getYummyAnimeStatus();
      if (!connection.connected) return;
      // Reuse the existing three-way comparison. Conflicts are never overwritten.
      const preview = await prepareYummyAnimeLibrarySync(repository);
      const operationCount = countTrackerSyncOperations(preview.plan);
      if (operationCount >= 10) {
        // Large diffs are coalesced into one batch. The five-minute window is
        // measured from the first detection and is never extended by new edits.
        const now = Date.now();
        if (yummyLargeBatchStartedAtRef.current === null) {
          yummyLargeBatchStartedAtRef.current = now;
        }
        const remaining = 5 * 60 * 1000 - (now - yummyLargeBatchStartedAtRef.current);
        if (remaining > 0) {
          scheduleYummyAnimeAutoSync(remaining);
          return;
        }
      }
      yummyLargeBatchStartedAtRef.current = null;
      const result = await applyYummyAnimeLibrarySync(repository, preview);
      if (preview.autoLinkedCount || result.succeeded > 0 || result.failed > 0 || result.conflicts > 0) {
        await refreshLibrary();
      }
      if (preview.historyWarning) {
        setError(preview.historyWarning);
      } else if (result.failed > 0) {
        setError(
          "Автосинхронизация YummyAnime: " + result.failed +
          " операций не подтверждены. Подробности доступны в истории синхронизации.",
        );
      } else if (result.conflicts > 0) {
        setError(
          "YummyAnime: обнаружено " + result.conflicts +
          " конфликтов. Они оставлены без изменений; проверь историю синхронизации.",
        );
      } else if (result.unmatchedLocal > 0) {
        setError(
          "YummyAnime: " + result.unmatchedLocal +
          " локальных записей пока не сопоставлены с аккаунтом. Они не отправлялись. Проверь наличие общих внешних ID.",
        );
      }
    } catch (syncError) {
      setError(
        "Автосинхронизация YummyAnime не выполнена: " +
        (syncError instanceof Error ? syncError.message : "неизвестная ошибка"),
      );
    } finally {
      yummyAutoSyncInProgressRef.current = false;
      if (yummyAutoSyncRequestedRef.current) {
        yummyAutoSyncRequestedRef.current = false;
        scheduleYummyAnimeAutoSync(1200);
      }
    }
  }

  function scheduleYummyAnimeAutoSync(delay = 300) {
    if (yummyAutoSyncTimerRef.current) clearTimeout(yummyAutoSyncTimerRef.current);
    yummyAutoSyncTimerRef.current = setTimeout(() => {
      yummyAutoSyncTimerRef.current = null;
      void runYummyAnimeAutoSync();
    }, delay);
  }

  useEffect(() => {
    if (!repository || loading) return;
    const syncWhenVisible = () => {
      if (document.visibilityState === "visible") scheduleYummyAnimeAutoSync(0);
    };
    // Check once on startup. Subsequent work is event-driven, not polled.
    scheduleYummyAnimeAutoSync(0);
    window.addEventListener("online", syncWhenVisible);
    window.addEventListener("focus", syncWhenVisible);
    document.addEventListener("visibilitychange", syncWhenVisible);
    return () => {
      window.removeEventListener("online", syncWhenVisible);
      window.removeEventListener("focus", syncWhenVisible);
      document.removeEventListener("visibilitychange", syncWhenVisible);
      if (yummyAutoSyncTimerRef.current) {
        clearTimeout(yummyAutoSyncTimerRef.current);
        yummyAutoSyncTimerRef.current = null;
      }
    };
  }, [repository, loading]);

  return (
    <div className="app">
      {restoring && (
        <div className="restore-busy-overlay" role="status" aria-live="polite">
          <div>
            <strong>Восстанавливаем библиотеку...</strong>
            <span>Не закрывай вкладку до завершения операции.</span>
          </div>
        </div>
      )}
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-logo">M</div>
          <div>
            <h2>Mido Anime Sync</h2>
            <span>ANIME SYNC</span>
          </div>
        </div>

        <div className="menu-label">МЕНЮ</div>

        <nav className="navigation">
          <button className={"nav-item " + (!historyOpen && !settingsOpen ? "active" : "")} onClick={() => { setHistoryOpen(false); setSettingsOpen(false); }}>
            ▦ <span>Главная</span>
          </button>
          <button className="nav-item" onClick={() => { setHistoryOpen(false); setSettingsOpen(false); setFilters((current) => ({ ...current, status: "ALL" })); }}>
            ▤ <span>Моя библиотека</span>
          </button>
          <button className={"nav-item " + (settingsOpen ? "active" : "")} onClick={() => { setHistoryOpen(false); setSettingsOpen((value) => !value); }}>
            ⇄ <span>Подключения</span>
          </button>
          <button className={"nav-item " + (historyOpen ? "active" : "")} onClick={() => { setSettingsOpen(false); setHistoryOpen(true); }}>
            ◷ <span>История синхронизации</span>
          </button>
        </nav>

        <div className="sidebar-bottom">
          <button className={"nav-item " + (settingsOpen ? "active" : "")} type="button" onClick={() => { setHistoryOpen(false); setSettingsOpen(true); }}>
            ⚙ <span>{appLocale === "ru" ? "Настройки" : appLocale === "ja" ? "設定" : "Settings"}</span>
          </button>
          <div className="version">mido-anime-sync v0.5</div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="breadcrumb">
            Рабочее пространство <span>/</span> {historyOpen ? "История синхронизации" : settingsOpen ? "Подключения" : "Главная"}
          </div>
          <button className="search-launch" onClick={() => setSearchPageOpen(true)} aria-label="Открыть поиск" title="Поиск">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="10.8" cy="10.8" r="6.8" />
              <path d="m16 16 5 5" />
            </svg>
          </button>
          <div className="profile">
            <div className="avatar">M</div>
            <span>Моя библиотека</span>
          </div>
        </header>

        <div className="content">
          {pendingWatchEvent && (
            <section className="watch-event-panel">
              <div className="watch-event-heading">
                <div>
                  <div className="eyebrow">WATCH EVENT RECEIVED</div>
                  <h2>Новое событие просмотра</h2>
                  <p>
                    {pendingWatchEvent.service === "animego" ? "AnimeGO" : pendingWatchEvent.service === "yummyanime" ? "YummyAnime" : "Anixart"}
                    {" · серия "}{pendingWatchEvent.episode}
                  </p>
                </div>
                <button className="secondary-button" type="button" onClick={acknowledgePendingWatchEvent}>Отменить</button>
              </div>
              <p className="watch-event-title">{pendingWatchEvent.title}</p>
              {pendingWatchEventMatches.length === 0 ? (
                <p className="watch-event-no-match" role="status">
                  «{pendingWatchEvent.title}» пока нет в локальной библиотеке. Найди его в каталоге AniList и добавь, чтобы привязать это событие просмотра.
                </p>
              ) : (
                <p className="watch-event-match-help">Найдено точных совпадений: {pendingWatchEventMatches.length}. Проверь выбранный тайтл перед подтверждением.</p>
              )}
              <label htmlFor="watch-event-anime">Выбрать тайтл вручную из локальной библиотеки</label>
              <select
                id="watch-event-anime"
                className="filter-select watch-event-select"
                value={watchEventTargetId}
                onChange={(event) => setWatchEventTargetId(event.target.value)}
              >
                <option value="">Выбрать аниме…</option>
                {library
                  .slice()
                  .sort((a, b) => (a.anime.titles.english || a.anime.titles.romaji || "").localeCompare(b.anime.titles.english || b.anime.titles.romaji || ""))
                  .map((item) => (
                    <option key={item.anime.id} value={item.anime.id}>
                      {item.anime.titles.english || item.anime.titles.romaji || item.anime.id}
                    </option>
                  ))}
              </select>
              {pendingWatchEventMatches.length === 0 && (
                <button
                  className="secondary-button watch-event-add-button"
                  type="button"
                  onClick={() => {
                    setSearchQuery(pendingWatchEvent.title);
                    setCatalogActionMessage("");
                    setCatalogError("");
                    setHideAnimeInMyLists(false);
                    setSelectedAnime(null);
                    setSearchPageOpen(true);
                  }}
                >
                  ＋ Найти и добавить аниме
                </button>
              )}
              <div className="watch-event-meta">
                <span>Позиция: {pendingWatchEvent.currentTimeSeconds == null ? "не определена" : Math.floor(pendingWatchEvent.currentTimeSeconds / 60) + " мин."}</span>
                <span>Источник: {new URL(pendingWatchEvent.sourceUrl).hostname}</span>
              </div>
              <button
                className="add-button"
                type="button"
                disabled={!watchEventTargetId || watchEventSaving}
                onClick={() => void applyPendingWatchEvent()}
              >
                {watchEventSaving ? "Сохраняем прогресс…" : "Подтвердить и обновить прогресс"}
              </button>
            </section>
          )}
          {settingsOpen && (
            <section className="integration-settings">
              <div className="section-heading dns-settings-heading">
                <div>
                  <div className="eyebrow">СЕТЬ И ПОДКЛЮЧЕНИЕ</div>
                  <h2>Безопасный DNS</h2>
                  <p>Выбери DNS-сервер, который будет использоваться нативными сетевыми запросами приложения.</p>
                </div>
              </div>
              <article className="integration-provider dns-settings-provider">
                <div className="integration-provider-info">
                  <h3>DNS-сервер</h3>
                  <p>Cloudflare: 1.1.1.1 / 1.0.0.1 · Google: 8.8.8.8 / 8.8.4.4</p>
                </div>
                <select className="dns-settings-select" aria-label="DNS-сервер" value={dnsProvider}
                  onChange={(event) => setDnsProvider(event.target.value === "google" ? "google" : "cloudflare")}>
                  <option value="cloudflare">Cloudflare DNS (1.1.1.1)</option>
                  <option value="google">Google Public DNS (8.8.8.8)</option>
                </select>
              </article>
              <p className={"dns-settings-status " + (dnsApplyState === "applied" ? "success" : dnsApplyState === "error" ? "error" : "")}>
                {dnsApplyState === "applied"
                  ? "Выбранный DNS установлен для новых нативных HTTP-запросов. Доступность проверится при первом запросе."
                  : dnsApplyState === "pending"
                    ? "Применяем выбранный DNS-сервер..."
                    : dnsApplyState === "unavailable"
                      ? "Настройка действует только в настольной версии Tauri."
                      : dnsApplyError || "Не удалось применить DNS-сервер."}
              </p>
              <p className="dns-settings-note">
                DNS-over-HTTPS используется нативными HTTP-запросами. При включённом системном прокси домен сайта может разрешаться самим прокси. WebView2 и браузерные запросы используют DNS Windows.
              </p>
              <div className="section-heading dns-settings-heading">
                <div>
                  <h2>Прокси</h2>
                  <p>Настройка влияет только на нативные запросы AnimeGO и Anixart.</p>
                </div>
              </div>
              <article className="integration-provider dns-settings-provider">
                <div className="integration-provider-info">
                  <h3>Подключение через прокси</h3>
                  <p>{proxyMode === "system" ? "Используется системный прокси Windows, если он настроен." : "Нативные запросы идут напрямую, системный прокси обходится."}</p>
                </div>
                <select className="dns-settings-select" aria-label="Режим прокси" value={proxyMode}
                  onChange={(event) => setProxyMode(event.target.value === "direct" ? "direct" : "system")}>
                  <option value="system">Системный прокси Windows</option>
                  <option value="direct">Напрямую, без прокси</option>
                </select>
              </article>
              <p className={"dns-settings-status " + (proxyApplyState === "applied" ? "success" : proxyApplyState === "error" ? "error" : "")}>
                {proxyApplyState === "applied" ? "Режим прокси применён для новых нативных запросов."
                  : proxyApplyState === "pending" ? "Применяем режим прокси..."
                    : proxyApplyState === "unavailable" ? "Настройка доступна в настольной версии Tauri."
                      : proxyApplyError || "Не удалось применить режим прокси."}
              </p>
              <div className="section-heading dns-settings-heading">
                <div>
                  <h2>Журнал сетевых запросов</h2>
                  <p>Последние 250 событий. Секретные заголовки, cookie и тела запросов не записываются.</p>
                </div>
              </div>
              <div className="native-account-actions">
                <button type="button" disabled={networkLogsLoading} onClick={() => {
                  setNetworkLogsLoading(true);
                  setNetworkLogsError("");
                  try {
                    const invoke = getTauriNativeInvoke();
                    void invoke<NetworkLogEntry[]>("network_logs_get")
                      .then(setNetworkLogs)
                      .catch((error: unknown) => setNetworkLogsError(error instanceof Error ? error.message : String(error)))
                      .finally(() => setNetworkLogsLoading(false));
                  } catch (error) {
                    setNetworkLogsError(error instanceof Error ? error.message : String(error));
                    setNetworkLogsLoading(false);
                  }
                }}>{networkLogsLoading ? "Загружаем..." : "Обновить журнал"}</button>
                <button type="button" className="secondary" onClick={() => {
                  try {
                    const invoke = getTauriNativeInvoke();
                    void invoke<number>("network_logs_clear")
                      .then(() => setNetworkLogs([]))
                      .catch((error: unknown) => setNetworkLogsError(error instanceof Error ? error.message : String(error)));
                  } catch (error) {
                    setNetworkLogsError(error instanceof Error ? error.message : String(error));
                  }
                }}>Очистить</button>
              </div>
              {networkLogsError && <p className="dns-settings-status error">{networkLogsError}</p>}
              <div className="network-diagnostics-log" aria-live="polite">
                {networkLogs.length === 0
                  ? <p className="dns-settings-note">Журнал пуст. Выполни запрос к AnimeGO или Anixart, затем нажми «Обновить журнал».</p>
                  : [...networkLogs].reverse().map((entry, index) => (
                    <div className={"network-diagnostics-entry is-" + entry.level} key={entry.timestamp + "-" + index}>
                      <time>{new Date(entry.timestamp).toLocaleTimeString()}</time>
                      <strong>{entry.area.toUpperCase()}</strong>
                      <span>{entry.message}</span>
                    </div>
                  ))}
              </div>
              <article className="integration-provider">
                <div className="integration-provider-info">
                  <h3>{t(appLocale, "language")}</h3>
                  <p>{appLocale === "ru" ? "Язык интерфейса и текстов каталога" : appLocale === "ja" ? "インターフェースとカタログの表示言語" : "Interface and catalog display language"}</p>
                </div>
                <select aria-label={t(appLocale, "language")} value={appLocale} onChange={(event) => {
                  const next = event.target.value as AppLocale;
                  setAppLocale(next);
                  saveAppLocale(next);
                }}>
                  <option value="ru">{t(appLocale, "russian")}</option>
                  <option value="en">{t(appLocale, "english")}</option>
                  <option value="ja">{t(appLocale, "japanese")}</option>
                </select>
              </article>
              <div className="section-heading">
                <div>
                  <div className="eyebrow">ПОДКЛЮЧЕНИЕ АККАУНТОВ</div>
                  <h2>{appLocale === "ru" ? "Подключение аккаунтов" : appLocale === "ja" ? "アカウント接続" : "Account connections"}</h2>
                  <p>Способ авторизации зависит от сервиса. Пароли не сохраняются в локальной библиотеке.</p>
                </div>
                <button className="secondary-button" onClick={() => {
                  setIntegrationStatusLoading(true);
                  void getIntegrationStatus()
                    .then(setIntegrationStatus)
                    .catch((err: unknown) => setIntegrationStatusError(err instanceof Error ? err.message : "Не удалось обновить состояние."))
                    .finally(() => setIntegrationStatusLoading(false));
                }} disabled={integrationStatusLoading}>
                  {integrationStatusLoading ? "Проверка..." : "Обновить"}
                </button>
              </div>
              {integrationStatusError && <div className="error-message">{integrationStatusError}</div>}
              {(["myanimelist", "anilist", "shikimori"] as const).map((provider) => {
                const label = provider === "myanimelist" ? "MyAnimeList" : provider === "anilist" ? "AniList" : "Shikimori";
                const status = integrationStatus?.[provider];
                const routeProvider: SyncProvider = provider === "myanimelist" ? "mal" : provider;
                return (
                  <article className="integration-provider" key={provider}>
                    <div className={"integration-provider-mark integration-provider-mark--" + provider}>
                      <img
                        src={"/integrations/" + provider + ".svg"}
                        alt={label + " logo"}
                        width="28"
                        height="28"
                        loading="lazy"
                        decoding="async"
                        draggable={false}
                      />
                    </div>
                    <div className="integration-provider-info">
                      <h3>{label}</h3>
                      <p>
                        {integrationStatusLoading && !status
                          ? "Проверяем подключение..."
                          : !integrationStatus
                            ? "Локальный API-сервер не отвечает."
                            : !status?.configured
                              ? (routeProvider === "mal" ? "Нужно добавить MAL_CLIENT_ID в .env.local." : routeProvider === "anilist" ? "Нужно добавить ANILIST_CLIENT_ID и ANILIST_CLIENT_SECRET в .env.local." : "Нужно добавить SHIKIMORI_CLIENT_ID и SHIKIMORI_CLIENT_SECRET в .env.local.")
                              : status.connected
                                ? "Подключён аккаунт: " + (status.username || "пользователь")
                                : "Приложение настроено, аккаунт ещё не подключён."}
                      </p>
                    </div>
                    <div className={"integration-state " + (status?.connected ? "connected" : "")}>
                      {status?.connected ? "Подключён" : status?.configured ? "Не подключён" : "Не настроен"}
                    </div>
                    {status?.connected ? (
                      <>
                        <button className="add-button" disabled={importing} onClick={() => void handleImportFromAccount(routeProvider)}>
                          {importing ? "Загружаем..." : "Импорт списка"}
                        </button>
                        <button className="secondary-button" disabled={accountSyncing !== null} onClick={() => void handleSyncToAccount(routeProvider)}>
                          {accountSyncing === routeProvider ? "Синхронизируем..." : "Синхронизировать"}
                        </button>
                        <button className="secondary-button" onClick={() => {
                          void disconnectIntegration(routeProvider)
                            .then(() => getIntegrationStatus())
                            .then(setIntegrationStatus)
                            .catch((err: unknown) => setIntegrationStatusError(err instanceof Error ? err.message : "Не удалось отключить аккаунт."));
                        }}>Отключить</button>
                      </>
                    ) : (
                      <button className="add-button" disabled={!status?.configured || integrationStatusLoading} onClick={() => connectIntegration(routeProvider)}>
                        Подключить аккаунт
                      </button>
                    )}
                  </article>
                );
              })}
              <StreamingAccountManagerPanel runtime={activeStreamingRuntime} onRetryRuntime={retryStreamingRuntime} runtimeRefreshing={runtimeRefreshing} runtimeRefreshError={runtimeRefreshError} onImportAnimeGoList={importAnimeGoAccountLists} onImportAnixartList={importAnixartAccountList} />
              <StreamingTrackerPanel
                items={library}
                onImportAnixart={prepareAnixartExportImport}
                onConnected={() => scheduleYummyAnimeAutoSync(0)}
                onImport={async (rows) => {
                  const snapshot: AnimeSnapshotV4 = {
                    schemaVersion: 4,
                    exportedAt: new Date().toISOString(),
                    anime: rows.map((row) => row.anime),
                    entries: [],
                    sourceEntries: rows.map((row) => row.entry),
                    conflictResolutions: [],
                    animeRelations: [],
                  };
                  await importYummyAnimeSnapshot(snapshot);
                }}
              />
              <div className="integration-security-note">
                <strong>Безопасность:</strong> токены сохраняются локально в зашифрованном виде. Не публикуй .env.local и папку .local-data.
              </div>
              <div className="integration-danger-zone">
                <div>
                  <h3>Исправление дублей библиотеки</h3>
                  <p>Ищет записи с одинаковыми внешними ID, а также безопасные дубли Anixart по точному названию, году и количеству эпизодов. Перед объединением скачивается резервная копия. Неоднозначные совпадения и конфликты записей одного сервиса пропускаются.</p>
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => void handleReconcileIdentityDuplicates()}
                  disabled={reconcilingDuplicates || deletingLibrary || loading || library.length < 2 || syncInProgressRef.current || accountSyncing !== null || restoring || importing || metadataEnriching || saving || addingCatalogId !== null}
                >
                  {reconcilingDuplicates ? "Проверяем и объединяем..." : "Найти и объединить точные дубли"}
                </button>
              </div>
              <div className="integration-danger-zone">
                <div>
                  <h3>Очистка локальной библиотеки</h3>
                  <p>Удаляет все локальные записи и данные библиотеки. Аккаунты MAL и AniList, а также данные на самих сервисах не затрагиваются. Перед очисткой автоматически скачивается резервная копия.</p>
                </div>
                <button
                  type="button"
                  className="danger-button"
                  onClick={() => void handleClearLocalLibrary()}
                  disabled={deletingLibrary || loading || library.length === 0 || syncInProgressRef.current || accountSyncing !== null || restoring || importing || metadataEnriching || saving || addingCatalogId !== null}
                >
                  {deletingLibrary ? "Очищаем библиотеку..." : "Удалить всю локальную библиотеку"}
                </button>
              </div>
            </section>
          )}
          {historyOpen ? (
            <section className="sync-history-page">
              <div className="history-heading">
                <div>
                  <div className="eyebrow">SYNC ACTIVITY</div>
                  <h1>История синхронизации</h1>
                  <p>Все запуски синхронизации, включая сеансы без изменений, и подробности каждой операции</p>
                </div>
                <div className="history-heading-actions">
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => downloadSyncHistory(historySessionRecords, historyOperations)}
                    disabled={historyOperations.length === 0 && historySessionRecords.length === 0}
                    title="Экспортировать все сеансы и операции, включая скрытые текущими фильтрами"
                  >
                    ↓ Экспорт JSON
                  </button>
                  <button className="secondary-button" type="button" onClick={refreshHistory} disabled={historyLoading || !repository}>
                    {historyLoading ? "Обновляем..." : "↻ Обновить"}
                  </button>
                </div>
              </div>

              {historyError && <div className="error-message" role="alert">{historyError}</div>}

              <div className="history-overview">
                <article><span>Всего сеансов</span><strong>{historySessionRecords.length}</strong></article>
                <article><span>Без изменений</span><strong>{historySessionRecords.filter((session) => session.status === "succeeded" && session.operationCount === 0).length}</strong></article>
                <article><span>Успешные сеансы</span><strong className="history-count-success">{historySessionRecords.filter((session) => session.status === "succeeded").length}</strong></article>
                <article><span>Сеансы с ошибками</span><strong className="history-count-failed">{historySessionRecords.filter((session) => session.status === "failed").length}</strong></article>
                <article><span>Всего операций</span><strong>{historyOperations.length}</strong></article>
              </div>

              <div className="history-toolbar">
                <label>
                  Сервис
                  <select className="filter-select" value={historyProviderFilter} onChange={(event) => setHistoryProviderFilter(event.target.value as typeof historyProviderFilter)}>
                    <option value="all">Все сервисы</option>
                    <option value="mal">MyAnimeList</option>
                    <option value="anilist">AniList</option>
                    <option value="shikimori">Shikimori</option>
                    <option value="animego">AnimeGO</option>
                    <option value="yummyanime">YummyAnime</option>
                    <option value="anixart">Anixart</option>
                  </select>
                </label>
                <label>
                  Статус
                  <select className="filter-select" value={historyStatusFilter} onChange={(event) => setHistoryStatusFilter(event.target.value as typeof historyStatusFilter)}>
                    <option value="all">Все статусы</option>
                    <option value="pending">Ожидает</option>
                    <option value="in_progress">Выполняется</option>
                    <option value="succeeded">Успешно</option>
                    <option value="failed">Ошибка</option>
                    <option value="cancelled">Прервана</option>
                  </select>
                </label>
                <span>{filteredHistoryOperations.length} операций · {historySessions.length} сеансов</span>
              </div>

              {historyLoading && historyOperations.length === 0 ? (
                <div className="empty-state"><div className="empty-icon">◷</div><h3>Загружаем историю</h3><p>Читаем журнал из локальной базы данных.</p></div>
              ) : historySessions.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-icon">◷</div>
                  <h3>{historyOperations.length === 0 ? "История пока пуста" : "Ничего не найдено"}</h3>
                  <p>{historyOperations.length === 0 && historySessionRecords.length === 0 ? "Когда ты запустишь синхронизацию с подключённым сервисом, запись появится здесь, даже если изменений не будет." : "Измени фильтры, чтобы увидеть другие сеансы и операции."}</p>
                </div>
              ) : (
                <div className="history-session-list">
                  {historySessions.map((session) => {
                    const succeeded = session.operations.filter((item) => item.status === "succeeded").length;
                    const failed = session.operations.filter((item) => item.status === "failed").length;
                    const pending = session.operations.filter((item) => item.status === "pending" || item.status === "in_progress").length;
                    const hasUnfinished = failed > 0 || pending > 0 || session.status === "running" || session.status === "failed";
                    return (
                      <section className="history-session" key={session.sessionId}>
                        <header className="history-session-header">
                          <div>
                            <span className="history-session-date">{formatHistoryDate(session.createdAt)}</span>
                            <h2>{historyProviderLabel(session.provider)}</h2>
                            <small>{session.sessionId}</small>
                            <span className={"history-session-status " + session.status}>
                              {session.status === "running" ? "Выполняется" : session.status === "succeeded" ? "Успешно" : session.status === "failed" ? "Ошибка" : "Отменено"}
                            </span>
                          </div>
                          <div className="history-session-summary">
                            <span className="history-count-success">✓ {succeeded}</span>
                            {pending > 0 && <span className="history-count-pending">◷ {pending}</span>}
                            {failed > 0 && <span className="history-count-failed">! {failed}</span>}
                            <span>{session.operations.length}{historyStatusFilter !== "all" ? " из " + session.totalOperationCount : ""} операций</span>
                            {session.unchangedCount > 0 && <span>{session.unchangedCount} без изменений</span>}
                            {(session.unmatchedLocalCount ?? 0) > 0 && <span>{session.unmatchedLocalCount} не сопоставлено локально</span>}
                            {(session.unmatchedRemoteCount ?? 0) > 0 && <span>{session.unmatchedRemoteCount} не сопоставлено на сервисе</span>}
                            {hasUnfinished && (session.provider === "mal" || session.provider === "anilist" || session.provider === "shikimori") && (
                              <button
                                className="secondary-button"
                                type="button"
                                disabled={accountSyncing !== null}
                                onClick={() => void handleSyncToAccount(session.provider as SyncProvider)}
                                title="Сначала заново сверить текущее состояние сервиса, затем построить новый план"
                              >
                                {accountSyncing === session.provider ? "Сверяем..." : "Пересверить и продолжить"}
                              </button>
                            )}
                          </div>
                        </header>
                        {session.error && (
                          <div className="history-operation-error history-session-error" role="alert">
                            {session.error}
                          </div>
                        )}
                        <div className="history-operation-list">
                          {session.operations.map((operation) => (
                            <details className={"history-operation " + operation.status} key={operation.id}>
                              <summary>
                                <span className={"history-status-dot " + operation.status} />
                                <span className="history-operation-title">
                                  <strong>{historyAnimeTitle(operation)}</strong>
                                  <small>
                                    {operation.direction === "remote" ? "Отправка в сервис" : "Запись в библиотеку"}
                                    {" · "}{operation.kind === "create" ? "Создание" : operation.kind === "delete" ? "Удаление" : "Обновление"}
                                    {" · "}{historyProviderLabel(operation.provider)}
                                  </small>
                                </span>
                                <span className={"history-status-label " + operation.status}>{historyStatusLabel(operation.status)}</span>
                                <span className="history-operation-time">{formatHistoryDate(operation.updatedAt)}</span>
                              </summary>
                              <div className="history-operation-details">
                                <div><span>Статус просмотра</span><strong>{statusLabels[operation.entry.status]}</strong></div>
                                <div><span>Прогресс</span><strong>{operation.entry.progress} эп.</strong></div>
                                <div><span>Оценка</span><strong>{operation.entry.score == null || operation.entry.score === 0 ? "Не оценено" : operation.entry.score + " / 100"}</strong></div>
                                {operation.provider === "anilist" && <div><span>Избранное</span><strong>{operation.entry.favorite ? "Да" : "Нет"}</strong></div>}
                                {operation.externalId && <div><span>Внешний ID</span><strong>{operation.externalId}</strong></div>}
                                <div><span>Попыток</span><strong>{operation.attempts}</strong></div>
                                {operation.error && <div className="history-operation-error"><span>Ошибка</span><strong>{operation.error}</strong></div>}
                              </div>
                            </details>
                          ))}
                        </div>
                      </section>
                    );
                  })}
                </div>
              )}
            </section>
          ) : (
            <>
          <section className="welcome">
            <div>
              <div className="eyebrow">ТВОЯ АНИМЕ-ВСЕЛЕННАЯ</div>
              <h1>
                Добро пожаловать! <span>✦</span>
              </h1>
              <p>Всё твоё аниме. В одном месте. Без хаоса.</p>
            </div>

            <button className="add-button" onClick={() => setSearchPageOpen(true)}>
              ＋ Добавить аниме
            </button>
          </section>

          {error && (
            <div className="error-message">
              {error}
              <button onClick={() => setError("")}>×</button>
            </div>
          )}

          <section className="stats">
            <div className="stat-card">
              <div className="stat-icon purple-bg">▤</div>
              <div className="stat-name">Всего в библиотеке</div>
              <div className="stat-number">
                {loading ? "..." : library.filter((item) => item.inLibrary).length}
              </div>
              <div className="stat-note">Записей аниме</div>
            </div>

            <div className="stat-card">
              <div className="stat-icon green-bg">✓</div>
              <div className="stat-name">Просмотрено</div>
              <div className="stat-number">{completed.length}</div>
              <div className="stat-note">Завершённых тайтлов</div>
            </div>

            <div className="stat-card">
              <div className="stat-icon blue-bg">◷</div>
              <div className="stat-name">Смотрю сейчас</div>
              <div className="stat-number">{watching.length}</div>
              <div className="stat-note">Активных тайтлов</div>
            </div>

            <div className="stat-card">
              <div className="stat-icon orange-bg">★</div>
              <div className="stat-name">Избранное</div>
              <div className="stat-number">{favorites.length}</div>
              <div className="stat-note">Любимые произведения</div>
            </div>
          </section>

          <section className="sync-card">
            <div className="sync-symbol">⇄</div>
            <div className="sync-info">
              <h3>Синхронизация библиотек</h3>
              <p>Подключи MyAnimeList и AniList, чтобы читать и синхронизировать личные списки.</p>
            </div>
            <div className="sync-status">
              <span className="status-dot" />
              Локальная библиотека
            </div>
            <button className="secondary-button" onClick={() => setSettingsOpen(true)}>
              Подключить →
            </button>
          </section>

          <section className="sync-card">
            <div className="sync-symbol">💾</div>

            <div className="sync-info">
              <h3>Резервная копия и перенос</h3>
              <p>
                Сохраняй библиотеку в файл или восстанавливай её из резервной
                копии.
              </p>
            </div>

            <button
              className="secondary-button"
              onClick={() => void handleExport()}
              disabled={loading || !repository}
            >
              ↓ Экспорт JSON
            </button>

            <button
              className="secondary-button"
              type="button"
              onClick={() => restoreFileInputRef.current?.click()}
              disabled={loading || !repository || importing || restoring || accountSyncing !== null || metadataEnriching || saving || addingCatalogId !== null}
            >
              ↻ Восстановить резервную копию
            </button>
            <input
              ref={restoreFileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleRestoreFile}
              disabled={loading || !repository || importing || restoring || accountSyncing !== null || metadataEnriching || saving || addingCatalogId !== null}
              style={{ display: "none" }}
            />

            <label className="secondary-button">
              ↑ Импорт JSON / MAL XML
              <input
                type="file"
                accept=".json,.xml,.xml.gz,.gz,application/json,text/xml,application/xml,application/gzip,application/x-gzip"
                onChange={handleImportFile}
                disabled={loading || !repository || importing}
                style={{ display: "none" }}
              />
            </label>
          </section>

          {restoreBackup && restorePreview && (
            <section className="import-preview restore-preview">
              <div className="import-preview-heading">
                <div>
                  <div className="eyebrow">FULL RESTORE</div>
                  <h2>Предварительный просмотр восстановления</h2>
                  <p>Это полная замена библиотеки данными из резервной копии, а не обычное добавление или объединение.</p>
                </div>
                <button
                  className="small-action"
                  onClick={() => {
                    setRestoreBackup(null);
                    setRestorePreview(null);
                    setRestoreFormat("");
                  }}
                  disabled={restoring}
                >
                  Отменить
                </button>
              </div>

              <div className="import-summary restore-summary">
                <div className="import-summary-card"><span>Всего изменений</span><strong>{restorePreview.summary.total}</strong></div>
                <div className="import-summary-card new"><span>Добавится</span><strong>{restorePreview.summary.added}</strong></div>
                <div className="import-summary-card matched"><span>Обновится</span><strong>{restorePreview.summary.updated}</strong></div>
                <div className="import-summary-card review"><span>Будет удалено</span><strong>{restorePreview.summary.removed}</strong></div>
                <div className="import-summary-card"><span>Без изменений</span><strong>{restorePreview.summary.unchanged}</strong></div>
              </div>

              <div className="restore-collections">
                {([
                  ["Аниме", restorePreview.collections.anime],
                  ["Записи сервисов", restorePreview.collections.sourceEntries],
                  ["Решения конфликтов", restorePreview.collections.conflictResolutions],
                  ["Связи аниме", restorePreview.collections.animeRelations],
                  ["Ожидающие удаления", restorePreview.collections.deletionIntents],
                ] as const).map(([label, counts]) => (
                  <div className="restore-collection-row" key={label}>
                    <strong>{label}</strong>
                    <span>+{counts.added} · обновится {counts.updated} · удалится {counts.removed}</span>
                  </div>
                ))}
              </div>

              {restorePreview.conflicts.length > 0 && (
                <div className="import-safety-note">
                  <strong>Изменения внешних ID: {restorePreview.conflicts.length}</strong>
                  <p>В резервной копии отличаются внешние идентификаторы MAL/AniList. При полном восстановлении будут использованы значения из резервной копии.</p>
                </div>
              )}

              <div className="restore-warning">
                <strong>Внимание: текущая библиотека будет заменена целиком.</strong>
                <p>Записи, которых нет в резервной копии, будут удалены. Перед восстановлением приложение автоматически скачает текущую библиотеку отдельным JSON-файлом. Незавершённые операции синхронизации будут отмечены как прерванные. Ожидающие удаления из резервной копии также будут восстановлены и потребуют подтверждения при следующей синхронизации.</p>
                <p>Файл: {restoreFormat}. После проверки нажми «Восстановить библиотеку» для подтверждения.</p>
              </div>

              <div className="import-actions">
                <button
                  className="secondary-button"
                  onClick={() => {
                    setRestoreBackup(null);
                    setRestorePreview(null);
                    setRestoreFormat("");
                  }}
                  disabled={restoring}
                >
                  Отмена
                </button>
                <button
                  className="add-button restore-confirm-button"
                  onClick={() => void handleConfirmRestore()}
                  disabled={restoring || accountSyncing !== null || metadataEnriching || importing || saving || addingCatalogId !== null}
                >
                  {restoring ? "Восстановление..." : "Восстановить библиотеку"}
                </button>
              </div>
            </section>
          )}

          {importSnapshot && importAnalysis && (
            <section className="import-preview">
              <div className="import-preview-heading">
                <div>
                  <div className="eyebrow">IMPORT CENTER</div>
                  <h2>Предварительный просмотр импорта</h2>
                  <p>
                    {importFormat === "Anixart export"
                      ? "Совпадения по точным ID объединяются автоматически. Похожие названия показаны только как подсказки и объединяются лишь после твоего выбора."
                      : "Новые тайтлы будут добавлены автоматически. Совпадения определяются только по точным ID, а похожие названия не объединяются."}
                  </p>
                </div>

                <button
                  className="small-action"
                  onClick={() => {
                    setImportSnapshot(null);
                    setImportAnalysis(null);
                                 setImportFormat("");
                  }}
                  disabled={importing}
                >
                  Отменить импорт
                </button>
              </div>

              <div className="import-summary">
                <div className="import-summary-card">
                  <span>Всего</span>
                  <strong>{importAnalysis.summary.total}</strong>
                </div>

                <div className="import-summary-card new">
                  <span>Новые</span>
                  <strong>{Math.max(0, importAnalysis.summary.new - (importFormat === "Anixart export" ? manualImportMappingCount : 0))}</strong>
                </div>

                <div className="import-summary-card matched">
                  <span>Совпадения</span>
                  <strong>{importAnalysis.summary.matched + (importFormat === "Anixart export" ? manualImportMappingCount : 0)}</strong>
                </div>

              </div>

              <div className="import-file-info">
                <span>Формат: {importFormat || `JSON v${importSnapshot.schemaVersion}`}</span>
                <span>Записей библиотеки: {importSnapshot.entries.length}</span>
                {importSnapshot.schemaVersion === 4 && <span>Записей источника: {importSnapshot.sourceEntries.length}</span>}
              </div>

              {importFormat === "Anixart export" && Object.keys(importSuggestions).length > 0 && (
                <div className="import-title-suggestions">
                  <strong>Ручное сопоставление похожих названий</strong>
                  <p>Предлагаемые совпадения не применяются автоматически. Выбери правильный тайтл или оставь запись отдельной.</p>
                  {Object.entries(importSuggestions).map(([importedId, suggestions]) => {
                    const imported = importSnapshot.anime.find((anime) => anime.id === importedId);
                    if (!imported) return null;
                    return (
                      <label key={importedId}>
                        <span>{imported.titles.english ?? imported.titles.romaji ?? imported.id}</span>
                        <select
                          value={importManualMappings[importedId] ?? ""}
                          onChange={(event) => setImportManualMappings((previous) => ({
                            ...previous,
                            [importedId]: event.target.value,
                          }))}
                          disabled={importing}
                        >
                          <option value="">Оставить отдельной записью</option>
                          {suggestions.map((suggestion) => (
                            <option
                              key={suggestion.anime.id}
                              value={suggestion.anime.id}
                              disabled={Object.entries(importManualMappings).some(([otherId, targetId]) => otherId !== importedId && targetId === suggestion.anime.id) || importAnalysis.items.some((item) => item.imported.id !== importedId && item.matchedAnime?.id === suggestion.anime.id)}
                            >
                              {suggestion.anime.titles.english ?? suggestion.anime.titles.romaji ?? suggestion.anime.id}
                              {" · совпадение "}{Math.round(suggestion.score * 100)}%
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  })}
                </div>
              )}

              {importIdentityDiagnostics?.provider === "shikimori" && (
                <div className="import-safety-note">
                  <strong>Проверка связей Shikimori ↔ MyAnimeList</strong>
                  <p>
                    MAL ID найдено: {importIdentityDiagnostics.withMyAnimeListId} из {importIdentityDiagnostics.total}.
                    Без MAL ID: {importIdentityDiagnostics.withoutMyAnimeListId}.
                    Совпадений с локальной библиотекой по MAL ID: {importIdentityDiagnostics.matchedInLibrary}.
                  </p>
                  {importIdentityDiagnostics.apiReportedWithMyAnimeListId !== null &&
                    importIdentityDiagnostics.apiReportedWithMyAnimeListId !== importIdentityDiagnostics.withMyAnimeListId && (
                      <p>
                        Внимание: сервер сообщил {importIdentityDiagnostics.apiReportedWithMyAnimeListId} MAL ID, но парсер распознал {importIdentityDiagnostics.withMyAnimeListId}. Проверь формат ответа API.
                      </p>
                    )}
                  {importIdentityDiagnostics.sampleMissingAnimeIds.length > 0 && (
                    <p>Примеры Shikimori ID без MAL ID: {importIdentityDiagnostics.sampleMissingAnimeIds.join(", ")}.</p>
                  )}
                  {importIdentityDiagnostics.sampleUnmatchedTitles.length > 0 && (
                    <p>Примеры MAL ID, которых нет в локальной библиотеке: {importIdentityDiagnostics.sampleUnmatchedTitles.join("; ")}.</p>
                  )}
                  {importIdentityDiagnostics.matchedInLibrary === 0 && (
                    <p>Импорт заблокирован: нет ни одного подтверждённого совпадения с библиотекой. Новые записи не будут добавлены.</p>
                  )}
                </div>
              )}

              {hasDuplicateManualImportTargets && (
                <div className="import-safety-note">
                  <strong>Повторное сопоставление.</strong>
                  <p>Один локальный тайтл выбран для нескольких записей экспорта. Выбери разные цели или оставь лишние записи отдельными.</p>
                </div>
              )}

              <div className="import-safety-note">
                <strong>Готово к импорту.</strong>
                <p>
                  Будут добавлены все новые тайтлы. Уже известные записи объединяются
                  только при совпадении внутреннего или внешнего ID. Похожие названия
                  с разными ID останутся отдельными тайтлами. Существующие записи,
                  которых нет в файле, сохранятся. Перед импортом автоматически
                  скачается резервная копия.
                </p>
              </div>

              <div className="import-actions">
                <button
                  className="secondary-button"
                  onClick={() => {
                    setImportSnapshot(null);
                    setImportAnalysis(null);
                                 setImportFormat("");
                  }}
                  disabled={importing}
                >
                  Отмена
                </button>

                <button
                  className="add-button"
                  onClick={() => void handleConfirmImport()}
                  disabled={
                    importing ||
                    hasDuplicateManualImportTargets ||
                    (importIdentityDiagnostics?.provider === "shikimori" &&
                      importIdentityDiagnostics.matchedInLibrary === 0)
                  }
                >
                  {importing ? "Импорт..." : `Импортировать ${importSnapshot.anime.length} аниме`}
                </button>
              </div>
            </section>
          )}

          <section className="anime-section">
            <div className="section-heading">
              <div>
                <h2>Моя библиотека</h2>
                <p>
                  {loading
                    ? "Загружаем данные..."
                    : `Найдено: ${filteredLibrary.length} из ${library.filter((item) => item.inLibrary).length}`}
                </p>
              </div>
            </div>

            <div className="library-toolbar">
              <button className="secondary-button" onClick={() => setSearchPageOpen(true)}>⌕ Поиск аниме</button>
              <button className="secondary-button" onClick={() => setFiltersOpen((value) => !value)}>
                ⚙ Фильтры {filtersOpen ? "−" : "+"}
              </button>
              <span className="filter-result-count">{filteredLibrary.length} результатов</span>
            </div>

            {library.some((item) => item.anime.externalIds.myanimelist) && (
              <button
                className="secondary-button metadata-refresh-button"
                onClick={() => void runMetadataEnrichment()}
                disabled={metadataEnriching}
              >
                {metadataEnriching ? "Обновляем данные..." : "↻ Обновить данные каталога"}
              </button>
            )}

            {(metadataProgress || metadataEnrichmentError) && (
              <div className="metadata-progress" role="status">
                <div className="metadata-progress-heading">
                  <strong>{metadataEnriching ? "Обогащаем библиотеку" : "Обновление каталожных данных"}</strong>
                  {metadataProgress && <span>{metadataProgress.completed} / {metadataProgress.total}</span>}
                </div>
                {metadataProgress && (
                  <>
                    <progress value={metadataProgress.completed} max={metadataProgress.total || 1} />
                    <p>
                      Источник: {metadataProgress.provider}. Найдено: {metadataProgress.matched}.
                      Не найдено: {metadataProgress.missing}.
                    </p>
                  </>
                )}
                {metadataEnrichmentError && <p className="metadata-progress-error">{metadataEnrichmentError}</p>}
                {!metadataEnriching && metadataEnrichmentError && (
                  <button className="small-action" onClick={() => void runMetadataEnrichment()}>
                    Повторить
                  </button>
                )}
                {!metadataEnriching && !metadataEnrichmentError && metadataProgress && metadataProgress.completed === metadataProgress.total && (
                  <p className="metadata-progress-success">Обогащение завершено. Личные статусы, оценки и прогресс сохранены.</p>
                )}
              </div>
            )}

            {filtersOpen && (
              <div className="library-filters">
                <div className="filter-section">
                  <h3>Год выхода <span title="Диапазон годов выпуска аниме">ⓘ</span></h3>
                  <div className="year-range">
                    <label>От <input type="number" min="1959" max={new Date().getFullYear() + 1} value={filters.yearFrom} onChange={(event) => setFilters((v) => ({ ...v, yearFrom: Math.max(1959, Number(event.target.value) || 1959) }))} /></label>
                    <label>До <input type="number" min="1959" max={new Date().getFullYear() + 1} value={filters.yearTo} onChange={(event) => setFilters((v) => ({ ...v, yearTo: Math.min(new Date().getFullYear() + 1, Math.max(v.yearFrom, Number(event.target.value) || v.yearFrom)) }))} /></label>
                  </div>
                </div>
                <div className="filter-section">
                  <h3>Статус в списке</h3>
                  <div className="filter-options">
                    <label><input type="radio" checked={filters.status === "ALL"} onChange={() => setFilters((v) => ({ ...v, status: "ALL" }))} /> Все</label>
                    {Object.entries(statusLabels).map(([value, label]) => <label key={value}><input type="radio" checked={filters.status === value} onChange={() => setFilters((v) => ({ ...v, status: value as LibraryFilters["status"] }))} /> {label}</label>)}
                  </div>
                </div>
                <div className="filter-section">
                  <h3>Жанры <span title="Нажми повторно: пусто → включить → исключить">ⓘ</span></h3>
                  <p className="filter-hint">Нажимай на жанр, чтобы включить его, исключить или сбросить.</p>
                  <div className="genre-grid">
                    {genres.map((genre) => <button type="button" key={genre} className={`genre-chip ${filters.genres[genre] ?? ""}`} onClick={() => cycleGenre(genre)}>{filters.genres[genre] === "include" ? "＋ " : filters.genres[genre] === "exclude" ? "− " : ""}{genre}</button>)}
                  </div>
                  <label className="filter-check"><input type="checkbox" checked={filters.strictGenres} onChange={(event) => setFilters((v) => ({ ...v, strictGenres: event.target.checked }))} /> Строгое совпадение <span title="Включено: должны совпасть все выбранные жанры. Выключено: достаточно любого выбранного жанра.">ⓘ</span></label>
                </div>
                <div className="filter-section">
                  <h3>Тип</h3><div className="filter-options">
                    {([["TV","Сериал"],["TV_SHORT","Короткий сериал"],["TV_SPECIAL","ТВ-спецвыпуск"],["MOVIE","Фильм"],["SPECIAL","Спешл"],["OVA","OVA"],["ONA","ONA"],["CM","Реклама"],["PV","Промо"],["MUSIC","Музыкальное"]] as const).map(([value,label]) => <label key={value}><input type="checkbox" checked={filters.formats.includes(value)} onChange={() => toggleArrayFilter("formats", value)} /> {label}</label>)}
                  </div>
                </div>
                <div className="filter-section">
                  <h3>Статус выхода <span title="Статус релиза самого аниме, а не твоего просмотра">ⓘ</span></h3><div className="filter-options">
                    {([["ONGOING","Онгоинг"],["ANNOUNCED","Анонс"],["RELEASED","Вышел"]] as const).map(([value,label]) => <label key={value}><input type="checkbox" checked={filters.releaseStatuses.includes(value)} onChange={() => toggleArrayFilter("releaseStatuses", value)} /> {label}</label>)}
                    <label><input type="checkbox" checked={filters.recentOnly} onChange={(event) => setFilters((v) => ({ ...v, recentOnly: event.target.checked }))} /> Недавно <span title="Премьера за последние 6 месяцев">ⓘ</span></label>
                  </div>
                </div>
                <div className="filter-section">
                  <h3>Возрастной рейтинг <span title="G: без ограничений. PG: рекомендуется присутствие родителей. PG-13: не рекомендуется детям до 13 лет. R-17: до 17 лет только со взрослым. R+: просмотр до 17 лет запрещён.">ⓘ</span></h3>
                  <div className="filter-options">{(["G","PG","PG13","R17","R+","RX"] as const).map((value) => <label key={value}><input type="checkbox" checked={filters.ageRatings.includes(value)} onChange={() => toggleArrayFilter("ageRatings", value)} /> {value === "PG13" ? "PG-13" : value === "R17" ? "R-17" : value}</label>)}</div>
                </div>
                <div className="filter-section">
                  <h3>Количество эпизодов <span title="Короткие: до 13. Средние: 14–26. Длинные: 27–100. Очень длинные: более 100.">ⓘ</span></h3>
                  <div className="filter-options">{([["SHORT","Короткие (до 13)"],["MEDIUM","Средние (14–26)"],["LONG","Длинные (27–100)"],["VERY_LONG","Очень длинные (более 100)"]] as const).map(([value,label]) => <label key={value}><input type="checkbox" checked={filters.episodeRanges.includes(value)} onChange={() => toggleArrayFilter("episodeRanges", value)} /> {label}</label>)}</div>
                </div>
                <div className="filter-actions"><button className="cancel-button" onClick={() => setFilters(DEFAULT_LIBRARY_FILTERS)}>Сбросить фильтры</button><button className="add-button" onClick={() => setFiltersOpen(false)}>Применить</button></div>
              </div>
            )}

            {loading ? (
              <div className="empty-state">Загружаем библиотеку...</div>
            ) : filteredLibrary.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon">✦</div>
                <h3>
                  {library.length === 0 || !library.some((item) => item.inLibrary)
                    ? "Твоя библиотека пока пуста"
                    : "Ничего не найдено"}
                </h3>
                <p>
                  {library.length === 0 || !library.some((item) => item.inLibrary)
                    ? "Найди тайтл в каталоге и добавь его в свою библиотеку."
                    : "Попробуй изменить запрос или фильтр."}
                </p>
                {(library.length === 0 || !library.some((item) => item.inLibrary)) && (
                  <button className="add-button" onClick={() => setSearchPageOpen(true)}>Найти аниме</button>
                )}
              </div>
            ) : (
              <div className="anime-list">
                {filteredLibrary.map(({ anime, entry }) => {
                  const title =
                    anime.titles.english ??
                    anime.titles.romaji ??
                    anime.titles.native ??
                    "Без названия";

                  const totalEpisodes = anime.episodes;
                  const progressKnown = entry?.sourceMetadata?.progressKnown !== false;
                  const progress = progressKnown ? entry?.progress ?? 0 : null;

                  const percent =
                    progress !== null && typeof totalEpisodes === "number" && totalEpisodes > 0
                      ? Math.min(100, Math.round((progress / totalEpisodes) * 100))
                      : 0;
                  const releaseStatusLabel = anime.releaseStatus === "ONGOING"
                    ? "Выходит"
                    : anime.releaseStatus === "ANNOUNCED"
                      ? "Анонсировано"
                      : anime.releaseStatus === "RELEASED"
                        ? "Завершено"
                        : null;

                  return (
                    <article className="anime-card" key={anime.id}>
                      <button type="button" className="anime-card-cover-button" onClick={() => openAnimeDetails(anime)} aria-label={`Открыть страницу ${title}`}>
                        <AnimeCover url={anime.posterUrl ?? null} score={anime.averageScore ?? null} />
                      </button>
                      <div className="anime-details">
                        <button type="button" className="anime-title-button" onClick={() => openAnimeDetails(anime)}>{title}</button>
                        <p className="anime-subtitle">{anime.titles.romaji ?? anime.titles.native ?? " "}</p>
                        <div className="anime-catalog-meta">
                          {[anime.format, anime.year, anime.episodes != null ? `${anime.episodes} эп.` : null, ...(anime.genres ?? []).slice(0, 4)].filter(Boolean).join(" · ") || "Дополнительная информация пока недоступна"}
                        </div>
                        <div className="card-quick-actions">
                          <label className="quick-status-control">
                            <span>Статус</span>
                            <select value={entry?.status ?? "PLANNING"} onChange={(event) => {
                              const value = event.target.value;
                              if (value === "__REMOVE_FROM_LIBRARY__") void removeFromLibrary(anime.id);
                              else void updatePersonalEntry(anime.id, { status: value as AnimeStatus });
                            }}>
                              {Object.entries(statusLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                              <option value="__REMOVE_FROM_LIBRARY__">Удалить из списка</option>
                            </select>
                          </label>
                          <label className="quick-progress-control">
                            <span>Эпизоды</span>
                            <select
                              aria-label={`Просмотрено эпизодов: ${title}`}
                              value={entry?.progress ?? 0}
                              onChange={(event) => void updatePersonalEntry(anime.id, { progress: Number(event.target.value) })}
                            >
                              {getProgressOptions(anime.episodes, entry?.progress ?? 0).map((episode) => (
                                <option value={episode} key={episode}>{episode}{anime.episodes ? ` / ${anime.episodes}` : " эп."}</option>
                              ))}
                            </select>
                          </label>
                          {progress !== null && totalEpisodes != null && totalEpisodes > 0 && (
                            <div className="progress-track quick-progress-track">
                              <div className="progress-fill purple" style={{ width: `${percent}%` }} />
                            </div>
                          )}
                          <label className="quick-score-control">
                            <span>Моя оценка</span>
                            <select value={entry?.score ?? ""} onChange={(event) => void updatePersonalEntry(anime.id, { score: event.target.value === "" ? null : Number(event.target.value) })}>
                              <option value="">Не оценено</option>
                              {Array.from({ length: 11 }, (_, index) => index * 10).map((score) => <option value={score} key={score}>{score === 0 ? "0" : score + " / 100"}</option>)}
                            </select>
                          </label>
                          <button type="button" className={entry?.favorite ? "quick-favorite active" : "quick-favorite"} aria-label={entry?.favorite ? "Убрать из избранного" : "Добавить в избранное"} onClick={() => void updatePersonalEntry(anime.id, { favorite: !entry?.favorite })}>{entry?.favorite ? "★" : "☆"}</button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          <footer>
            <span>mido-anime-sync</span>
            <span>Твоя библиотека. Твои правила.</span>
          </footer>
            </>
          )}
        </div>
      </main>

      {searchPageOpen && (
        <div className="search-page">
          <header className="search-page-header">
            <h1>Поиск</h1>
          </header>
          <div className="search-page-content">
            <div className="search-input-wrap">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="10.8" cy="10.8" r="6.8" />
                <path d="m16 16 5 5" />
              </svg>
              <input autoFocus className="search-input" type="search" aria-label="Поиск по моей библиотеке" placeholder="Аниме" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} />
            </div>
            <div className="search-results-heading"><h2>Мои тайтлы</h2><span>{searchResults.length}</span></div>
            {searchQuery.trim().length < 2 ? (
              <div className="catalog-hint">Введи хотя бы 2 символа, чтобы искать среди сохранённых тайтлов и в каталоге AniList.</div>
            ) : searchResults.length === 0 ? (
              <div className="catalog-hint">Сохранённых тайтлов с таким названием не найдено.</div>
            ) : (
              <div className="search-results-list">
                {searchResults.map(({ anime, entry, inLibrary }) => <article className="search-result-card" key={anime.id}>
                  <div className="search-result-poster">{anime.posterUrl ? <img src={anime.posterUrl} alt="" loading="lazy" /> : <span>✦</span>}{anime.averageScore != null && <b className={`poster-score ${anime.averageScore >= 8 ? "excellent" : anime.averageScore >= 7 ? "good" : anime.averageScore >= 5 ? "average" : "poor"}`}>{anime.averageScore.toFixed(1)}</b>}</div>
                  <div className="search-result-details">
                    <button className="detail-title-button" onClick={() => openAnimeDetails(anime)}>{anime.titles.english ?? anime.titles.romaji ?? anime.titles.native ?? "Без названия"}</button>
                    <p>{anime.titles.romaji ?? anime.titles.native ?? ""}</p>
                    <div>{anime.format ?? "Формат не указан"}{anime.year ? ` · ${anime.year}` : ""}{anime.episodes ? ` · ${anime.episodes} эп.` : ""}</div>
                    <small>{(anime.genres ?? []).join(" · ") || "Жанры пока не добавлены"}</small>
                    {entry && <div className="search-personal-data"><span>{statusLabels[entry.status]}</span><span>{entry.progress} эп.</span>{entry.score !== null && <span>Оценка {entry.score}/100</span>}</div>}
                    <label className="quick-membership-control">
                      <span>Список</span>
                      <select value={inLibrary ? (entry?.status ?? "PLANNING") : "__ADD_TO_LIBRARY__"} onChange={(event) => {
                        const value = event.target.value;
                        if (value === "__ADD_TO_LIBRARY__") void restoreToLibrary(anime.id, "PLANNING");
                        else if (!inLibrary) void restoreToLibrary(anime.id, value as AnimeStatus);
                        else if (value === "__REMOVE_FROM_LIBRARY__") void removeFromLibrary(anime.id);
                        else void updatePersonalEntry(anime.id, { status: value as AnimeStatus });
                      }}>
                        {!inLibrary && <option value="__ADD_TO_LIBRARY__">Добавить в список</option>}
                        {Object.entries(statusLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                        {inLibrary && <option value="__REMOVE_FROM_LIBRARY__">Удалить из списка</option>}
                      </select>
                    </label>
                  </div>
                </article>)}
              </div>
            )}

            <div className="catalog-heading-row">
              <div className="search-results-heading"><h2>В каталоге AniList</h2><span>{catalogResults.filter((anime) => !hideAnimeInMyLists || !library.some(({ anime: local, inLibrary }) => inLibrary && (local.id === anime.id || (anime.externalIds.myanimelist != null && local.externalIds.myanimelist === anime.externalIds.myanimelist) || (anime.externalIds.anilist != null && local.externalIds.anilist === anime.externalIds.anilist)))).length}</span></div>
              <label className="catalog-hide-toggle"><input type="checkbox" checked={hideAnimeInMyLists} onChange={(event) => setHideAnimeInMyLists(event.target.checked)} /> Скрыть аниме из моих списков</label>
            </div>
            {catalogLoading && <p className="catalog-hint">Ищем аниме в AniList...</p>}
            {catalogError && <p className="catalog-error" role="alert">{catalogError}</p>}
            {catalogActionMessage && <p className="catalog-success" role="status">{catalogActionMessage}</p>}
            {searchQuery.trim().length >= 2 && !catalogLoading && !catalogError && catalogResults.length === 0 && <p className="catalog-hint">В каталоге AniList ничего не найдено.</p>}
            {catalogResults.length > 0 && (
              <div className="search-results-list">
                {catalogResults
                  .filter((anime) => !hideAnimeInMyLists || !library.some(({ anime: local, inLibrary }) =>
                    inLibrary && (local.id === anime.id ||
                    (anime.externalIds.myanimelist != null && local.externalIds.myanimelist === anime.externalIds.myanimelist) ||
                    (anime.externalIds.anilist != null && local.externalIds.anilist === anime.externalIds.anilist))
                  ))
                  .map((anime) => {
                    const existing = library.find(({ anime: local }) =>
                      local.id === anime.id ||
                      (anime.externalIds.myanimelist != null && local.externalIds.myanimelist === anime.externalIds.myanimelist) ||
                      (anime.externalIds.anilist != null && local.externalIds.anilist === anime.externalIds.anilist)
                    );
                    return <article className="search-result-card" key={anime.id}>
                      <div className="search-result-poster">{anime.posterUrl ? <img src={anime.posterUrl} alt="" loading="lazy" /> : <span>✦</span>}{anime.averageScore != null && <b className={`poster-score ${anime.averageScore >= 8 ? "excellent" : anime.averageScore >= 7 ? "good" : anime.averageScore >= 5 ? "average" : "poor"}`}>{anime.averageScore.toFixed(1)}</b>}</div>
                      <div className="search-result-details">
                        <button className="detail-title-button" onClick={() => openAnimeDetails(anime)}>{anime.titles.english ?? anime.titles.romaji ?? anime.titles.native ?? "Без названия"}</button>
                        <p>{anime.titles.romaji ?? anime.titles.native ?? ""}</p>
                        <div>{anime.format ?? "Формат не указан"}{anime.year ? ` · ${anime.year}` : ""}{anime.episodes ? ` · ${anime.episodes} эп.` : ""}</div>
                        <small>{(anime.genres ?? []).join(" · ")}</small>
                        <button className="catalog-add-button" disabled={addingCatalogId !== null} onClick={() => void addCatalogAnime(anime)}>
                          {addingCatalogId === anime.id ? "Сохраняем..." : pendingWatchEvent ? "＋ Добавить и выбрать для просмотра" : existing?.inLibrary ? "Уже в библиотеке" : existing ? "Добавить в список" : "＋ Добавить в библиотеку"}
                        </button>
                      </div>
                    </article>;
                  })}
              </div>
            )}
            <StreamingCatalogPanel query={searchQuery} onImport={addCatalogAnime} onImportSnapshot={importYummyAnimeSnapshot} locale={appLocale} accountManager={activeStreamingRuntime?.accounts ?? null} />
          </div>
        </div>
      )}

      {selectedAnime && (
        <div className="anime-detail-overlay">
          <section className="anime-detail-page" role="dialog" aria-modal="true" aria-labelledby="anime-detail-title">
            <header className="anime-detail-header">
              <span>Страница аниме</span>
              <button type="button" onClick={() => setSelectedAnime(null)} aria-label="Закрыть страницу аниме">×</button>
            </header>
            {detailsLoading && <p className="catalog-hint">Загружаем подробную информацию...</p>}
            {detailsError && <p className="catalog-error" role="alert">{detailsError}</p>}
            {selectedAnime && (
              <>
                <div className="anime-detail-banner" style={{ backgroundImage: `linear-gradient(90deg, #101016dd 0%, #10101655 100%), url("${animeDetails?.bannerImage ?? selectedAnime.bannerUrl ?? selectedAnime.posterUrl ?? ""}")` }} />
                <div className="anime-detail-main">
                  <img className="anime-detail-poster" src={animeDetails?.anime.posterUrl ?? selectedAnime.posterUrl ?? ""} alt="" />
                  <div className="anime-detail-heading">
                    <h1 id="anime-detail-title">{animeDetails?.anime.titles.english ?? selectedAnime.titles.english ?? selectedAnime.titles.romaji ?? selectedAnime.titles.native ?? "Без названия"}</h1>
                    <p>{animeDetails?.anime.titles.romaji ?? selectedAnime.titles.romaji ?? ""}</p>
                    {(animeDetails?.anime.titles.native ?? selectedAnime.titles.native) && <p>{animeDetails?.anime.titles.native ?? selectedAnime.titles.native}</p>}
                    <div className="anime-detail-tags">
                      <span>{animeDetails?.anime.format ?? selectedAnime.format ?? "Формат не указан"}</span>
                      {(animeDetails?.anime.year ?? selectedAnime.year) && <span>{animeDetails?.anime.year ?? selectedAnime.year}</span>}
                      {(animeDetails?.anime.episodes ?? selectedAnime.episodes) && <span>{animeDetails?.anime.episodes ?? selectedAnime.episodes} эп.</span>}
                      {(animeDetails?.anime.averageScore ?? selectedAnime.averageScore) != null && <strong>★ {(animeDetails?.anime.averageScore ?? selectedAnime.averageScore)!.toFixed(1)}</strong>}
                    </div>
                    <div className="anime-detail-genres">{(animeDetails?.anime.genres ?? selectedAnime.genres ?? []).map((genre) => <span key={genre}>{genre}</span>)}</div>
                  </div>
                </div>
                <div className="anime-detail-personal">
                  <div className="anime-detail-personal-heading">
                    <div>
                      <strong>Моя запись</strong>
                      <span>{selectedLibraryItem?.inLibrary ? `В библиотеке · ${statusLabels[selectedLibraryItem.entry?.status ?? "PLANNING"]}` : selectedLibraryItem?.entry ? `Не в библиотеке · ${statusLabels[selectedLibraryItem.entry.status]}` : "Не в библиотеке"}</span>
                    </div>
                    <label className="quick-status-control">
                      <span>Статус списка</span>
                      <select value={selectedLibraryItem?.inLibrary ? (selectedLibraryItem.entry?.status ?? "PLANNING") : "__ADD_TO_LIBRARY__"} onChange={(event) => {
                        const value = event.target.value;
                        if (value === "__ADD_TO_LIBRARY__") {
                          if (selectedLibraryItem) void restoreToLibrary(selectedLibraryItem.anime.id, "PLANNING");
                          else void addCatalogAnime(selectedAnime, "PLANNING");
                        } else if (!selectedLibraryItem?.inLibrary && value !== "__REMOVE_FROM_LIBRARY__") {
                          if (selectedLibraryItem) void restoreToLibrary(selectedLibraryItem.anime.id, value as AnimeStatus);
                          else void addCatalogAnime(selectedAnime, value as AnimeStatus);
                        } else if (value === "__REMOVE_FROM_LIBRARY__" && selectedLibraryItem) {
                          void removeFromLibrary(selectedLibraryItem.anime.id);
                        } else {
                          void updatePersonalEntry(selectedAnime.id, { status: value as AnimeStatus });
                        }
                      }}>
                        {!selectedLibraryItem?.inLibrary && <option value="__ADD_TO_LIBRARY__">Добавить в список</option>}
                        {Object.entries(statusLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                        {selectedLibraryItem?.inLibrary && <option value="__REMOVE_FROM_LIBRARY__">Удалить из списка</option>}
                      </select>
                    </label>
                  </div>
                  {!selectedLibraryItem && <p className="catalog-hint">Добавь тайтл в библиотеку, чтобы сохранять личный статус, прогресс и оценку.</p>}
                  <div className="anime-detail-personal-controls">
                    <label className="quick-progress-control">
                      <span>Просмотрено эпизодов</span>
                      <select
                        aria-label="Просмотрено эпизодов"
                        disabled={!selectedLibraryItem}
                        value={selectedLibraryItem?.entry?.progress ?? 0}
                        onChange={(event) => void updatePersonalEntry(selectedAnime.id, { progress: Number(event.target.value) })}
                      >
                        {getProgressOptions(selectedAnime.episodes, selectedLibraryItem?.entry?.progress ?? 0).map((episode) => (
                          <option value={episode} key={episode}>{episode}{selectedAnime.episodes ? ` / ${selectedAnime.episodes}` : " эп."}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span>Моя оценка</span>
                      <select disabled={!selectedLibraryItem} value={selectedLibraryItem?.entry?.score ?? ""} onChange={(event) => void updatePersonalEntry(selectedAnime.id, { score: event.target.value === "" ? null : Number(event.target.value) })}>
                        <option value="">Не оценено</option>
                        {Array.from({ length: 11 }, (_, index) => index * 10).map((score) => <option value={score} key={score}>{score} / 100</option>)}
                      </select>
                    </label>
                    <button type="button" disabled={!selectedLibraryItem} className={selectedLibraryItem?.entry?.favorite ? "quick-favorite active" : "quick-favorite"} onClick={() => void updatePersonalEntry(selectedAnime.id, { favorite: !selectedLibraryItem?.entry?.favorite })}>{selectedLibraryItem?.entry?.favorite ? "★ В избранном" : "☆ В избранное"}</button>
                  </div>
                </div>
                <div className="anime-detail-body">
                  <section>
                    <h2>Описание</h2>
                    <p className="anime-detail-description">{animeDetails?.description || selectedAnime.synopsis || "Описание пока отсутствует в подключённых каталогах."}</p>
                  </section>
                  <section className="anime-detail-facts">
                    <h2>Информация</h2>
                    <dl>
                      <div><dt>Статус выхода</dt><dd>{(animeDetails?.anime.releaseStatus ?? selectedAnime.releaseStatus) === "ONGOING" ? "Выходит" : (animeDetails?.anime.releaseStatus ?? selectedAnime.releaseStatus) === "ANNOUNCED" ? "Анонсировано" : (animeDetails?.anime.releaseStatus ?? selectedAnime.releaseStatus) === "RELEASED" ? "Вышло" : "Не указан"}</dd></div>
                      <div><dt>Премьера</dt><dd>{animeDetails?.anime.startDate ?? selectedAnime.startDate ?? "Не указана"}</dd></div>
                      <div><dt>Сезон</dt><dd>{animeDetails?.season ? `${animeDetails.season} ${animeDetails.seasonYear ?? ""}`.trim() : selectedAnime.season ? `${selectedAnime.season} ${selectedAnime.seasonYear ?? ""}`.trim() : "Не указан"}</dd></div>
                      <div><dt>Длительность эпизода</dt><dd>{animeDetails?.duration ? `${animeDetails.duration} мин.` : selectedAnime.durationMinutes ? `${selectedAnime.durationMinutes} мин.` : "Не указана"}</dd></div>
                      <div><dt>Первоисточник</dt><dd>{animeDetails?.source ?? selectedAnime.sourceMaterial ?? "Не указан"}</dd></div>
                      <div><dt>Студия</dt><dd>{animeDetails?.studios.join(", ") || selectedAnime.studios?.map((studio) => studio.name).join(", ") || "Не указана"}</dd></div>
                    </dl>
                  </section>
                  {(animeDetails?.relations?.length ?? 0) > 0 && (
                    <section>
                      <h2>Связанные произведения</h2>
                      <div className="anime-relations-grid">
                        {(animeDetails?.relations ?? []).map(({ relationType, anime }) => (
                          <button type="button" className="anime-relation-card" key={`${relationType}-${anime.id}`} onClick={() => openAnimeDetails(anime)}>
                            {anime.posterUrl ? <img src={anime.posterUrl} alt="" loading="lazy" /> : <span className="anime-relation-placeholder">✦</span>}
                            <span><small>{relationType.replaceAll("_", " ")}</small><strong>{anime.titles.english ?? anime.titles.romaji ?? anime.titles.native ?? "Без названия"}</strong><small>{anime.format ?? "Аниме"}{anime.year ? ` · ${anime.year}` : ""}</small></span>
                          </button>
                        ))}
                      </div>
                    </section>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      )}


    </div>
  );
}

export default App;
