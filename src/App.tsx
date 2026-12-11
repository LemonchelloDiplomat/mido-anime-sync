import { useEffect, useMemo, useRef, useState } from "react";
import { getAnimePosterScore } from "./core/anime-metadata.js";
import { getAppLocale, saveAppLocale, type AppLocale, t } from "./i18n.js";
import type { ChangeEvent, FormEvent } from "react";

import type {
  AnimeIdentity,
  AnimeRelation,
  AnimeListEntry,
  AnimeSnapshot,
  AnimeSnapshotV4,
  AnimeStatus,
  SyncOperation,
  SyncSession,
  SyncDeletionIntent,
  SyncProvider,
  ServiceId,
} from "./core/types.js";

import type { AnimeRepositoryPort } from "./storage/anime-repository-port.js";
import { openAnimeRepository } from "./storage/app-repository-factory.js";
import { resolveLibraryDatabaseName } from "./storage/database-name.js";
import { validateSnapshot } from "./storage/snapshot-validation.js";
import { validateAnimeFullBackup, type AnimeFullBackupV1 } from "./storage/full-backup.js";
import { DEFAULT_LIBRARY_FILTERS, filterLibrary, type LibraryFilters } from "./core/library-filter.js";
import { getAnimeSeasonEvidence } from "./core/matching.js";
import { shareAnimeIdentity } from "./core/anime-identity.js";
import { aniListMetadataProvider, fetchAniListAnimeDetails, getAniListMetadataCandidates, searchAniListAnime, type AniListAnimeDetails } from "./services/anilist.js";
import { parseMyAnimeListXml, readMyAnimeListExport } from "./services/myanimelist-import.js";
import { connectIntegration, disconnectIntegration, getIntegrationStatus, fetchAccountList, updateAccountEntry, deleteAccountEntry, type IntegrationStatus } from "./services/integrations-api.js";
import { parseMyAnimeListApiList } from "./services/myanimelist-account.js";
import { parseAniListAccountList, type AniListScoreFormat } from "./services/anilist-account.js";
import { parseShikimoriAccountList } from "./services/shikimori-account.js";
import { StreamingCatalogPanel } from "./components/StreamingCatalogPanel.js";
import { MetadataEnrichmentPanel } from "./components/MetadataEnrichmentPanel.js";
import { SameWorkReviewPanel } from "./components/SameWorkReviewPanel.js";
import { DuplicateReviewPanel } from "./components/DuplicateReviewPanel.js";
import { StreamingTrackerPanel } from "./components/StreamingTrackerPanel.js";
import { StreamingAccountManagerPanel } from "./components/StreamingAccountManagerPanel.js";
import { DiagnosticsPanel } from "./components/DiagnosticsPanel.js";
import { getTauriNativeInvoke } from "./services/platform/native-platform-adapters.js";
import type { StreamingRuntime } from "./services/platform/streaming-runtime.js";
import type { AnimeGoAccountListResponse } from "./services/platform/web-streaming-account-manager.js";
import { initializeStreamingRuntimeFromHost } from "./services/platform/runtime-bootstrap.js";
import { buildProviderImportBatch } from "./services/provider-import-pipeline.js";
import { providerImportJournal } from "./services/provider-import-journal.js";
import { buildProviderExportPayload, getUnknownProviderExportFields } from "./services/provider-export-pipeline.js";
import { withAccountSyncLock } from "./services/account-sync-lock.js";
import { logDiagnostic, normalizeDiagnosticError } from "./services/diagnostics.js";
import { mergeAnimeGoTitleMetadata, normalizeAnimeGoAccountList, normalizeAnimeGoFetchedAt, type AnimeGoAccountListPayload } from "./services/animego-account-import.js";
import { AnimeGoCatalogProvider } from "./services/animego.js";
import { animeGoProviderWriteQueue, ProviderWriteQueueRunner } from "./services/durable-provider-write-queue.js";
import { commitAnimeGoWrite, listAnimeGoConflicts, reconcileAnimeGoEntry, resolveAnimeGoConflict, saveAnimeGoBaseline, type AnimeGoConflictChoice } from "./services/animego-sync-state.js";
import { parseAnixartBookmarkExport } from "./services/anixart-export-import.js";
import { getYummyAnimeStatus } from "./services/yummyanime-api.js";
import { normalizeAnixartAccountList } from "./services/anixart-account-import.js";
import { migrateStoredAnixartMetadata } from "./services/anixart-metadata-migration.js";
import type { AnixartAccountListSnapshot } from "./services/anixart-mobile-api.js";
import { canAdvanceSyncBaseline, createBidirectionalSyncPlan } from "./core/bidirectional-sync.js";
import { suggestTrackerMatches, type TrackerMatchSuggestion } from "./services/streaming-tracker-sync.js";
import { detectRemoteDeletions } from "./core/safe-deletions.js";
import { executeRemoteDeletions, resolvePendingRemoteDeletionIntents } from "./core/remote-deletion.js";
import { reconcileUnfinishedSyncOperations } from "./core/sync-recovery.js";
import { mergeSharedMetadataIntoProviderMetadata } from "./core/shared-entry-metadata.js";
import { reconcileInterruptedSyncSessions } from "./core/sync-session-recovery.js";
import { mergeAnimeMetadata } from "./core/anime-metadata.js";
import { createDefaultMetadataLookupProviders, createStaticMetadataLookupProvider, discoverExternalIdEnrichment, discoverSharedCatalogueMatches, findAniListMetadataByMalId, findAniListMetadataMatch, validateCatalogueIdentity, type AnimeMetadataLookupProvider } from "./services/anime-metadata-enrichment.js";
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
};

