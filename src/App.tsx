import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { getAnimePosterScore, getAnimeTitleForLocale } from "./core/anime-metadata.js";
import { getAppLocale, saveAppLocale, translate, translateCount, type AppLocale, t } from "./i18n.js";
import type { ChangeEvent, FormEvent, SyntheticEvent } from "react";
import { Search, Star } from "lucide-react";
import { WatchStatusSelect } from "./components/WatchStatusSelect.js";
import { AppSidebar } from "./components/AppSidebar.js";
import { getActiveAppPage, getAppNavigationState, type AppPage } from "./core/app-navigation.js";





import { usePosterAudit, type PosterLoadInfo } from "./hooks/usePosterAudit.js";

import type {
  AnimeIdentity,
  AnimeRelation,
  AnimeAgeRating,
  AnimeFormat,
  AnimeReleaseStatus,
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
import { DEFAULT_LIBRARY_FILTERS, filterLibrary, type LibraryFilters } from "./core/library-filter.js";
import { sharesAnimeIdentity } from "./core/catalog-identity.js";
import { getAnimeSeasonEvidence } from "./core/matching.js";
import { aniListMetadataProvider, fetchAniListAnimeDetails, fetchKitsuAnimeHeroImage, getAniListMetadataCandidates, isDistinctHeroImage, searchAniListAnime, type AniListAnimeDetails } from "./services/anilist.js";
import { parseMyAnimeListXml, readMyAnimeListExport } from "./services/myanimelist-import.js";
import { connectIntegration, disconnectIntegration, getIntegrationStatus, fetchAccountList, updateAccountEntry, deleteAccountEntry, type IntegrationStatus } from "./services/integrations-api.js";
import { parseMyAnimeListApiList } from "./services/myanimelist-account.js";
import { parseAniListAccountList, type AniListScoreFormat } from "./services/anilist-account.js";
import { parseShikimoriAccountList } from "./services/shikimori-account.js";

import { MetadataEnrichmentPanel } from "./components/MetadataEnrichmentPanel.js";
import { SameWorkReviewPanel } from "./components/SameWorkReviewPanel.js";
import { DuplicateReviewPanel } from "./components/DuplicateReviewPanel.js";


import type { StreamingRuntime } from "./services/platform/streaming-runtime.js";
import type { AnimeGoAccountListResponse } from "./services/platform/web-streaming-account-manager.js";
import { initializeStreamingRuntimeFromHost } from "./services/platform/runtime-bootstrap.js";
import { reconcileStreamingAccountSnapshot } from "./services/streaming-account-import.js";
import { mergeAnimeGoTitleMetadata, normalizeAnimeGoAccountList, normalizeAnimeGoFetchedAt, type AnimeGoAccountListPayload } from "./services/animego-account-import.js";
import { AnimeGoCatalogProvider } from "./services/animego.js";
import { animeGoProviderWriteQueue, yummyAnimeProviderWriteQueue, ProviderWriteQueueRunner } from "./services/durable-provider-write-queue.js";
import { commitAnimeGoWrite, getAnimeGoBaseline, listAnimeGoConflicts, reconcileAnimeGoEntry, resolveAnimeGoConflict, resolveAnimeGoRemoteValues, saveAnimeGoBaseline, type AnimeGoConflictChoice } from "./services/animego-sync-state.js";
import { parseAnixartBookmarkExport } from "./services/anixart-export-import.js";
import { normalizeAnixartAccountList } from "./services/anixart-account-import.js";
import { migrateStoredAnixartMetadata } from "./services/anixart-metadata-migration.js";
import type { AnixartAccountListSnapshot } from "./services/anixart-mobile-api.js";
import { canAdvanceSyncBaseline, createBidirectionalSyncPlan, verifyProviderEntry } from "./core/bidirectional-sync.js";
import { suggestTrackerMatches, type TrackerMatchSuggestion } from "./services/streaming-tracker-sync.js";
import { detectRemoteDeletions } from "./core/safe-deletions.js";
import { confirmRemoteDeletions, executeRemoteDeletions, resolvePendingRemoteDeletionIntents } from "./core/remote-deletion.js";
import { reconcileUnfinishedSyncOperations } from "./core/sync-recovery.js";
import { mergeSharedMetadataIntoProviderMetadata } from "./core/shared-entry-metadata.js";
import { reconcileInterruptedSyncSessions } from "./core/sync-session-recovery.js";
import { mergeAnimeMetadata } from "./core/anime-metadata.js";
import { createDefaultMetadataLookupProviders, discoverSharedCatalogueMatches } from "./services/anime-metadata-enrichment.js";
import { getProviderLabel, getProviderServiceId } from "./core/provider-capabilities.js";
import { createWatchSourceEntry, findExactAnimeTitleMatches, validateWatchEvent, type WatchEvent } from "./core/watch-events.js";
import { getYummyAnimeStatus, updateYummyAnimePersonalState } from "./services/yummyanime-api.js";

import {
  createImportPreview,
  type ImportPreview,
} from "./core/import-preview.js";
import {
  createRestorePreview,
  type RestorePreview,
} from "./core/restore-preview.js";

const HomeDashboard = lazy(() => import("./components/HomeDashboard.js").then((module) => ({ default: module.HomeDashboard })));
const SyncCenterPanel = lazy(() => import("./components/SyncCenterPanel.js").then((module) => ({ default: module.SyncCenterPanel })));
const DataManagementPanel = lazy(() => import("./components/DataManagementPanel.js").then((module) => ({ default: module.DataManagementPanel })));
const SettingsPanel = lazy(() => import("./components/SettingsPanel.js").then((module) => ({ default: module.SettingsPanel })));
const PosterAuditPanel = lazy(() => import("./components/PosterAuditPanel.js").then((module) => ({ default: module.PosterAuditPanel })));
const StreamingCatalogPanel = lazy(() => import("./components/StreamingCatalogPanel.js").then((module) => ({ default: module.StreamingCatalogPanel })));
const StreamingTrackerPanel = lazy(() => import("./components/StreamingTrackerPanel.js").then((module) => ({ default: module.StreamingTrackerPanel })));
const StreamingAccountManagerPanel = lazy(() => import("./components/StreamingAccountManagerPanel.js").then((module) => ({ default: module.StreamingAccountManagerPanel })));

const appModuleStartedAt = performance.now();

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
  title: string;
  year: string;
  format: AnimeFormat | "";
  genres: string;
  ageRating: AnimeAgeRating | "";
  posterUrl: string;
  averageScore: string;
  startDate: string;
  releaseStatus: AnimeReleaseStatus | "";
  subtitle: string;
  episodes: string;
  progress: string;
  status: AnimeStatus;
  score: string;
  favorite: boolean;
};

const emptyForm: AnimeForm = {
  title: "",
  year: "",
  format: "",
  genres: "",
  ageRating: "",
  posterUrl: "",
  averageScore: "",
  startDate: "",
  releaseStatus: "",
  subtitle: "",
  episodes: "",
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

const statusLabelKeys: Record<AnimeStatus, string> = {
  PLANNING: "statusPlanning",
  WATCHING: "statusWatching",
  COMPLETED: "statusCompleted",
  ON_HOLD: "statusOnHold",
  DROPPED: "statusDropped",
  REWATCHING: "statusRewatching",
};

function getStatusLabel(locale: AppLocale, status: AnimeStatus): string {
  return translate(locale, "library", statusLabelKeys[status]);
}
function getSeasonLabel(locale: AppLocale, season: string): string {
  const normalized = season.toUpperCase();
  const key = normalized === "WINTER" ? "seasonWinter"
    : normalized === "SPRING" ? "seasonSpring"
    : normalized === "SUMMER" ? "seasonSummer"
    : normalized === "FALL" || normalized === "AUTUMN" ? "seasonFall"
    : null;
  return key ? translate(locale, "library", key) : season;
}

function getRatingTier(score: number | null): "low" | "medium" | "high" | "none" {
  if (score == null || !Number.isFinite(score) || score < 1) return "none";
  if (score <= 4) return "low";
  if (score <= 6) return "medium";
  return "high";
}

/** Returns the visual tier class for a catalogue rating on the 1–10 scale. */
function getRatingBadgeColor(rating: number | null | undefined): "poster-score--low" | "poster-score--medium" | "poster-score--high" | null {
  if (rating == null || !Number.isFinite(rating) || rating < 1 || rating > 10) return null;
  if (rating < 5) return "poster-score--low";
  if (rating < 7) return "poster-score--medium";
  return "poster-score--high";
}

function PersonalRatingControl({
  locale,
  personalScore,
  disabled,
  onSave,
}: {
  locale: AppLocale;
  personalScore: string;
  disabled: boolean;
  onSave: (score: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<number | null>(null);
  const currentScore = personalScore === "" ? null : Number(personalScore) / 10;
  const visibleScore = preview ?? (currentScore == null ? 0 : Math.round(currentScore));
  const ratingTier = getRatingTier(preview ?? currentScore);

  return (
    <div
      className={`personal-rating-control rating-tier-${ratingTier}${open ? " is-open" : ""}`}
      onMouseEnter={() => { if (!disabled) setOpen(true); }}
      onMouseLeave={() => { setOpen(false); setPreview(null); }}
      onFocus={() => { if (!disabled) setOpen(true); }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setOpen(false);
          setPreview(null);
        }
      }}
    >
      <button
        type="button"
        className="personal-rating-trigger"
        aria-expanded={open}
        aria-label={translate(locale, "library", "ratingControlAria")}
        onClick={() => setOpen((current) => !current)}
        disabled={disabled}
      >
        <Star size={19} strokeWidth={1.8} aria-hidden="true" />
        <strong>{currentScore == null ? "—" : currentScore.toFixed(1)}</strong>
        <span>{translate(locale, "library", "personalScore")}</span>
      </button>
      <div className="personal-rating-stars" role="group" aria-label={translate(locale, "library", "ratingScaleAria")} aria-hidden={!open}>
        {Array.from({ length: 10 }, (_, index) => {
          const score = index + 1;
          const active = score <= visibleScore;
          return (
            <button
              type="button"
              key={score}
              className={active ? "is-active" : ""}
              aria-label={`${score} / 10`}
              aria-pressed={currentScore != null && Math.round(currentScore) === score}
              tabIndex={open ? 0 : -1}
              onMouseEnter={() => setPreview(score)}
              onFocus={() => setPreview(score)}
              onClick={() => {
                onSave(String(score * 10));
                setOpen(false);
                setPreview(null);
              }}
              disabled={disabled}
            >
              <Star size={17} strokeWidth={1.9} fill={active ? "currentColor" : "none"} aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

function AnimeFact({ label, value }: {
  label: string;
  value: string | number | null | undefined;
}) {
  if (value == null || value === "") return null;
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function AnimeCover({ url, score, onClick, label, locale, source, priority, onPosterLoad }: {
  url?: string | null;
  locale: AppLocale;
  score?: number | null;
  onClick?: () => void;
  label?: string;
  source?: string | null;
  priority?: boolean;
  onPosterLoad?: (info: PosterLoadInfo) => void;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  // Ignore missing or out-of-range values so the poster never shows a misleading badge.
  const ratingBadgeColor = getRatingBadgeColor(score);

  const content = (
    <>
      {url && !failed ? (
        <img
          src={url}
          alt=""
          width={300}
          height={400}
          loading={priority ? "eager" : "lazy"}
          fetchPriority={priority ? "high" : "auto"}
          decoding="async"
          onLoad={(event: SyntheticEvent<HTMLImageElement>) => onPosterLoad?.({
            source: source?.trim() || "Unknown",
            url,
            naturalWidth: event.currentTarget.naturalWidth,
            naturalHeight: event.currentTarget.naturalHeight,
          })}
          onError={() => setFailed(true)}
        />
      ) : (
        <>
          <span>✦</span>
          <small>ANIME</small>
        </>
      )}
      {ratingBadgeColor && score != null && (
        <span className={`poster-score ${ratingBadgeColor}`} aria-label={`Rating ${score.toFixed(1)} out of 10`}>
          {score.toFixed(1)}
        </span>
      )}
    </>
  );

  return onClick ? (
    <button type="button" className="anime-cover anime-cover-button purple" onClick={onClick} aria-label={label ?? translate(locale, "common", "openAnimePage")}>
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

function getLocalizedAnimeFormat(locale: "ru" | "en" | "ja", format: string | null | undefined): string {
  if (!format) return translate(locale, "library", "formatUnknown");
  const keys: Record<string, string> = { TV: "formatTv", TV_SHORT: "formatTvShort", TV_SPECIAL: "formatTvSpecial", MOVIE: "formatMovie", SPECIAL: "formatSpecial", OVA: "formatOva", ONA: "formatOna", CM: "formatCommercial", PV: "formatPromo", MUSIC: "formatMusic" };
  const key = keys[format];
  return key ? translate(locale, "library", key) : format;
}

function interpolateSyncMessage(locale: "ru" | "en" | "ja", key: string, values: Record<string, string | number>): string {
  let message = translate(locale, "sync", key);
  for (const [name, value] of Object.entries(values)) {
    message = message.replaceAll(`{{${name}}}`, String(value));
  }
  return message;
}

function interpolateLibraryMessage(locale: "ru" | "en" | "ja", key: string, values: Record<string, string | number>): string {
  let message = translate(locale, "library", key);
  for (const [name, value] of Object.entries(values)) {
    message = message.replaceAll(`{{${name}}}`, String(value));
  }
  return message;
}

function App({ streamingRuntime }: { streamingRuntime: StreamingRuntime | null }) {
  const { rows: posterAuditRows, recordPosterLoad, clearAudit: clearPosterAudit } = usePosterAudit();

  useEffect(() => {
    if (!import.meta.env.DEV) return;
    window.__MIDO_POSTER_AUDIT__ = posterAuditRows;
    return () => {
      delete window.__MIDO_POSTER_AUDIT__;
    };
  }, [posterAuditRows]);

  const [activeStreamingRuntime, setActiveStreamingRuntime] = useState(streamingRuntime);
  const [runtimeRefreshing, setRuntimeRefreshing] = useState(false);
  const [runtimeRefreshError, setRuntimeRefreshError] = useState("");

  // The UI mounts before native/local streaming services finish bootstrapping.
  // Adopt the runtime when the entrypoint supplies it without resetting app state.
  useEffect(() => {
    if (streamingRuntime) setActiveStreamingRuntime(streamingRuntime);
  }, [streamingRuntime]);
  const animeGoQueueRunnerRef = useRef<ProviderWriteQueueRunner | null>(null);
  const yummyAnimeQueueRunnerRef = useRef<ProviderWriteQueueRunner | null>(null);

  useEffect(() => {
    const runner = new ProviderWriteQueueRunner(yummyAnimeProviderWriteQueue, async (job) => {
      if (job.provider !== "yummyanime") throw new Error(translate(getAppLocale(), "common", "yummyInvalidWriteProvider"));
      const account = await getYummyAnimeStatus();
      if (!account.connected) throw new Error(translate(getAppLocale(), "common", "yummyAccountDisconnected"));
      if (job.kind === "status" && job.payload.status) {
        await updateYummyAnimePersonalState(job.externalId, { status: job.payload.status });
        return;
      }
      if (job.kind === "favorite" && typeof job.payload.favorite === "boolean") {
        await updateYummyAnimePersonalState(job.externalId, { favorite: job.payload.favorite });
        return;
      }
      throw new Error(translate(getAppLocale(), "common", "yummyUnsupportedWrite"));
    });
    yummyAnimeQueueRunnerRef.current = runner;
    void runner.start();
    return () => {
      runner.stop();
      if (yummyAnimeQueueRunnerRef.current === runner) yummyAnimeQueueRunnerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const accounts = activeStreamingRuntime?.accounts;
    if (!accounts?.setRating && !accounts?.setProgress && !accounts?.setStatus && !accounts?.deleteFromList) return;
    const runner = new ProviderWriteQueueRunner(animeGoProviderWriteQueue, async (job) => {
      if (job.provider !== "animego" || !job.titleUrl) {
        throw new Error(translate(getAppLocale(), "common", "animeGoWriteUrlMissing"));
      }
      if (job.kind === "rating" && typeof job.payload.rating === "number" && accounts.setRating) {
        const result = await accounts.setRating("animego", job.titleUrl, job.payload.rating);
        if (!result.verified) throw new Error(translate(getAppLocale(), "common", "animeGoRatingUnverified"));
        await commitAnimeGoWrite(job.externalId, "score", job.payload.rating * 10);
        return;
      }
      if (job.kind === "progress" && typeof job.payload.progress === "number" && accounts.setProgress) {
        const result = await accounts.setProgress("animego", job.titleUrl, job.payload.progress);
        if (!result.verified) throw new Error(translate(getAppLocale(), "common", "animeGoProgressUnverified"));
        await commitAnimeGoWrite(job.externalId, "progress", job.payload.progress);
        return;
      }
      if (job.kind === "status" && job.payload.status && accounts.setStatus) {
        const result = await accounts.setStatus("animego", job.titleUrl, job.payload.status);
        if (!result.submitted) throw new Error(translate(getAppLocale(), "common", "animeGoStatusNotAccepted"));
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
        if (!result.verified) throw new Error(translate(getAppLocale(), "common", "animeGoDeletionUnverified"));
        return;
      }
      throw new Error(translate(getAppLocale(), "common", "animeGoWriteUnavailable"));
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
        setRuntimeRefreshError(translate(appLocale, "common", "runtimeSessionCreateFailed"));
      }
    } catch (runtimeError) {
      setRuntimeRefreshError(runtimeError instanceof Error
        ? runtimeError.message
        : translate(appLocale, "common", "localApiReconnectFailed"));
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
  const startupReadyLoggedRef = useRef(false);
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
  const [heroImage, setHeroImage] = useState<string | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState("");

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
  const [restoreBackup, setRestoreBackup] = useState<AnimeSnapshotV4 | null>(null);
  const [restorePreview, setRestorePreview] = useState<RestorePreview | null>(null);
  const [restoreFormat, setRestoreFormat] = useState("");
  const [restoring, setRestoring] = useState(false);
  const [deletingLibrary, setDeletingLibrary] = useState(false);
  const restoreInProgressRef = useRef(false);
  const syncInProgressRef = useRef(false);
  const [metadataEnriching, setMetadataEnriching] = useState(false);
  const [metadataProgress, setMetadataProgress] = useState<MetadataEnrichmentProgress | null>(null);
  const [metadataEnrichmentError, setMetadataEnrichmentError] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dataOpen, setDataOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [syncCenterOpen, setSyncCenterOpen] = useState(false);
  const [animeGoSyncing, setAnimeGoSyncing] = useState(false);
  const [syncCenterLoading, setSyncCenterLoading] = useState(false);
  const [syncQueueSummary, setSyncQueueSummary] = useState({ pending: 0, processing: 0, failed: 0, conflicts: 0 });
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
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [historyOperations, setHistoryOperations] = useState<SyncOperation[]>([]);
  const [historySessionRecords, setHistorySessionRecords] = useState<SyncSession[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [historyProviderFilter, setHistoryProviderFilter] = useState<"all" | SyncProvider>("all");
  const [historyStatusFilter, setHistoryStatusFilter] = useState<"all" | SyncOperation["status"]>("all");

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
        setError(data.result?.error || translate(appLocale, "common", "animeGoExtensionListFailed"));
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
          setError(error instanceof Error ? error.message : translate(appLocale, "common", "animeGoImportFailed"));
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
      setError(err instanceof Error ? err.message : translate(appLocale, "common", "watchEventReadFailed"));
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
      const dbStartedAt = performance.now();
      try {
        const databaseName = resolveLibraryDatabaseName(
          window.location.search,
          import.meta.env.DEV,
        );

        // The factory opens the legacy v10 repository for the normal app and
        // the v1 catalog/library adapter only for an existing isolated test DB.
        // It never creates or upgrades an isolated database.
        const db = await openAnimeRepository(databaseName);
        const dbOpenedAt = performance.now();

        if (cancelled) {
          db.close();
          return;
        }

        openedRepository = db;
        setRepository(db);

        const [items, relations] = await Promise.all([db.getAll(), db.getAnimeRelations()]);
        const dbReadAt = performance.now();

        if (import.meta.env.DEV) {
          console.info(
            `[Mido startup] IndexedDB open: ${(dbOpenedAt - dbStartedAt).toFixed(1)} ms; library + relations read: ${(dbReadAt - dbOpenedAt).toFixed(1)} ms; total: ${(dbReadAt - dbStartedAt).toFixed(1)} ms; titles: ${items.length}`,
          );
        }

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
              : translate(appLocale, "common", "libraryOpenFailed"),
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
    if (loading) return;
    const splash = document.getElementById("boot-splash");
    if (!splash) {
      window.dispatchEvent(new Event("mido:library-ready"));
      return;
    }

    // Wait until React has committed and painted the library view, then fade
    // the static HTML splash. Native discovery starts after the fade completes.
    const frame = window.requestAnimationFrame(() => {
      splash.classList.add("is-hidden");
      const delay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 260;
      window.setTimeout(() => {
        splash.remove();
        window.dispatchEvent(new Event("mido:library-ready"));
      }, delay);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [loading]);

  useEffect(() => {
    if (loading || !import.meta.env.DEV || startupReadyLoggedRef.current) return;
    startupReadyLoggedRef.current = true;
    window.requestAnimationFrame(() => {
      const readyAt = performance.now();
      console.info(
        `[Mido startup] page -> library first frame: ${readyAt.toFixed(1)} ms; App module -> ready: ${(readyAt - appModuleStartedAt).toFixed(1)} ms; titles: ${library.length}`,
      );
    });
  }, [loading, library.length]);

  useEffect(() => {
    if ((!historyOpen && !syncCenterOpen) || !repository) return;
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
        if (active) setHistoryError(err instanceof Error ? err.message : translate(appLocale, "common", "historyLoadFailed"));
      })
      .finally(() => {
        if (active) setHistoryLoading(false);
      });
    return () => { active = false; };
  }, [historyOpen, syncCenterOpen, repository]);

  useEffect(() => {
    if (!syncCenterOpen || !repository) return;
    void refreshSyncCenter();
  }, [syncCenterOpen, repository]);

  useEffect(() => {
    if (!settingsOpen) return;
    let active = true;
    setIntegrationStatusLoading(true);
    setIntegrationStatusError("");
    void getIntegrationStatus()
      .then((status) => { if (active) setIntegrationStatus(status); })
      .catch((err: unknown) => {
        if (active) setIntegrationStatusError(err instanceof Error ? err.message : translate(appLocale, "common", "connectionsStatusFailed"));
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
          setCatalogError(err instanceof Error ? err.message : translate(appLocale, "common", "aniListSearchFailed"));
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
    if (!selectedAnime) {
      setAnimeDetails(null);
      setHeroImage(null);
      setDetailsLoading(false);
      setDetailsError("");
      return;
    }

    const controller = new AbortController();
    const externalId = selectedAnime.externalIds.anilist;
    setDetailsLoading(true);
    setDetailsError("");
    setAnimeDetails(null);
    setHeroImage(isDistinctHeroImage(selectedAnime.bannerUrl, selectedAnime.posterUrl) ? selectedAnime.bannerUrl : null);

    void (async () => {
      let dedicatedBanner = isDistinctHeroImage(selectedAnime.bannerUrl, selectedAnime.posterUrl) ? selectedAnime.bannerUrl : null;
      if (externalId) {
        try {
          const details = await fetchAniListAnimeDetails(Number(externalId), controller.signal);
          if (controller.signal.aborted) return;
          setAnimeDetails(details);
          if (isDistinctHeroImage(details.bannerImage, selectedAnime.posterUrl)) dedicatedBanner = details.bannerImage;
        } catch (err) {
          if (err instanceof Error && err.name === "AbortError") return;
          setDetailsError(err instanceof Error ? err.message : translate(appLocale, "common", "detailsLoadFailed"));
        }
      }

      if (!dedicatedBanner) {
        const kitsuBanner = await fetchKitsuAnimeHeroImage(selectedAnime, controller.signal);
        if (controller.signal.aborted) return;
        dedicatedBanner = isDistinctHeroImage(kitsuBanner, selectedAnime.posterUrl) ? kitsuBanner : null;
      }
      if (!controller.signal.aborted) setHeroImage(dedicatedBanner);
    })()
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") return;
        setDetailsError((current) => current || (err instanceof Error ? err.message : translate(appLocale, "common", "wideCoverFailed")));
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailsLoading(false);
      });

    return () => controller.abort();
  }, [selectedAnime]);

  function openAnimeDetails(anime: AnimeIdentity) {
    const localItem = library.find(({ anime: localAnime }) => sharesAnimeIdentity(anime, localAnime));
    if (localItem?.entry) {
      setEditingId(localItem.anime.id);
      setForm({
        ...emptyForm,
        progress: String(localItem.entry.progress ?? 0),
        status: localItem.entry.status,
        score: localItem.entry.score == null ? "" : String(localItem.entry.score),
        favorite: Boolean(localItem.entry.favorite),
      });
    } else {
      setEditingId(null);
      setForm(emptyForm);
    }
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

  const selectedLibraryItem = selectedDisplayAnime
    ? library.find(({ anime }) => sharesAnimeIdentity(selectedDisplayAnime, anime))
    : undefined;

  async function addCatalogAnime(anime: AnimeIdentity) {
    if (!repository || addingCatalogId) return;

    setAddingCatalogId(anime.id);
    setCatalogActionMessage("");
    setCatalogError("");

    try {
      const currentItems = await repository.getAll();
      const existing = currentItems.find(({ anime: current }) =>
        sharesAnimeIdentity(anime, current)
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
        setCatalogActionMessage(translate(appLocale, "library", "catalogAddedForWatchEvent"));
      } else {
        setCatalogActionMessage(existing
          ? translate(appLocale, "library", "catalogInfoUpdated")
          : translate(appLocale, "library", "catalogAddedToPlan"));
      }
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : translate(appLocale, "common", "addAnimeFailed"));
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
      setError(translate(appLocale, "common", "selectedTitleMissing"));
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
      setError(err instanceof Error ? err.message : translate(appLocale, "common", "progressUpdateFailed"));
    } finally {
      setWatchEventSaving(false);
    }
  }

  async function importStreamingAccountSnapshot(snapshot: AnimeSnapshotV4, provider: "animego" | "yummyanime" | "anixart") {
    if (!repository) throw new Error(translate(appLocale, "library", "libraryNotReady"));
    const currentItems = await repository.getAll();
    const reconciled = reconcileStreamingAccountSnapshot(
      snapshot,
      currentItems.map((item) => item.anime),
    );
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
    await repository.mergeSnapshot({ ...reconciled, sourceEntries });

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
              ? interpolateLibraryMessage(appLocale, "yummyImportMetadataPartial", { error: metadataError.message })
              : translate(appLocale, "library", "yummyImportMetadataFailed"),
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
    // A fresh successful account import is the user's explicit signal that
    // the YummyAnime session is available again; revive terminal queue jobs.
    await yummyAnimeProviderWriteQueue.retryFailed();
    await yummyAnimeQueueRunnerRef.current?.wake();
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
      interpolateLibraryMessage(appLocale, "animeGoImportSimpleSummary", { imported: normalized.rows.length, skipped: normalized.skipped }),
    );
  }


  async function importAnixartAccountList(payload: AnixartAccountListSnapshot) {
    const normalized = normalizeAnixartAccountList(payload);
    await importStreamingAccountSnapshot(normalized.snapshot, "anixart");
    const importedCount = normalized.snapshot.anime.length;
    window.alert(
      interpolateLibraryMessage(appLocale, "anixartImportSummary", { imported: importedCount, skipped: normalized.skipped }),
    );
  }

  async function importAnimeGoAccountLists(
    payload: AnimeGoAccountListResponse,
    options: { silent?: boolean; enrichMetadata?: boolean; reconcile?: boolean } = {},
  ) {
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
        .map((item) => [item.anime.externalIds.animego!, item]),
    );
    const outboundChanges: Array<{ externalId: string; titleUrl: string; field: "status" | "progress" | "score"; value: unknown }> = [];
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
      const remoteValues = resolveAnimeGoRemoteValues({
        remote: {
          status: row.entry.status,
          progress: row.entry.progress,
          score: row.entry.score,
        },
        known: {
          progress: row.entry.sourceMetadata?.progressKnown === true,
          score: row.entry.sourceMetadata?.scoreKnown === true,
        },
        baseline: await getAnimeGoBaseline(externalId),
        local: localValues,
      });
      const result = await reconcileAnimeGoEntry({
        externalId,
        animeId: localItem?.anime.id ?? row.anime.id,
        title: row.anime.titles.english ?? row.anime.titles.romaji ?? row.anime.id,
        titleUrl: typeof titleUrl === "string" ? titleUrl : "",
        local: localValues,
        remote: remoteValues,
        ...(localEntry?.updatedAt ? { localUpdatedAt: localEntry.updatedAt } : {}),
        updatedAt: row.entry.updatedAt,
        // AnimeGO exposes the list fetch time, not a per-entry modified time.
        remoteTimestampKnown: false,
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
    for (const baseline of baselineUpdates) await saveAnimeGoBaseline(baseline);
    for (const change of outboundChanges) {
      if (change.field === "status") {
        await animeGoProviderWriteQueue.enqueue({ provider: "animego", kind: "status", externalId: change.externalId, titleUrl: change.titleUrl, payload: { status: change.value as AnimeStatus } });
      } else if (change.field === "progress" && typeof change.value === "number") {
        await animeGoProviderWriteQueue.enqueue({ provider: "animego", kind: "progress", externalId: change.externalId, titleUrl: change.titleUrl, payload: { progress: change.value } });
      } else if (change.field === "score" && typeof change.value === "number" && change.value > 0) {
        await animeGoProviderWriteQueue.enqueue({ provider: "animego", kind: "rating", externalId: change.externalId, titleUrl: change.titleUrl, payload: { rating: Math.max(1, Math.min(10, Math.round(change.value / 10))) } });
      }
    }
    if (outboundChanges.length) await animeGoQueueRunnerRef.current?.wake();
    const progressCount = uniqueRows.filter((row) => row.entry.sourceMetadata?.progressKnown === true).length;
    const scoreCount = uniqueRows.filter((row) => row.entry.sourceMetadata?.scoreKnown === true).length;
    if (!options.silent) {
      const reasons = metadataFailureReasons.size
        ? interpolateLibraryMessage(appLocale, "animeGoImportReasons", {
            reasons: [...metadataFailureReasons.entries()]
              .sort((left, right) => right[1] - left[1])
              .slice(0, 3)
              .map(([reason, count]) => reason + " (" + count + ")")
              .join(", "),
          })
        : "";
      window.alert(interpolateLibraryMessage(appLocale, "animeGoImportDetailedSummary", {
        imported: uniqueRows.length,
        skipped,
        progressCount,
        scoreCount,
        metadataMatched,
        metadataFailed,
        reasons,
      }));
    }
    return { imported: uniqueRows.length, skipped, metadataMatched, metadataFailed, conflicts: detectedConflicts, queued: outboundChanges.length };
  }

  async function prepareAnixartExportImport(file: File): Promise<{ imported: number; skipped: number }> {
    if (!repository) throw new Error(translate(appLocale, "library", "libraryNotReady"));
    if (file.size > 25 * 1024 * 1024) throw new Error(translate(appLocale, "common", "anixartFileTooLarge"));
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
        setCatalogueMatchError(translate(appLocale, "common", "catalogueLinksNotFound"));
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
      setCatalogueMatchError(error instanceof Error ? error.message : translate(appLocale, "common", "catalogueLinksCheckFailed"));
    } finally {
      setCatalogueMatchingId(null);
    }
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
        setMetadataEnrichmentError(translate(appLocale, "common", "metadataNoMalIds"));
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
        err instanceof Error ? err.message : translate(appLocale, "common", "catalogUpdateFailed"),
      );
      await refreshLibrary();
    } finally {
      setMetadataEnriching(false);
    }
  }

  async function downloadSnapshot(snapshot: AnimeSnapshot): Promise<string | null> {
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
      const snapshot = await repository.snapshot();
      const result = await downloadSnapshot(snapshot);
      setError("");
      setBackupExportStatus(
        result === null
          ? translate(appLocale, "common", "backupExportCancelled")
          : result === "browser-download"
            ? translate(appLocale, "common", "backupExportReady")
            : translate(appLocale, "common", "backupExportSaved").replace("{{path}}", result),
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
      setError(message || translate(appLocale, "common", "backupCreateFailed"));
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
        throw new Error(translate(appLocale, "common", "fileTooLarge"));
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
      setDataOpen(false);
      setLibraryOpen(true);
      setError("");
    } catch (err) {
      setImportSnapshot(null);
      setImportAnalysis(null);
      setImportFormat("");
      setImportIdentityDiagnostics(null);

      setError(
        err instanceof Error ? err.message : translate(appLocale, "common", "fileReadFailed"),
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
      if (!repository) throw new Error(translate(appLocale, "common", "libraryNotReadyRuntime"));
      if (syncInProgressRef.current || accountSyncing) {
        throw new Error(translate(appLocale, "common", "waitSyncBeforeRestore"));
      }
      if (restoreInProgressRef.current || metadataEnriching || importing || restoring || saving || addingCatalogId) {
        throw new Error(translate(appLocale, "common", "libraryBusyRuntime"));
      }
      if (file.size > 25 * 1024 * 1024) {
        throw new Error(translate(appLocale, "common", "fileTooLarge"));
      }

      const parsed: unknown = JSON.parse(await file.text());
      const validated = validateSnapshot(parsed);
      const current = await repository.snapshot();
      const preview = createRestorePreview(validated, current);

      setRestoreBackup(validated);
      setRestorePreview(preview);
      setRestoreFormat(`JSON v${validated.schemaVersion}`);
      setDataOpen(false);
      setLibraryOpen(true);
      setError("");
    } catch (err) {
      setRestoreBackup(null);
      setRestorePreview(null);
      setRestoreFormat("");
      setError(err instanceof Error ? err.message : translate(appLocale, "common", "backupReadFailed"));
    } finally {
      input.value = "";
    }
  }

  async function handleConfirmRestore() {
    if (!repository || !restoreBackup || !restorePreview || restoring || restoreInProgressRef.current) return;
    if (syncInProgressRef.current || accountSyncing || metadataEnriching || importing || saving || addingCatalogId) {
      setError(translate(appLocale, "common", "waitOperationsBeforeRestore"));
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
        throw new Error(translate(appLocale, "common", "restorePreviewStale"));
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
      window.alert(translate(appLocale, "common", "restoreComplete"));
    } catch (err) {
      setError(err instanceof Error ? err.message : translate(appLocale, "common", "restoreFailed"));
    } finally {
      restoreInProgressRef.current = false;
      setRestoring(false);
    }
  }

  async function handleClearLocalLibrary() {
    if (!repository || deletingLibrary) return;
    const activeRepository = repository;
    if (syncInProgressRef.current || accountSyncing || restoreInProgressRef.current || metadataEnriching || importing || restoring || saving || addingCatalogId) {
      setError(translate(appLocale, "common", "waitOperationsBeforeClear"));
      return;
    }

    const count = library.length;
    const confirmed = window.confirm(
      translate(appLocale, "common", "clearLibraryConfirm").replace("{{count}}", String(count)),
    );
    if (!confirmed) return;

    const confirmWord = translate(appLocale, "common", "deleteConfirmWord");
    const phrase = window.prompt(
      translate(appLocale, "common", "clearLibraryPrompt").replace("{{word}}", confirmWord),
    );
    if (phrase !== confirmWord) return;

    setDeletingLibrary(true);
    setError("");

    const clear = async () => {
      if (syncInProgressRef.current || accountSyncing || restoreInProgressRef.current || metadataEnriching || importing || restoring || saving || addingCatalogId) {
        throw new Error(translate(appLocale, "common", "clearLibraryRace"));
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
      window.alert(translate(appLocale, "common", "clearLibraryComplete"));
    };

    try {
      if (typeof navigator !== "undefined" && "locks" in navigator) {
        await navigator.locks.request(
          "midahoshi-anime-sync:account-sync",
          { mode: "exclusive", ifAvailable: true },
          async (lock) => {
            if (!lock) {
              throw new Error(translate(appLocale, "common", "clearLibraryOtherTab"));
            }
            await clear();
          },
        );
      } else {
        await clear();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : translate(appLocale, "common", "clearLibraryFailed"));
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
      setSettingsOpen(false);
      setDataOpen(false);
      setLibraryOpen(true);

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
      setError(err instanceof Error ? err.message : translate(appLocale, "common", "accountListFailed"));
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
            setIntegrationStatusError(translate(appLocale, "common", "syncAlreadyRunning"));
            return;
          }
          await runSyncToAccount(provider, true);
        },
      );
    } catch (err) {
      setIntegrationStatusError(
        err instanceof Error ? err.message : translate(appLocale, "common", "syncLockFailed"),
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
        throw new Error(translate(appLocale, "common", "remoteRecordCountMismatch"));
      }
      if (provider === "anilist" && payload.count >= 11000) {
        throw new Error(translate(appLocale, "common", "aniListListLimit"));
      }
      const pendingDeletionIntents = await activeRepository.getDeletionIntents(provider);
      if (pendingDeletionIntents.length > 0 && remoteSnapshot.entries.length === 0) {
        throw new Error(translate(appLocale, "common", "remoteEmptyWithPendingDeletes"));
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
          remoteUpdates.push({ externalId, entry: local.entry });
        } else if (choice?.trim().toLowerCase() === "r") {
          resolvedConflictAnimeIds.add(animeId);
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
          interpolateSyncMessage(appLocale, "deletionConflictPrompt", {
            service: getProviderLabel(provider),
            title: conflict.title,
          }),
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
            baselineMessage = translate(appLocale, "sync", "baselineUpdated");
          } catch (err) {
            baselineMessage = interpolateSyncMessage(appLocale, "baselineUpdateFailed", {
              error: err instanceof Error ? err.message : translate(appLocale, "common", "unknownError"),
            });
          }
        } else {
          baselineMessage = translate(appLocale, "sync", "baselineNotUpdated");
        }
        await activeRepository.updateSyncSession(sessionId, {
          status: "succeeded",
          finishedAt: new Date().toISOString(),
          unchangedCount: plan.unchanged,
          conflictCount: plan.conflicts.length + unresolvedDeletionConflicts,
          recoveredCount: recoveredOperations,
        });
        window.alert(interpolateSyncMessage(appLocale, "syncNoChangesSummary", {
          unchanged: plan.unchanged,
          recovered: recoveredOperations,
          fieldConflicts: plan.conflicts.length,
          deletionConflicts: unresolvedDeletionConflicts,
          skipped: plan.skippedWithoutExternalId,
          baseline: baselineMessage,
        }));
        return;
      }

      const serviceName = getProviderLabel(provider);
      const deletionNames = [
        ...deletionDetection.localRemovals.map((item) =>
          interpolateSyncMessage(appLocale, "deletionLocalRemovalItem", { title: item.title })),
        ...remoteDeletionCandidates.map((item) =>
          interpolateSyncMessage(appLocale, "deletionRemoteCandidateItem", {
            title: item.intent.anime.titles.english || item.intent.anime.titles.romaji || item.intent.animeId,
          })),
      ];
      const deletionPreview = deletionNames.length
        ? interpolateSyncMessage(appLocale, "deletionPreview", {
            count: deletionNames.length,
            items: deletionNames.slice(0, 20).join("\n"),
            more: deletionNames.length > 20
              ? interpolateSyncMessage(appLocale, "moreDeletionItems", { count: deletionNames.length - 20 })
              : "",
          })
        : "";
      const deletionConflictPreview = deletionDetection.conflicts.length
        ? interpolateSyncMessage(appLocale, "deletionConflictPreview", {
            items: deletionDetection.conflicts.slice(0, 10).map((item) =>
              interpolateSyncMessage(appLocale, "deletionConflictItem", { title: item.title })).join("\n"),
            more: deletionDetection.conflicts.length > 10
              ? interpolateSyncMessage(appLocale, "moreDeletionItems", { count: deletionDetection.conflicts.length - 10 })
              : "",
          })
        : "";
      const unfinishedPreview = unfinishedOperations.length
        ? interpolateSyncMessage(appLocale, "unfinishedOperationsPreview", {
            count: unfinishedOperations.length,
            recovered: recoveredOperations,
          })
        : "";
      const confirmed = window.confirm(interpolateSyncMessage(appLocale, "syncPlanConfirm", {
        service: serviceName,
        remoteCreates: remoteCreates.length,
        remoteUpdates: remoteUpdates.length,
        localCreates: localCreates.length,
        localUpdates: localUpdates.length,
        remoteDeletes: remoteDeletionCandidates.length,
        localRemovals: deletionDetection.localRemovals.length,
        unresolvedConflicts: conflictAnimeIds.filter((id) => !resolvedConflictAnimeIds.has(id)).length,
        deletionConflicts: deletionDetection.conflicts.length,
        unfinished: unfinishedPreview,
        deletionPreview,
        deletionConflictPreview,
      }));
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
        const confirmWord = translate(appLocale, "common", "deleteConfirmWord");
        const phrase = window.prompt(interpolateSyncMessage(appLocale, "bulkDeletionPrompt", {
          count: deletionCount,
          word: confirmWord,
        }));
        if (phrase !== confirmWord) {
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
            throw new Error(translate(appLocale, "common", "shikimoriRateIdMissing"));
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
          const message = err instanceof Error ? err.message : translate(appLocale, "common", "unknownWriteError");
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
          updateSyncOperation: (id, update) => activeRepository.updateSyncOperation(id, update),
        },
      );
      failures.push(...deletionResult.failures);

      // HTTP success is only a submission acknowledgement. Re-read the complete
      // account list and confirm every write/delete before marking it succeeded.
      if (remoteChangesToApply.length > 0 || remoteDeletionCandidates.length > 0) {
        try {
          const verificationPayload = await fetchAccountList(provider);
          const verifiedSnapshot = provider === "mal"
            ? parseMyAnimeListApiList(verificationPayload.data)
            : provider === "anilist"
              ? parseAniListAccountList(verificationPayload.data, verificationPayload.scoreFormat as AniListScoreFormat)
              : parseShikimoriAccountList(verificationPayload.data);
          if (verificationPayload.count !== verifiedSnapshot.entries.length) {
            throw new Error(translate(appLocale, "common", "repeatRemoteCountMismatch"));
          }
          if (provider === "anilist" && verificationPayload.count >= 11000) {
            throw new Error("AniList reached the 11,000-entry full-list limit during verification.");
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
          const deletionVerification = await confirmRemoteDeletions(
            remoteDeletionCandidates,
            verifiedSnapshot,
            remoteDeletionJournalOperations.map((operation) => ({
              ...operation,
              ...(operationsAfterUpdates.find((item) => item.id === operation.id) ?? {}),
            })),
            {
              deleteDeletionIntent: (id) => activeRepository.deleteDeletionIntent(id),
              updateSyncOperation: (id, update) => activeRepository.updateSyncOperation(id, update),
            },
          );
          remoteDeleted += deletionVerification.deleted;
          failures.push(...deletionVerification.failures);
        } catch (error) {
          const message = translate(appLocale, "common", "verifyRemoteWriteFailed") + " " +
            (error instanceof Error ? error.message : translate(appLocale, "common", "unknownError"));
          const operationsAfterWrites = await activeRepository.getSyncOperations();
          for (const operation of [...remoteJournalOperations, ...remoteDeletionJournalOperations]) {
            const storedOperation = operationsAfterWrites.find((item) => item.id === operation.id);
            if (storedOperation?.status !== "succeeded" && storedOperation?.status !== "in_progress") continue;
            await activeRepository.updateSyncOperation(operation.id, {
              status: "failed",
              error: message,
            });
          }
          failures.push(message);
        }
      }

      const verifiedJournal = await activeRepository.getSyncOperations();
      remoteSucceeded = verifiedJournal.filter(
        (operation) => operation.sessionId === sessionId &&
          operation.direction === "remote" && operation.status === "succeeded",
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
          const message = err instanceof Error ? err.message : translate(appLocale, "common", "unknownError");
          await activeRepository.updateSyncOperation(operation.id, {
            status: "failed",
            error: message,
          });
          failures.push(
            change.animeId + " (" +
            translate(appLocale, "sync", change.kind === "create" ? "localCreateFailure" : change.kind === "delete" ? "localDeleteFailure" : "localUpdateFailure") +
            ": " + message + ")",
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
            throw new Error(translate(appLocale, "common", "repeatRemoteCountMismatch"));
          }
          if (provider === "anilist" && refreshedPayload.count >= 11000) {
            throw new Error(translate(appLocale, "common", "aniListFullListLimit"));
          }
          await saveProviderBaseline(
            refreshedSnapshot,
            localCreates.map((change) => ({ anime: change.anime })),
          );
        } catch (err) {
          failures.push(interpolateSyncMessage(appLocale, "baselineUpdateFailed", {
            error: err instanceof Error ? err.message : translate(appLocale, "common", "unknownError"),
          }));
        }
      } else {
        warnings.push(translate(appLocale, "sync", "baselineNotUpdatedAfterWrites"));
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
      const lineBreak = String.fromCharCode(10);
      const failureDetails = failures.length ? lineBreak + failures.slice(0, 8).join(lineBreak) : "";
      const warningDetails = warnings.length ? lineBreak + warnings.join(lineBreak) : "";
      window.alert(interpolateSyncMessage(appLocale, "syncCompletedSummary", {
        service: serviceName,
        remoteSucceeded,
        localSucceeded,
        unchanged: plan.unchanged,
        fieldConflicts: plan.conflicts.length,
        deletionConflicts: deletionDetection.conflicts.length,
        remoteDeleted,
        localRemoved,
        recovered: recoveredOperations,
        errorCount: failures.length,
        failureDetails,
        warningDetails,
        backup: translate(appLocale, "sync", "backupDownloaded"),
      }));
    } catch (err) {
      const message = err instanceof Error ? err.message : translate(appLocale, "common", "bidirectionalSyncFailed");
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
          setHistoryError(err instanceof Error ? err.message : translate(appLocale, "common", "historyUpdateAfterSyncFailed"));
        });
    }
  }

  async function handleConfirmImport() {
    if (!repository || !importSnapshot || importing) return;
    if (
      importIdentityDiagnostics?.provider === "shikimori" &&
      importIdentityDiagnostics.matchedInLibrary === 0
    ) {
      setError(translate(appLocale, "common", "shikimoriImportBlocked"));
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
          throw new Error(translate(appLocale, "common", "manualMappingMissing"));
        }
        const match = item.matchedAnime ?? selectedTarget;
        if (!match || match.id === item.imported.id) continue;

        for (const [service, externalId] of Object.entries(item.imported.externalIds)) {
          const existingExternalId = match.externalIds[service as keyof AnimeIdentity["externalIds"]];
          if (existingExternalId && externalId && existingExternalId !== externalId) {
            throw new Error(translate(appLocale, "common", "externalIdMismatch").replace("{{service}}", service));
          }
        }
        if (mappedTargets.has(match.id)) {
          throw new Error(
            translate(appLocale, "common", "duplicateImportedTitle").replace("{{title}}", match.titles.english ?? match.titles.romaji ?? match.id),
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
        translate(appLocale, "common", "importCompleteSummary").replace("{{imported}}", String(importedCount)).replace("{{matched}}", String(matchedCount)),
      );
      if (freshAnalysis.items.some((item) => item.imported.externalIds.myanimelist)) {
        void runMetadataEnrichment();
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : translate(appLocale, "common", "libraryImportFailed"),
      );
    } finally {
      setImporting(false);
    }
  }

  async function handleSubmit(
    event: FormEvent<HTMLFormElement>,
    nextForm: AnimeForm = form,
    targetId: string | null = editingId,
  ) {
    event.preventDefault();
    if (!repository || saving || !targetId) return;

    const previous = library.find((item) => item.anime.id === targetId);
    if (!previous?.entry) {
      setError(translate(appLocale, "common", "personalEntryMissing"));
      return;
    }

    const progress = Number(nextForm.progress);
    const score = nextForm.score.trim() === "" ? null : Number(nextForm.score);
    const totalEpisodes = previous.anime.episodes ?? null;

    if (
      !Number.isSafeInteger(progress) ||
      progress < 0 ||
      (totalEpisodes !== null && progress > totalEpisodes) ||
      (score !== null && (!Number.isFinite(score) || score < 0 || score > 100))
    ) {
      setError(translate(appLocale, "common", "invalidProgressOrScore"));
      return;
    }

    setSaving(true);
    setError("");

    try {
      const entry: AnimeListEntry = {
        ...previous.entry,
        animeId: previous.anime.id,
        status: nextForm.status,
        progress,
        score,
        favorite: nextForm.favorite,
        updatedAt: new Date().toISOString(),
      };

      // Only personal list fields are editable here. Shared catalogue metadata
      // remains owned by metadata providers and is never rewritten by this form.
      await repository.saveEntry(entry);

      // Persist local changes first, then enqueue only the YummyAnime fields
      // supported by its account API. The durable queue retries offline failures.
      const yummyAnimeId = previous.anime.externalIds.yummyanime;
      if (yummyAnimeId) {
        try {
          const sourceEntries = await repository.getSourceEntries(previous.anime.id);
          const hasYummyAnimeAccountEntry = sourceEntries.some((sourceEntry) => sourceEntry.source === "yummyanime");
          if (hasYummyAnimeAccountEntry && nextForm.status !== previous.entry.status) {
            const listIdByStatus: Partial<Record<AnimeStatus, 0 | 1 | 2 | 3 | 5>> = {
              WATCHING: 0, PLANNING: 1, COMPLETED: 2, DROPPED: 3, ON_HOLD: 5,
            };
            const listId = listIdByStatus[nextForm.status];
            if (listId === undefined) {
              setError(translate(appLocale, "common", "yummyStatusUnsupported"));
            } else {
              await yummyAnimeProviderWriteQueue.enqueue({
                provider: "yummyanime",
                kind: "status",
                externalId: yummyAnimeId,
                payload: { status: nextForm.status, listId },
              });
            }
          }
          if (hasYummyAnimeAccountEntry && nextForm.favorite !== previous.entry.favorite) {
            await yummyAnimeProviderWriteQueue.enqueue({
              provider: "yummyanime",
              kind: "favorite",
              externalId: yummyAnimeId,
              payload: { favorite: nextForm.favorite },
            });
          }
          await yummyAnimeQueueRunnerRef.current?.wake();
          const remainingYummyWrites = (await yummyAnimeProviderWriteQueue.list())
            .filter((job) => job.externalId === yummyAnimeId);
          if (remainingYummyWrites.some((job) => job.state === "failed")) {
            setError(translate(appLocale, "common", "yummyWriteFailed"));
          } else if (remainingYummyWrites.length > 0) {
            setError(translate(appLocale, "common", "yummyWriteQueued"));
          }
        } catch {
          setError(translate(appLocale, "common", "yummyWriteQueueFailed"));
        }
      }

      // Queue supported AnimeGO writes after the local save.
      const animeGoTitleUrl = previous.anime.providerMetadata?.animego?.titleUrl;
      const animeGoExternalId = previous.anime.externalIds.animego;
      const previousScore = previous.entry.score ?? null;
      if (animeGoExternalId && typeof animeGoTitleUrl === "string" && score !== previousScore && score !== null) {
        const animeGoRating = Math.round(score / 10);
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
              if (queued) {
                setError(translate(appLocale, "common", "animeGoRatingQueuedRetry"));
              }
            } else {
              setError(translate(appLocale, "common", "animeGoRatingQueuedOffline"));
            }
          } catch {
            setError(translate(appLocale, "common", "animeGoRatingQueueFailed"));
          }
        } else {
          setError(translate(appLocale, "common", "animeGoRatingOutOfRange"));
        }
      }

      if (animeGoExternalId && typeof animeGoTitleUrl === "string" &&
          nextForm.status !== previous.entry.status) {
        try {
          await animeGoProviderWriteQueue.enqueue({
            provider: "animego",
            kind: "status",
            externalId: animeGoExternalId,
            titleUrl: animeGoTitleUrl,
            payload: { status: nextForm.status },
          });
          await animeGoQueueRunnerRef.current?.wake();
        } catch {
          setError(translate(appLocale, "common", "animeGoStatusQueueFailed"));
        }
      }

      const previousProgress = previous.entry.progress ?? 0;
      if (animeGoExternalId && typeof animeGoTitleUrl === "string" && progress !== previousProgress) {
        try {
          await animeGoProviderWriteQueue.enqueue({
            provider: "animego",
            kind: "progress",
            externalId: animeGoExternalId,
            titleUrl: animeGoTitleUrl,
            payload: { progress },
          });
          if (activeStreamingRuntime?.accounts?.setProgress && animeGoQueueRunnerRef.current) {
            await animeGoQueueRunnerRef.current.wake();
            const queued = (await animeGoProviderWriteQueue.list()).some((job) =>
              job.provider === "animego" && job.externalId === animeGoExternalId && job.kind === "progress"
            );
            if (queued) {
              setError(translate(appLocale, "common", "animeGoProgressQueuedRetry"));
            }
          } else {
            setError(translate(appLocale, "common", "animeGoProgressQueuedOffline"));
          }
        } catch {
          setError(translate(appLocale, "common", "animeGoProgressQueueFailed"));
        }
      }

      await refreshLibrary();

    } catch (err) {
      setError(err instanceof Error ? err.message : translate(appLocale, "common", "personalEntrySaveFailed"));
    } finally {
      setSaving(false);
    }
  }

  function saveInlinePersonal(patch: Partial<Pick<AnimeForm, "status" | "progress" | "score" | "favorite">>) {
    const item = selectedLibraryItem;
    if (!item?.entry || saving) return;
    const nextForm = { ...form, ...patch };
    setEditingId(item.anime.id);
    setForm(nextForm);
    void handleSubmit(
      { preventDefault: () => undefined } as FormEvent<HTMLFormElement>,
      nextForm,
      item.anime.id,
    );
  }

  async function handleDelete(id: string) {
    if (!repository) return;
    if (syncInProgressRef.current || restoreInProgressRef.current || accountSyncing) {
      setError(translate(appLocale, "common", "deleteAnimeBusy"));
      return;
    }

    const confirmed = window.confirm(
      translate(appLocale, "library", "deleteAnimeConfirm"),
    );
    if (!confirmed) return;

    try {
      const anime = await repository.getAnime(id);
      if (!anime) throw new Error(translate(appLocale, "common", "animeAlreadyMissing"));
      const sourceEntries = await repository.getSourceEntries(id);
      const animeGoTitleUrl = anime.providerMetadata?.animego?.titleUrl;
      const animeGoExternalId = anime.externalIds.animego;
      if (animeGoExternalId && typeof animeGoTitleUrl === "string" &&
          sourceEntries.some((entry) => entry.source === "animego")) {
        await animeGoProviderWriteQueue.enqueue({
          provider: "animego",
          kind: "delete",
          externalId: animeGoExternalId,
          titleUrl: animeGoTitleUrl,
          payload: {},
        });
        await animeGoQueueRunnerRef.current?.wake();
      }
      const createdAt = new Date().toISOString();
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
      if (deletionIntents.length > 0) {
        downloadSnapshot(await repository.snapshot());
      }
      await repository.deleteAnime(id, deletionIntents);
      await refreshLibrary();
      if (selectedAnime && sharesAnimeIdentity(anime, selectedAnime)) setSelectedAnime(null);
      if (deletionIntents.length > 0) {
        window.alert(translate(appLocale, "common", "animeRemovedLocally"));
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : translate(appLocale, "common", "deleteAnimeFailed"),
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
  const dashboardSummary = useMemo(() => {
    const watchingItems = library
      .filter((item) => item.entry?.status === "WATCHING")
      .sort((a, b) => Date.parse(b.entry?.updatedAt ?? "") - Date.parse(a.entry?.updatedAt ?? ""));
    return {
      watching: watchingItems.length,
      completed: library.filter((item) => item.entry?.status === "COMPLETED").length,
      planned: library.filter((item) => item.entry?.status === "PLANNING").length,
      favorites: library.filter((item) => item.entry?.favorite === true).length,
      recentWatching: watchingItems.slice(0, 4).map(({ anime, entry }) => ({
        id: anime.id,
        title: getAnimeTitleForLocale(anime, appLocale),
        subtitle: anime.titles.romaji ?? "",
        posterUrl: anime.posterUrl ?? null,
        progress: entry?.sourceMetadata?.progressKnown === false ? null : entry?.progress ?? 0,
        episodes: anime.episodes ?? null,
      })),
    };
  }, [library]);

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

  const genreTranslationKeys: Record<string, string> = {
    "Авангард": "genreAvantGarde",
    "Антропоморфизм": "genreAnthropomorphic",
    "Боевые искусства": "genreMartialArts",
    "Вампиры": "genreVampires",
    "Взрослые персонажи": "genreAdultCast",
    "Видеоигры": "genreVideoGames",
    "Военное": "genreMilitary",
    "Выживание": "genreSurvival",
    "Гарем": "genreHarem",
    "Гонки": "genreRacing",
    "Городское фэнтези": "genreUrbanFantasy",
    "Гурман": "genreGourmet",
    "Гэг-юмор": "genreGagHumor",
    "Детектив": "genreMystery",
    "Детское": "genreKids",
    "Дзёсей": "genreJosei",
    "Драма": "genreDrama",
    "Жестокость": "genreGore",
    "Забота о детях": "genreChildcare",
    "Злодейка": "genreVillainess",
    "Игра с высокими ставками": "genreHighStakesGame",
    "Идолы (Жен.)": "genreIdolsFemale",
    "Идолы (Муж.)": "genreIdolsMale",
    "Изобразительное искусство": "genreVisualArts",
    "Исполнительское искусство": "genrePerformingArts",
    "Исторический": "genreHistorical",
    "Исэкай": "genreIsekai",
    "Иясикэй": "genreIyashikei",
    "Командный спорт": "genreTeamSports",
    "Комедия": "genreComedy",
    "Космос": "genreSpace",
    "Кроссдрессинг": "genreCrossdressing",
    "Культура отаку": "genreOtakuCulture",
    "Любовный многоугольник": "genreLovePolygon",
    "Магическая смена пола": "genreGenderBender",
    "Махо-сёдзё": "genreMahouShoujo",
    "Медицина": "genreMedical",
    "Меха": "genreMecha",
    "Мифология": "genreMythology",
    "Музыка": "genreMusic",
    "Образовательное": "genreEducational",
    "Организованная преступность": "genreOrganizedCrime",
    "Пародия": "genreParody",
    "Питомцы": "genrePets",
    "Повседневность": "genreSliceOfLife",
    "Приключения": "genreAdventure",
    "Психологическое": "genrePsychological",
    "Путешествие во времени": "genreTimeTravel",
    "Работа": "genreWork",
    "Реверс-гарем": "genreReverseHarem",
    "Реинкарнация": "genreReincarnation",
    "Романтика": "genreRomance",
    "Романтический подтекст": "genreRomanticSubtext",
    "Самураи": "genreSamurai",
    "Сверхъестественное": "genreSupernatural",
    "Сёдзё": "genreShoujo",
    "Сёдзё-ай": "genreShoujoAi",
    "Сёнен": "genreShounen",
    "Сёнен-ай": "genreShounenAi",
    "Спорт": "genreSports",
    "Спортивные единоборства": "genreCombatSports",
    "Стратегические игры": "genreStrategyGames",
    "Супер сила": "genreSuperPower",
    "Сэйнэн": "genreSeinen",
    "Тайна": "genreSuspense",
    "Триллер": "genreThriller",
    "Ужасы": "genreHorror",
    "Фантастика": "genreSciFi",
    "Фэнтези": "genreFantasy",
    "Хентай": "genreHentai",
    "Хулиганы": "genreDelinquents",
    "Школа": "genreSchool",
    "Шоу-бизнес": "genreShowbiz",
    "Экшен": "genreAction",
    "Эротика": "genreErotica",
    "Этти": "genreEcchi",
  };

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
    if (typeof value !== "string" || !value) return translate(appLocale, "common", "unknownDate");
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? value
      : date.toLocaleString(appLocale === "ru" ? "ru-RU" : appLocale === "ja" ? "ja-JP" : "en-US", { dateStyle: "medium", timeStyle: "short" });
  }

  function historyStatusLabel(status: SyncOperation["status"]) {
    return ({
      pending: translate(appLocale, "sync", "pending"),
      in_progress: translate(appLocale, "sync", "inProgress"),
      succeeded: translate(appLocale, "sync", "success"),
      failed: translate(appLocale, "sync", "failed"),
      cancelled: translate(appLocale, "sync", "cancelled"),
    })[status] ?? translate(appLocale, "common", "unknownStatus");
  }

  function historyAnimeTitle(operation: SyncOperation) {
    const anime = operation.anime ?? library.find((item) => item.anime.id === operation.animeId)?.anime;
    return anime?.titles.english ?? anime?.titles.romaji ?? anime?.titles.native ?? translate(appLocale, "common", "animeIdLabel").replace("{{id}}", operation.animeId);
  }

  async function syncAnimeGoAccount() {
    const accounts = activeStreamingRuntime?.accounts;
    if (!accounts?.fetchList) throw new Error(translate(appLocale, "common", "animeGoNativeUnavailable"));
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
    const missingAnimeGoEntries: string[] = [];
    if (completeSnapshot && repository) {
      for (const item of currentItems) {
        const externalId = item.anime.externalIds.animego;
        if (!externalId || remoteIds.has(externalId)) continue;
        const sourceEntries = await repository.getSourceEntries(item.anime.id);
        if (sourceEntries.some((entry) => entry.source === "animego")) missingAnimeGoEntries.push(item.anime.id);
      }
    }
    const summary = await importAnimeGoAccountLists(payload, { silent: true, enrichMetadata: false, reconcile: true });
    if (completeSnapshot && repository) {
      for (const animeId of missingAnimeGoEntries) await repository.deleteSourceEntry(animeId, "animego");
      if (missingAnimeGoEntries.length) await refreshLibrary();
    }
    await animeGoQueueRunnerRef.current?.start();
    await animeGoQueueRunnerRef.current?.wake();
    const queued = (await animeGoProviderWriteQueue.list()).filter((job) => job.state === "pending" || job.state === "processing").length;
    const conflicts = (await listAnimeGoConflicts()).length;
    return { imported: summary.imported, queued, deleted: missingAnimeGoEntries.length, conflicts };
  }

  async function syncAnimeGoFromCenter() {
    if (animeGoSyncing || accountSyncing) return;
    setAnimeGoSyncing(true);
    setIntegrationStatusError("");
    try {
      await syncAnimeGoAccount();
    } catch (cause) {
      setIntegrationStatusError(cause instanceof Error ? cause.message : translate(appLocale, "common", "animeGoSyncFailed"));
    } finally {
      setAnimeGoSyncing(false);
      await refreshSyncCenter();
    }
  }

  async function refreshSyncCenter() {
    if (!repository) return;
    setSyncCenterLoading(true);
    try {
      const [operations, sessions, jobs, conflicts] = await Promise.all([
        repository.getSyncOperations(),
        repository.getSyncSessions(),
        animeGoProviderWriteQueue.list(),
        listAnimeGoConflicts(),
      ]);
      setHistoryOperations(Array.isArray(operations)
        ? operations.filter((operation): operation is SyncOperation =>
            Boolean(operation && typeof operation.id === "string" && operation.id.length > 0))
        : []);
      setHistorySessionRecords(Array.isArray(sessions)
        ? sessions.filter((session): session is SyncSession =>
            Boolean(session && typeof session.sessionId === "string" && session.sessionId.length > 0))
        : []);
      setSyncQueueSummary({
        pending: jobs.filter((job) => job.state === "pending").length,
        processing: jobs.filter((job) => job.state === "processing").length,
        failed: jobs.filter((job) => job.state === "failed").length,
        conflicts: conflicts.length,
      });
      try {
        setIntegrationStatus(await getIntegrationStatus());
        setIntegrationStatusError("");
      } catch (cause) {
        setIntegrationStatusError(cause instanceof Error ? cause.message : translate(appLocale, "common", "connectionsRefreshFailed"));
      }
    } catch (cause) {
      setIntegrationStatusError(cause instanceof Error ? cause.message : translate(appLocale, "common", "syncStatusRefreshFailed"));
    } finally {
      setSyncCenterLoading(false);
    }
  }

  async function syncProviderFromCenter(provider: SyncProvider) {
    await handleSyncToAccount(provider);
    await refreshSyncCenter();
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
      .catch((err: unknown) => setHistoryError(err instanceof Error ? err.message : translate(appLocale, "common", "historyUpdateFailed")))
      .finally(() => setHistoryLoading(false));
  }

  return (
    <div className="app">
      {restoring && (
        <div className="restore-busy-overlay" role="status" aria-live="polite">
          <div>
            <strong>{translate(appLocale, "common", "restoreBusyTitle")}</strong>
            <span>{translate(appLocale, "common", "restoreBusyDescription")}</span>
          </div>
        </div>
      )}
      <AppSidebar
        locale={appLocale}
        activePage={getActiveAppPage({ searchPageOpen, syncCenterOpen, historyOpen, settingsOpen, dataOpen, preferencesOpen, libraryOpen })}
        settingsLabel={translate(appLocale, "common", "settings")}
        onNavigate={(page: AppPage) => {
          const next = getAppNavigationState(page);
          setSearchPageOpen(next.searchPageOpen);
          setSyncCenterOpen(next.syncCenterOpen);
          setHistoryOpen(next.historyOpen);
          setSettingsOpen(next.settingsOpen);
          setDataOpen(next.dataOpen);
          setPreferencesOpen(next.preferencesOpen);
          setLibraryOpen(next.libraryOpen);
          if (page === "library") {
            setFilters((current) => ({ ...current, status: "ALL" }));
          }
        }}
      />

      <main className="main">
        <header className="topbar">
          <div className="breadcrumb">
            {translate(appLocale, "common", "workspace")} <span>/</span> {preferencesOpen ? translate(appLocale, "common", "appSettings") : dataOpen ? translate(appLocale, "common", "data") : syncCenterOpen ? translate(appLocale, "common", "sync") : searchPageOpen ? translate(appLocale, "common", "catalog") : historyOpen ? translate(appLocale, "common", "history") : settingsOpen ? translate(appLocale, "common", "connections") : libraryOpen ? translate(appLocale, "common", "library") : translate(appLocale, "common", "home")}
          </div>
          <button className="search-launch" onClick={() => { setSyncCenterOpen(false); setDataOpen(false); setPreferencesOpen(false); setSettingsOpen(false); setHistoryOpen(false); setLibraryOpen(false); setSearchPageOpen(true); }} aria-label={translate(appLocale, "common", "openSearch")} title={translate(appLocale, "common", "search")}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="10.8" cy="10.8" r="6.8" />
              <path d="m16 16 5 5" />
            </svg>
          </button>
          <div className="profile">
            <div className="avatar">M</div>
            <span>{preferencesOpen ? translate(appLocale, "common", "profileAppSettings") : dataOpen ? translate(appLocale, "common", "profileImportMaintenance") : syncCenterOpen ? translate(appLocale, "common", "profileSyncCenter") : searchPageOpen ? translate(appLocale, "common", "profileCatalog") : libraryOpen ? translate(appLocale, "common", "profileMyLibrary") : settingsOpen ? translate(appLocale, "common", "profileConnections") : historyOpen ? translate(appLocale, "common", "profileSyncHistory") : translate(appLocale, "common", "profileWelcome")}</span>
          </div>
        </header>

        <div className="content">
          {pendingWatchEvent && (
            <section className="watch-event-panel">
              <div className="watch-event-heading">
                <div>
                  <div className="eyebrow">{translate(appLocale, "common", "watchEventEyebrow")}</div>
                  <h2>{translate(appLocale, "common", "newWatchEvent")}</h2>
                  <p>
                    {pendingWatchEvent.service === "animego" ? "AnimeGO" : pendingWatchEvent.service === "yummyanime" ? "YummyAnime" : "Anixart"}
                    {translate(appLocale, "common", "watchEventEpisode").replace("{{episode}}", String(pendingWatchEvent.episode))}
                  </p>
                </div>
                <button className="secondary-button" type="button" onClick={acknowledgePendingWatchEvent}>{translate(appLocale, "common", "cancelAction")}</button>
              </div>
              <p className="watch-event-title">{pendingWatchEvent.title}</p>
              {pendingWatchEventMatches.length === 0 ? (
                <p className="watch-event-no-match" role="status">
                  {translate(appLocale, "common", "watchEventNotInLibrary").replace("{{title}}", pendingWatchEvent.title)}
                </p>
              ) : (
                <p className="watch-event-match-help">{translate(appLocale, "common", "watchEventExactMatches").replace("{{count}}", String(pendingWatchEventMatches.length))}</p>
              )}
              <label htmlFor="watch-event-anime">{translate(appLocale, "common", "watchEventChooseManually")}</label>
              <select
                id="watch-event-anime"
                className="filter-select watch-event-select"
                value={watchEventTargetId}
                onChange={(event) => setWatchEventTargetId(event.target.value)}
              >
                <option value="">{translate(appLocale, "common", "watchEventChooseAnime")}</option>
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
                  {translate(appLocale, "common", "watchEventFindAndAdd")}
                </button>
              )}
              <div className="watch-event-meta">
                <span>{translate(appLocale, "common", "watchEventPosition")}: {pendingWatchEvent.currentTimeSeconds == null ? translate(appLocale, "common", "watchEventPositionUnknown") : Math.floor(pendingWatchEvent.currentTimeSeconds / 60) + " " + translate(appLocale, "common", "minutesShort")}</span>
                <span>{translate(appLocale, "common", "source")}: {new URL(pendingWatchEvent.sourceUrl).hostname}</span>
              </div>
              <button
                className="add-button"
                type="button"
                disabled={!watchEventTargetId || watchEventSaving}
                onClick={() => void applyPendingWatchEvent()}
              >
                {watchEventSaving ? translate(appLocale, "common", "watchEventSaving") : translate(appLocale, "common", "confirmUpdateProgress")}
              </button>
            </section>
          )}
          {settingsOpen && (
            <section className="integration-settings">
              <div className="connections-page-heading">
                <div className="eyebrow">{translate(appLocale, "common", "accountsSessions")}</div>
                <h1>{translate(appLocale, "common", "connectionsTitle")}</h1>
                <p>{translate(appLocale, "common", "connectionsDescription")}</p>
              </div>
              <div className="section-heading">
                <div>
                  <div className="eyebrow">{translate(appLocale, "common", "accountConnections")}</div>
                  <h2>{translate(appLocale, "common", "accountConnectionsTitle")}</h2>
                  <p>{translate(appLocale, "common", "accountAuthDescription")}</p>
                </div>
                <button className="secondary-button" onClick={() => {
                  setIntegrationStatusLoading(true);
                  void getIntegrationStatus()
                    .then(setIntegrationStatus)
                    .catch((err: unknown) => setIntegrationStatusError(err instanceof Error ? err.message : translate(appLocale, "common", "connectionRefreshFailed")))
                    .finally(() => setIntegrationStatusLoading(false));
                }} disabled={integrationStatusLoading}>
                  {integrationStatusLoading ? translate(appLocale, "common", "checking") : translate(appLocale, "common", "refresh")}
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
                          ? translate(appLocale, "common", "checkingConnection")
                          : !integrationStatus
                            ? translate(appLocale, "common", "localApiUnavailable")
                            : !status?.configured
                              ? (routeProvider === "mal" ? translate(appLocale, "common", "needMalClient") : routeProvider === "anilist" ? translate(appLocale, "common", "needAniListClient") : translate(appLocale, "common", "needShikimoriClient"))
                              : status.connected
                                ? translate(appLocale, "common", "connectedAccount").replace("{{username}}", status.username || translate(appLocale, "common", "user"))
                                : translate(appLocale, "common", "configuredNotConnected")}
                      </p>
                    </div>
                    <div className={"integration-state " + (status?.connected ? "connected" : "")}>
                      {status?.connected ? translate(appLocale, "common", "connected") : status?.configured ? translate(appLocale, "common", "notConnected") : translate(appLocale, "common", "notConfigured")}
                    </div>
                    {status?.connected ? (
                      <>
                        <button className="add-button" disabled={importing} onClick={() => void handleImportFromAccount(routeProvider)}>
                          {importing ? translate(appLocale, "common", "loading") : translate(appLocale, "common", "importList")}
                        </button>
                        <button className="secondary-button" disabled={accountSyncing !== null} onClick={() => void handleSyncToAccount(routeProvider)}>
                          {accountSyncing === routeProvider ? translate(appLocale, "common", "syncing") : translate(appLocale, "common", "synchronize")}
                        </button>
                        <button className="secondary-button" onClick={() => {
                          void disconnectIntegration(routeProvider)
                            .then(() => getIntegrationStatus())
                            .then(setIntegrationStatus)
                            .catch((err: unknown) => setIntegrationStatusError(err instanceof Error ? err.message : translate(appLocale, "common", "accountDisconnectFailed")));
                        }}>{translate(appLocale, "common", "disconnect")}</button>
                      </>
                    ) : (
                      <button className="add-button" disabled={!status?.configured || integrationStatusLoading} onClick={() => connectIntegration(routeProvider)}>
                        {translate(appLocale, "common", "connectAccount")}
                      </button>
                    )}
                  </article>
                );
              })}
              <Suspense fallback={<div className="empty-state">{translate(appLocale, "common", "loadingConnections")}</div>}>
              <StreamingAccountManagerPanel
                locale={appLocale}
                runtime={activeStreamingRuntime}
                onRetryRuntime={retryStreamingRuntime}
                runtimeRefreshing={runtimeRefreshing}
                runtimeRefreshError={runtimeRefreshError}
                onImportAnimeGoList={async (payload) => { await importAnimeGoAccountLists(payload); }}
                onImportAnixartList={importAnixartAccountList}
                onMigrateAnixartMetadata={async () => {
                  if (!repository) throw new Error(translate(appLocale, "library", "libraryNotReady"));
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
                  if (!repository) throw new Error(translate(appLocale, "library", "libraryNotReady"));
                  const sourceEntries = await repository.getSourceEntries(conflict.animeId);
                  const sourceEntry = sourceEntries.find((entry) => entry.source === "animego");
                  if (!sourceEntry) throw new Error(translate(appLocale, "common", "animeGoSourceEntryMissing"));
                  if (choice === "remote") {
                    const timestamp = new Date().toISOString();
                    const localEntry = await repository.getEntry(conflict.animeId);
                    if (!localEntry) throw new Error(translate(appLocale, "common", "localAnimeEntryMissing"));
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
                    if (!conflict.titleUrl) throw new Error(translate(appLocale, "common", "animeGoTitleLinkMissing"));
                    if (conflict.field === "status") {
                      await animeGoProviderWriteQueue.enqueue({ provider: "animego", kind: "status", externalId: conflict.externalId, titleUrl: conflict.titleUrl, payload: { status: conflict.localValue as AnimeStatus } });
                    } else if (conflict.field === "progress") {
                      await animeGoProviderWriteQueue.enqueue({ provider: "animego", kind: "progress", externalId: conflict.externalId, titleUrl: conflict.titleUrl, payload: { progress: Number(conflict.localValue) } });
                    } else if (typeof conflict.localValue === "number" && conflict.localValue > 0) {
                      await animeGoProviderWriteQueue.enqueue({ provider: "animego", kind: "rating", externalId: conflict.externalId, titleUrl: conflict.titleUrl, payload: { rating: Math.max(1, Math.min(10, Math.round(conflict.localValue / 10))) } });
                    }
                    await animeGoQueueRunnerRef.current?.wake();
                  }
                  await refreshLibrary();
                  return listAnimeGoConflicts();
                }}
                onSyncAnimeGo={syncAnimeGoAccount}
              >
                <StreamingTrackerPanel
                  locale={appLocale}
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
                />
              </StreamingAccountManagerPanel>
              </Suspense>
              <div className="integration-security-note">
                <strong>{translate(appLocale, "common", "accountSecurity")}</strong> {translate(appLocale, "common", "accountSecurityDescription")}
              </div>
            </section>
          )}
          {settingsOpen ? null : dataOpen ? (
            <Suspense fallback={<div className="empty-state">{translate(appLocale, "common", "loadingDataManagement")}</div>}>
            <DataManagementPanel
              locale={appLocale}
              libraryCount={library.length}
              loading={loading}
              repositoryReady={Boolean(repository)}
              backupExporting={backupExporting}
              backupExportStatus={backupExportStatus}
              error={error}
              importing={importing}
              restoring={restoring}
              deletingLibrary={deletingLibrary}
              busy={syncInProgressRef.current || accountSyncing !== null || metadataEnriching || importing || restoring || backupExporting || saving || addingCatalogId !== null}
              onExport={() => void handleExport()}
              onImportFile={(event) => void handleImportFile(event)}
              onRestoreFile={(event) => void handleRestoreFile(event)}
              onClearLibrary={() => void handleClearLocalLibrary()}
              onOpenHistory={() => { setDataOpen(false); setHistoryOpen(true); }}
            />
            </Suspense>
          ) : preferencesOpen ? (
            <Suspense fallback={<div className="empty-state">{translate(appLocale, "common", "loadingSettings")}</div>}>
            <SettingsPanel
              locale={appLocale}
              onLocaleChange={(next) => { setAppLocale(next); saveAppLocale(next); }}
            />
            </Suspense>
          ) : syncCenterOpen ? (
            <Suspense fallback={<div className="empty-state">{translate(appLocale, "common", "loadingSyncCenter")}</div>}>
            <SyncCenterPanel
              locale={appLocale}
              libraryCount={library.length}
              integrationStatus={integrationStatus}
              integrationStatusError={integrationStatusError}
              runtime={activeStreamingRuntime}
              accountSyncing={accountSyncing}
              animeGoSyncing={animeGoSyncing}
              sessions={historySessionRecords}
              operations={historyOperations}
              queue={syncQueueSummary}
              queueLoading={syncCenterLoading}
              onSyncProvider={(provider) => void syncProviderFromCenter(provider)}
              onSyncAnimeGo={() => void syncAnimeGoFromCenter()}
              onRefresh={() => void refreshSyncCenter()}
              onOpenConnections={() => { setSyncCenterOpen(false); setSettingsOpen(true); }}
              onOpenHistory={() => { setSyncCenterOpen(false); setHistoryOpen(true); }}
            />
            </Suspense>
          ) : historyOpen ? (
            <section className="sync-history-page">
              <div className="history-heading">
                <div>
                  <div className="eyebrow">{translate(appLocale, "sync", "historyEyebrow")}</div>
                  <h1>{translate(appLocale, "sync", "historyTitle")}</h1>
                  <p>{translate(appLocale, "sync", "historyDescription")}</p>
                </div>
                <div className="history-heading-actions">
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => downloadSyncHistory(historySessionRecords, historyOperations)}
                    disabled={historyOperations.length === 0 && historySessionRecords.length === 0}
                    title={translate(appLocale, "sync", "exportAll")}
                  >
                    ↓ {translate(appLocale, "sync", "exportJson")}
                  </button>
                  <button className="secondary-button" type="button" onClick={refreshHistory} disabled={historyLoading || !repository}>
                    {historyLoading ? translate(appLocale, "sync", "refreshing") : translate(appLocale, "sync", "refresh")}
                  </button>
                </div>
              </div>

              {historyError && <div className="error-message" role="alert">{historyError}</div>}

              <div className="history-overview">
                <article><span>{translate(appLocale, "sync", "totalSessions")}</span><strong>{historySessionRecords.length}</strong></article>
                <article><span>{translate(appLocale, "sync", "noChanges")}</span><strong>{historySessionRecords.filter((session) => session.status === "succeeded" && session.operationCount === 0).length}</strong></article>
                <article><span>{translate(appLocale, "sync", "successfulSessions")}</span><strong className="history-count-success">{historySessionRecords.filter((session) => session.status === "succeeded").length}</strong></article>
                <article><span>{translate(appLocale, "sync", "failedSessions")}</span><strong className="history-count-failed">{historySessionRecords.filter((session) => session.status === "failed").length}</strong></article>
                <article><span>{translate(appLocale, "sync", "totalOperations")}</span><strong>{historyOperations.length}</strong></article>
              </div>

              <div className="history-toolbar">
                <label>
                  {translate(appLocale, "sync", "service")}
                  <select className="filter-select" value={historyProviderFilter} onChange={(event) => setHistoryProviderFilter(event.target.value as typeof historyProviderFilter)}>
                    <option value="all">{translate(appLocale, "sync", "allServices")}</option>
                    <option value="mal">MyAnimeList</option>
                    <option value="anilist">AniList</option>
                    <option value="shikimori">Shikimori</option>
                  </select>
                </label>
                <label>
                  {translate(appLocale, "sync", "status")}
                  <select className="filter-select" value={historyStatusFilter} onChange={(event) => setHistoryStatusFilter(event.target.value as typeof historyStatusFilter)}>
                    <option value="all">{translate(appLocale, "sync", "allStatuses")}</option>
                    <option value="pending">{translate(appLocale, "sync", "waiting")}</option>
                    <option value="in_progress">{translate(appLocale, "sync", "inProgress")}</option>
                    <option value="succeeded">{translate(appLocale, "sync", "success")}</option>
                    <option value="failed">{translate(appLocale, "sync", "failed")}</option>
                    <option value="cancelled">{translate(appLocale, "sync", "cancelled")}</option>
                  </select>
                </label>
                <span>{translate(appLocale, "sync", "operationSessionCount").replace("{{operations}}", String(filteredHistoryOperations.length)).replace("{{sessions}}", String(historySessions.length))}</span>
              </div>

              {historyLoading && historyOperations.length === 0 ? (
                <div className="empty-state"><div className="empty-icon">◷</div><h3>{translate(appLocale, "sync", "loadingHistory")}</h3><p>{translate(appLocale, "sync", "readingLocalJournal")}</p></div>
              ) : historySessions.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-icon">◷</div>
                  <h3>{historyOperations.length === 0 ? translate(appLocale, "sync", "historyEmpty") : translate(appLocale, "sync", "noResults")}</h3>
                  <p>{historyOperations.length === 0 && historySessionRecords.length === 0 ? translate(appLocale, "sync", "historyEmptyHint") : translate(appLocale, "sync", "historyFilterHint")}</p>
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
                            <div className="history-session-id-row">
                              <small className="history-session-id" title={session.sessionId}>{session.sessionId}</small>
                              <button
                                className="history-copy-id"
                                type="button"
                                title={translate(appLocale, "sync", "copySessionId")}
                                aria-label={translate(appLocale, "sync", "copySessionId")}
                                onClick={() => { void navigator.clipboard?.writeText(session.sessionId); }}
                              >
                                <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="8" height="9" rx="1.5" /><path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H11" /></svg>
                              </button>
                            </div>
                            <span className={"history-session-status " + session.status}>
                              {session.status === "running" ? translate(appLocale, "sync", "running") : session.status === "succeeded" ? translate(appLocale, "sync", "success") : session.status === "failed" ? translate(appLocale, "sync", "failed") : translate(appLocale, "sync", "cancelled")}
                            </span>
                          </div>
                          <div className="history-session-summary">
                            <span className="history-stat-badge history-stat-badge--success" title={translate(appLocale, "sync", "successCount")}>✓ {succeeded} {translate(appLocale, "sync", "successCount")}</span>
                            {pending > 0 && <span className="history-stat-badge history-stat-badge--pending">◷ {pending} {translate(appLocale, "sync", "pending")}</span>}
                            {failed > 0 && <span className="history-stat-badge history-stat-badge--failed">! {failed} {translate(appLocale, "sync", "errorCount")}</span>}
                            <span className="history-stat-badge history-stat-badge--neutral">↻ {session.operationCount} {translate(appLocale, "sync", "operations")}</span>
                            <span className="history-stat-badge history-stat-badge--muted">· {session.unchangedCount} {translate(appLocale, "sync", "unchanged")}</span>
                            {hasUnfinished && (
                              <button
                                className="secondary-button"
                                type="button"
                                disabled={accountSyncing !== null}
                                onClick={() => void handleSyncToAccount(session.provider)}
                                title={translate(appLocale, "sync", "recheckDescription")}
                              >
                                {accountSyncing === session.provider ? translate(appLocale, "sync", "checking") : translate(appLocale, "sync", "recheckContinue")}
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
                                    {operation.direction === "remote" ? translate(appLocale, "sync", "sendingToService") : translate(appLocale, "sync", "writingToLibrary")}
                                    {" · "}{operation.kind === "create" ? translate(appLocale, "sync", "create") : operation.kind === "delete" ? translate(appLocale, "sync", "delete") : translate(appLocale, "sync", "update")}
                                    {" · "}{getProviderLabel(operation.provider)}
                                  </small>
                                </span>
                                <span className={"history-status-label " + operation.status}>{historyStatusLabel(operation.status)}</span>
                                <span className="history-operation-time">{formatHistoryDate(operation.updatedAt)}</span>
                              </summary>
                              <div className="history-operation-details">
                                <div><span>{translate(appLocale, "library", "status")}</span><strong>{operation.entry?.status ? getStatusLabel(appLocale, operation.entry.status) ?? translate(appLocale, "library", "unknownStatus") : translate(appLocale, "sync", "noData")}</strong></div>
                                <div><span>{translate(appLocale, "library", "progress")}</span><strong>{operation.entry?.progress ?? "—"}{operation.entry?.progress != null ? " " + translate(appLocale, "library", "episodesShort") : ""}</strong></div>
                                <div><span>{translate(appLocale, "library", "personalScore")}</span><strong>{operation.entry?.score == null || operation.entry.score === 0 ? translate(appLocale, "library", "notRated") : operation.entry.score + " / 100"}</strong></div>
                                {operation.provider === "anilist" && <div><span>{translate(appLocale, "library", "favorite")}</span><strong>{operation.entry?.favorite == null ? translate(appLocale, "sync", "noData") : operation.entry.favorite ? translate(appLocale, "sync", "yes") : translate(appLocale, "sync", "no")}</strong></div>}
                                {operation.externalId && <div><span>{translate(appLocale, "library", "externalId")}</span><strong>{operation.externalId}</strong></div>}
                                <div><span>{translate(appLocale, "sync", "attempts")}</span><strong>{operation.attempts ?? 0}</strong></div>
                                {operation.error && <div className="history-operation-error"><span>{translate(appLocale, "sync", "failed")}</span><strong>{operation.error}</strong></div>}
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
          ) : libraryOpen ? (
            <>
          <section className="library-page-intro">
            <div>
              <div className="eyebrow">{translate(appLocale, "library", "collectionEyebrow")}</div>
              <h1>{translate(appLocale, "library", "title")}</h1>
              <p>{loading ? translate(appLocale, "library", "loadingCollection") : translateCount(appLocale, "library", "localTitleCount", library.length)}</p>
            </div>
            <button className="add-button" type="button" onClick={() => setSearchPageOpen(true)}>
              <Search size={16} /> {translate(appLocale, "library", "addFromCatalog")}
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
              <div className="stat-name">{translate(appLocale, "common", "total")}</div>
              <div className="stat-number">
                {loading ? "..." : library.length}
              </div>
              <div className="stat-note">{translate(appLocale, "library", "animeEntries")}</div>
            </div>

            <div className="stat-card">
              <div className="stat-icon green-bg">✓</div>
              <div className="stat-name">{translate(appLocale, "common", "completed")}</div>
              <div className="stat-number">{completed.length}</div>
              <div className="stat-note">{translate(appLocale, "library", "completedTitles")}</div>
            </div>

            <div className="stat-card">
              <div className="stat-icon blue-bg">◷</div>
              <div className="stat-name">{translate(appLocale, "common", "watching")}</div>
              <div className="stat-number">{watching.length}</div>
              <div className="stat-note">{translate(appLocale, "library", "activeTitles")}</div>
            </div>

            <div className="stat-card">
              <div className="stat-icon orange-bg">★</div>
              <div className="stat-name">{translate(appLocale, "library", "favorite")}</div>
              <div className="stat-number">{favorites.length}</div>
              <div className="stat-note">{translate(appLocale, "library", "favoriteWorks")}</div>
            </div>
          </section>

          <section className="sync-card">
            <div className="sync-symbol">⇄</div>
            <div className="sync-info">
              <h3>{translate(appLocale, "library", "librarySync")}</h3>
              <p>{translate(appLocale, "library", "librarySyncDescription")}</p>
            </div>
            <div className="sync-status">
              <span className="status-dot" />
              {translate(appLocale, "library", "localLibrary")}
            </div>
            <button className="secondary-button" onClick={() => setSettingsOpen(true)}>
              {translate(appLocale, "library", "connect")} →
            </button>
          </section>

          {restoreBackup && restorePreview && (
            <section className="import-preview restore-preview">
              <div className="import-preview-heading">
                <div>
                  <div className="eyebrow">{translate(appLocale, "library", "fullRestoreEyebrow")}</div>
                  <h2>{translate(appLocale, "library", "restorePreviewTitle")}</h2>
                  <p>{translate(appLocale, "library", "restorePreviewDescription")}</p>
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
                  {translate(appLocale, "library", "cancel")}
                </button>
              </div>

              <div className="import-summary restore-summary">
                <div className="import-summary-card"><span>{translate(appLocale, "library", "totalChanges")}</span><strong>{restorePreview.summary.total}</strong></div>
                <div className="import-summary-card new"><span>{translate(appLocale, "library", "willBeAdded")}</span><strong>{restorePreview.summary.added}</strong></div>
                <div className="import-summary-card matched"><span>{translate(appLocale, "library", "willUpdate")}</span><strong>{restorePreview.summary.updated}</strong></div>
                <div className="import-summary-card review"><span>{translate(appLocale, "library", "willBeRemoved")}</span><strong>{restorePreview.summary.removed}</strong></div>
                <div className="import-summary-card"><span>{translate(appLocale, "library", "unchanged")}</span><strong>{restorePreview.summary.unchanged}</strong></div>
              </div>

              <div className="restore-collections">
                {([
                  [translate(appLocale, "library", "anime"), restorePreview.collections.anime],
                  [translate(appLocale, "library", "sourceEntries"), restorePreview.collections.sourceEntries],
                  [translate(appLocale, "library", "conflictResolutions"), restorePreview.collections.conflictResolutions],
                  [translate(appLocale, "library", "animeRelations"), restorePreview.collections.animeRelations],
                  [translate(appLocale, "library", "pendingDeletions"), restorePreview.collections.deletionIntents],
                ] as const).map(([label, counts]) => (
                  <div className="restore-collection-row" key={label}>
                    <strong>{label}</strong>
                    <span>+{counts.added} · {translate(appLocale, "library", "willUpdate").toLowerCase()} {counts.updated} · {translate(appLocale, "library", "willBeRemoved").toLowerCase()} {counts.removed}</span>
                  </div>
                ))}
              </div>

              {restorePreview.conflicts.length > 0 && (
                <div className="import-safety-note">
                  <strong>{translate(appLocale, "library", "restoreIdChanges").replace("{{count}}", String(restorePreview.conflicts.length))}</strong>
                  <p>{translate(appLocale, "library", "restoreIdWarning")}</p>
                </div>
              )}

              <div className="restore-warning">
                <strong>{translate(appLocale, "library", "restoreAttention")}</strong>
                <p>{translate(appLocale, "library", "restoreDetailsWarning")}</p>
                <p>{translate(appLocale, "library", "restoreFileConfirmation").replace("{{file}}", restoreFormat)}</p>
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
                  {translate(appLocale, "library", "cancelAction")}
                </button>
                <button
                  className="add-button restore-confirm-button"
                  onClick={() => void handleConfirmRestore()}
                  disabled={restoring || accountSyncing !== null || metadataEnriching || importing || saving || addingCatalogId !== null}
                >
                  {restoring ? translate(appLocale, "library", "restoring") : translate(appLocale, "library", "restoreLibrary")}
                </button>
              </div>
            </section>
          )}

          {importSnapshot && importAnalysis && (
            <section className="import-preview">
              <div className="import-preview-heading">
                <div>
                  <div className="eyebrow">{translate(appLocale, "library", "importCenterEyebrow")}</div>
                  <h2>{translate(appLocale, "library", "importPreviewTitle")}</h2>
                  <p>
                    {importFormat === "Anixart export"
                      ? translate(appLocale, "library", "anixartImportPolicy")
                      : translate(appLocale, "library", "strictIdImportPolicy")}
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
                  {translate(appLocale, "library", "cancelImport")}
                </button>
              </div>

              <div className="import-summary">
                <div className="import-summary-card">
                  <span>{translate(appLocale, "library", "total")}</span>
                  <strong>{importAnalysis.summary.total}</strong>
                </div>

                <div className="import-summary-card new">
                  <span>{translate(appLocale, "library", "newTitles")}</span>
                  <strong>{Math.max(0, importAnalysis.summary.new - (manualImportMappingCount))}</strong>
                </div>

                <div className="import-summary-card matched">
                  <span>{translate(appLocale, "library", "matches")}</span>
                  <strong>{importAnalysis.summary.matched + (manualImportMappingCount)}</strong>
                </div>

              </div>

              <div className="import-file-info">
                <span>{translate(appLocale, "library", "fileFormat").replace("{{format}}", importFormat || `JSON v${importSnapshot.schemaVersion}`)}</span>
                <span>{translate(appLocale, "library", "libraryEntriesCount").replace("{{count}}", String(importSnapshot.entries.length))}</span>
                {importSnapshot.schemaVersion === 4 && <span>{translate(appLocale, "library", "sourceEntriesCount").replace("{{count}}", String(importSnapshot.sourceEntries.length))}</span>}
              </div>

              {Object.keys(importSuggestions).length > 0 && (
                <div className="import-title-suggestions">
                  <strong>{translate(appLocale, "library", "possibleTitleMatches")}</strong>
                  <p>{translate(appLocale, "library", "suggestionsOnly")}</p>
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
                          <option value="">{translate(appLocale, "library", "keepSeparate")}</option>
                          {suggestions.map((suggestion) => (
                            <option
                              key={suggestion.anime.id}
                              value={suggestion.anime.id}
                              disabled={Object.entries(importManualMappings).some(([otherId, targetId]) => otherId !== importedId && targetId === suggestion.anime.id) || importAnalysis.items.some((item) => item.imported.id !== importedId && item.matchedAnime?.id === suggestion.anime.id)}
                            >
                              {suggestion.anime.titles.english ?? suggestion.anime.titles.romaji ?? suggestion.anime.id}
                              {" · "}{suggestion.matchKind === "exact-title" ? translate(appLocale, "library", "exactTitle") : translate(appLocale, "library", "similarTitle")}
                              {" · "}{Math.round(suggestion.score * 100)}%
                              {suggestion.anime.year ? ` · ${suggestion.anime.year}` : ""}
                              {suggestion.anime.episodes != null ? ` · ${suggestion.anime.episodes} ${translate(appLocale, "library", "episodesShort")}` : ""}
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
                  <strong>{translate(appLocale, "library", "sharedCatalogSearch")}</strong>
                  <p>{translate(appLocale, "library", "sharedCatalogSearchHelp")}</p>
                  <div className="import-catalogue-match-row">
                    <select
                      value={catalogueMatchTargetId}
                      onChange={(event) => setCatalogueMatchTargetId(event.target.value)}
                      disabled={Boolean(catalogueMatchingId) || importing}
                    >
                      <option value="">{translate(appLocale, "library", "chooseTitleToSearch")}</option>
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
                      {catalogueMatchingId ? translate(appLocale, "library", "catalogSearchLoading") : translate(appLocale, "library", "checkCatalogLinks")}
                    </button>
                  </div>
                  {catalogueMatchError && <p className="metadata-progress-error" role="status">{catalogueMatchError}</p>}
                </div>
              )}

              {importIdentityDiagnostics?.provider === "shikimori" && (
                <div className="import-safety-note">
                  <strong>{translate(appLocale, "library", "shikimoriMalAudit")}</strong>
                  <p>
                    {translate(appLocale, "library", "malIdsFound").replace("{{found}}", String(importIdentityDiagnostics.withMyAnimeListId)).replace("{{total}}", String(importIdentityDiagnostics.total))}
                    {translate(appLocale, "library", "withoutMalIds").replace("{{count}}", String(importIdentityDiagnostics.withoutMyAnimeListId))}
                    {translate(appLocale, "library", "matchedByMal").replace("{{count}}", String(importIdentityDiagnostics.matchedInLibrary))}
                  </p>
                  {importIdentityDiagnostics.apiReportedWithMyAnimeListId !== null &&
                    importIdentityDiagnostics.apiReportedWithMyAnimeListId !== importIdentityDiagnostics.withMyAnimeListId && (
                      <p>
                        {translate(appLocale, "library", "shikimoriApiMismatch").replace("{{reported}}", String(importIdentityDiagnostics.apiReportedWithMyAnimeListId)).replace("{{parsed}}", String(importIdentityDiagnostics.withMyAnimeListId))}
                      </p>
                    )}
                  {importIdentityDiagnostics.sampleMissingAnimeIds.length > 0 && (
                    <p>{translate(appLocale, "library", "sampleShikimoriIds").replace("{{ids}}", importIdentityDiagnostics.sampleMissingAnimeIds.join(", "))}</p>
                  )}
                  {importIdentityDiagnostics.sampleUnmatchedTitles.length > 0 && (
                    <p>{translate(appLocale, "library", "sampleUnmatchedMal").replace("{{ids}}", importIdentityDiagnostics.sampleUnmatchedTitles.join("; "))}</p>
                  )}
                  {importIdentityDiagnostics.matchedInLibrary === 0 && (
                    <p>{translate(appLocale, "library", "importBlocked")}</p>
                  )}
                </div>
              )}

              {hasDuplicateManualImportTargets && (
                <div className="import-safety-note">
                  <strong>{translate(appLocale, "library", "duplicateManualMapping")}</strong>
                  <p>{translate(appLocale, "library", "duplicateManualMappingHelp")}</p>
                </div>
              )}

              <div className="import-safety-note">
                <strong>{translate(appLocale, "library", "readyToImport")}</strong>
                <p>
                  {translate(appLocale, "library", "readyToImportHelp")}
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
                  {translate(appLocale, "library", "cancelAction")}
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
                  {importing ? translate(appLocale, "library", "importing") : translate(appLocale, "library", "importTitles").replace("{{count}}", String(importSnapshot.anime.length))}
                </button>
              </div>
            </section>
          )}

          <section className="anime-section">
            <div className="section-heading">
              <div>
                <h2>{translate(appLocale, "library", "title")}</h2>
                <p>
                  {loading
                    ? translate(appLocale, "library", "loadingData")
                     : translate(appLocale, "library", "foundCount").replace("{{visible}}", String(filteredLibrary.length)).replace("{{total}}", String(library.length))}
                </p>
              </div>
            </div>

            <div className="library-toolbar">
              <button className="secondary-button" onClick={() => setSearchPageOpen(true)}>{translate(appLocale, "library", "searchAnime")}</button>
              <button className="secondary-button" onClick={() => setFiltersOpen((value) => !value)}>
                {translate(appLocale, "library", "filters")} {filtersOpen ? "−" : "+"}
              </button>
              <span className="filter-result-count">{translate(appLocale, "library", "filterResultCount").replace("{{count}}", String(filteredLibrary.length))}</span>
            </div>

            <MetadataEnrichmentPanel
              library={library.map((item) => item.anime)}
              locale={appLocale}
              onApply={async (target, externalIds) => {
                if (!repository) throw new Error(translate(appLocale, "library", "libraryNotReady"));
                await repository.updateAnimeExternalIds(target.id, externalIds);
                await refreshLibrary();
              }}
            />

            {repository && (
              <DuplicateReviewPanel
                library={library.map((item) => item.anime)}
                locale={appLocale}
                repository={repository}
                onMerged={refreshLibrary}
              />
            )}

            <SameWorkReviewPanel
              library={library.map((item) => item.anime)}
              locale={appLocale}
              relations={animeRelations}
              onApprove={async (relation) => {
                if (!repository) throw new Error(translate(appLocale, "library", "libraryNotReady"));
                const source = await repository.getAnime(relation.sourceAnimeId);
                const target = await repository.getAnime(relation.targetAnimeId);
                if (!source || !target) throw new Error(translate(appLocale, "library", "staleCard"));
                const seasonEvidence = getAnimeSeasonEvidence(source, target);
                if (seasonEvidence.conflict || seasonEvidence.ambiguous) {
                  throw new Error(translate(appLocale, "library", "seasonAmbiguous"));
                }
                if (!relation.identityEvidence?.length) {
                  throw new Error(translate(appLocale, "library", "sameWorkNeedsId"));
                }
                const existing = await repository.getAnimeRelations(source.id);
                if (existing.some((item) => item.type === "SAME_WORK" &&
                  ((item.sourceAnimeId === source.id && item.targetAnimeId === target.id) ||
                   (item.sourceAnimeId === target.id && item.targetAnimeId === source.id)))) {
                  throw new Error(translate(appLocale, "library", "alreadyLinked"));
                }
                await repository.saveAnimeRelation(relation);
                await refreshLibrary();
              }}
            />

            {library.some((item) => item.anime.externalIds.myanimelist) && (
              <button
                className="secondary-button metadata-refresh-button"
                onClick={() => void runMetadataEnrichment()}
                disabled={metadataEnriching}
              >
                {metadataEnriching ? translate(appLocale, "library", "catalogUpdating") : translate(appLocale, "library", "refreshCatalog")}
              </button>
            )}

            {(metadataProgress || metadataEnrichmentError) && (
              <div className="metadata-progress" role="status">
                <div className="metadata-progress-heading">
                  <strong>{metadataEnriching ? translate(appLocale, "library", "enrichLibrary") : translate(appLocale, "library", "metadataUpdating")}</strong>
                  {metadataProgress && <span>{metadataProgress.completed} / {metadataProgress.total}</span>}
                </div>
                {metadataProgress && (
                  <>
                    <progress value={metadataProgress.completed} max={metadataProgress.total || 1} />
                    <p>
                      {translate(appLocale, "library", "metadataProgressSummary").replace("{{provider}}", metadataProgress.provider).replace("{{matched}}", String(metadataProgress.matched)).replace("{{missing}}", String(metadataProgress.missing))}
                      
                    </p>
                  </>
                )}
                {metadataEnrichmentError && <p className="metadata-progress-error">{metadataEnrichmentError}</p>}
                {!metadataEnriching && metadataEnrichmentError && (
                  <button className="small-action" onClick={() => void runMetadataEnrichment()}>
                    {translate(appLocale, "library", "retry")}
                  </button>
                )}
                {!metadataEnriching && !metadataEnrichmentError && metadataProgress && metadataProgress.completed === metadataProgress.total && (
                  <p className="metadata-progress-success">{translate(appLocale, "library", "metadataProgressComplete")}</p>
                )}
              </div>
            )}

            {filtersOpen && (
              <div className="library-filters">
                <div className="filter-section">
                  <h3>{translate(appLocale, "library", "yearOfRelease")} <span title={translate(appLocale, "library", "yearRangeTooltip")}>ⓘ</span></h3>
                  <div className="year-range">
                    <label>{translate(appLocale, "library", "from")} <input type="number" min="1959" max={new Date().getFullYear() + 1} value={filters.yearFrom} onChange={(event) => setFilters((v) => ({ ...v, yearFrom: Math.max(1959, Number(event.target.value) || 1959) }))} /></label>
                    <label>{translate(appLocale, "library", "to")} <input type="number" min="1959" max={new Date().getFullYear() + 1} value={filters.yearTo} onChange={(event) => setFilters((v) => ({ ...v, yearTo: Math.min(new Date().getFullYear() + 1, Math.max(v.yearFrom, Number(event.target.value) || v.yearFrom)) }))} /></label>
                  </div>
                </div>
                <div className="filter-section">
                  <h3>{translate(appLocale, "library", "statusInList")}</h3>
                  <div className="filter-options">
                    <label><input type="radio" checked={filters.status === "ALL"} onChange={() => setFilters((v) => ({ ...v, status: "ALL" }))} /> {translate(appLocale, "library", "allStatuses")}</label>
                    {Object.keys(statusLabelKeys).map((value) => <label key={value}><input type="radio" checked={filters.status === value} onChange={() => setFilters((v) => ({ ...v, status: value as LibraryFilters["status"] }))} /> {getStatusLabel(appLocale, value as AnimeStatus)}</label>)}
                  </div>
                </div>
                <div className="filter-section">
                  <h3>{translate(appLocale, "library", "genres")} <span title={translate(appLocale, "library", "genreCycleTooltip")}>ⓘ</span></h3>
                  <p className="filter-hint">{translate(appLocale, "library", "genreFilterHint")}</p>
                  <div className="genre-grid">
                    {genres.map((genre) => <button type="button" key={genre} className={`genre-chip ${filters.genres[genre] ?? ""}`} onClick={() => cycleGenre(genre)}>{filters.genres[genre] === "include" ? "＋ " : filters.genres[genre] === "exclude" ? "− " : ""}{genreTranslationKeys[genre] ? translate(appLocale, "library", genreTranslationKeys[genre]) : genre}</button>)}
                  </div>
                  <label className="filter-check"><input type="checkbox" checked={filters.strictGenres} onChange={(event) => setFilters((v) => ({ ...v, strictGenres: event.target.checked }))} /> {translate(appLocale, "library", "strictGenreMatch")} <span title={translate(appLocale, "library", "strictGenreTooltip")}>ⓘ</span></label>
                </div>
                <div className="filter-section">
                  <h3>{translate(appLocale, "library", "formatType")}</h3><div className="filter-options">
                    {([["TV","formatTv"],["TV_SHORT","formatTvShort"],["TV_SPECIAL","formatTvSpecial"],["MOVIE","formatMovie"],["SPECIAL","formatSpecial"],["OVA","formatOva"],["ONA","formatOna"],["CM","formatCommercial"],["PV","formatPromo"],["MUSIC","formatMusic"]] as const).map(([value,label]) => <label key={value}><input type="checkbox" checked={filters.formats.includes(value)} onChange={() => toggleArrayFilter("formats", value)} /> {translate(appLocale, "library", label)}</label>)}
                  </div>
                </div>
                <div className="filter-section">
                  <h3>{translate(appLocale, "library", "releaseStatus")} <span title={translate(appLocale, "library", "releaseStatusTooltip")}>ⓘ</span></h3><div className="filter-options">
                    {([["ONGOING","releaseOngoing"],["ANNOUNCED","releaseAnnounced"],["RELEASED","releaseReleased"]] as const).map(([value,label]) => <label key={value}><input type="checkbox" checked={filters.releaseStatuses.includes(value)} onChange={() => toggleArrayFilter("releaseStatuses", value)} /> {translate(appLocale, "library", label)}</label>)}
                    <label><input type="checkbox" checked={filters.recentOnly} onChange={(event) => setFilters((v) => ({ ...v, recentOnly: event.target.checked }))} /> {translate(appLocale, "library", "recently")} <span title={translate(appLocale, "library", "recentOnlyTooltip")}>ⓘ</span></label>
                  </div>
                </div>
                <div className="filter-section">
                  <h3>{translate(appLocale, "library", "ageRating")} <span title={translate(appLocale, "library", "ageRatingTooltip")}>ⓘ</span></h3>
                  <div className="filter-options">{(["G","PG","PG13","R17","R+","RX"] as const).map((value) => <label key={value}><input type="checkbox" checked={filters.ageRatings.includes(value)} onChange={() => toggleArrayFilter("ageRatings", value)} /> {value === "PG13" ? "PG-13" : value === "R17" ? "R-17" : value}</label>)}</div>
                </div>
                <div className="filter-section">
                  <h3>{translate(appLocale, "library", "episodeCountFilter")} <span title={translate(appLocale, "library", "episodeCountTooltip")}>ⓘ</span></h3>
                  <div className="filter-options">{([["SHORT","episodeRangeShort"],["MEDIUM","episodeRangeMedium"],["LONG","episodeRangeLong"],["VERY_LONG","episodeRangeVeryLong"]] as const).map(([value,label]) => <label key={value}><input type="checkbox" checked={filters.episodeRanges.includes(value)} onChange={() => toggleArrayFilter("episodeRanges", value)} /> {translate(appLocale, "library", label)}</label>)}</div>
                </div>
                <div className="filter-actions"><button className="cancel-button" onClick={() => setFilters(DEFAULT_LIBRARY_FILTERS)}>{translate(appLocale, "library", "resetFilters")}</button><button className="add-button" onClick={() => setFiltersOpen(false)}>{translate(appLocale, "library", "applyFilters")}</button></div>
              </div>
            )}

            {loading ? (
              <div className="empty-state">{translate(appLocale, "library", "loadingLibrary")}</div>
            ) : filteredLibrary.length === 0 ? (
              <div className="empty-state">
                <div className="empty-icon">✦</div>
                <h3>
                  {library.length === 0
                    ? translate(appLocale, "library", "empty")
                    : translate(appLocale, "library", "noResults")}
                </h3>
                <p>
                  {library.length === 0
                    ? translate(appLocale, "library", "emptyLibraryHint")
                    : translate(appLocale, "library", "emptyFilterHint")}
                </p>
                {library.length === 0 && (
                  <button className="add-button" type="button" onClick={() => setSearchPageOpen(true)}>
                    ＋ {translate(appLocale, "library", "findInCatalog")}
                  </button>
                )}
              </div>
            ) : (
              <div className="anime-list">
                {filteredLibrary.map(({ anime, entry }, index) => {
                  const title = getAnimeTitleForLocale(anime, appLocale);

                  const totalEpisodes = anime.episodes;
                  const progressKnown = entry?.sourceMetadata?.progressKnown !== false;
                  const progress = progressKnown ? entry?.progress ?? 0 : null;

                  const percent =
                    progress !== null && typeof totalEpisodes === "number" && totalEpisodes > 0
                      ? Math.min(100, Math.round((progress / totalEpisodes) * 100))
                      : 0;
                  const releaseStatusLabel = anime.releaseStatus === "ONGOING"
                    ? translate(appLocale, "library", "releaseOngoing")
                    : anime.releaseStatus === "ANNOUNCED"
                      ? translate(appLocale, "library", "releaseAnnounced")
                      : anime.releaseStatus === "RELEASED"
                        ? translate(appLocale, "library", "releaseReleased")
                        : null;

                  return (
                    <article className="anime-card" key={anime.id}>
                      <AnimeCover
                        locale={appLocale}
                        url={anime.posterUrl ?? null}
                        source={anime.posterSource ?? null}
                        score={getAnimePosterScore(anime)}
                        priority={index === 0}
                        onPosterLoad={recordPosterLoad}
                        onClick={() => openAnimeDetails(anime)}
                        label={translate(appLocale, "library", "openAnimePage").replace("{{title}}", title)}
                      />

                      <div className="anime-details">
                        <h3><button type="button" className="library-detail-title" onClick={() => openAnimeDetails(anime)}>{title}</button></h3>
                        <p className="anime-subtitle">{anime.titles.romaji ?? " "}</p>
                        <div className="anime-catalog-meta">
                          {[getLocalizedAnimeFormat(appLocale, anime.format), anime.year, anime.season ? `${getSeasonLabel(appLocale, anime.season)} ${anime.seasonYear ?? ""}`.trim() : null, anime.ageRating, anime.startDate, anime.endDate, releaseStatusLabel, anime.episodes != null ? `${anime.episodes} ${translate(appLocale, "library", "episodesShort")}` : null, anime.episodesAired != null ? `${anime.episodesAired} ${translate(appLocale, "library", "aired")}` : null, anime.durationMinutes != null ? `${anime.durationMinutes} ${translate(appLocale, "library", "minutes")}` : null, anime.countryOfOrigin, anime.sourceMaterial, ...(anime.genres ?? [])].filter(Boolean).join(" · ") || translate(appLocale, "library", "noMetadataYet")}
                        </div>
                        {Object.entries(anime.providerScores ?? {}).some(([, metrics]) => metrics.averageScore || metrics.meanScore) && (
                          <div className="anime-catalog-meta">
                            {Object.entries(anime.providerScores ?? {}).flatMap(([provider, metrics]) => {
                              const label = ({ myanimelist: "MAL", anilist: "AniList", shikimori: "Shikimori", animego: "AnimeGO", anixart: "AnixART", yummyanime: "YummyAnime" } as Record<string, string>)[provider] ?? provider;
                              return [
                                ...(metrics.averageScore ? [`${label} ${translate(appLocale, "library", "averageScoreKind")}: ${metrics.averageScore.value} / ${metrics.averageScore.scale}${metrics.averageScore.voteCount != null ? ` (${translate(appLocale, "library", "votesCount").replace("{{count}}", String(metrics.averageScore.voteCount))})` : ""}`] : []),
                                ...(metrics.meanScore ? [`${label} ${translate(appLocale, "library", "meanScoreKind")}: ${metrics.meanScore.value} / ${metrics.meanScore.scale}${metrics.meanScore.voteCount != null ? ` (${translate(appLocale, "library", "votesCount").replace("{{count}}", String(metrics.meanScore.voteCount))})` : ""}`] : []),
                              ];
                            }).join(" · ")}
                          </div>
                        )}
                        {(anime.themes?.length || anime.demographics?.length || anime.studios?.length || anime.producers?.length || anime.licensors?.length || anime.tags?.length || anime.staff?.length) ? (
                          <div className="anime-catalog-meta">
                            {[
                              anime.themes?.length ? `${translate(appLocale, "library", "themes")}: ${anime.themes.join(", ")}` : null,
                              anime.demographics?.length ? `${translate(appLocale, "library", "demographics")}: ${anime.demographics.join(", ")}` : null,
                              anime.studios?.length ? `${translate(appLocale, "library", "studio")}: ${anime.studios.map((studio) => studio.name).join(", ")}` : null,
                              anime.producers?.length ? `${translate(appLocale, "library", "producers")}: ${anime.producers.map((producer) => producer.name).join(", ")}` : null,
                              anime.licensors?.length ? `${translate(appLocale, "library", "licensors")}: ${anime.licensors.map((licensor) => licensor.name).join(", ")}` : null,
                              anime.tags?.length ? `${translate(appLocale, "library", "tags")}: ${anime.tags.slice(0, 5).map((tag) => tag.name).join(", ")}` : null,
                              anime.staff?.length ? `${translate(appLocale, "library", "staff")}: ${anime.staff.slice(0, 3).map((person) => person.name).join(", ")}` : null,
                            ].filter(Boolean).join(" · ")}
                          </div>
                        ) : null}

                        {entry && (
                          <>
                            <div className="anime-meta">
                              <span className="status-label">
                                {entry.source === "anixart" && entry.sourceMetadata?.statusKnown === false && entry.favorite ? translate(appLocale, "library", "favorite") : getStatusLabel(appLocale, entry.status)}
                              </span>
                              {entry.favorite && <span className="favorite-label" aria-label={translate(appLocale, "library", "inFavorites")}>★</span>}
                              {entry.score !== null && <span className="score-label">{translate(appLocale, "library", "myRatingLabel")}: {(entry.score / 10).toFixed(1)}/10</span>}
                            </div>

                            <div className="progress-info">
                              <span>
                                {progress === null
                                  ? translate(appLocale, "library", "progressNotProvided").replace("{{total}}", typeof totalEpisodes === "number" ? ` · ${translate(appLocale, "library", "totalEpisodesShort")} ${totalEpisodes} ${translate(appLocale, "library", "episodesShort")}` : "")
                                  : typeof totalEpisodes === "number" && totalEpisodes > 0
                                    ? translate(appLocale, "library", "episodeProgress").replace("{{progress}}", String(progress)).replace("{{total}}", String(totalEpisodes))
                                    : translate(appLocale, "library", "episodesWatched").replace("{{count}}", String(progress))}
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


                    </article>
                  );
                })}
              </div>
            )}
            {import.meta.env.DEV && (
              <Suspense fallback={<div className="empty-state">{translate(appLocale, "common", "loadingPosterAudit")}</div>}>
                <PosterAuditPanel rows={posterAuditRows} locale={appLocale} onClear={clearPosterAudit} />
              </Suspense>
            )}
          </section>

          <footer>
            <span>mido-anime-sync</span>
            <span>{translate(appLocale, "library", "libraryTagline")}</span>
          </footer>
            </>
          ) : (
            <Suspense fallback={<div className="empty-state">{translate(appLocale, "common", "loadingHome")}</div>}>
            <HomeDashboard
              locale={appLocale}
              total={library.length}
              watching={dashboardSummary.watching}
              completed={dashboardSummary.completed}
              planned={dashboardSummary.planned}
              favorites={dashboardSummary.favorites}
              loading={loading}
              recentWatching={dashboardSummary.recentWatching}
              onOpenLibrary={() => { setLibraryOpen(true); setSettingsOpen(false); setHistoryOpen(false); }}
              onOpenCatalog={() => setSearchPageOpen(true)}
              onOpenConnections={() => { setLibraryOpen(false); setHistoryOpen(false); setSettingsOpen(true); }}
              onOpenHistory={() => { setLibraryOpen(false); setSettingsOpen(false); setHistoryOpen(true); }}
            />
            </Suspense>
          )}
        </div>
      </main>

      {searchPageOpen && (
        <div className="search-page">
          <header className="search-page-header">
            <div>
              <span className="catalog-eyebrow">{translate(appLocale, "library", "catalogEyebrow")}</span>
              <h1>{translate(appLocale, "library", "catalogTitle")}</h1>
            </div>
            <span className="catalog-source-label">AniList · AnimeGO · Anixart · YummyAnime</span>
          </header>
          <div className="search-page-content">
            <div className="search-input-wrap">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="10.8" cy="10.8" r="6.8" />
                <path d="m16 16 5 5" />
              </svg>
              <input autoFocus className="search-input" type="search" aria-label={translate(appLocale, "library", "searchCatalogAriaLabel")} placeholder={translate(appLocale, "library", "searchCatalogPlaceholder")} value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} />
            </div>
            <div className="search-results-heading"><h2>{translate(appLocale, "library", "alreadyInLibrary")}</h2><span>{searchResults.length}</span></div>
            {searchQuery.trim().length < 2 ? (
              <div className="catalog-hint">{translate(appLocale, "library", "catalogSearchHint")}</div>
            ) : searchResults.length === 0 ? (
              <div className="catalog-hint">{translate(appLocale, "library", "libraryNoMatches")}</div>
            ) : (
              <div className="search-results-list">
                {searchResults.map(({ anime, entry }) => <article className="search-result-card" key={anime.id}>
                  <div className="search-result-poster">{anime.posterUrl ? <img src={anime.posterUrl} alt="" loading="lazy" /> : <span>✦</span>}{anime.averageScore != null && <b className={`poster-score ${anime.averageScore >= 8 ? "excellent" : anime.averageScore >= 7 ? "good" : anime.averageScore >= 5 ? "average" : "poor"}`}>{anime.averageScore.toFixed(1)}</b>}</div>
                  <div className="search-result-details"><button className="detail-title-button" disabled={!anime.externalIds.anilist} title={!anime.externalIds.anilist ? translate(appLocale, "library", "detailUnavailable") : translate(appLocale, "library", "openDetail")} onClick={() => openAnimeDetails(anime)}>{anime.titles.english ?? anime.titles.romaji ?? anime.titles.native ?? translate(appLocale, "library", "noTitle")}</button><p>{anime.titles.romaji ?? anime.titles.native ?? ""}</p><div>{anime.format ?? translate(appLocale, "library", "formatUnknown")}{anime.year ? ` · ${anime.year}` : ""}</div><small>{(anime.genres ?? []).join(" · ") || translate(appLocale, "library", "genresMissing")}</small>{entry && <span className="status-label">{getStatusLabel(appLocale, entry.status)}</span>}</div>
                </article>)}
              </div>
            )}

            <div className="catalog-heading-row">
              <div className="search-results-heading"><h2>{translate(appLocale, "library", "anilistResults")}</h2><span>{catalogResults.filter((anime) => !hideAnimeInMyLists || !library.some(({ anime: local }) => local.id === anime.id || (anime.externalIds.myanimelist != null && local.externalIds.myanimelist === anime.externalIds.myanimelist) || (anime.externalIds.anilist != null && local.externalIds.anilist === anime.externalIds.anilist))).length}</span></div>
              <label className="catalog-hide-toggle"><input type="checkbox" checked={hideAnimeInMyLists} onChange={(event) => setHideAnimeInMyLists(event.target.checked)} /> {translate(appLocale, "library", "hideInMyLists")}</label>
            </div>
            {catalogLoading && <p className="catalog-hint">{translate(appLocale, "library", "searchAniList")}</p>}
            {catalogError && <p className="catalog-error" role="alert">{catalogError}</p>}
            {catalogActionMessage && <p className="catalog-success" role="status">{catalogActionMessage}</p>}
            {searchQuery.trim().length >= 2 && !catalogLoading && !catalogError && catalogResults.length === 0 && <p className="catalog-hint">{translate(appLocale, "library", "anilistNoResults")}</p>}
            {catalogResults.length > 0 && (
              <div className="search-results-list">
                {catalogResults
                  .filter((anime) => !hideAnimeInMyLists || !library.some(({ anime: local }) =>
                    local.id === anime.id ||
                    (anime.externalIds.myanimelist != null && local.externalIds.myanimelist === anime.externalIds.myanimelist) ||
                    (anime.externalIds.anilist != null && local.externalIds.anilist === anime.externalIds.anilist)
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
                        <button className="detail-title-button" onClick={() => openAnimeDetails(anime)}>{anime.titles.english ?? anime.titles.romaji ?? anime.titles.native ?? translate(appLocale, "library", "noTitle")}</button>
                        <p>{anime.titles.romaji ?? anime.titles.native ?? ""}</p>
                        <div>{getLocalizedAnimeFormat(appLocale, anime.format)}{anime.year ? ` · ${anime.year}` : ""}{anime.episodes ? ` · ${anime.episodes} ${translate(appLocale, "library", "episodesShort")}` : ""}</div>
                        <small>{(anime.genres ?? []).join(" · ")}</small>
                        <button className="catalog-add-button" disabled={addingCatalogId !== null} onClick={() => void addCatalogAnime(anime)}>
                          {addingCatalogId === anime.id ? translate(appLocale, "library", "saving") : pendingWatchEvent ? translate(appLocale, "library", "addAndSelectWatch") : existing?.entry ? translate(appLocale, "library", "updateData") : existing ? translate(appLocale, "library", "addToList") : translate(appLocale, "library", "addToLibrary")}
                        </button>
                      </div>
                    </article>;
                  })}
              </div>
            )}
            <Suspense fallback={<div className="empty-state">{translate(appLocale, "common", "loadingCatalog")}</div>}>
              <StreamingCatalogPanel query={searchQuery} onImport={addCatalogAnime} onImportSnapshot={importYummyAnimeSnapshot} locale={appLocale} accountManager={activeStreamingRuntime?.accounts ?? null} />
            </Suspense>
          </div>
        </div>
      )}

      {selectedAnime && (
        <div className="anime-detail-overlay">
          <section className="anime-detail-page" role="dialog" aria-modal="true" aria-labelledby="anime-detail-title">
            <header className="anime-detail-header">
              <span>{translate(appLocale, "library", "detailPage")}</span>
              <button type="button" onClick={() => setSelectedAnime(null)} aria-label={translate(appLocale, "library", "closeDetail")} title={translate(appLocale, "library", "back")}>←</button>
            </header>
            {detailsLoading && <p className="catalog-hint">{translate(appLocale, "library", "loadingDetails")}</p>}
            {detailsError && <p className="catalog-error" role="alert">{detailsError}</p>}
            {selectedDisplayAnime && (
              <>
                <div
                  className={`anime-detail-banner ${heroImage ? "" : "anime-detail-banner-fallback"}`}
                  style={{
                    backgroundImage: [
                      "linear-gradient(90deg, #101016 0%, #10101655 52%, #10101699 100%)",
                      heroImage ? `url("${heroImage}")` : "none",
                    ].join(", "),
                  }}
                  aria-hidden="true"
                />
                <div className="anime-detail-main">
                  {selectedDisplayAnime.posterUrl
                    ? <img className="anime-detail-poster" src={selectedDisplayAnime.posterUrl} alt={getAnimeTitleForLocale(selectedDisplayAnime, appLocale)} />
                    : <div className="anime-detail-poster anime-detail-poster-placeholder" aria-hidden="true">✦</div>}
                  <div className="anime-detail-heading">
                    <h1 id="anime-detail-title">{getAnimeTitleForLocale(selectedDisplayAnime, appLocale)}</h1>
                    <p>{selectedDisplayAnime.titles.romaji ?? ""}</p>
                    {selectedDisplayAnime.titles.native && <p>{selectedDisplayAnime.titles.native}</p>}
                    <div className="anime-detail-tags">
                      <span>{selectedDisplayAnime.format ?? translate(appLocale, "library", "formatUnknown")}</span>
                      {selectedDisplayAnime.year && <span>{selectedDisplayAnime.year}</span>}
                      {selectedDisplayAnime.episodes && <span>{selectedDisplayAnime.episodes} {translate(appLocale, "library", "episodesShort")}</span>}
                      <PersonalRatingControl locale={appLocale} personalScore={form.score} disabled={saving} onSave={(score) => saveInlinePersonal({ score })} />
                    </div>
                    <div className="anime-detail-genres">{(selectedDisplayAnime.genres ?? []).map((genre) => <span key={genre}>{genre}</span>)}</div>
                    {selectedLibraryItem?.entry ? (
                      <div className="anime-detail-inline-controls" aria-label={translate(appLocale, "library", "libraryManagement")}>
                        <div className="anime-detail-inline-field anime-detail-status-field">
                          <span>{translate(appLocale, "library", "watchStatus")}</span>
                          <WatchStatusSelect
                            locale={appLocale}
                            value={form.status}
                            disabled={saving}
                            onChange={(status) => saveInlinePersonal({ status })}
                          />
                        </div>
                        <label className="anime-detail-inline-field anime-detail-progress-field">
                          <span>{translate(appLocale, "library", "progress")}</span>
                          <div className="anime-detail-progress-control">
                            <input
                              type="number"
                              min="0"
                              max={typeof selectedDisplayAnime.episodes === "number" && selectedDisplayAnime.episodes > 0 ? selectedDisplayAnime.episodes : undefined}
                              step="1"
                              inputMode="numeric"
                              value={form.progress}
                              aria-label={translate(appLocale, "library", "episodeProgress").replace("{{progress}}", form.progress || "0").replace("{{total}}", String(selectedDisplayAnime.episodes ?? "—"))}
                              onChange={(event) => setForm((current) => ({ ...current, progress: event.target.value }))}
                              onBlur={() => saveInlinePersonal({ progress: form.progress })}
                              disabled={saving}
                            />
                            <span className="anime-detail-progress-divider" aria-hidden="true">/</span>
                            <span className="anime-detail-progress-total">
                              {typeof selectedDisplayAnime.episodes === "number" && selectedDisplayAnime.episodes > 0 ? selectedDisplayAnime.episodes : "—"}
                            </span>
                          </div>
                        </label>
                        <button
                          type="button"
                          className={`favorite-toggle ${form.favorite ? "is-favorite" : ""}`}
                          aria-pressed={form.favorite}
                          onClick={() => saveInlinePersonal({ favorite: !form.favorite })}
                          disabled={saving}
                        >
                          <span aria-hidden="true">{form.favorite ? "★" : "☆"}</span>
                          {form.favorite ? translate(appLocale, "library", "inFavorites") : translate(appLocale, "library", "addFavorite")}
                        </button>
                        <button
                          type="button"
                          className="delete-personal-entry"
                          onClick={() => void handleDelete(selectedLibraryItem.anime.id)}
                          disabled={saving}
                        >
                          {translate(appLocale, "library", "removeFromLibrary")}
                        </button>
                      </div>
                    ) : (
                      <div className="anime-detail-inline-controls">
                        <button type="button" className="add-button" disabled={addingCatalogId !== null} onClick={() => void addCatalogAnime(selectedDisplayAnime)}>
                          {addingCatalogId === selectedDisplayAnime.id ? translate(appLocale, "library", "adding") : "＋ " + translate(appLocale, "library", "addToMyLibrary")}
                        </button>
                        {catalogActionMessage && <span className="catalog-action-inline" role="status">{catalogActionMessage}</span>}
                      </div>
                    )}
                  </div>
                </div>
                <div className="anime-detail-body">
                  <section>
                    <h2>{translate(appLocale, "library", "description")}</h2>
                    <p className="anime-detail-description">{animeDetails?.description || selectedDisplayAnime.synopsis || translate(appLocale, "library", "noDescription")}</p>
                  </section>
                  {Boolean(
                    selectedDisplayAnime.format ||
                    selectedDisplayAnime.year != null ||
                    selectedDisplayAnime.releaseStatus ||
                    selectedDisplayAnime.episodes != null ||
                    selectedDisplayAnime.episodesAired != null ||
                    selectedDisplayAnime.ageRating ||
                    selectedDisplayAnime.countryOfOrigin ||
                    selectedDisplayAnime.startDate ||
                    selectedDisplayAnime.endDate ||
                    animeDetails?.season ||
                    selectedDisplayAnime.season ||
                    animeDetails?.duration ||
                    selectedDisplayAnime.durationMinutes ||
                    animeDetails?.source ||
                    selectedDisplayAnime.sourceMaterial ||
                    animeDetails?.studios?.length ||
                    selectedDisplayAnime.studios?.length
                  ) && (
                    <section className="anime-detail-facts">
                      <h2>{translate(appLocale, "library", "information")}</h2>
                    <dl>
                      <AnimeFact label={translate(appLocale, "library", "format")} value={selectedDisplayAnime.format} />
                      <AnimeFact label={translate(appLocale, "library", "year")} value={selectedDisplayAnime.year} />
                      <AnimeFact
                        label={translate(appLocale, "library", "releaseStatus")}
                        value={selectedDisplayAnime.releaseStatus === "ONGOING" ? translate(appLocale, "library", "releaseOngoing") : selectedDisplayAnime.releaseStatus === "ANNOUNCED" ? translate(appLocale, "library", "releaseAnnounced") : selectedDisplayAnime.releaseStatus === "RELEASED" ? translate(appLocale, "library", "releaseReleased") : null}
                      />
                      <AnimeFact
                        label={translate(appLocale, "library", "episodes")}
                        value={selectedDisplayAnime.episodes != null || selectedDisplayAnime.episodesAired != null
                          ? [selectedDisplayAnime.episodes != null ? String(selectedDisplayAnime.episodes) : null, selectedDisplayAnime.episodesAired != null ? `${selectedDisplayAnime.episodesAired} ${translate(appLocale, "library", "aired")}` : null].filter(Boolean).join(" · ")
                          : null}
                      />
                      <AnimeFact label={translate(appLocale, "library", "ageRating")} value={selectedDisplayAnime.ageRating} />
                      <AnimeFact label={translate(appLocale, "library", "country")} value={selectedDisplayAnime.countryOfOrigin} />
                      <AnimeFact label={translate(appLocale, "library", "premiere")} value={selectedDisplayAnime.startDate} />
                      <AnimeFact label={translate(appLocale, "library", "completion")} value={selectedDisplayAnime.endDate} />
                      <AnimeFact
                        label={translate(appLocale, "library", "season")}
                        value={(animeDetails?.season ?? selectedDisplayAnime.season)
                          ? `${getSeasonLabel(appLocale, animeDetails?.season ?? selectedDisplayAnime.season!)} ${animeDetails?.seasonYear ?? selectedDisplayAnime.seasonYear ?? ""}`.trim()
                          : null}
                      />
                      <AnimeFact
                        label={translate(appLocale, "library", "episodeDuration")}
                        value={(animeDetails?.duration ?? selectedDisplayAnime.durationMinutes)
                          ? `${animeDetails?.duration ?? selectedDisplayAnime.durationMinutes} ${translate(appLocale, "library", "minutes")}`
                          : null}
                      />
                      <AnimeFact label={translate(appLocale, "library", "sourceMaterial")} value={animeDetails?.source ?? selectedDisplayAnime.sourceMaterial} />
                      <AnimeFact
                        label={translate(appLocale, "library", "studio")}
                        value={(animeDetails?.studios ?? selectedDisplayAnime.studios?.map((studio) => studio.name) ?? []).join(", ") || null}
                      />
                    </dl>
                    </section>
                  )}
                  {Object.entries(selectedDisplayAnime.providerScores ?? {}).some(([, metrics]) => metrics.averageScore || metrics.meanScore) && (
                    <section className="anime-provider-scores">
                      <h2>{translate(appLocale, "library", "catalogRatings")}</h2>
                      <div className="anime-provider-score-grid">
                        {Object.entries(selectedDisplayAnime.providerScores ?? {}).flatMap(([provider, metrics]) => {
                          const label = ({ myanimelist: "MyAnimeList", anilist: "AniList", shikimori: "Shikimori", animego: "AnimeGO", anixart: "Anixart", yummyanime: "YummyAnime" } as Record<string, string>)[provider] ?? provider;
                          return [
                            ...(metrics.averageScore ? [{ kind: translate(appLocale, "library", "averageScoreKind"), value: metrics.averageScore.value, scale: metrics.averageScore.scale, votes: metrics.averageScore.voteCount }] : []),
                            ...(metrics.meanScore ? [{ kind: translate(appLocale, "library", "meanScoreKind"), value: metrics.meanScore.value, scale: metrics.meanScore.scale, votes: metrics.meanScore.voteCount }] : []),
                          ].map((score) => (
                            <div className="anime-provider-score" key={`${provider}-${score.kind}`}>
                              <span>{label}</span>
                              <strong>{score.value}/{score.scale}</strong>
                              <small>{score.kind}{score.votes != null ? ` · ${score.votes.toLocaleString(appLocale === "ru" ? "ru-RU" : appLocale === "ja" ? "ja-JP" : "en-US")} ${translate(appLocale, "library", "votes")}` : ""}</small>
                            </div>
                          ));
                        })}
                      </div>
                    </section>
                  )}
                  {Boolean(selectedDisplayAnime.themes?.length || selectedDisplayAnime.demographics?.length || selectedDisplayAnime.producers?.length || selectedDisplayAnime.licensors?.length || selectedDisplayAnime.tags?.length || selectedDisplayAnime.staff?.length) && (
                    <section className="anime-production-section">
                      <h2>{translate(appLocale, "library", "productionAndPeople")}</h2>
                      {selectedDisplayAnime.themes?.length ? <p><strong>{translate(appLocale, "library", "themes")}:</strong> {selectedDisplayAnime.themes.join(", ")}</p> : null}
                      {selectedDisplayAnime.demographics?.length ? <p><strong>{translate(appLocale, "library", "demographics")}:</strong> {selectedDisplayAnime.demographics.join(", ")}</p> : null}
                      {selectedDisplayAnime.producers?.length ? <p><strong>{translate(appLocale, "library", "producers")}:</strong> {selectedDisplayAnime.producers.map((item) => item.name).join(", ")}</p> : null}
                      {selectedDisplayAnime.licensors?.length ? <p><strong>{translate(appLocale, "library", "licensors")}:</strong> {selectedDisplayAnime.licensors.map((item) => item.name).join(", ")}</p> : null}
                      {selectedDisplayAnime.tags?.length ? <p><strong>{translate(appLocale, "library", "tags")}:</strong> {selectedDisplayAnime.tags.slice(0, 12).map((item) => item.name).join(", ")}</p> : null}
                      {selectedDisplayAnime.staff?.length ? <p><strong>{translate(appLocale, "library", "staff")}:</strong> {selectedDisplayAnime.staff.slice(0, 8).map((item) => item.name).join(", ")}</p> : null}
                    </section>
                  )}
                  <section className="anime-identifiers-section">
                    <div className="anime-identifiers-heading">
                      <div>
                        <h2>{translate(appLocale, "library", "linkedServices")}</h2>
                        <p>{translate(appLocale, "library", "linkedServicesDescription")}</p>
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
                            {externalId ? (
                              <>
                                <strong className="anime-identifier-value">{externalId}</strong>
                                <span className="anime-identifier-status">{translate(appLocale, "library", "idSaved")}</span>
                              </>
                            ) : (
                              <span className="anime-identifier-status">
                                <span className="anime-identifier-status-dot" aria-hidden="true" />
                                {translate(appLocale, "library", "notLinked")}
                              </span>
                            )}
                          </div>
                        );
                      })}
                      <div className="anime-identifier-card local">
                        <span className="anime-identifier-service">Mido · {translate(appLocale, "library", "localEntry")}</span>
                        <strong className="anime-identifier-value">{selectedDisplayAnime.id}</strong>
                        <span className="anime-identifier-status">{translate(appLocale, "library", "internalId")}</span>
                      </div>
                    </div>
                  </section>
                  {(animeDetails?.relations.length ?? 0) > 0 && (
                    <section>
                      <h2>{translate(appLocale, "library", "relatedWorks")}</h2>
                      <div className="anime-relations-grid">
                        {(animeDetails?.relations ?? []).map(({ relationType, anime }) => (
                          <button type="button" className="anime-relation-card" key={`${relationType}-${anime.id}`} onClick={() => openAnimeDetails(anime)}>
                            {anime.posterUrl ? <img src={anime.posterUrl} alt="" loading="lazy" /> : <span className="anime-relation-placeholder">✦</span>}
                            <span><small>{relationType.replaceAll("_", " ")}</small><strong>{getAnimeTitleForLocale(anime, appLocale)}</strong><small>{anime.format ?? translate(appLocale, "library", "anime")}{anime.year ? ` · ${anime.year}` : ""}</small></span>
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
                <h2 id="sync-conflict-title">{translate(appLocale, "library", "syncConflictTitle")}</h2>
                <p>{syncConflictDialog.title}</p>
              </div>
            </div>
            <pre className="sync-conflict-fields">{syncConflictDialog.fields}</pre>
            <p className="sync-conflict-help">{translate(appLocale, "library", "syncConflictHelp")}</p>
            <div className="modal-actions sync-conflict-actions">
              <button type="button" className="cancel-button" onClick={() => {
                const resolve = syncConflictDialog.resolve;
                setSyncConflictDialog(null);
                resolve("s");
              }}>{translate(appLocale, "library", "skipConflict")}</button>
              <button type="button" className="cancel-button" onClick={() => {
                const resolve = syncConflictDialog.resolve;
                setSyncConflictDialog(null);
                resolve("r");
              }}>{translate(appLocale, "library", "acceptServiceVersion")}</button>
              <button type="button" className="add-button" onClick={() => {
                const resolve = syncConflictDialog.resolve;
                setSyncConflictDialog(null);
                resolve("l");
              }}>{translate(appLocale, "library", "keepLocalVersion")}</button>
            </div>
          </section>
        </div>
      )}


    </div>
  );
}

export default App;