type MetadataEnrichmentProgress = {
  provider: string;
  completed: number;
  total: number;
  matched: number;
  missing: number;
  idsAdded?: number;
  saved?: number;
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

type AnimeForm = {
  progress: string;
  status: AnimeStatus;
  score: string;
  favorite: boolean;
};

const emptyForm: AnimeForm = {
  progress: "0",
  status: "PLANNING",
  score: "",
  favorite: false,
};

const externalIdProviders: Array<{ id: ServiceId; label: string }> = [
  { id: "myanimelist", label: "MyAnimeList" },
  { id: "anilist", label: "AniList" },
  { id: "shikimori", label: "Shikimori" },
  { id: "animego", label: "AnimeGO" },
  { id: "yummyanime", label: "YummyAnime" },
  { id: "anixart", label: "Anixart" },
];

const statusLabels: Record<AnimeStatus, string> = {
  PLANNING: "В планах",
  WATCHING: "Смотрю",
  COMPLETED: "Просмотрено",
  ON_HOLD: "Отложено",
  DROPPED: "Брошено",
  REWATCHING: "Пересматриваю",
};

function AnimeCover({ url, score, onClick, label }: {
  url?: string | null;
  score?: number | null;
  onClick?: () => void;
  label?: string;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  const content = (
    <>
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
    </>
  );

  return onClick ? (
    <button type="button" className="anime-cover anime-cover-button purple" onClick={onClick} aria-label={label ?? "Открыть страницу аниме"}>
      {content}
    </button>
  ) : (
    <div className="anime-cover purple">{content}</div>
  );
}

function createImportTitleSuggestions(
  analysis: ImportPreview,
  localAnime: AnimeIdentity[],
): Record<string, TrackerMatchSuggestion[]> {
  const alreadyMatched = new Set(
    analysis.items
      .filter((item) => item.matchedAnime)
      .map((item) => item.matchedAnime!.id),
  );
  const suggestions: Record<string, TrackerMatchSuggestion[]> = {};

  for (const item of analysis.items) {
    if (item.status !== "new") continue;
    const matches = suggestTrackerMatches(item.imported, localAnime, 5)
      .filter((suggestion) => !alreadyMatched.has(suggestion.anime.id));
    if (matches.length > 0) suggestions[item.imported.id] = matches;
  }

  return suggestions;
}

function App({ streamingRuntime }: { streamingRuntime: StreamingRuntime | null }) {
  const [activeStreamingRuntime, setActiveStreamingRuntime] = useState(streamingRuntime);
  const [runtimeRefreshing, setRuntimeRefreshing] = useState(false);
  const [runtimeRefreshError, setRuntimeRefreshError] = useState("");
  const animeGoQueueRunnerRef = useRef<ProviderWriteQueueRunner | null>(null);
  const [animeGoFailedWriteCount, setAnimeGoFailedWriteCount] = useState(0);

  useEffect(() => {
    const accounts = activeStreamingRuntime?.accounts;
    if (!accounts?.setRating && !accounts?.setProgress && !accounts?.setStatus && !accounts?.deleteFromList) return;
    const runner = new ProviderWriteQueueRunner(animeGoProviderWriteQueue, async (job) => withAccountSyncLock(async () => {
      if (job.provider !== "animego" || !job.titleUrl) throw new Error("This job is not a valid AnimeGO write.");
      if (job.kind === "rating" && typeof job.payload.rating === "number" && accounts.setRating) {
        const result = await accounts.setRating("animego", job.titleUrl, job.payload.rating);
        if (!result.verified) throw new Error("AnimeGO has not confirmed the saved rating yet.");
        await commitAnimeGoWrite(job.externalId, "score", job.payload.rating * 10);
        return;
      }
      if (job.kind === "progress" && typeof job.payload.progress === "number" && accounts.setProgress) {
        const result = await accounts.setProgress("animego", job.titleUrl, job.payload.progress);
        if (!result.verified) throw new Error("AnimeGO has not confirmed the saved episode progress yet.");
        await commitAnimeGoWrite(job.externalId, "progress", job.payload.progress);
        return;
      }
      if (job.kind === "status" && job.payload.status && accounts.setStatus) {
        const result = await accounts.setStatus("animego", job.titleUrl, job.payload.status);
        if (!result.submitted) throw new Error("AnimeGO did not accept the list status request.");
        // The native command confirms that the POST was submitted. Do not
        // advance the three-way baseline until a later full account snapshot
        // actually contains the requested status. If the site ignored the
        // mutation, the unchanged baseline makes the next sync enqueue it again.
        if (result.verified) {
          await commitAnimeGoWrite(job.externalId, "status", job.payload.status);
        }
        return;
      }
      if (job.kind === "delete" && accounts.deleteFromList) {
        const result = await accounts.deleteFromList("animego", job.titleUrl);
        if (!result.verified) throw new Error("AnimeGO has not confirmed the list deletion yet.");
        return;
      }
      throw new Error("This AnimeGO write operation is unavailable in the current runtime.");
    }), (jobs) => {
      setAnimeGoFailedWriteCount(jobs.filter((job) => job.state === "failed").length);
    });
    animeGoQueueRunnerRef.current = runner;
    // Do not flush pending local writes until the first remote snapshot has
    // been reconciled against the persisted baseline. The sync callback starts it.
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
  const [repository, setRepository] = useState<AnimeRepositoryPort | null>(
    null,
  );

  const [library, setLibrary] = useState<LibraryItem[]>([]);
  const [animeRelations, setAnimeRelations] = useState<AnimeRelation[]>([]);
  const [pendingWatchEvent, setPendingWatchEvent] = useState<WatchEvent | null>(null);
  const [pendingAnimeGoImportId, setPendingAnimeGoImportId] = useState("");
  const requestedAnimeGoImports = useRef(new Set<string>());
  const [pendingWatchEventId, setPendingWatchEventId] = useState("");
  const [watchEventTargetId, setWatchEventTargetId] = useState("");
  const [watchEventSaving, setWatchEventSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [backupExporting, setBackupExporting] = useState(false);
  const [backupExportStatus, setBackupExportStatus] = useState("");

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

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<AnimeForm>(emptyForm);
  const [saving, setSaving] = useState(false);

  const [importSnapshot, setImportSnapshot] = useState<AnimeSnapshot | null>(
    null,
  );

  const [importAnalysis, setImportAnalysis] = useState<ImportPreview | null>(
    null,
  );
  const [importSuggestions, setImportSuggestions] = useState<Record<string, TrackerMatchSuggestion[]>>({});
  const [catalogueMatchingId, setCatalogueMatchingId] = useState<string | null>(null);
  const [catalogueMatchTargetId, setCatalogueMatchTargetId] = useState("");
  const [catalogueMatchError, setCatalogueMatchError] = useState("");
  const [importManualMappings, setImportManualMappings] = useState<Record<string, string>>({});

  const [importFormat, setImportFormat] = useState("");
  const [importIdentityDiagnostics, setImportIdentityDiagnostics] = useState<ImportIdentityDiagnostics | null>(null);

  const [importing, setImporting] = useState(false);
  const [restoreBackup, setRestoreBackup] = useState<AnimeSnapshotV4 | AnimeFullBackupV1 | null>(null);
  const [restorePreview, setRestorePreview] = useState<RestorePreview | null>(null);
  const [restoreFormat, setRestoreFormat] = useState("");
  const [restoring, setRestoring] = useState(false);
  const [deletingLibrary, setDeletingLibrary] = useState(false);
  const restoreInProgressRef = useRef(false);
  const restoreFileInputRef = useRef<HTMLInputElement | null>(null);
  const syncInProgressRef = useRef(false);
  const [metadataEnriching, setMetadataEnriching] = useState(false);
  const metadataCancelRequestedRef = useRef(false);
  const [metadataProgress, setMetadataProgress] = useState<MetadataEnrichmentProgress | null>(null);
  const [metadataEnrichmentError, setMetadataEnrichmentError] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dnsProvider, setDnsProvider] = useState<"system" | "cloudflare" | "google">(() => {
    try {
      const saved = window.localStorage.getItem("mido-anime-sync:dns-provider");
      return saved === "cloudflare" || saved === "google" ? saved : "system";
    } catch {
      return "system";
    }
  });
  const [dnsApplyState, setDnsApplyState] = useState<"pending" | "applied" | "error" | "unavailable">("pending");
  const [dnsApplyError, setDnsApplyError] = useState("");
  const [appLocale, setAppLocale] = useState<AppLocale>(() => getAppLocale());
  const [integrationStatus, setIntegrationStatus] = useState<IntegrationStatus | null>(null);
  const [integrationStatusLoading, setIntegrationStatusLoading] = useState(false);
  const [integrationStatusError, setIntegrationStatusError] = useState("");
  const [accountSyncing, setAccountSyncing] = useState<SyncProvider | null>(null);
  const [syncConflictDialog, setSyncConflictDialog] = useState<{
    title: string;
    fields: string;
    resolve: (choice: "l" | "r" | "s") => void;
  } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyOperations, setHistoryOperations] = useState<SyncOperation[]>([]);
  const [historySessionRecords, setHistorySessionRecords] = useState<SyncSession[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [historyProviderFilter, setHistoryProviderFilter] = useState<"all" | SyncProvider>("all");
  const [historyStatusFilter, setHistoryStatusFilter] = useState<"all" | SyncOperation["status"]>("all");

  useEffect(() => {
    try {
      window.localStorage.setItem("mido-anime-sync:dns-provider", dnsProvider);
    } catch {
      // The native setting remains active for this app session if storage is unavailable.
    }

    let invoke: ReturnType<typeof getTauriNativeInvoke>;
    try {
      invoke = getTauriNativeInvoke();
    } catch {
      setDnsApplyState("unavailable");
      setDnsApplyError("");
      return;
    }

    let active = true;
    setDnsApplyState("pending");
    setDnsApplyError("");
    void invoke<string>("network_dns_set", { provider: dnsProvider })
      .then(() => {
        if (active) setDnsApplyState("applied");
      })
      .catch((error: unknown) => {
        if (!active) return;
        setDnsApplyState("error");
        setDnsApplyError(
          error instanceof Error ? error.message
            : typeof error === "string" ? error
              : error && typeof error === "object" && "message" in error
                ? String((error as { message: unknown }).message)
                : "Не удалось применить DNS-сервер."
        );
      });

    return () => { active = false; };
  }, [dnsProvider]);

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
    let openedRepository: AnimeRepositoryPort | null = null;

    async function initialize() {
      try {
        const databaseName = resolveLibraryDatabaseName(
          window.location.search,
          import.meta.env.DEV,
        );

        // The production runtime uses a separate catalog database. The legacy
        // database remains untouched; importing provider lists or adding titles
        // from catalogue search populates the new model.
        const db = await openAnimeRepository(databaseName);

        if (cancelled) {
          db.close();
          return;
        }

        openedRepository = db;
        setRepository(db);

        const [items, relations] = await Promise.all([db.getAll(), db.getAnimeRelations()]);

        if (!cancelled) {
          setLibrary(items);
          setAnimeRelations(relations);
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
          setHistoryOperations(Array.isArray(operations)
            ? operations.filter((operation): operation is SyncOperation =>
                Boolean(operation && typeof operation.id === "string" && operation.id.length > 0))
            : []);
          setHistorySessionRecords(Array.isArray(sessions)
            ? sessions.filter((session): session is SyncSession =>
                Boolean(session && typeof session.sessionId === "string" && session.sessionId.length > 0))
            : []);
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
    if (!searchPageOpen && !selectedAnime) return;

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
      // Keep the local/provider metadata page available even when AniList has
      // no linked ID (for example, Anixart-only titles).
      setAnimeDetails(null);
      setDetailsLoading(false);
      setDetailsError("");
      return;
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
  }, [selectedAnime]);

  function openAnimeDetails(anime: AnimeIdentity) {
    setSelectedAnime(anime);
  }

  // AniList supplies rich catalogue metadata, but its response is not the
  // canonical local record. Preserve the selected record's Mido ID and all
  // already-linked provider IDs when rendering the detail page.
  const selectedDisplayAnime = animeDetails?.anime && selectedAnime
    ? {
        ...animeDetails.anime,
        id: selectedAnime.id,
        externalIds: {
          ...animeDetails.anime.externalIds,
          ...selectedAnime.externalIds,
        },
      }
    : animeDetails?.anime ?? selectedAnime;

  async function addCatalogAnime(anime: AnimeIdentity) {
    if (!repository || addingCatalogId) return;

    setAddingCatalogId(anime.id);
    setCatalogActionMessage("");
    setCatalogError("");

    try {
      const currentItems = await repository.getAll();
      const existing = currentItems.find(({ anime: current }) =>
        shareAnimeIdentity(current, anime)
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

      if (!existing?.entry) {
        const newEntry: AnimeListEntry = {
          animeId: targetId,
          status: "PLANNING",
          progress: 0,
          score: null,
          favorite: false,
          updatedAt: new Date().toISOString(),
          source: "local",
        };
        await repository.saveEntry(newEntry);
      }

      await refreshLibrary();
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
    // Finish any previously interrupted import before applying a newer account snapshot.
    await providerImportJournal.resumeIncomplete(provider, repository, { chunkSize: 50 });
    const currentItems = await repository.getAll();
    const providerRows = snapshot.sourceEntries.length > 0 ? snapshot.sourceEntries : snapshot.entries;
    const animeById = new Map(snapshot.anime.map((anime) => [anime.id, anime]));
    const importRows = providerRows.map((entry) => {
      const anime = animeById.get(entry.animeId);
      if (!anime) throw new Error("Запись сервиса ссылается на отсутствующую карточку: " + entry.animeId);
      return { anime, entry };
    });
    const importBatch = buildProviderImportBatch(
      provider,
      importRows,
      currentItems.map((item) => item.anime),
      snapshot.exportedAt,
    );
    if (importBatch.summary.accepted !== providerRows.length) {
      throw new Error("Импорт остановлен: часть записей не прошла проверку источника или внешнего ID.");
    }
    if (importBatch.warnings.length > 0) {
      await providerImportJournal.saveBatch(importBatch, {
        ...importBatch.snapshot,
        entries: importBatch.snapshot.sourceEntries,
      });
      const details = importBatch.warnings.slice(0, 5).map((warning) =>
        warning.externalId + ": " + warning.message
      ).join("\\n");
      throw new Error(
        "Импорт остановлен до ручной проверки неоднозначных связей, чтобы не создавать дубли.\\n" +
        details +
        (importBatch.warnings.length > 5 ? "\\n…и ещё " + (importBatch.warnings.length - 5) : "")
      );
    }
    const reconciled: AnimeSnapshotV4 = {
      ...importBatch.snapshot,
      entries: importBatch.snapshot.sourceEntries,
    };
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
    await providerImportJournal.applyBatch(importBatch, repository, {
      snapshot: { ...reconciled, sourceEntries, entries: sourceEntries },
      chunkSize: 50,
    });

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
  }

  async function importYummyAnimeSnapshot(snapshot: AnimeSnapshotV4) {
    await importStreamingAccountSnapshot(snapshot, "yummyanime");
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
    window.alert(
      "Импорт AnimeGO завершён. Добавлено или обновлено записей: " +
      normalized.rows.length + ". Пропущено некорректных строк: " + normalized.skipped +
      ". Прогресс и избранное не изменялись.",
    );
  }


  async function importAnixartAccountList(payload: AnixartAccountListSnapshot) {
    const normalized = normalizeAnixartAccountList(payload);
    await importStreamingAccountSnapshot(normalized.snapshot, "anixart");
    const importedCount = normalized.snapshot.anime.length;
    window.alert(
      "Импорт Anixart завершён.\n" +
      "Записей обработано: " + importedCount + ".\n" +
      "Пропущено некорректных записей: " + normalized.skipped + ".\n" +
      "Статусы и доступные личные оценки импортированы. Прогресс не изменялся.",
    );
  }

  async function importAnimeGoAccountLists(
    payload: AnimeGoAccountListResponse,
    options: { silent?: boolean; enrichMetadata?: boolean; reconcile?: boolean } = {},
    reportProgress?: (progress: { stage: "normalizing" | "enriching" | "saving"; completed?: number; total?: number; message: string }) => void,
  ) {
    reportProgress?.({ stage: "normalizing", completed: 0, total: payload.items.length, message: "Разбираем полученный список AnimeGO..." });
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
    reportProgress?.({
      stage: "normalizing",
      completed: payload.items.length,
      total: payload.items.length,
      message: "Список разобран: " + uniqueRows.length + " уникальных записей, пропущено: " + skipped + ".",
    });

    const localItems = repository ? await repository.getAll() : [];
    const localByAnimeGoId = new Map(
      localItems
        .filter((item) => item.anime.externalIds.animego)
        .map((item) => [item.anime.externalIds.animego!, item]),
    );
    const outboundChanges: Array<{ externalId: string; titleUrl: string; field: "status" | "progress" | "score"; value: unknown; entry: AnimeListEntry }> = [];
    const baselineUpdates: Awaited<ReturnType<typeof reconcileAnimeGoEntry>>["baseline"][] = [];
    let detectedConflicts = 0;
    for (const row of uniqueRows) {
      const externalId = row.anime.externalIds.animego;
      if (!externalId) continue;
      const localItem = localByAnimeGoId.get(externalId);
      const titleUrl = row.anime.providerMetadata?.animego?.titleUrl ?? localItem?.anime.providerMetadata?.animego?.titleUrl;
      if (!options.reconcile) continue;
      // Compare against the user's current library entry, not the persisted
      // AnimeGO source entry. The latter is the last imported remote snapshot
      // and therefore cannot reveal edits made locally since that snapshot.
      const localEntry = localItem?.entry;
      const localValues = localEntry ? {
        status: localEntry.status,
        progress: localEntry.progress,
        score: localEntry.score,
      } : null;
      const remoteValues = {
        status: row.entry.status,
        progress: row.entry.progress,
        score: row.entry.score,
      };
      const result = await reconcileAnimeGoEntry({
        externalId,
        animeId: localItem?.anime.id ?? row.anime.id,
        title: row.anime.titles.english ?? row.anime.titles.romaji ?? row.anime.id,
        titleUrl: typeof titleUrl === "string" ? titleUrl : "",
        local: localValues,
        remote: remoteValues,
        updatedAt: row.entry.updatedAt,
      });
      detectedConflicts += result.conflicts.length;
      baselineUpdates.push(result.baseline);
      row.entry.status = result.values.status;
      row.entry.progress = result.values.progress;
      row.entry.score = result.values.score;
      for (const field of result.outbound) {
        if (typeof titleUrl === "string" && titleUrl) {
          outboundChanges.push({
            externalId,
            titleUrl,
            field,
            value: localValues?.[field],
            entry: localEntry!,
          });
        }
      }
    }
    const itemByAnimeId = new Map(
      payload.items
        .filter((item) => item.animeId)
        .map((item) => [item.animeId!, item]),
    );
    const metadataTargets = options.enrichMetadata === false ? [] : uniqueRows.flatMap((row) => {
      const externalId = row.anime.externalIds.animego;
      const slug = externalId ? itemByAnimeId.get(externalId)?.animeSlug : undefined;
      const identity = (externalId ? localByAnimeGoId.get(externalId)?.anime : undefined) ?? row.anime;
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
      reportProgress?.({ stage: "enriching", completed: 0, total: metadataTargets.length, message: "Заполняем недостающие метаданные карточек..." });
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
          reportProgress?.({
            stage: "enriching",
            completed: metadataCompleted,
            total: metadataTargets.length,
            message: "Метаданные: " + metadataMatched + " получено, " + metadataFailed + " ошибок.",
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

    reportProgress?.({ stage: "saving", completed: 0, total: uniqueRows.length, message: "Сохраняем записи в локальную библиотеку..." });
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
    reportProgress?.({ stage: "saving", completed: uniqueRows.length, total: uniqueRows.length, message: "Локальная библиотека обновлена." });
    for (const baseline of baselineUpdates) await saveAnimeGoBaseline(baseline);
    for (const change of outboundChanges) {
      const exportable = buildProviderExportPayload("animego", change.externalId, change.entry);
      if (change.field === "status" && exportable.fields.status) {
        await animeGoProviderWriteQueue.enqueue({ provider: "animego", kind: "status", externalId: change.externalId, titleUrl: change.titleUrl, payload: { status: exportable.fields.status } });
      } else if (change.field === "progress" && typeof exportable.fields.progress === "number") {
        await animeGoProviderWriteQueue.enqueue({ provider: "animego", kind: "progress", externalId: change.externalId, titleUrl: change.titleUrl, payload: { progress: exportable.fields.progress } });
      } else if (change.field === "score" && typeof exportable.fields.score === "number" && exportable.fields.score > 0) {
        await animeGoProviderWriteQueue.enqueue({ provider: "animego", kind: "rating", externalId: change.externalId, titleUrl: change.titleUrl, payload: { rating: Math.max(1, Math.min(10, Math.round(exportable.fields.score / 10))) } });
      }
    }
    if (outboundChanges.length) await animeGoQueueRunnerRef.current?.wake();
    const progressCount = uniqueRows.filter((row) => row.entry.sourceMetadata?.progressKnown === true).length;
    const scoreCount = uniqueRows.filter((row) => row.entry.sourceMetadata?.scoreKnown === true).length;
    if (!options.silent) window.alert(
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
    return { imported: uniqueRows.length, skipped, metadataMatched, metadataFailed, conflicts: detectedConflicts, queued: outboundChanges.length };
  }

  async function prepareAnixartExportImport(file: File): Promise<{ imported: number; skipped: number }> {
    if (!repository) throw new Error("Локальная библиотека ещё не готова.");
    if (file.size > 25 * 1024 * 1024) throw new Error("Файл Anixart слишком большой. Максимум 25 МБ.");
    const result = parseAnixartBookmarkExport(await file.text(), file.name);
    const localAnime = library.map((item) => item.anime);
    const analysis = createImportPreview(result.snapshot.anime, localAnime);
    const suggestions = createImportTitleSuggestions(analysis, localAnime);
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
    const [items, relations] = await Promise.all([repository.getAll(), repository.getAnimeRelations()]);
    setLibrary(items);
    setAnimeRelations(relations);
  }

  async function runCatalogueMatchForImport(imported: AnimeIdentity) {
    if (catalogueMatchingId) return;
    const localAnime = library.map((item) => item.anime);
    setCatalogueMatchingId(imported.id);
    setCatalogueMatchError("");
    try {
      const matches = await discoverSharedCatalogueMatches(
        imported,
        localAnime,
        createDefaultMetadataLookupProviders(),
        { limit: 5, candidateLimit: 5 },
      );
      if (matches.length === 0) {
        setCatalogueMatchError("Общие связи в AniList, MAL или Shikimori не найдены. Запись не изменена.");
        return;
      }
      setImportSuggestions((previous) => {
        const existing = previous[imported.id] ?? [];
        const merged = new Map(existing.map((item) => [item.anime.id, item]));
        for (const match of matches) {
          const current = merged.get(match.anime.id);
          if (!current || current.score < match.score / 100) {
            merged.set(match.anime.id, { anime: match.anime, score: match.score / 100, matchKind: "similar-title", warnings: [] });
          }
        }
        return { ...previous, [imported.id]: [...merged.values()].sort((x, y) => y.score - x.score) };
      });
    } catch (error) {
      setCatalogueMatchError(error instanceof Error ? error.message : "Не удалось проверить каталожные связи.");
    } finally {
      setCatalogueMatchingId(null);
    }
  }

  async function runMetadataEnrichment() {
    if (!repository || metadataEnriching) return;
    const db = repository;
    setMetadataEnriching(true);
    metadataCancelRequestedRef.current = false;
    setMetadataEnrichmentError("");

    try {
      const currentItems = await db.getAll();
      // Only core fields determine whether a record needs another metadata pass.
      // Tags, studios, producers, season/date precision and duration are optional
      // and may legitimately be absent from every catalogue.
      const needsMetadata = (anime: AnimeIdentity) =>
        anime.year == null ||
        !anime.format || anime.format === "UNKNOWN" ||
        anime.episodes == null ||
        !anime.synopsis?.trim() ||
        !(anime.genres?.length) ||
        !anime.posterUrl;

      const providerErrors: string[] = [];
      const additionalProviders: AnimeMetadataLookupProvider[] = [];
      const excludedProviders: ServiceId[] = [];

      try {
        const yummyStatus = await getYummyAnimeStatus();
        if (!yummyStatus.configured) excludedProviders.push("yummyanime");
      } catch (error) {
        excludedProviders.push("yummyanime");
        providerErrors.push("YummyAnime: " + (error instanceof Error ? error.message : "не удалось проверить доступность каталога"));
      }

      // Anixart currently exposes a supported personal-list API, not a public
      // catalogue search. Use that read-only list as an ID index when connected.
      try {
        const accounts = activeStreamingRuntime?.accounts;
        if (accounts?.hasAdapter("anixart") && accounts.fetchList) {
          const status = await accounts.restore("anixart");
          if (status.connected) {
            const snapshot = await accounts.fetchList("anixart") as AnixartAccountListSnapshot;
            const normalized = normalizeAnixartAccountList(snapshot);
            additionalProviders.push(createStaticMetadataLookupProvider("anixart", normalized.snapshot.anime));
          }
        }
      } catch (error) {
        providerErrors.push("Anixart: " + (error instanceof Error ? error.message : "не удалось прочитать список аккаунта"));
      }

      const lookupProviders = createDefaultMetadataLookupProviders(additionalProviders, excludedProviders);
      const providerNames: Partial<Record<ServiceId, string>> = {
        anilist: "AniList", myanimelist: "MAL", shikimori: "Shikimori",
        animego: "AnimeGO", yummyanime: "YummyAnime", anixart: "Anixart",
      };
      const providerLabel = lookupProviders.map((provider) => providerNames[provider.service] ?? provider.service).join(" + ");
      const searchableProviderIds = lookupProviders.map((provider) => provider.service);
      const candidates = currentItems.map((item) => item.anime).filter((anime) =>
        needsMetadata(anime) || searchableProviderIds.some((service) => !anime.externalIds[service]?.trim()),
      );

      if (candidates.length === 0) {
        setMetadataProgress({ provider: "Все каталоги", completed: 0, total: 0, matched: 0, missing: 0 });
        await refreshLibrary();
        if (providerErrors.length) setMetadataEnrichmentError(providerErrors.join(" | "));
        return;
      }

      setMetadataProgress({ provider: providerLabel || "Все доступные каталоги", completed: 0, total: candidates.length, matched: 0, missing: 0, saved: 0 });
      const metadataByAnimeId = new Map<string, AnimeIdentity>();
      const originalByCandidateId = new Map(candidates.map((anime) => [anime.id, anime]));
      const externalIdOwners = new Map<string, string>();
      const persistedAnimeIds = new Set<string>();
      for (const item of currentItems) {
        for (const [service, externalId] of Object.entries(item.anime.externalIds)) {
          if (!externalId?.trim()) continue;
          const key = service + ":" + externalId.trim();
          const previousOwner = externalIdOwners.get(key);
          externalIdOwners.set(key, previousOwner && previousOwner !== item.anime.id ? "__conflict__" : item.anime.id);
        }
      }
      const persistProviderMetadata = async (
        original: AnimeIdentity,
        providerIdentity: AnimeIdentity,
        provider: ServiceId,
        externalId: string,
      ): Promise<boolean> => {
        const normalizedExternalId = externalId.trim();
        if (!normalizedExternalId || !validateCatalogueIdentity(original, providerIdentity, Boolean(original.externalIds.shikimori || provider === "shikimori" || providerIdentity.externalIds.shikimori))) {
          providerErrors.push(provider + " / " + (original.titles.english ?? original.titles.romaji ?? original.id) +
            ": карточка каталога не прошла проверку идентичности; метаданные не сохранены.");
          return false;
        }
        const suppliedIds = { ...providerIdentity.externalIds, [provider]: normalizedExternalId };
        const conflict = Object.entries(suppliedIds).find(([service, value]) => {
          if (!value?.trim()) return false;
          const normalizedId = value.trim();
          if (original.externalIds[service as ServiceId]?.trim() === normalizedId) return false;
          const owner = externalIdOwners.get(service + ":" + normalizedId);
          return Boolean(owner && owner !== original.id);
        });
        if (conflict) {
          providerErrors.push("Внешний ID " + conflict[0] + ":" + conflict[1] +
            " уже принадлежит другой локальной карточке; обновление этой записи пропущено.");
          return false;
        }

        const normalizedPayload: AnimeIdentity = {
          ...structuredClone(providerIdentity),
          externalIds: suppliedIds,
        };
        if (db.enrichAnimeMetadata) {
          await db.enrichAnimeMetadata(original.id, normalizedPayload, provider, normalizedExternalId, new Date().toISOString());
        } else {
          // Production remains on the legacy v10 repository until the explicit
          // migration gate. Keep its existing behavior without pretending that
          // it stores field-level provenance.
          const current = metadataByAnimeId.get(original.id) ?? original;
          const enriched = mergeAnimeMetadata(current, normalizedPayload, { preferIncoming: false });
          if (JSON.stringify(enriched) !== JSON.stringify(current)) {
            await db.updateAnimeMetadata(original.id, enriched);
          }
        }
        const current = metadataByAnimeId.get(original.id) ?? original;
        const merged = mergeAnimeMetadata(current, normalizedPayload, { preferIncoming: false });
        metadataByAnimeId.set(original.id, merged);
        persistedAnimeIds.add(original.id);
        setMetadataProgress((previous) => previous
          ? { ...previous, saved: persistedAnimeIds.size }
          : previous);
        for (const [service, value] of Object.entries(suppliedIds)) {
          if (value?.trim()) externalIdOwners.set(service + ":" + value.trim(), original.id);
        }
        return true;
      };
      const persistDiscoveredExternalIds = async (original: AnimeIdentity, enriched: AnimeIdentity): Promise<boolean> => {
        const additions: Partial<Record<ServiceId, string>> = {};
        for (const service of Object.keys(enriched.externalIds) as ServiceId[]) {
          const value = enriched.externalIds[service]?.trim();
          if (!value || original.externalIds[service]?.trim() === value) continue;
          const owner = externalIdOwners.get(service + ":" + value);
          if (owner && owner !== original.id) {
            providerErrors.push("Внешний ID " + service + ":" + value +
              " уже принадлежит другой локальной карточке; связь не сохранена.");
            return false;
          }
          additions[service] = value;
        }
        if (Object.keys(additions).length) await db.updateAnimeExternalIds(original.id, additions);
        for (const [service, value] of Object.entries(additions)) {
          if (value?.trim()) externalIdOwners.set(service + ":" + value.trim(), original.id);
        }
        return true;
      };
      const aniListResolved = new Set<string>();
      let aniListUnavailable = false;
      const unavailableLookupProviders = new Set<ServiceId>();

      // Resolve existing AniList IDs individually; a stale or mismatched ID
      // becomes a per-record diagnostic, never a reason to abort the whole run.
      for (let index = 0; index < candidates.length; index += 1) {
        if (metadataCancelRequestedRef.current) break;
        const anime = candidates[index]!;
        const anilistId = anime.externalIds.anilist?.trim();
        if (aniListUnavailable) break;
        // Existing AniList IDs need no detail request when core metadata is
        // already complete. Missing IDs are handled by the batched lookup below.
        if (!needsMetadata(anime) || !anilistId || !/^\d+$/.test(anilistId) || !Number.isSafeInteger(Number(anilistId)) || Number(anilistId) <= 0) continue;
        try {
          const details = await fetchAniListAnimeDetails(Number(anilistId));
          if (details.anime.externalIds.anilist !== anilistId) throw new Error("AniList вернул другой ID вместо запрошенного.");
          if (!validateCatalogueIdentity(anime, details.anime, Boolean(anime.externalIds.shikimori))) {
            throw new Error("ID существует, но карточка не прошла проверку названия, сезона и формата.");
          }
          if (await persistProviderMetadata(anime, details.anime, "anilist", anilistId)) aniListResolved.add(anime.id);
        } catch (error) {
          const message = error instanceof Error ? error.message : "ошибка запроса";
          providerErrors.push("AniList ID " + anilistId + ": " + message);
          if (/HTTP (?:400|429|500|502|503|504)|temporarily unavailable|Failed to fetch/i.test(message)) {
            aniListUnavailable = true;
          }
        }
      }

      // Batch-resolve MAL IDs. Each returned AniList record must also pass
      // local identity validation before it is allowed to enrich the library.
      try {
        if (!aniListUnavailable && !metadataCancelRequestedRef.current) await aniListMetadataProvider.enrich(candidates.filter((anime) =>
          !aniListResolved.has(anime.id) && !anime.externalIds.anilist?.trim()), {
          onBatch: async (batch) => {
            if (metadataCancelRequestedRef.current) throw new DOMException("Остановлено пользователем.", "AbortError");
            for (const item of batch.matches) {
              const original = originalByCandidateId.get(item.animeId);
              if (!original || !validateCatalogueIdentity(original, item.metadata, Boolean(original.externalIds.shikimori))) {
                providerErrors.push("MAL ID для " + item.animeId + ": AniList вернул запись, не прошедшую проверку идентичности; пропущено.");
                continue;
              }
              if (await persistProviderMetadata(original, item.metadata, "anilist", item.metadata.externalIds.anilist ?? "")) aniListResolved.add(item.animeId);
            }
          },
        });
      } catch (error) {
        providerErrors.push("AniList MAL batch: " + (error instanceof Error ? error.message : "ошибка пакетного запроса"));
        aniListUnavailable = true;
      }

      // Title search is the fallback for every record not resolved by a verified ID.
      for (const anime of candidates) {
        if (metadataCancelRequestedRef.current || aniListUnavailable) break;
        if (aniListResolved.has(anime.id) || !needsMetadata(anime) || anime.externalIds.anilist?.trim()) continue;
        try {
          const current = metadataByAnimeId.get(anime.id) ?? anime;
          const result = await findAniListMetadataMatch(current);
          if (result) {
            if (await persistProviderMetadata(anime, result.providerMetadata, "anilist", result.providerMetadata.externalIds.anilist ?? "")) aniListResolved.add(anime.id);
          }
        } catch (error) {
          providerErrors.push("AniList title search (" + (anime.titles.english ?? anime.titles.romaji ?? anime.titles.native ?? anime.id) + "): " +
            (error instanceof Error ? error.message : "ошибка каталога"));
          aniListUnavailable = true;
        }
      }

      if (aniListUnavailable) unavailableLookupProviders.add("anilist");

      for (const [localId, enriched] of metadataByAnimeId) {
        for (const [service, externalId] of Object.entries(enriched.externalIds)) {
          if (!externalId?.trim()) continue;
          const key = service + ":" + externalId.trim();
          const previousOwner = externalIdOwners.get(key);
          externalIdOwners.set(key, previousOwner && previousOwner !== localId ? "__conflict__" : localId);
        }
      }

      let matched = 0;
      let missing = 0;
      let idsAdded = 0;

      for (let index = 0; index < candidates.length; index += 1) {
        if (metadataCancelRequestedRef.current) break;
        const original = candidates[index]!;
        let working = metadataByAnimeId.get(original.id) ?? original;
        try {
          const activeLookupProviders = lookupProviders.filter((provider) => !unavailableLookupProviders.has(provider.service));
          const report = await discoverExternalIdEnrichment(
            working, activeLookupProviders, "",
            { onlyMissingIds: true, maxQueries: 2, stopAfterStrongMatch: true },
          );
          for (const issue of report.errors) {
            providerErrors.push(issue.provider + " / " + (original.titles.english ?? original.titles.romaji ?? original.id) + ": " + issue.message);
            unavailableLookupProviders.add(issue.provider);
          }

          for (const candidate of report.candidates.filter((item) => item.status === "suggested")) {
            const proposedIds = Object.entries(candidate.anime.externalIds)
              .filter((entry): entry is [ServiceId, string] => Boolean(entry[1]?.trim()));
            const conflictingLocalId = proposedIds.find(([service, externalId]) => {
              const existingId = working.externalIds[service]?.trim();
              if (existingId && existingId !== externalId) return true;
              const owner = externalIdOwners.get(service + ":" + externalId);
              return Boolean(owner && owner !== original.id);
            });
            if (conflictingLocalId) {
              providerErrors.push(candidate.provider + " ID " + candidate.externalId +
                ": конфликт с другой локальной карточкой или уже сохранённым ID; пропущено.");
              continue;
            }
            if (await persistProviderMetadata(original, candidate.anime, candidate.provider, candidate.externalId)) {
              working = mergeAnimeMetadata(working, candidate.anime, { preferIncoming: false });
            }
          }

          // A Shikimori/YummyAnime match may reveal a MAL ID not present locally.
          // Resolve it to AniList only after the exact MAL result passes identity checks.
          if (!working.externalIds.anilist && working.externalIds.myanimelist) {
            const resolved = await findAniListMetadataByMalId(working);
            if (resolved) {
              const conflictingResolvedId = Object.entries(resolved.metadata.externalIds).find(([service, externalId]) => {
                if (!externalId?.trim()) return false;
                const owner = externalIdOwners.get(service + ":" + externalId.trim());
                return Boolean(owner && owner !== original.id);
              });
              if (conflictingResolvedId) {
                providerErrors.push("AniList ID " + resolved.metadata.externalIds.anilist +
                  ": ID уже связан с другой локальной карточкой; пропущено.");
              } else {
                if (await persistProviderMetadata(original, resolved.providerMetadata, "anilist", resolved.providerMetadata.externalIds.anilist ?? "")) {
                  working = mergeAnimeMetadata(working, resolved.metadata, { preferIncoming: false });
                }
              }
            }
          }
        } catch (error) {
          providerErrors.push((original.titles.english ?? original.titles.romaji ?? original.id) + ": " +
            (error instanceof Error ? error.message : "ошибка поиска внешних ID"));
        }

        const newlyDiscoveredIds = (Object.keys(working.externalIds) as ServiceId[])
          .filter((service) => !original.externalIds[service]?.trim() && working.externalIds[service]?.trim()).length;
        if (JSON.stringify(working) !== JSON.stringify(original)) {
          if (await persistDiscoveredExternalIds(original, working)) {
            matched += 1;
            idsAdded += newlyDiscoveredIds;
            if (newlyDiscoveredIds > 0) persistedAnimeIds.add(original.id);
          } else {
            missing += 1;
          }
        } else {
          missing += 1;
        }
        setMetadataProgress({
          provider: providerLabel || "Все доступные каталоги",
          completed: index + 1, total: candidates.length, matched, missing, idsAdded,
        });
      }

      // Every completed record is persisted immediately. An interrupted run
      // therefore keeps its completed work without touching watch state.
      await refreshLibrary();
      if (metadataCancelRequestedRef.current) {
        setMetadataEnrichmentError("Обновление остановлено. Все уже обработанные карточки сохранены; можно продолжить позже.");
        return;
      }

      if (providerErrors.length > 0) {
        const summary = [
          "Обновлено карточек: " + matched + " из " + candidates.length + ".",
          "Добавлено внешних ID: " + idsAdded + ".",
          "Без подтверждённых изменений: " + missing + ".",
          providerErrors.length ? "Диагностика: " + providerErrors.slice(0, 6).join(" | ") : "",
        ].filter(Boolean).join(" ");
        setMetadataEnrichmentError(summary);
      }
    } catch (err) {
      setMetadataEnrichmentError(err instanceof Error ? err.message : "Не удалось обновить данные каталога.");
      await refreshLibrary();
    } finally {
      setMetadataEnriching(false);
    }
  }

  async function downloadSnapshot(snapshot: AnimeSnapshot | AnimeFullBackupV1): Promise<string | null> {
    const json = JSON.stringify(snapshot, null, 2);
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const fileName = `midahoshi-backup-${timestamp}.json`;
    const host = window as Window & {
      __TAURI__?: {
        core?: {
          invoke?: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
        };
      };
    };
    const invoke = host.__TAURI__?.core?.invoke;

    // Native Save dialog avoids WebView downloads losing the user gesture
    // after the asynchronous IndexedDB snapshot has been collected.
    if (invoke) {
      return invoke<string | null>("backup_save_json", { fileName, contents: json });
    }

    // Browser fallback for web builds and local development.
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    return "browser-download";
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
    if (!repository || backupExporting) return;

    setBackupExporting(true);
    setBackupExportStatus("");
    try {
      const snapshot = repository.fullBackupSnapshot
        ? await repository.fullBackupSnapshot()
        : await repository.snapshot();
      const result = await downloadSnapshot(snapshot);
      setError("");
      setBackupExportStatus(
        result === null
          ? "Сохранение резервной копии отменено."
          : result === "browser-download"
            ? "Резервная копия подготовлена для скачивания."
            : "Резервная копия сохранена: " + result,
      );
    } catch (err) {
      setBackupExportStatus("");
      const message = err instanceof Error
        ? err.message
        : typeof err === "string"
          ? err
          : err && typeof err === "object" && "message" in err
            ? String((err as { message?: unknown }).message ?? "")
            : String(err ?? "");
      setError(message || "Не удалось создать резервную копию.");
    } finally {
      setBackupExporting(false);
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
      setImportSuggestions(createImportTitleSuggestions(
        analysis,
        library.map((item) => item.anime),
      ));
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
      const isFullBackup = parsed !== null && typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        (parsed as { format?: unknown }).format === "mido-anime-sync-full-backup";
      let validated: AnimeSnapshotV4 | AnimeFullBackupV1;
      let librarySnapshot: AnimeSnapshotV4;
      let formatLabel: string;
      if (isFullBackup) {
        const fullBackup = validateAnimeFullBackup(parsed);
        validated = fullBackup;
        librarySnapshot = fullBackup.library;
        formatLabel = `Полная копия v${fullBackup.version}`;
      } else {
        const libraryBackup = validateSnapshot(parsed);
        validated = libraryBackup;
        librarySnapshot = libraryBackup;
        formatLabel = `Библиотека JSON v${libraryBackup.schemaVersion}`;
      }
      const current = await repository.snapshot();
      const preview = createRestorePreview(librarySnapshot, current);

      setRestoreBackup(validated);
      setRestorePreview(preview);
      setRestoreFormat(formatLabel);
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
      const backupLibrary = "library" in restoreBackup ? restoreBackup.library : restoreBackup;
      const freshPreview = createRestorePreview(backupLibrary, current);
      if (JSON.stringify(freshPreview) !== JSON.stringify(restorePreview)) {
        setRestorePreview(freshPreview);
        throw new Error("Библиотека изменилась после предварительного просмотра. Проверь обновлённые изменения и подтверди восстановление ещё раз.");
      }

      // Download a complete safety copy before replacing any local data.
      const safetyBackup = repository.fullBackupSnapshot
        ? await repository.fullBackupSnapshot()
        : current;
      const safetyBackupResult = await downloadSnapshot(safetyBackup);
      if (safetyBackupResult === null) {
        throw new Error("Восстановление отменено: сначала сохрани резервную копию текущих данных.");
      }
      if ("library" in restoreBackup) {
        if (!repository.restoreFullBackup) {
          throw new Error("Эта версия хранилища не поддерживает восстановление полной резервной копии.");
        }
        await repository.restoreFullBackup(restoreBackup);
      } else {
        await repository.restoreSnapshot(restoreBackup);
      }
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

  async function handleClearLocalLibrary() {
    if (!repository || deletingLibrary) return;
    const activeRepository = repository;
    if (syncInProgressRef.current || accountSyncing || restoreInProgressRef.current || metadataEnriching || importing || restoring || saving || addingCatalogId) {
      setError("Сначала дождись завершения всех операций с библиотекой и синхронизации.");
      return;
    }

    const count = library.length;
    const confirmed = window.confirm(
      `Очистить личную библиотеку? Будут удалены личные статусы, прогресс, оценки и избранное для ${count} тайтлов. Общий каталог, метаданные, внешние ID и снимки данных подключённых сервисов останутся на месте. Для связанных записей сервисов будут сохранены запросы на удаление. Перед очисткой приложение скачает резервную копию.`,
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
      const backup = activeRepository.fullBackupSnapshot
        ? await activeRepository.fullBackupSnapshot()
        : await activeRepository.snapshot();
      const backupResult = await downloadSnapshot(backup);
      if (backupResult === null) {
        throw new Error("Очистка отменена: резервная копия не была сохранена.");
      }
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
      window.alert("Личная библиотека очищена. Каталог и снимки сервисов сохранены. Запросы на удаление поставлены в очередь: MAL, AniList, Shikimori и AnimeGO обрабатываются при следующей синхронизации. Для YummyAnime и Anixart автоматическое удаление пока не реализовано.");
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
      setImportSuggestions(createImportTitleSuggestions(
        analysis,
        currentLibrary.map((item) => item.anime),
      ));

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
      await logDiagnostic({ level: "INFO", category: getProviderLabel(provider), operation: "account-sync", message: "Запуск двусторонней синхронизации.", details: { sessionId, recoverInterruptedSessions } });
      await logDiagnostic({ level: "DEBUG", category: getProviderLabel(provider), operation: "fetch-account-list", message: "Получаем удалённый снимок списка." });
      const payload = await fetchAccountList(provider);
      const fetchedRemoteSnapshot = provider === "mal"
        ? parseMyAnimeListApiList(payload.data)
        : provider === "anilist"
          ? parseAniListAccountList(payload.data, payload.scoreFormat as AniListScoreFormat)
          : parseShikimoriAccountList(payload.data);
      let remoteSnapshot = fetchedRemoteSnapshot;
      await logDiagnostic({ level: "INFO", category: getProviderLabel(provider), operation: "parse-account-list", message: "Удалённый список получен и разобран.", details: { reportedCount: payload.count, parsedCount: remoteSnapshot.entries.length, animeCount: remoteSnapshot.anime.length } });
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
          const sessionPending = sessionOperations.filter((operation) => operation.status === "pending" || operation.status === "in_progress").length;
          const sessionFailed = sessionOperations.filter((operation) => operation.status === "failed").length;
          await activeRepository.updateSyncSession(recoveredSessionId, {
            status: sessionPending > 0 ? "running" : sessionFailed > 0 ? "failed" : "succeeded",
            ...(sessionPending === 0 ? { finishedAt: new Date().toISOString() } : {}),
            operationCount: sessionOperations.length,
            succeededCount: sessionOperations.filter((operation) => operation.status === "succeeded").length,
            failedCount: sessionFailed,
            pendingCount: sessionPending,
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
      const remoteAnimeById = new Map(remoteSnapshot.anime.map((anime) => [anime.id, anime]));
      const remoteImportRows = remoteSnapshot.entries.map((entry) => {
        const anime = remoteAnimeById.get(entry.animeId);
        if (!anime) throw new Error("Удалённая запись ссылается на отсутствующую карточку аниме: " + entry.animeId);
        return { anime, entry };
      });
      const importBatch = buildProviderImportBatch(
        providerSource,
        remoteImportRows,
        baseItems.map((item) => item.anime),
        remoteSnapshot.exportedAt,
      );
      if (importBatch.summary.accepted !== remoteSnapshot.entries.length) {
        throw new Error("Не все записи сервиса прошли проверку импорта. Синхронизация остановлена без записи изменений.");
      }
      await logDiagnostic({ level: importBatch.warnings.length > 0 ? "WARN" : "INFO", category: getProviderLabel(provider), operation: "resolve-provider-identities", message: "Проверка идентичности записей завершена.", details: { accepted: importBatch.summary.accepted, warnings: importBatch.warnings.length, received: importBatch.summary.received } });
      if (importBatch.warnings.length > 0) {
        const details = importBatch.warnings.slice(0, 5).map((warning) =>
          warning.externalId + ": " + warning.message
        ).join("\\n");
        throw new Error(
          "В удалённом списке найдены неоднозначные связи. Синхронизация остановлена до ручной проверки, чтобы не создать дубли и не перезаписать личные данные.\\n" +
          details +
          (importBatch.warnings.length > 5 ? "\\n…и ещё " + (importBatch.warnings.length - 5) : "")
        );
      }
      remoteSnapshot = {
        ...remoteSnapshot,
        anime: importBatch.snapshot.anime,
        entries: importBatch.snapshot.sourceEntries,
        sourceEntries: importBatch.snapshot.sourceEntries,
      };
      const importedIdentityById = new Map(importBatch.snapshot.anime.map((anime) => [anime.id, anime]));
      const baseItemsWithResolvedIds = await Promise.all(baseItems.map(async (item) => {
        const resolved = importedIdentityById.get(item.anime.id);
        if (resolved && JSON.stringify(resolved.externalIds) !== JSON.stringify(item.anime.externalIds)) {
          await activeRepository.updateAnimeExternalIds(item.anime.id, resolved.externalIds);
          return { ...item, anime: { ...item.anime, externalIds: resolved.externalIds } };
        }
        return item;
      }));
      const localItems = await Promise.all(baseItemsWithResolvedIds.map(async (item) => {
        const sourceEntries = await activeRepository.getSourceEntries(item.anime.id);
        return {
          ...item,
          baseline: sourceEntries.find((entry) => entry.source === providerSource),
        };
      }));
      const plan = createBidirectionalSyncPlan(localItems, remoteSnapshot, provider);
      const deletionDetection = detectRemoteDeletions(localItems, remoteSnapshot, provider);
      await logDiagnostic({ level: "INFO", category: getProviderLabel(provider), operation: "build-sync-plan", message: "План синхронизации построен.", details: { remoteCreates: plan.remoteCreates.length, remoteUpdates: plan.remoteUpdates.length, localCreates: plan.localCreates.length, localUpdates: plan.localUpdates.length, conflicts: plan.conflicts.length, deletionCandidates: deletionDetection.localRemovals.length, deletionConflicts: deletionDetection.conflicts.length } });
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

      // Each conflicting anime is resolved explicitly. Cancel or S keeps it untouched.
      const conflictAnimeIds = [...new Set(plan.conflicts.map((conflict) => conflict.animeId))];
      const resolvedConflictAnimeIds = new Set<string>();
      for (const animeId of conflictAnimeIds) {
        const local = localItems.find((item) => item.anime.id === animeId);
        if (!local?.entry) continue;
        const externalId = local.anime.externalIds[providerSource];
        if (!externalId) continue;
        const remoteAnime = remoteSnapshot.anime.find((anime) => anime.externalIds[providerSource] === externalId);
        const remoteEntry = remoteAnime
          ? remoteSnapshot.entries.find((entry) => entry.animeId === remoteAnime.id)
          : undefined;
        if (!remoteEntry) continue;

        const fields = plan.conflicts
          .filter((conflict) => conflict.animeId === animeId)
          .map((conflict) => conflict.field + ": " + String(conflict.localValue) + " ↔ " + String(conflict.remoteValue))
          .join("\n");
        const choice = await new Promise<"l" | "r" | "s">((resolve) => {
          setSyncConflictDialog({
            title: local.anime.titles.english || local.anime.titles.romaji || animeId,
            fields,
            resolve,
          });
        });
        if (choice?.trim().toLowerCase() === "l") {
          resolvedConflictAnimeIds.add(animeId);
          // Choosing one side resolves the entire entry. Remove any partial
          // field updates first so a stale opposite-direction write cannot
          // undo the user's explicit conflict decision.
          remoteUpdates.splice(0, remoteUpdates.length,
            ...remoteUpdates.filter((change) => change.externalId !== externalId));
          localUpdates.splice(0, localUpdates.length,
            ...localUpdates.filter((change) => change.animeId !== animeId));
          remoteUpdates.push({ externalId, entry: local.entry });
        } else if (choice?.trim().toLowerCase() === "r") {
          resolvedConflictAnimeIds.add(animeId);
          remoteUpdates.splice(0, remoteUpdates.length,
            ...remoteUpdates.filter((change) => change.externalId !== externalId));
          localUpdates.splice(0, localUpdates.length,
            ...localUpdates.filter((change) => change.animeId !== animeId));
          localUpdates.push({
            animeId: local.anime.id,
            entry: {
              ...remoteEntry,
              animeId: local.anime.id,
              source: providerSource,
            },
          });
        }
      }

      const unresolvedDeletionConflictItems: typeof deletionDetection.conflicts = [];
      for (const conflict of deletionDetection.conflicts) {
        const choice = window.prompt(
          "На сервисе удалено аниме «" + conflict.title + "», но локальная запись изменилась после последней синхронизации.\n\nВведи LOCAL, чтобы восстановить запись на сервисе.\nВведи REMOTE, чтобы принять удаление на сервисе и удалить локальную запись этого сервиса.\nОставь поле пустым, чтобы пропустить конфликт.",
        )?.trim().toUpperCase();
        if (choice === "LOCAL") {
          remoteCreates.push({ externalId: conflict.externalId, entry: structuredClone(conflict.localEntry) });
        } else if (choice === "REMOTE") {
          deletionDetection.localRemovals.push({
            animeId: conflict.animeId,
            title: conflict.title,
            externalId: conflict.externalId,
            baseline: structuredClone(conflict.baseline),
          });
        } else {
          unresolvedDeletionConflictItems.push(conflict);
        }
      }
      deletionDetection.conflicts.splice(0, deletionDetection.conflicts.length, ...unresolvedDeletionConflictItems);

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

      // A cancelled native Save dialog must stop the entire sync before any
      // provider or local mutation. Never continue after an unconfirmed backup.
      const backupResult = await downloadSnapshot(await activeRepository.snapshot());
      if (backupResult === null) {
        await activeRepository.updateSyncSession(sessionId, {
          status: "cancelled",
          finishedAt: new Date().toISOString(),
          unchangedCount: plan.unchanged,
          conflictCount: plan.conflicts.length + unresolvedDeletionConflicts,
          recoveredCount: recoveredOperations,
        });
        window.alert("Синхронизация отменена: резервная копия не была сохранена. Изменения не выполнялись.");
        return;
      }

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
          const unknownFields = existingRemoteEntry
            ? getUnknownProviderExportFields(providerSource, existingRemoteEntry)
            : [];
          if (unknownFields.length) {
            throw new Error(
              "Запись не отправлена: сервис не вернул поля " + unknownFields.join(", ") +
              ". Обновление целой записи могло бы затереть эти данные. Повтори получение списка после восстановления полей."
            );
          }
          const exportPayload = buildProviderExportPayload(providerSource, change.externalId, change.entry);
          if (exportPayload.fields.status === undefined ||
              exportPayload.fields.progress === undefined ||
              exportPayload.fields.score === undefined) {
            throw new Error("Провайдер не объявляет полный набор обязательных полей для обновления записи.");
          }
          await updateAccountEntry(provider, {
            externalId: exportPayload.externalId,
            status: exportPayload.fields.status,
            progress: exportPayload.fields.progress,
            score: exportPayload.fields.score,
            ...(typeof exportPayload.fields.favorite === "boolean" ? { favorite: exportPayload.fields.favorite } : {}),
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

      // The catalog model has its own durable deletion queue. Reconcile it
      // against the provider snapshot so clears/removals also work when no
      // legacy SyncDeletionIntent was created by the UI.
      if (activeRepository.getProviderDeletionIntents &&
          activeRepository.acknowledgeProviderDeletionIntent) {
        const providerDeletionIntents = await activeRepository.getProviderDeletionIntents(providerSource);
        const legacyCandidateByExternalId = new Map(
          remoteDeletionCandidates.map((candidate) => [candidate.intent.externalId, candidate]),
        );
        const succeededLegacyIntentIds = new Set(deletionResult.succeededIntentIds);
        for (const intent of providerDeletionIntents) {
          const legacyCandidate = legacyCandidateByExternalId.get(intent.externalId);
          if (legacyCandidate) {
            if (succeededLegacyIntentIds.has(legacyCandidate.intent.id)) {
              await activeRepository.acknowledgeProviderDeletionIntent(intent.id);
            }
            // A failed legacy deletion already has a retryable journal entry.
            continue;
          }

          const remoteAnime = remoteSnapshot.anime.find(
            (anime) => anime.externalIds[providerSource] === intent.externalId,
          );
          const remoteEntry = remoteAnime
            ? remoteSnapshot.entries.find((entry) => entry.animeId === remoteAnime.id)
            : undefined;
          if (!remoteAnime || !remoteEntry) {
            await activeRepository.acknowledgeProviderDeletionIntent(intent.id);
            continue;
          }

          const entryId = provider === "anilist"
            ? Number(remoteEntry.sourceMetadata?.anilistEntryId)
            : provider === "shikimori"
              ? Number(remoteEntry.sourceMetadata?.shikimoriRateId)
              : undefined;
          if (provider !== "mal" && (!Number.isSafeInteger(entryId) || entryId! <= 0)) {
            failures.push(intent.catalogAnimeId + " (не удалось определить ID удалённой записи провайдера)");
            continue;
          }
          try {
            await deleteAccountEntry(provider, {
              externalId: intent.externalId,
              ...(entryId !== undefined ? { entryId } : {}),
            });
            await activeRepository.acknowledgeProviderDeletionIntent(intent.id);
            remoteSucceeded += 1;
            remoteDeleted += 1;
          } catch (error) {
            failures.push(intent.catalogAnimeId + " (удаление на сервисе: " +
              (error instanceof Error ? error.message : "ошибка") + ")");
          }
        }
      }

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
      await logDiagnostic({ level: failures.length > 0 ? "WARN" : "INFO", category: getProviderLabel(provider), operation: "account-sync", message: "Сверка и запись синхронизации завершены.", details: { sessionId, remoteSucceeded, localSucceeded, remoteDeleted, localRemoved, failures: failures.length, unresolvedConflicts: unresolvedConflictCount } });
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
      const normalized = normalizeDiagnosticError(err);
      const message = normalized.message || "Не удалось выполнить двустороннюю синхронизацию.";
      await logDiagnostic({ level: "ERROR", category: getProviderLabel(provider), operation: "account-sync", message, details: { sessionId, errorName: normalized.name, ...(normalized.stack ? { stack: normalized.stack } : {}) } });
      setIntegrationStatusError(message);
      try {
        await activeRepository.updateSyncSession(sessionId, {
          status: "failed",
          finishedAt: new Date().toISOString(),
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

  function openEditModal(item: LibraryItem) {
    if (!item.entry) return;

    setEditingId(item.anime.id);
    setForm({
      progress: item.entry.progress.toString(),
      status: item.entry.status,
      score: item.entry.score?.toString() ?? "",
      favorite: item.entry.favorite,
    });
    setModalOpen(true);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!repository || saving || !editingId) return;

    const previous = library.find((item) => item.anime.id === editingId);
    if (!previous?.entry) {
      setError("Запись больше не находится в личной библиотеке. Обнови список и повтори попытку.");
      setModalOpen(false);
      return;
    }

    const progress = Number(form.progress);
    const score = form.score.trim() === "" ? null : Number(form.score);
    const episodes = previous.anime.episodes ?? null;
    if (
      !Number.isSafeInteger(progress) ||
      progress < 0 ||
      (episodes !== null && progress > episodes) ||
      (score !== null && (!Number.isFinite(score) || score < 0 || score > 100))
    ) {
      setError("Проверь прогресс просмотра и личную оценку. Прогресс не может быть отрицательным или превышать число серий.");
      return;
    }

    setSaving(true);
    setError("");
    try {
      const anime = previous.anime;
      const animeGoTitleUrl = anime.providerMetadata?.animego?.titleUrl;
      const animeGoExternalId = anime.externalIds.animego;
      const entry: AnimeListEntry = {
        ...previous.entry,
        animeId: anime.id,
        status: form.status,
        progress,
        score,
        favorite: form.favorite,
        updatedAt: new Date().toISOString(),
        source: "local",
        sourceMetadata: {
          ...previous.entry.sourceMetadata,
          statusKnown: true,
          progressKnown: true,
          scoreKnown: true,
          favoriteKnown: true,
        },
      };

      // This editor owns only personal watch state. Catalogue metadata is
      // read-only and is never reconstructed from this form or passed to saveAnime().
      await repository.saveEntry(entry);

      // Local state is durable before any remote provider write is attempted.
      const animeGoExport = animeGoExternalId
        ? buildProviderExportPayload("animego", animeGoExternalId, entry)
        : null;
      const previousScore = previous.entry.score ?? null;
      if (animeGoExternalId && typeof animeGoTitleUrl === "string" &&
          score !== previousScore && typeof animeGoExport?.fields.score === "number") {
        const animeGoRating = Math.round(animeGoExport.fields.score / 10);
        if (animeGoRating >= 1 && animeGoRating <= 10) {
          try {
            await animeGoProviderWriteQueue.enqueue({
              provider: "animego",
              kind: "rating",
              externalId: animeGoExternalId,
              titleUrl: animeGoTitleUrl,
              payload: { rating: animeGoRating },
            });
            if (activeStreamingRuntime?.accounts?.setRating && animeGoQueueRunnerRef.current) {
              await animeGoQueueRunnerRef.current.wake();
              const queued = (await animeGoProviderWriteQueue.list()).some((job) =>
                job.provider === "animego" && job.externalId === animeGoExternalId && job.kind === "rating"
              );
              if (queued) setError("Личная оценка сохранена. AnimeGO пока не подтвердил запись, она останется в очереди и будет повторена автоматически.");
            } else {
              setError("Личная оценка сохранена. Запись в AnimeGO сохранена в очереди до подключения аккаунта.");
            }
          } catch {
            setError("Личная оценка сохранена, но не удалось поставить запись AnimeGO в очередь.");
          }
        } else {
          setError("Личная оценка сохранена, но AnimeGO принимает оценки только от 1 до 10. Значение не отправлено.");
        }
      }

      if (animeGoExternalId && typeof animeGoTitleUrl === "string" &&
          form.status !== previous.entry.status && animeGoExport?.fields.status) {
        try {
          await animeGoProviderWriteQueue.enqueue({
            provider: "animego",
            kind: "status",
            externalId: animeGoExternalId,
            titleUrl: animeGoTitleUrl,
            payload: { status: animeGoExport.fields.status },
          });
          await animeGoQueueRunnerRef.current?.wake();
        } catch {
          setError("Локальный статус сохранён, но не удалось поставить изменение AnimeGO в очередь.");
        }
      }

      if (animeGoExternalId && typeof animeGoTitleUrl === "string" &&
          progress !== previous.entry.progress && typeof animeGoExport?.fields.progress === "number") {
        try {
          await animeGoProviderWriteQueue.enqueue({
            provider: "animego",
            kind: "progress",
            externalId: animeGoExternalId,
            titleUrl: animeGoTitleUrl,
            payload: { progress: animeGoExport.fields.progress },
          });
          if (activeStreamingRuntime?.accounts?.setProgress && animeGoQueueRunnerRef.current) {
            await animeGoQueueRunnerRef.current.wake();
            const queued = (await animeGoProviderWriteQueue.list()).some((job) =>
              job.provider === "animego" && job.externalId === animeGoExternalId && job.kind === "progress"
            );
            if (queued) setError("Локальный прогресс сохранён. AnimeGO пока не подтвердил запись, она останется в очереди.");
          } else {
            setError("Локальный прогресс сохранён. Запись в AnimeGO сохранена в очереди до подключения аккаунта.");
          }
        } catch {
          setError("Локальный прогресс сохранён, но не удалось поставить запись AnimeGO в очередь.");
        }
      }

      await refreshLibrary();
      setModalOpen(false);
      setForm(emptyForm);
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сохранить данные просмотра.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    if (!repository) return;
    if (syncInProgressRef.current || restoreInProgressRef.current || accountSyncing) {
      setError("Нельзя удалять аниме во время синхронизации или восстановления.");
      return;
    }

    const confirmed = window.confirm(
      "Удалить аниме из локальной библиотеки?\n\nДля AnimeGO, MAL, AniList и Shikimori приложение сохранит намерение удалить связанные записи и обработает его при следующей синхронизации.",
    );
    if (!confirmed) return;

    try {
      const anime = await repository.getAnime(id);
      if (!anime) throw new Error("Аниме уже отсутствует в библиотеке.");
      const sourceEntries = await repository.getSourceEntries(id);
      const createdAt = new Date().toISOString();
      const hasRemoteEntries = sourceEntries.some((entry) => entry.source !== "local");
      const deletionIntents: SyncDeletionIntent[] = sourceEntries.flatMap((entry) => {
        if (entry.source !== "myanimelist" && entry.source !== "anilist") return [];
        const provider = entry.source === "myanimelist" ? "mal" : "anilist";
        const externalId = anime.externalIds[entry.source];
        if (!externalId) return [];
        return [{
          id: "delete-" + provider + "-" + id + "-" + createdAt,
          provider,
          animeId: id,
          externalId,
          anime: structuredClone(anime),
          entry: structuredClone(entry),
          createdAt,
        }];
      });
      if (hasRemoteEntries) {
        const backupResult = await downloadSnapshot(await repository.snapshot());
        if (backupResult === null) {
          throw new Error("Удаление отменено: резервная копия не была сохранена.");
        }
      }
      await repository.deleteAnime(id, deletionIntents);
      await refreshLibrary();
      if (hasRemoteEntries) {
        window.alert("Тайтл удалён из личной библиотеки. Карточка каталога и снимки сервисов сохранены. Удаление из MAL, AniList, Shikimori и AnimeGO будет обработано при следующей синхронизации; YummyAnime и Anixart пока требуют отдельной поддержки удаления.");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Не удалось удалить аниме.",
      );
    }
  }


  const pendingWatchEventMatches = pendingWatchEvent
    ? findExactAnimeTitleMatches(library.map((item) => item.anime), pendingWatchEvent.title)
    : [];

  const filteredLibrary = useMemo(
    () => filterLibrary(library, filters).sort((a, b) => {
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

  const watching = library.filter((item) => item.entry?.status === "WATCHING");

  const completed = library.filter(
    (item) => item.entry?.status === "COMPLETED",
  );

  const favorites = library.filter((item) => item.entry?.favorite);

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

    const knownSessionIds = new Set(historySessionRecords.filter(Boolean).map((session) => session.sessionId));
    const sessions = historySessionRecords
      .filter((session) => session && (historyProviderFilter === "all" || session.provider === historyProviderFilter))
      .map((session) => {
        const operations = (operationsBySession.get(session.sessionId) ?? [])
          .filter((operation) => operation && (historyStatusFilter === "all" || operation.status === historyStatusFilter))
          .sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")));
        return {
          ...session,
          createdAt: typeof session.startedAt === "string" ? session.startedAt : "",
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
        operations,
      });
    }
    return sessions.sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
  }, [historyOperations, historySessionRecords, filteredHistoryOperations, historyProviderFilter, historyStatusFilter]);

  function formatHistoryDate(value: string | undefined) {
    if (typeof value !== "string" || !value) return "Дата неизвестна";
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
    })[status] ?? "Неизвестный статус";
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
        setHistoryOperations(Array.isArray(operations)
          ? operations.filter((operation): operation is SyncOperation =>
              Boolean(operation && typeof operation.id === "string" && operation.id.length > 0))
          : []);
        setHistorySessionRecords(Array.isArray(sessions)
          ? sessions.filter((session): session is SyncSession =>
              Boolean(session && typeof session.sessionId === "string" && session.sessionId.length > 0))
          : []);
      })
      .catch((err: unknown) => setHistoryError(err instanceof Error ? err.message : "Не удалось обновить историю."))
      .finally(() => setHistoryLoading(false));
  }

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
          <button className="nav-item" type="button" disabled aria-disabled="true" title="Раздел настроек пока не реализован">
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
              <div className="section-heading">
                <div>
                  <div className="eyebrow">СЕТЬ И ПОДКЛЮЧЕНИЕ</div>
                  <h2>DNS для сетевых запросов Mido</h2>
                  <p>Выбери DNS-провайдера для нативных запросов и HTTPS-соединений встроенных окон Mido.</p>
                </div>
              </div>
              <article className="integration-provider">
                <div className="integration-provider-info">
                  <h3>DNS-сервер</h3>
                  <p>
                    Системный DNS учитывает фильтры Windows. Cloudflare и Google используют защищённый DNS-over-HTTPS для нативных запросов и трафика WebView2.
                  </p>
                </div>
                <select
                  aria-label="DNS-сервер для сетевых запросов Mido"
                  value={dnsProvider}
                  onChange={(event) => setDnsProvider(
                    event.target.value === "cloudflare" || event.target.value === "google"
                      ? event.target.value
                      : "system"
                  )}
                >
                  <option value="system">Системный DNS Windows</option>
                  <option value="cloudflare">Cloudflare DNS-over-HTTPS</option>
                  <option value="google">Google DNS-over-HTTPS</option>
                </select>
              </article>
              <p role="status" className={dnsApplyState === "error" ? "error-message" : "settings-note"}>
                {dnsApplyState === "applied"
                  ? dnsProvider === "system"
                    ? "Для нативных запросов и HTTPS-трафика WebView2 используется системный DNS Windows."
                    : "Выбранный защищённый DNS применяется к новым нативным HTTP-запросам и HTTPS-соединениям WebView2."
                  : dnsApplyState === "pending"
                    ? "Применяем настройки DNS..."
                    : dnsApplyState === "unavailable"
                      ? "Настройка DNS доступна в настольной версии Tauri."
                      : dnsApplyError || "Не удалось применить DNS-сервер."}
              </p>
              <p className="settings-note">
                Выбор Cloudflare или Google обходит локальные DNS-фильтры для нативных запросов и HTTPS-трафика WebView2 внутри Mido. Другие приложения Windows продолжают использовать системный DNS. При выборе системного режима фильтрация uBlockDNS сохраняется и для Mido.
              </p>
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
              <StreamingAccountManagerPanel
                networkReady={dnsApplyState === "applied"}
                failedWriteCount={animeGoFailedWriteCount}
                onRetryFailedWrites={async () => {
                  if (!animeGoQueueRunnerRef.current) throw new Error("Сначала восстанови подключение AnimeGO.");
                  if ((await listAnimeGoConflicts()).length > 0) {
                    throw new Error("Сначала разреши конфликты AnimeGO, затем повтори неудачные операции.");
                  }
                  const count = await animeGoProviderWriteQueue.retryFailed();
                  await animeGoQueueRunnerRef.current.start();
                  await animeGoQueueRunnerRef.current.wake();
                  return count;
                }}
                runtime={activeStreamingRuntime}
                onRetryRuntime={retryStreamingRuntime}
                runtimeRefreshing={runtimeRefreshing}
                runtimeRefreshError={runtimeRefreshError}
                onImportAnimeGoList={async (payload, reportProgress) => { await importAnimeGoAccountLists(payload, {}, reportProgress); }}
                onWakeAnimeGoQueue={async () => {
                  await animeGoQueueRunnerRef.current?.start();
                  await animeGoQueueRunnerRef.current?.wake();
                }}
                onImportAnixartList={importAnixartAccountList}
                onMigrateAnixartMetadata={async () => {
                  if (!repository) throw new Error("Локальная библиотека ещё не готова.");
                  const current = await repository.getAll();
                  const result = await migrateStoredAnixartMetadata(
                    current.map((item) => item.anime),
                    (animeId, metadata) => repository!.updateAnimeMetadata(animeId, metadata),
                  );
                  await refreshLibrary();
                  return result;
                }}
                onGetAnimeGoConflicts={listAnimeGoConflicts}
                onResolveAnimeGoConflict={async (conflictId, choice) => {
                  const conflict = await resolveAnimeGoConflict(conflictId, choice);
                  if (!repository) throw new Error("Локальная библиотека ещё не готова.");
                  const sourceEntries = await repository.getSourceEntries(conflict.animeId);
                  const sourceEntry = sourceEntries.find((entry) => entry.source === "animego");
                  if (!sourceEntry) throw new Error("Запись AnimeGO не найдена в локальной библиотеке.");
                  if (choice === "remote") {
                    const queuedKind = conflict.field === "status" ? "status"
                      : conflict.field === "progress" ? "progress" : "rating";
                    await animeGoProviderWriteQueue.removeUnsent("animego", conflict.externalId, queuedKind);
                    const timestamp = new Date().toISOString();
                    const localEntry = await repository.getEntry(conflict.animeId);
                    if (!localEntry) throw new Error("Локальная запись аниме не найдена.");
                    if (conflict.field === "status") {
                      sourceEntry.status = conflict.remoteValue as AnimeStatus;
                      localEntry.status = conflict.remoteValue as AnimeStatus;
                    } else if (conflict.field === "progress") {
                      sourceEntry.progress = Number(conflict.remoteValue);
                      localEntry.progress = Number(conflict.remoteValue);
                    } else {
                      sourceEntry.score = conflict.remoteValue == null ? null : Number(conflict.remoteValue);
                      localEntry.score = conflict.remoteValue == null ? null : Number(conflict.remoteValue);
                    }
                    sourceEntry.updatedAt = timestamp;
                    localEntry.updatedAt = timestamp;
                    await repository.saveSourceEntry(sourceEntry);
                    await repository.saveEntry(localEntry);
                  } else {
                    if (!conflict.titleUrl) throw new Error("Не удалось определить ссылку тайтла AnimeGO для отправки локальной версии.");
                    if (conflict.field === "status") {
                      await animeGoProviderWriteQueue.enqueue({ provider: "animego", kind: "status", externalId: conflict.externalId, titleUrl: conflict.titleUrl, payload: { status: conflict.localValue as AnimeStatus } });
                    } else if (conflict.field === "progress") {
                      await animeGoProviderWriteQueue.enqueue({ provider: "animego", kind: "progress", externalId: conflict.externalId, titleUrl: conflict.titleUrl, payload: { progress: Number(conflict.localValue) } });
                    } else if (typeof conflict.localValue === "number" && conflict.localValue > 0) {
                      await animeGoProviderWriteQueue.enqueue({ provider: "animego", kind: "rating", externalId: conflict.externalId, titleUrl: conflict.titleUrl, payload: { rating: Math.max(1, Math.min(10, Math.round(conflict.localValue / 10))) } });
                    }
                  }
                  await refreshLibrary();
                  return listAnimeGoConflicts();
                }}
                onSyncAnimeGo={async () => {
                  animeGoQueueRunnerRef.current?.stop();
                  const accounts = activeStreamingRuntime?.accounts;
                  if (!accounts?.fetchList) throw new Error("Нативное подключение AnimeGO недоступно.");
                  let providerDeletionSucceeded = 0;
                  let providerDeletionPending = 0;
                  if (repository?.getProviderDeletionIntents && repository.acknowledgeProviderDeletionIntent &&
                      accounts.deleteFromList) {
                    const pending = await repository.getProviderDeletionIntents("animego");
                    for (const intent of pending) {
                      try {
                        const anime = await repository.getAnime(intent.catalogAnimeId);
                        const metadata = anime?.providerMetadata?.animego as Record<string, unknown> | undefined;
                        const titleUrl = typeof metadata?.titleUrl === "string" ? metadata.titleUrl : "";
                        if (!titleUrl) {
                          providerDeletionPending += 1;
                          continue;
                        }
                        const result = await accounts.deleteFromList("animego", titleUrl);
                        if (!result.verified) throw new Error("AnimeGO has not confirmed the list deletion yet.");
                        await repository.acknowledgeProviderDeletionIntent(intent.id);
                        providerDeletionSucceeded += 1;
                      } catch {
                        providerDeletionPending += 1;
                      }
                    }
                  }
                  const payload = await accounts.fetchList("animego") as AnimeGoAccountListResponse;
                  const currentItems = repository ? await repository.getAll() : [];
                  const remoteIds = new Set(payload.items.map((item) => item.animeId).filter((id): id is string => Boolean(id)));
                  const countsMatch = payload.lists.every((list) =>
                    payload.items.filter((item) => item.listType === list.listType).length === list.itemCount
                  );
                  const allListsPresent = [1, 2, 3, 4, 5, 6].every((type) =>
                    payload.lists.some((list) => list.listType === type)
                  );
                  const completeSnapshot = payload.total === payload.items.length && countsMatch && allListsPresent;
                  const missingAnimeGoEntries: Array<{ animeId: string; externalId: string }> = [];
                  if (completeSnapshot && repository) {
                    for (const item of currentItems) {
                      const externalId = item.anime.externalIds.animego;
                      if (!externalId || remoteIds.has(externalId)) continue;
                      const sourceEntries = await repository.getSourceEntries(item.anime.id);
                      if (sourceEntries.some((entry) => entry.source === "animego")) {
                        missingAnimeGoEntries.push({ animeId: item.anime.id, externalId });
                      }
                    }
                  }
                  const summary = await importAnimeGoAccountLists(payload, { silent: true, enrichMetadata: false, reconcile: true });
                  if (completeSnapshot && repository) {
                    for (const missing of missingAnimeGoEntries) {
                      for (const kind of ["status", "progress", "rating"] as const) {
                        await animeGoProviderWriteQueue.removeUnsent("animego", missing.externalId, kind);
                      }
                      await repository.deleteSourceEntry(missing.animeId, "animego");
                    }
                    if (missingAnimeGoEntries.length) await refreshLibrary();
                  }
                  const queued = (await animeGoProviderWriteQueue.list()).filter((job) => job.state === "pending" || job.state === "processing").length;
                  const conflicts = (await listAnimeGoConflicts()).length;
                  return {
                    imported: summary.imported,
                    queued,
                    deleted: missingAnimeGoEntries.length,
                    providerDeletionSucceeded,
                    providerDeletionPending,
                    conflicts,
                  };
                }}
              />
              <StreamingTrackerPanel
                items={library}
                onImportAnixart={prepareAnixartExportImport}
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
                onGetSourceEntries={async (animeId) => {
                  if (!repository) return [];
                  return repository.getSourceEntries(animeId);
                }}
                onApplyLocalUpdates={async (entries) => {
                  if (!repository) throw new Error("Локальная библиотека ещё не готова.");
                  for (const entry of entries) {
                    await repository.saveEntry({ ...entry, source: "local" });
                  }
                  setLibrary(await repository.getAll());
                }}
              />
              <div className="integration-security-note">
                <strong>Безопасность:</strong> токены сохраняются локально в зашифрованном виде. Не публикуй .env.local и папку .local-data.
              </div>
              <DiagnosticsPanel />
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
                  <p>{historyOperations.length === 0 && historySessionRecords.length === 0 ? "Когда ты запустишь синхронизацию с MAL или AniList, каждый запуск появится здесь, даже если изменений не будет." : "Измени фильтры, чтобы увидеть другие сеансы и операции."}</p>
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
                            <h2>{getProviderLabel(session.provider)}</h2>
                            <small>{session.sessionId}</small>
                            <span className={"history-session-status " + session.status}>
                              {session.status === "running" ? "Выполняется" : session.status === "succeeded" ? "Успешно" : session.status === "failed" ? "Ошибка" : "Отменено"}
                            </span>
                          </div>
                          <div className="history-session-summary">
                            <span className="history-count-success">✓ {succeeded}</span>
                            {pending > 0 && <span className="history-count-pending">◷ {pending}</span>}
                            {failed > 0 && <span className="history-count-failed">! {failed}</span>}
                            <span>{session.operationCount} операций</span>
                            {session.unchangedCount > 0 && <span>{session.unchangedCount} без изменений</span>}
                            {hasUnfinished && (
                              <button
                                className="secondary-button"
                                type="button"
                                disabled={accountSyncing !== null}
                                onClick={() => void handleSyncToAccount(session.provider)}
                                title="Сначала заново сверить текущее состояние сервиса, затем построить новый план"
                              >
                                {accountSyncing === session.provider ? "Сверяем..." : "Пересверить и продолжить"}
                              </button>
                            )}
                          </div>
                        </header>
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
                                    {" · "}{getProviderLabel(operation.provider)}
                                  </small>
                                </span>
                                <span className={"history-status-label " + operation.status}>{historyStatusLabel(operation.status)}</span>
                                <span className="history-operation-time">{formatHistoryDate(operation.updatedAt)}</span>
                              </summary>
                              <div className="history-operation-details">
                                <div><span>Статус просмотра</span><strong>{operation.entry?.status ? statusLabels[operation.entry.status] ?? "Неизвестно" : "Нет данных"}</strong></div>
                                <div><span>Прогресс</span><strong>{operation.entry?.progress ?? "—"}{operation.entry?.progress != null ? " эп." : ""}</strong></div>
                                <div><span>Оценка</span><strong>{operation.entry?.score == null || operation.entry.score === 0 ? "Не оценено" : operation.entry.score + " / 100"}</strong></div>
                                {operation.provider === "anilist" && <div><span>Избранное</span><strong>{operation.entry?.favorite == null ? "Нет данных" : operation.entry.favorite ? "Да" : "Нет"}</strong></div>}
                                {operation.externalId && <div><span>Внешний ID</span><strong>{operation.externalId}</strong></div>}
                                <div><span>Попыток</span><strong>{operation.attempts ?? 0}</strong></div>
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

            <button className="add-button" onClick={() => { setSearchPageOpen(true); setSearchQuery(""); }}>
              ＋ Найти аниме в каталоге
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
                {loading ? "..." : library.length}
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
                Полная копия включает каталог, личную библиотеку, связи, историю
                синхронизации и импорта. Пароли и токены не включаются, поэтому
                после переноса сервисы потребуется подключить заново.
              </p>
            </div>

            <button
              className="secondary-button"
              onClick={() => void handleExport()}
              disabled={loading || !repository || backupExporting}
            >
              {backupExporting ? "Подготавливаем JSON..." : "↓ Экспорт полной копии JSON"}
            </button>
            {backupExportStatus && <p className="backup-export-status" role="status">{backupExportStatus}</p>}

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
                {"library" in restoreBackup && <p>В файле также содержится {restoreBackup.syncOperations.length} операций, {restoreBackup.syncSessions.length} сессий синхронизации и {restoreBackup.importHistory.length} записей импорта. Незавершённые операции будут безопасно отменены, чтобы не отправить старые изменения повторно.</p>}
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
                  <strong>{Math.max(0, importAnalysis.summary.new - (manualImportMappingCount))}</strong>
                </div>

                <div className="import-summary-card matched">
                  <span>Совпадения</span>
                  <strong>{importAnalysis.summary.matched + (manualImportMappingCount)}</strong>
                </div>

              </div>

              <div className="import-file-info">
                <span>Формат: {importFormat || `JSON v${importSnapshot.schemaVersion}`}</span>
                <span>Записей библиотеки: {importSnapshot.entries.length}</span>
                {importSnapshot.schemaVersion === 4 && <span>Записей источника: {importSnapshot.sourceEntries.length}</span>}
              </div>

              {Object.keys(importSuggestions).length > 0 && (
                <div className="import-title-suggestions">
                  <strong>Возможные совпадения по названиям</strong>
                  <p>Это только подсказки. Они не применяются автоматически: выбери правильный тайтл или оставь запись отдельной.</p>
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
                              {" · "}{suggestion.matchKind === "exact-title" ? "точное название" : "похожее название"}
                              {" · "}{Math.round(suggestion.score * 100)}%
                              {suggestion.anime.year ? ` · ${suggestion.anime.year}` : ""}
                              {suggestion.anime.episodes != null ? ` · ${suggestion.anime.episodes} сер.` : ""}
                              {suggestion.warnings.length ? ` · ⚠ ${suggestion.warnings.join("; ")}` : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  })}
                </div>
              )}

              {importAnalysis.items.some((item) => item.status === "new") && (
                <div className="import-title-suggestions">
                  <strong>Поиск совпадений в общих каталогах</strong>
                  <p>Выбери запись, чтобы проверить альтернативные названия через AniList, MyAnimeList и Shikimori. Результат будет только подсказкой, без автоматического объединения.</p>
                  <div className="import-catalogue-match-row">
                    <select
                      value={catalogueMatchTargetId}
                      onChange={(event) => setCatalogueMatchTargetId(event.target.value)}
                      disabled={Boolean(catalogueMatchingId) || importing}
                    >
                      <option value="">Выбрать новый тайтл для поиска...</option>
                      {importAnalysis.items.filter((item) => item.status === "new").map((item) => (
                        <option key={item.imported.id} value={item.imported.id}>
                          {item.imported.titles.english ?? item.imported.titles.romaji ?? item.imported.id}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="small-action"
                      disabled={!catalogueMatchTargetId || Boolean(catalogueMatchingId) || importing}
                      onClick={() => {
                        const imported = importSnapshot.anime.find((anime) => anime.id === catalogueMatchTargetId);
                        if (imported) void runCatalogueMatchForImport(imported);
                      }}
                    >
                      {catalogueMatchingId ? "Ищем в каталогах..." : "Проверить каталожные связи"}
                    </button>
                  </div>
                  {catalogueMatchError && <p className="metadata-progress-error" role="status">{catalogueMatchError}</p>}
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
                    : `Найдено: ${filteredLibrary.length} из ${library.length}`}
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

            <MetadataEnrichmentPanel
              library={library.map((item) => item.anime)}
              onApply={async (target, externalIds) => {
                if (!repository) throw new Error("Локальная библиотека ещё не готова.");
                await repository.updateAnimeExternalIds(target.id, externalIds);
                await refreshLibrary();
              }}
            />

            {repository && (
              <DuplicateReviewPanel
                library={library.map((item) => item.anime)}
                repository={repository}
                onMerged={refreshLibrary}
              />
            )}

            <SameWorkReviewPanel
              library={library.map((item) => item.anime)}
              relations={animeRelations}
              onApprove={async (relation) => {
                if (!repository) throw new Error("Локальная библиотека ещё не готова.");
                const source = await repository.getAnime(relation.sourceAnimeId);
                const target = await repository.getAnime(relation.targetAnimeId);
                if (!source || !target) throw new Error("Одна из карточек больше не существует. Обнови библиотеку и повтори поиск.");
                const seasonEvidence = getAnimeSeasonEvidence(source, target);
                if (seasonEvidence.conflict || seasonEvidence.ambiguous) {
                  throw new Error("Сезонная идентичность неоднозначна или противоречива. Связь не сохранена.");
                }
                if (!relation.identityEvidence?.length) {
                  throw new Error("Для SAME_WORK требуется подтверждение общим ID каталога.");
                }
                const existing = await repository.getAnimeRelations(source.id);
                if (existing.some((item) => item.type === "SAME_WORK" &&
                  ((item.sourceAnimeId === source.id && item.targetAnimeId === target.id) ||
                   (item.sourceAnimeId === target.id && item.targetAnimeId === source.id)))) {
                  throw new Error("Эта пара уже связана как один тайтл.");
                }
                await repository.saveAnimeRelation(relation);
                await refreshLibrary();
              }}
            />

            {library.length > 0 && (
              <button
                className="secondary-button metadata-refresh-button"
                onClick={() => void runMetadataEnrichment()}
                disabled={metadataEnriching}
              >
                {metadataEnriching ? "Обновляем данные..." : "↻ Обновить данные каталога"}
              </button>
            )}
            {metadataEnriching && (
              <button
                className="small-action"
                onClick={() => { metadataCancelRequestedRef.current = true; }}
              >
                Остановить после текущей карточки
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
                      Каталоги: {metadataProgress.provider}. Сохранено карточек: {metadataProgress.saved ?? 0}.
                      Обновлено в текущем проходе: {metadataProgress.matched}.
                      Новых внешних ID: {metadataProgress.idsAdded ?? 0}. Без подтверждённых изменений: {metadataProgress.missing}.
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
                  <p className="metadata-progress-success">Обновление завершено. Неизменённые карточки не означают потерю записей. Личные статусы, оценки и прогресс сохранены.</p>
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
                  {library.length === 0
                    ? "Твоя библиотека пока пуста"
                    : "Ничего не найдено"}
                </h3>
                <p>
                  {library.length === 0
                    ? "Найди тайтл в каталоге или подключи сервис, чтобы импортировать свою коллекцию."
                    : "Попробуй изменить запрос или фильтр."}
                </p>
                {library.length === 0 && (
                  <button className="add-button" onClick={() => { setSearchPageOpen(true); setSearchQuery(""); }}>
                    ＋ Найти первое аниме
                  </button>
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
                      <AnimeCover
                        url={anime.posterUrl ?? null}
                        score={getAnimePosterScore(anime)}
                        onClick={() => openAnimeDetails(anime)}
                        label={`Открыть страницу: ${title}`}
                      />

                      <div className="anime-details">
                        <h3><button type="button" className="library-detail-title" onClick={() => openAnimeDetails(anime)}>{title}</button></h3>
                        <p className="anime-subtitle">{anime.titles.romaji ?? " "}</p>
                        <div className="anime-catalog-meta">
                          {[anime.format, anime.year, anime.season ? `${anime.season} ${anime.seasonYear ?? ""}`.trim() : null, anime.ageRating, anime.startDate, anime.endDate, releaseStatusLabel, anime.episodes != null ? `${anime.episodes} эп.` : null, anime.episodesAired != null ? `${anime.episodesAired} вышло` : null, anime.durationMinutes != null ? `${anime.durationMinutes} мин.` : null, anime.countryOfOrigin, anime.sourceMaterial, ...(anime.genres ?? [])].filter(Boolean).join(" · ") || "Метаданные пока не добавлены"}
                        </div>
                        {Object.entries(anime.providerScores ?? {}).some(([, metrics]) => metrics.averageScore || metrics.meanScore) && (
                          <div className="anime-catalog-meta">
                            {Object.entries(anime.providerScores ?? {}).flatMap(([provider, metrics]) => {
                              const label = ({ myanimelist: "MAL", anilist: "AniList", shikimori: "Shikimori", animego: "AnimeGO", anixart: "AnixART", yummyanime: "YummyAnime" } as Record<string, string>)[provider] ?? provider;
                              return [
                                ...(metrics.averageScore ? [`${label} avg: ${metrics.averageScore.value} / ${metrics.averageScore.scale}${metrics.averageScore.voteCount != null ? ` (голосов: ${metrics.averageScore.voteCount})` : ""}`] : []),
                                ...(metrics.meanScore ? [`${label} mean: ${metrics.meanScore.value} / ${metrics.meanScore.scale}${metrics.meanScore.voteCount != null ? ` (голосов: ${metrics.meanScore.voteCount})` : ""}`] : []),
                              ];
                            }).join(" · ")}
                          </div>
                        )}
                        {(anime.themes?.length || anime.demographics?.length || anime.studios?.length || anime.producers?.length || anime.licensors?.length || anime.tags?.length || anime.staff?.length) ? (
                          <div className="anime-catalog-meta">
                            {[
                              anime.themes?.length ? `Темы: ${anime.themes.join(", ")}` : null,
                              anime.demographics?.length ? `Демография: ${anime.demographics.join(", ")}` : null,
                              anime.studios?.length ? `Студии: ${anime.studios.map((studio) => studio.name).join(", ")}` : null,
                              anime.producers?.length ? `Продюсеры: ${anime.producers.map((producer) => producer.name).join(", ")}` : null,
                              anime.licensors?.length ? `Лицензии: ${anime.licensors.map((licensor) => licensor.name).join(", ")}` : null,
                              anime.tags?.length ? `Теги: ${anime.tags.slice(0, 5).map((tag) => tag.name).join(", ")}` : null,
                              anime.staff?.length ? `Участники: ${anime.staff.slice(0, 3).map((person) => person.name).join(", ")}` : null,
                            ].filter(Boolean).join(" · ")}
                          </div>
                        ) : null}

                        {entry && (
                          <>
                            <div className="anime-meta">
                              <span className="status-label">
                                {entry.source === "anixart" && entry.sourceMetadata?.statusKnown === false && entry.favorite ? "Избранное" : statusLabels[entry.status]}
                              </span>

                              {entry.favorite && (
                                <span className="favorite-label">★</span>
                              )}

                              {entry.score !== null && (
                                <span className="score-label">
                                  Оценка: {entry.score}/100
                                </span>
                              )}
                            </div>

                            <div className="progress-info">
                              <span>
                                {progress === null
                                  ? `Прогресс просмотра не предоставлен${typeof totalEpisodes === "number" ? ` · всего ${totalEpisodes} эп.` : ""}`
                                  : typeof totalEpisodes === "number" && totalEpisodes > 0
                                    ? `Эпизод ${progress} из ${totalEpisodes}`
                                    : `Просмотрено ${progress} эпизодов`}
                              </span>

                              <span>
                                {progress !== null && typeof totalEpisodes === "number" && totalEpisodes > 0 ? `${percent}%` : ""}
                              </span>
                            </div>

                            {progress !== null && typeof totalEpisodes === "number" &&
                              totalEpisodes > 0 && (
                                <div className="progress-track">
                                  <div
                                    className="progress-fill purple"
                                    style={{ width: `${percent}%` }}
                                  />
                                </div>
                              )}
                          </>
                        )}
                      </div>

                      <div className="card-actions">
                        <button
                          className="small-action"
                          onClick={() =>
                            entry ? openEditModal({ anime, entry }) : undefined
                          }
                          disabled={!entry}
                        >
                          Изменить
                        </button>

                        <button
                          className="small-action delete-action"
                          onClick={() => void handleDelete(anime.id)}
                        >
                          Удалить
                        </button>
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
            <div className="search-results-heading"><h2>В моей библиотеке</h2><span>{searchResults.length}</span></div>
            {searchQuery.trim().length < 2 ? (
              <div className="catalog-hint">Введи хотя бы 2 символа, чтобы искать в своей библиотеке и общем каталоге AniList.</div>
            ) : searchResults.length === 0 ? (
              <div className="catalog-hint">В своей библиотеке ничего не найдено.</div>
            ) : (
              <div className="search-results-list">
                {searchResults.map(({ anime, entry }) => <article className="search-result-card" key={anime.id}>
                  <div className="search-result-poster">{anime.posterUrl ? <img src={anime.posterUrl} alt="" loading="lazy" /> : <span>✦</span>}{anime.averageScore != null && <b className={`poster-score ${anime.averageScore >= 8 ? "excellent" : anime.averageScore >= 7 ? "good" : anime.averageScore >= 5 ? "average" : "poor"}`}>{anime.averageScore.toFixed(1)}</b>}</div>
                  <div className="search-result-details"><button className="detail-title-button" title="Открыть страницу аниме" onClick={() => openAnimeDetails(anime)}>{anime.titles.english ?? anime.titles.romaji ?? anime.titles.native ?? "Без названия"}</button><p>{anime.titles.romaji ?? anime.titles.native ?? ""}</p><div>{anime.format ?? "Формат не указан"}{anime.year ? ` · ${anime.year}` : ""}</div><small>{(anime.genres ?? []).join(" · ") || "Жанры пока не добавлены"}</small>{entry && <span className="status-label">{statusLabels[entry.status]}</span>}</div>
                </article>)}
              </div>
            )}

            <div className="catalog-heading-row">
              <div className="search-results-heading"><h2>В каталоге AniList</h2><span>{catalogResults.filter((anime) => !hideAnimeInMyLists || !library.some(({ anime: local }) => shareAnimeIdentity(local, anime))).length}</span></div>
              <label className="catalog-hide-toggle"><input type="checkbox" checked={hideAnimeInMyLists} onChange={(event) => setHideAnimeInMyLists(event.target.checked)} /> Скрыть аниме из моих списков</label>
            </div>
            {catalogLoading && <p className="catalog-hint">Ищем аниме в AniList...</p>}
            {catalogError && <p className="catalog-error" role="alert">{catalogError}</p>}
            {catalogActionMessage && <p className="catalog-success" role="status">{catalogActionMessage}</p>}
            {searchQuery.trim().length >= 2 && !catalogLoading && !catalogError && catalogResults.length === 0 && <p className="catalog-hint">В каталоге AniList ничего не найдено.</p>}
            {catalogResults.length > 0 && (
              <div className="search-results-list">
                {catalogResults
                  .filter((anime) => !hideAnimeInMyLists || !library.some(({ anime: local }) =>
                    shareAnimeIdentity(local, anime)
                  ))
                  .map((anime) => {
                    const existing = library.find(({ anime: local }) =>
                      shareAnimeIdentity(local, anime)
                    );
                    return <article className="search-result-card" key={anime.id}>
                      <div className="search-result-poster">{anime.posterUrl ? <img src={anime.posterUrl} alt="" loading="lazy" /> : <span>✦</span>}{anime.averageScore != null && <b className={`poster-score ${anime.averageScore >= 8 ? "excellent" : anime.averageScore >= 7 ? "good" : anime.averageScore >= 5 ? "average" : "poor"}`}>{anime.averageScore.toFixed(1)}</b>}</div>
                      <div className="search-result-details">
                        <button className="detail-title-button" onClick={() => openAnimeDetails(anime)}>{anime.titles.english ?? anime.titles.romaji ?? anime.titles.native ?? "Без названия"}</button>
                        <p>{anime.titles.romaji ?? anime.titles.native ?? ""}</p>
                        <div>{anime.format ?? "Формат не указан"}{anime.year ? ` · ${anime.year}` : ""}{anime.episodes ? ` · ${anime.episodes} эп.` : ""}</div>
                        <small>{(anime.genres ?? []).join(" · ")}</small>
                        <button className="catalog-add-button" disabled={addingCatalogId !== null || Boolean(existing?.entry)} onClick={() => void addCatalogAnime(anime)}>
                          {addingCatalogId === anime.id ? "Сохраняем..." : pendingWatchEvent ? "＋ Добавить и выбрать для просмотра" : existing?.entry ? "Уже в библиотеке" : "＋ Добавить в библиотеку"}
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
            {selectedDisplayAnime && (
              <>
                {(animeDetails?.bannerImage ?? selectedDisplayAnime.bannerUrl) && <div className="anime-detail-banner" style={{ backgroundImage: `linear-gradient(90deg, #101016 0%, #10101655 100%), url("${animeDetails?.bannerImage ?? selectedDisplayAnime.bannerUrl}")` }} />}
                <div className="anime-detail-main">
                  <img className="anime-detail-poster" src={selectedDisplayAnime.posterUrl ?? ""} alt="" />
                  <div className="anime-detail-heading">
                    <h1 id="anime-detail-title">{selectedDisplayAnime.titles.english ?? selectedDisplayAnime.titles.romaji ?? selectedDisplayAnime.titles.native}</h1>
                    <p>{selectedDisplayAnime.titles.romaji ?? ""}</p>
                    {selectedDisplayAnime.titles.native && <p>{selectedDisplayAnime.titles.native}</p>}
                    <div className="anime-detail-tags">
                      <span>{selectedDisplayAnime.format ?? "Формат не указан"}</span>
                      {selectedDisplayAnime.year && <span>{selectedDisplayAnime.year}</span>}
                      {selectedDisplayAnime.episodes && <span>{selectedDisplayAnime.episodes} эп.</span>}
                      {getAnimePosterScore(selectedDisplayAnime) != null && <strong>★ {getAnimePosterScore(selectedDisplayAnime)!.toFixed(1)}</strong>}
                    </div>
                    <div className="anime-detail-genres">{(selectedDisplayAnime.genres ?? []).map((genre) => <span key={genre}>{genre}</span>)}</div>
                  </div>
                </div>
                <div className="anime-detail-body">
                  <section>
                    <h2>Описание</h2>
                    <p className="anime-detail-description">{animeDetails?.description || selectedDisplayAnime.synopsis || "Описание пока отсутствует."}</p>
                  </section>
                  <section className="anime-detail-facts">
                    <h2>Информация</h2>
                    <dl>
                      <div><dt>Статус выхода</dt><dd>{selectedDisplayAnime.releaseStatus === "ONGOING" ? "Выходит" : selectedDisplayAnime.releaseStatus === "ANNOUNCED" ? "Анонсировано" : selectedDisplayAnime.releaseStatus === "RELEASED" ? "Вышло" : "Не указан"}</dd></div>
                      <div><dt>Премьера</dt><dd>{selectedDisplayAnime.startDate ?? "Не указана"}</dd></div>
                      <div><dt>Сезон</dt><dd>{(animeDetails?.season ?? selectedDisplayAnime.season) ? `${animeDetails?.season ?? selectedDisplayAnime.season} ${animeDetails?.seasonYear ?? selectedDisplayAnime.seasonYear ?? ""}`.trim() : "Не указан"}</dd></div>
                      <div><dt>Длительность эпизода</dt><dd>{(animeDetails?.duration ?? selectedDisplayAnime.durationMinutes) ? `${animeDetails?.duration ?? selectedDisplayAnime.durationMinutes} мин.` : "Не указана"}</dd></div>
                      <div><dt>Первоисточник</dt><dd>{animeDetails?.source ?? selectedDisplayAnime.sourceMaterial ?? "Не указан"}</dd></div>
                      <div><dt>Студия</dt><dd>{(animeDetails?.studios ?? selectedDisplayAnime.studios?.map((studio) => studio.name) ?? []).join(", ") || "Не указана"}</dd></div>
                    </dl>
                  </section>
                  <section className="anime-identifiers-section">
                    <div className="anime-identifiers-heading">
                      <div>
                        <h2>Связанные сервисы и идентификаторы</h2>
                        <p>Внешние ID, сохранённые в объединённой карточке Mido.</p>
                      </div>
                      <span className="anime-identifiers-count">
                        {externalIdProviders.filter(({ id }) => selectedDisplayAnime.externalIds[id]?.trim()).length}/6
                      </span>
                    </div>
                    <div className="anime-identifiers-grid">
                      {externalIdProviders.map(({ id, label }) => {
                        const externalId = selectedDisplayAnime.externalIds[id]?.trim();
                        return (
                          <div className={`anime-identifier-card ${externalId ? "linked" : "unlinked"}`} key={id}>
                            <span className="anime-identifier-service">{label}</span>
                            <strong className="anime-identifier-value">{externalId || "Не привязан"}</strong>
                            <span className="anime-identifier-status">{externalId ? "ID сохранён" : "Нет связи"}</span>
                          </div>
                        );
                      })}
                      <div className="anime-identifier-card local">
                        <span className="anime-identifier-service">Mido · локальная запись</span>
                        <strong className="anime-identifier-value">{selectedDisplayAnime.id}</strong>
                        <span className="anime-identifier-status">Внутренний ID</span>
                      </div>
                    </div>
                  </section>
                  {(animeDetails?.relations.length ?? 0) > 0 && (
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

      {syncConflictDialog && (
        <div className="modal-overlay" role="presentation">
          <section className="anime-modal sync-conflict-modal" role="dialog" aria-modal="true" aria-labelledby="sync-conflict-title">
            <div className="modal-heading">
              <div>
                <h2 id="sync-conflict-title">Конфликт синхронизации</h2>
                <p>{syncConflictDialog.title}</p>
              </div>
            </div>
            <pre className="sync-conflict-fields">{syncConflictDialog.fields}</pre>
            <p className="sync-conflict-help">Выбери, какую версию сохранить. Если пропустить, этот тайтл не будет изменён.</p>
            <div className="modal-actions sync-conflict-actions">
              <button type="button" className="cancel-button" onClick={() => {
                const resolve = syncConflictDialog.resolve;
                setSyncConflictDialog(null);
                resolve("s");
              }}>Пропустить</button>
              <button type="button" className="cancel-button" onClick={() => {
                const resolve = syncConflictDialog.resolve;
                setSyncConflictDialog(null);
                resolve("r");
              }}>Принять версию сервиса</button>
              <button type="button" className="add-button" onClick={() => {
                const resolve = syncConflictDialog.resolve;
                setSyncConflictDialog(null);
                resolve("l");
              }}>Оставить локальную</button>
            </div>
          </section>
        </div>
      )}

      {modalOpen && (
        <div
          className="modal-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !saving) {
              setModalOpen(false);
              setEditingId(null);
            }
          }}
        >
          <form className="anime-modal" onSubmit={handleSubmit}>
            <div className="modal-heading">
              <div>
                <h2>Мои данные просмотра</h2>
                <p>Изменения затрагивают только твою личную библиотеку. Данные каталога остаются неизменными.</p>
              </div>
              <button
                type="button"
                className="modal-close"
                onClick={() => {
                  setModalOpen(false);
                  setEditingId(null);
                }}
                disabled={saving}
                aria-label="Закрыть"
              >
                ×
              </button>
            </div>

            <label>
              Просмотрено серий
              <input
                type="number"
                min="0"
                value={form.progress}
                onChange={(event) => setForm({ ...form, progress: event.target.value })}
              />
            </label>

            <div className="form-grid">
              <label>
                Мой статус просмотра
                <select
                  value={form.status}
                  onChange={(event) => setForm({ ...form, status: event.target.value as AnimeStatus })}
                >
                  {Object.entries(statusLabels).map(([value, label]) => (
                    <option value={value} key={value}>{label}</option>
                  ))}
                </select>
              </label>
              <label>
                Моя оценка (0–100)
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={form.score}
                  onChange={(event) => setForm({ ...form, score: event.target.value })}
                  placeholder="Не оценено"
                />
              </label>
            </div>

            <label className="favorite-checkbox">
              <input
                type="checkbox"
                checked={form.favorite}
                onChange={(event) => setForm({ ...form, favorite: event.target.checked })}
              />
              Добавить в избранное ★
            </label>

            <div className="modal-actions">
              <button
                type="button"
                className="cancel-button"
                onClick={() => {
                  setModalOpen(false);
                  setEditingId(null);
                }}
                disabled={saving}
              >
                Отмена
              </button>
              <button type="submit" className="add-button" disabled={saving || !editingId}>
                {saving ? "Сохранение..." : "Сохранить"}
              </button>
            </div>
          </form>
        </div>
      )}

    </div>
  );
}

export default App;
