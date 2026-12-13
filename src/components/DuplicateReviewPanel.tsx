import { useEffect, useState } from "react";
import { translate, type AppLocale } from "../i18n.js";
import type { AnimeIdentity, AnimeSourceEntry, ServiceId } from "../core/types.js";
import { findAnixartOnlyDuplicateCandidates, findDuplicateCandidates, findPotentialDuplicates, isSafeAutomaticAnixartMergeMatch, isSafeAutomaticExactTitleMatch, type DuplicateCandidate } from "../core/identity-reconciliation.js";
import type { AnimeMergePreview } from "../storage/browser-repository.js";
import type { AnimeRepositoryPort } from "../storage/anime-repository-port.js";
import { createCatalogueLookupSession, createDefaultMetadataLookupProviders, discoverSharedCatalogueMatches } from "../services/anime-metadata-enrichment.js";
import {
  CATALOGUE_DIAGNOSTIC_ENDPOINTS,
  classifyCatalogueDiagnosticError,
  getCatalogueDiagnosticTitles,
  type CatalogueDiagnosticErrorKind,
} from "../services/catalogue-diagnostics.js";

type Props = {
  library: AnimeIdentity[];
  locale: AppLocale;
  repository: AnimeRepositoryPort;
  onMerged: () => Promise<void>;
};

const serviceLabels: Record<string, string> = {
  myanimelist: "MyAnimeList",
  anilist: "AniList",
  shikimori: "Shikimori",
  animego: "AnimeGO",
  anixart: "Anixart",
  yummyanime: "YummyAnime",
  local: "Local",
};

function duplicateMessage(locale: AppLocale, key: string, values: Record<string, string | number> = {}): string {
  let message = translate(locale, "sync", key);
  for (const [name, value] of Object.entries(values)) message = message.replaceAll(`{{${name}}}`, String(value));
  return message;
}

function serviceLabel(locale: AppLocale, service: string): string {
  return service === "local" ? translate(locale, "sync", "local") : serviceLabels[service] ?? service;
}

function animeTitle(anime: AnimeIdentity): string {
  return anime.titles.english || anime.titles.romaji || anime.titles.native || anime.id;
}

async function downloadMergeBackup(snapshot: Awaited<ReturnType<AnimeRepositoryPort["snapshot"]>>): Promise<boolean> {
  const json = JSON.stringify(snapshot, null, 2);
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const fileName = `mido-anime-before-merge-${timestamp}.json`;
  const host = window as Window & {
    __TAURI__?: {
      core?: {
        invoke?: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
      };
    };
  };
  const invoke = host.__TAURI__?.core?.invoke;
  if (invoke) {
    const saved = await invoke<string | null>("backup_save_json", { fileName, contents: json });
    return saved !== null;
  }

  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

function candidateKey(candidate: DuplicateCandidate): string {
  return [candidate.first.id, candidate.second.id].sort().join("\u0000");
}

function classificationLabel(locale: AppLocale, classification: DuplicateCandidate["classification"]): string {
  return translate(locale, "sync", classification === "confirmed" ? "duplicateConfirmed" : classification === "likely" ? "duplicateLikely" : "duplicateNeedsManualReview");
}

function formatStatus(locale: AppLocale, status: string): string {
  const keys: Record<string, string> = { PLANNING: "statusPlanning", WATCHING: "statusWatching", COMPLETED: "statusCompleted", ON_HOLD: "statusOnHold", DROPPED: "statusDropped", REWATCHING: "statusRewatching" };
  const key = keys[status];
  return key ? translate(locale, "sync", key) : status;
}

type AutoScanRecordStatus = "safe-match" | "no-candidates" | "incomplete-no-candidates" | "insufficient-evidence" | "incomplete-insufficient-evidence" | "ambiguous" | "full-failure";

type AutoScanRecord = {
  id: string;
  title: string;
  year: number | null;
  status: AutoScanRecordStatus;
  safeTargetId?: string;
  providersFound: string[];
  providerErrors: Array<{ provider: string; message: string }>;
  candidates: Array<{ targetId: string; title: string; score: number; providers: string[]; strongEvidenceProviders?: string[]; sharedExternalIds: Array<{ service: string; id: string }> }>;
};

type AutoScanReport = {
  createdAt: string;
  total: number;
  safeMatches: number;
  noCandidates: number;
  insufficientEvidence: number;
  ambiguous: number;
  fullFailures: number;
  partialErrorRecords: number;
  providerErrorCounts: Record<string, number>;
  records: AutoScanRecord[];
  originalFullScan?: { createdAt: string; total: number; records: AutoScanRecord[] };
  retryAttempts?: Array<{ createdAt: string; provider: string; checked: number; remainingErrors: number }>;
};

type CatalogueDiagnosticRequest = {
  animeId: string;
  title: string;
  provider: string;
  endpoint: string;
  outcome: "success" | "error";
  errorKind?: CatalogueDiagnosticErrorKind;
  httpStatus?: number;
  message?: string;
};

type CatalogueDiagnosticRecord = {
  animeId: string;
  title: string;
  status: "complete" | "incomplete";
  titleQueries: number;
  providers: Record<string, { requests: number; successes: number; failures: number; results: number }>;
};

type CatalogueDiagnosticReport = {
  createdAt: string;
  sampleSize: number;
  checkedRecords: number;
  skippedRecords: number;
  requests: number;
  successes: number;
  failures: number;
  completeRecords: number;
  incompleteRecords: number;
  providerStats: Record<string, { requests: number; successes: number; failures: number; results: number; errorKinds: Record<string, number> }>;
  endpointStats: Record<string, { requests: number; successes: number; failures: number; results: number; errorKinds: Record<string, number> }>;
  records: CatalogueDiagnosticRecord[];
  errors: CatalogueDiagnosticRequest[];
};

const CATALOGUE_DIAGNOSTIC_REPORT_KEY = "mido-anixart-catalogue-diagnostic-v1";

function readCatalogueDiagnosticReport(): CatalogueDiagnosticReport | null {
  try {
    const raw = window.localStorage.getItem(CATALOGUE_DIAGNOSTIC_REPORT_KEY);
    if (!raw) return null;
    const report = JSON.parse(raw) as CatalogueDiagnosticReport;
    if (!report || !Array.isArray(report.errors) || typeof report.createdAt !== "string") return null;
    // Older saved reports predate per-card completeness and result counters.
    return {
      ...report,
      completeRecords: Number.isFinite(report.completeRecords) ? report.completeRecords : 0,
      incompleteRecords: Number.isFinite(report.incompleteRecords) ? report.incompleteRecords : 0,
      records: Array.isArray(report.records) ? report.records : [],
      providerStats: Object.fromEntries(Object.entries(report.providerStats ?? {}).map(([key, stats]) => [
        key, { ...stats, results: Number.isFinite(stats.results) ? stats.results : 0 },
      ])),
      endpointStats: Object.fromEntries(Object.entries(report.endpointStats ?? {}).map(([key, stats]) => [
        key, { ...stats, results: Number.isFinite(stats.results) ? stats.results : 0 },
      ])),
    };
  } catch {
    return null;
  }
}

const AUTO_SCAN_REPORT_KEY = "mido-anixart-catalogue-scan-report-v1";

function readAutoScanReport(): AutoScanReport | null {
  try {
    const raw = window.localStorage.getItem(AUTO_SCAN_REPORT_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as AutoScanReport;
    if (!value || !Array.isArray(value.records) || typeof value.createdAt !== "string") return null;
    // Upgrade the previous report in place at read time: old scans labelled
    // zero-result partial failures as "no candidates", which was not justified.
    const records = value.records.map((record) => {
      const providerErrors = Array.isArray(record.providerErrors) ? record.providerErrors : [];
      const candidates = Array.isArray(record.candidates) ? record.candidates : [];
      let status = record.status;
      if (providerErrors.length > 0 && status === "no-candidates") status = "incomplete-no-candidates";
      if (providerErrors.length > 0 && status === "insufficient-evidence") status = "incomplete-insufficient-evidence";
      return { ...record, status, providerErrors, candidates };
    });
    const providerErrorCounts: Record<string, number> = {};
    for (const record of records) for (const item of record.providerErrors) {
      providerErrorCounts[item.provider] = (providerErrorCounts[item.provider] ?? 0) + 1;
    }
    return {
      ...value,
      records,
      total: records.length,
      noCandidates: records.filter((record) => record.status === "no-candidates").length,
      insufficientEvidence: records.filter((record) => record.status === "insufficient-evidence").length,
      partialErrorRecords: records.filter((record) => record.providerErrors.length > 0).length,
      providerErrorCounts,
    };
  } catch {
    return null;
  }
}

function saveAutoScanReport(report: AutoScanReport): void {
  try {
    window.localStorage.setItem(AUTO_SCAN_REPORT_KEY, JSON.stringify(report));
  } catch {
    // The scan remains usable when storage is unavailable or full.
  }
}

type AutoScanCheckpoint = {
  createdAt: string;
  total: number;
  sourceSignature: string;
  records: AutoScanRecord[];
};

const AUTO_SCAN_CHECKPOINT_KEY = "mido-anixart-catalogue-scan-checkpoint-v1";

function readAutoScanCheckpoint(): AutoScanCheckpoint | null {
  try {
    const raw = window.localStorage.getItem(AUTO_SCAN_CHECKPOINT_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as AutoScanCheckpoint;
    if (
      !value ||
      typeof value.createdAt !== "string" ||
      typeof value.sourceSignature !== "string" ||
      !Array.isArray(value.records)
    ) return null;
    return value;
  } catch {
    return null;
  }
}

function saveAutoScanCheckpoint(checkpoint: AutoScanCheckpoint): void {
  try {
    window.localStorage.setItem(AUTO_SCAN_CHECKPOINT_KEY, JSON.stringify(checkpoint));
  } catch {
    // Persistent provider cache still avoids repeating successful network calls.
  }
}

function clearAutoScanCheckpoint(): void {
  try {
    window.localStorage.removeItem(AUTO_SCAN_CHECKPOINT_KEY);
  } catch {
    // Checkpoint cleanup must never interrupt a completed scan.
  }
}

function scanStatusLabel(locale: AppLocale, status: AutoScanRecordStatus): string {
  const keys: Record<AutoScanRecordStatus, string> = { "safe-match": "scanSafeMatch", "no-candidates": "scanNoCandidates", "incomplete-no-candidates": "scanIncompleteNoCandidates", "insufficient-evidence": "scanInsufficientEvidence", "incomplete-insufficient-evidence": "scanIncompleteInsufficientEvidence", ambiguous: "scanAmbiguous", "full-failure": "scanFullFailure" };
  return translate(locale, "sync", keys[status]);
}

function EntrySummary({ entry, locale }: { entry: AnimeSourceEntry; locale: AppLocale }) {
  const metadata = (entry.sourceMetadata ?? {}) as Record<string, unknown>;
  const progressKnown = metadata.progressKnown !== false;
  const scoreKnown = metadata.scoreKnown !== false;
  const favoriteKnown = metadata.favoriteKnown !== false;

  return (
    <div className="duplicate-entry-row">
      <strong>{serviceLabel(locale, entry.source)}</strong>
      <span>{translate(locale, "sync", "statusLabel")}: {metadata.statusKnown === false ? translate(locale, "sync", "unknown") : formatStatus(locale, entry.status)}</span>
      <span>{translate(locale, "sync", "progressLabel")}: {progressKnown ? entry.progress : translate(locale, "sync", "unknown")}</span>
      <span>{translate(locale, "sync", "scoreLabel")}: {scoreKnown ? (entry.score ?? translate(locale, "sync", "none")) : translate(locale, "sync", "unknown")}</span>
      <span>{translate(locale, "sync", "favoriteLabel")}: {favoriteKnown ? (entry.favorite ? translate(locale, "sync", "yes") : translate(locale, "sync", "no")) : translate(locale, "sync", "unknown")}</span>
      {(metadata.progressKnown === false || metadata.statusKnown === false ||
        metadata.scoreKnown === false || metadata.favoriteKnown === false) && (
        <small className="duplicate-unknown-note">{translate(locale, "sync", "unknownFieldsNote")}</small>
      )}
    </div>
  );
}

function AnimeFacts({ anime, locale }: { anime: AnimeIdentity; locale: AppLocale }) {
  const externalIds = Object.entries(anime.externalIds).filter(([, value]) => Boolean(value));
  return (
    <div className="duplicate-anime-facts">
      <strong>{animeTitle(anime)}</strong>
      <span>{translate(locale, "sync", "yearLabel")}: {anime.year ?? anime.seasonYear ?? translate(locale, "sync", "notSpecified")}</span>
      <span>{translate(locale, "sync", "formatLabel")}: {anime.format ?? translate(locale, "sync", "notSpecified")}</span>
      <span>{translate(locale, "sync", "episodesLabel")}: {anime.episodes ?? translate(locale, "sync", "notSpecified")}</span>
      <div className="duplicate-external-ids">
        <b>{translate(locale, "sync", "externalIds")}</b>
        {externalIds.length
          ? externalIds.map(([service, value]) => <span key={service}>{serviceLabel(locale, service)}: {value}</span>)
          : <span>{translate(locale, "sync", "noExternalIds")}</span>}
      </div>
    </div>
  );
}

function localProgressLabel(entry: AnimeSourceEntry | undefined, locale: AppLocale): string {
  if (!entry || entry.sourceMetadata?.progressKnown === false) return translate(locale, "sync", "unknown");
  return String(entry.progress);
}

function formatLocalFieldValue(value: unknown, locale: AppLocale): string {
  if (value === undefined) return translate(locale, "sync", "notSet");
  if (value === null) return translate(locale, "sync", "none");
  if (typeof value === "boolean") return value ? translate(locale, "sync", "yes") : translate(locale, "sync", "no");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function LocalEntrySummary({ entry, locale }: { entry: AnimeSourceEntry; locale: AppLocale }) {
  return (
    <div className="duplicate-local-entry">
      <strong>{translate(locale, "sync", "localEntry")}</strong>
      <span>{translate(locale, "sync", "statusLabel")}: {formatStatus(locale, entry.status)}</span>
      <span>{translate(locale, "sync", "progressLabel")}: {localProgressLabel(entry, locale)}</span>
      <span>{translate(locale, "sync", "scoreLabel")}: {entry.score ?? translate(locale, "sync", "none")}</span>
      <span>{translate(locale, "sync", "favoriteLabel")}: {entry.favorite ? translate(locale, "sync", "yes") : translate(locale, "sync", "no")}</span>
    </div>
  );
}

function EntriesColumn({ title, entries, locale }: { title: string; entries: AnimeSourceEntry[]; locale: AppLocale }) {
  return (
    <div className="duplicate-preview-column">
      <h4>{title}</h4>
      {entries.filter((entry) => entry.source !== "local").length === 0
        ? <p className="duplicate-muted">{translate(locale, "sync", "noServiceEntries")}</p>
        : entries.filter((entry) => entry.source !== "local").map((entry, index) => <EntrySummary key={entry.source + "-" + index} entry={entry} locale={locale} />)}
    </div>
  );
}

export function DuplicateReviewPanel({ library, locale, repository, onMerged }: Props) {
  // Duplicate matching is intentionally user-triggered. Running the O(n²)
  // matcher during the initial App render can freeze the WebView for large
  // libraries and make the whole interface appear stuck on "loading".
  const [candidates, setCandidates] = useState<DuplicateCandidate[]>([]);
  const [scanned, setScanned] = useState(false);
  const [scanMode, setScanMode] = useState<"all" | "anixart-only" | "catalogue">("all");
  const [catalogueSourceId, setCatalogueSourceId] = useState("");
  const [scanning, setScanning] = useState(false);
  const [selectedKey, setSelectedKey] = useState("");

  const [targetId, setTargetId] = useState("");
  const [localEntryFieldChoices, setLocalEntryFieldChoices] = useState<Record<string, "target" | "source">>({});
  const [preview, setPreview] = useState<AnimeMergePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [autoMigrationProgress, setAutoMigrationProgress] = useState<{ completed: number; total: number } | null>(null);
  const [autoScanReport, setAutoScanReport] = useState<AutoScanReport | null>(() => readAutoScanReport());
  const [showScanDetails, setShowScanDetails] = useState(false);
  const [diagnosticRunning, setDiagnosticRunning] = useState(false);
  const [diagnosticReport, setDiagnosticReport] = useState<CatalogueDiagnosticReport | null>(() => readCatalogueDiagnosticReport());
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    setCandidates([]);
    setScanned(false);
    setScanning(false);
    setSelectedKey("");
    setTargetId("");
    setLocalEntryFieldChoices({});
    setPreview(null);
  }, [library.length]);

  const selected = candidates.find((candidate) => candidateKey(candidate) === selectedKey);

  const anixartOnlyItems = library.filter((item) =>
    Boolean(item.externalIds.anixart?.trim()) &&
    !(["myanimelist", "anilist", "shikimori", "animego", "yummyanime"] as const)
      .some((service) => Boolean(item.externalIds[service]?.trim())),
  );
  const anixartOnlyCount = anixartOnlyItems.length;

  async function runCatalogueDiagnostic() {
    if (diagnosticRunning || scanning || busy || anixartOnlyItems.length === 0) return;
    const sampleLimit = Math.min(25, anixartOnlyItems.length);
    // Spread the sample across the whole Anixart-only list instead of only
    // checking the first page of imported records.
    const sample = sampleLimit === anixartOnlyItems.length
      ? [...anixartOnlyItems]
      : Array.from({ length: sampleLimit }, (_, index) =>
          anixartOnlyItems[Math.round(index * (anixartOnlyItems.length - 1) / Math.max(1, sampleLimit - 1))]!
        );
    const providers = createDefaultMetadataLookupProviders();
    const lookupSession = createCatalogueLookupSession();
    const requests: CatalogueDiagnosticRequest[] = [];
    const providerStats: CatalogueDiagnosticReport["providerStats"] = {};
    const endpointStats: CatalogueDiagnosticReport["endpointStats"] = {};
    let checkedRecords = 0;
    let skippedRecords = 0;

    setDiagnosticRunning(true);
    setError("");
    setMessage("");
    try {
      const recordResults: CatalogueDiagnosticRecord[] = [];
      for (const source of sample) {
        const titles = getCatalogueDiagnosticTitles(source, 5);
        if (titles.length === 0) {
          skippedRecords += 1;
          continue;
        }
        checkedRecords += 1;
        const recordProviders: CatalogueDiagnosticRecord["providers"] = {};
        let recordFailed = false;
        for (const provider of providers) {
          const endpoint = CATALOGUE_DIAGNOSTIC_ENDPOINTS[provider.service] ?? "unknown";
          const providerResult = recordProviders[provider.service] = { requests: 0, successes: 0, failures: 0, results: 0 };
          for (const title of titles) {
            const providerStatsEntry = providerStats[provider.service] ??= { requests: 0, successes: 0, failures: 0, results: 0, errorKinds: {} };
            const endpointStatsEntry = endpointStats[endpoint] ??= { requests: 0, successes: 0, failures: 0, results: 0, errorKinds: {} };
            providerStatsEntry.requests += 1;
            endpointStatsEntry.requests += 1;
            providerResult.requests += 1;
            try {
              const found = await lookupSession.search(provider, title);
              const resultCount = found.length;
              providerStatsEntry.successes += 1;
              endpointStatsEntry.successes += 1;
              providerStatsEntry.results += resultCount;
              endpointStatsEntry.results += resultCount;
              providerResult.successes += 1;
              providerResult.results += resultCount;
              requests.push({ animeId: source.id, title, provider: provider.service, endpoint, outcome: "success" });
            } catch (requestError) {
              const classified = classifyCatalogueDiagnosticError(requestError);
              recordFailed = true;
              providerResult.failures += 1;
              providerStatsEntry.failures += 1;
              endpointStatsEntry.failures += 1;
              providerStatsEntry.errorKinds[classified.kind] = (providerStatsEntry.errorKinds[classified.kind] ?? 0) + 1;
              endpointStatsEntry.errorKinds[classified.kind] = (endpointStatsEntry.errorKinds[classified.kind] ?? 0) + 1;
              requests.push({
                animeId: source.id,
                title,
                provider: provider.service,
                endpoint,
                outcome: "error",
                errorKind: classified.kind,
                ...(classified.status ? { httpStatus: classified.status } : {}),
                message: classified.message.slice(0, 300),
              });
              // Enrichment also stops querying this provider after its first
              // failed title. Mark the provider/card incomplete, not "no match".
              break;
            }
          }
        }
        recordResults.push({
          animeId: source.id,
          title: titles[0]!,
          status: recordFailed ? "incomplete" : "complete",
          titleQueries: titles.length,
          providers: recordProviders,
        });
      }

      const report: CatalogueDiagnosticReport = {
        createdAt: new Date().toISOString(),
        sampleSize: sample.length,
        checkedRecords,
        skippedRecords,
        requests: requests.length,
        successes: requests.filter((request) => request.outcome === "success").length,
        failures: requests.filter((request) => request.outcome === "error").length,
        completeRecords: recordResults.filter((record) => record.status === "complete").length,
        incompleteRecords: recordResults.filter((record) => record.status === "incomplete").length,
        providerStats,
        endpointStats,
        records: recordResults,
        errors: requests.filter((request) => request.outcome === "error"),
      };
      setDiagnosticReport(report);
      let reportSaved = true;
      try {
        window.localStorage.setItem(CATALOGUE_DIAGNOSTIC_REPORT_KEY, JSON.stringify(report));
      } catch {
        reportSaved = false;
      }
      const summary = duplicateMessage(locale, report.failures === 0 ? "catalogDiagnosticSuccess" : "catalogDiagnosticFailure", { successes: report.successes, requests: report.requests, checked: report.checkedRecords, failures: report.failures });
      setMessage(reportSaved ? summary : summary + duplicateMessage(locale, "diagnosticSaveFailed"));
    } catch (diagnosticError) {
      setError(diagnosticError instanceof Error ? diagnosticError.message : translate(locale, "sync", "catalogDiagnosticFailed"));
    } finally {
      setDiagnosticRunning(false);
    }
  }

  function scanCandidates(mode: "all" | "anixart-only" = "all") {
    if (scanning) return;
    setScanMode(mode);
    setScanning(true);
    setError("");
    setMessage("");

    // Let React paint the busy state before starting the CPU-heavy matcher.
    window.setTimeout(() => {
      try {
        if (mode === "anixart-only") {
          setCandidates(findAnixartOnlyDuplicateCandidates(library));
        } else {
          // Keep the existing broad review queue, then let strict identity
          // matches override pair ordering so canonical Mido records appear first.
          const combined = new Map(
            findDuplicateCandidates(library).map((candidate) => [candidateKey(candidate), candidate]),
          );
          for (const candidate of findPotentialDuplicates(library)) {
            combined.set(candidateKey(candidate), candidate);
          }
          setCandidates([...combined.values()]);
        }
        setScanned(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : translate(locale, "sync", "duplicateScanFailed"));
      } finally {
        setScanning(false);
      }
    }, 0);
  }

  async function searchAnixartCatalogueMatch() {
    if (scanning || busy || !catalogueSourceId) return;
    const source = anixartOnlyItems.find((item) => item.id === catalogueSourceId);
    if (!source) {
      setError(translate(locale, "sync", "anixartRecordMissing"));
      return;
    }

    setScanning(true);
    setScanMode("catalogue");
    setError("");
    setMessage("");
    setPreview(null);
    setSelectedKey("");
    setTargetId("");
    setLocalEntryFieldChoices({});
    try {
      const matches = await discoverSharedCatalogueMatches(
        source,
        library.filter((item) => item.id !== source.id),
        createDefaultMetadataLookupProviders(),
        { limit: 8, candidateLimit: 12 },
      );
      const catalogueCandidates: DuplicateCandidate[] = matches.map((match) => ({
        first: source,
        second: match.anime,
        classification: match.score >= 90 ? "likely" : "manual_review",
        confidence: match.score,
        sharedServices: match.providers,
        sharedExternalIds: match.sharedExternalIds,
        evidence: [
          ...match.reasons,
          ...match.sharedExternalIds.map((item) => duplicateMessage(locale, "sharedCatalogEntry", { service: item.service, id: item.id })),
          translate(locale, "sync", "sharedCatalogManualConfirmation"),
        ],
      }));
      setCandidates(catalogueCandidates);
      setScanned(true);
      if (catalogueCandidates.length > 0) {
        setSelectedKey(candidateKey(catalogueCandidates[0]!));
      } else {
        setMessage(translate(locale, "sync", "sharedCatalogNoMatch"));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : translate(locale, "sync", "sharedCatalogSearchFailed"));
    } finally {
      setScanning(false);
    }
  }


  async function runAutomaticAnixartMigration(retryProvider?: "anilist" | "myanimelist" | "shikimori") {
    if (scanning || busy || anixartOnlyItems.length === 0) return;
    const previousReport = autoScanReport;
    const retryIds = new Set((previousReport?.records ?? [])
      .filter((record) => retryProvider && record.providerErrors.some((item) => item.provider === retryProvider))
      .map((record) => record.id));
    const sources = retryProvider
      ? anixartOnlyItems.filter((item) => retryIds.has(item.id))
      : [...anixartOnlyItems];
    if (sources.length === 0) return;
    // Bump the checkpoint version whenever automatic-merge evidence rules
    // change, so a scan made by older rules cannot be reused as current proof.
    const sourceSignature = JSON.stringify({
      algorithmVersion: 6,
      sources: sources.map((source) => ({
        id: source.id,
        titles: source.titles,
        year: source.year ?? source.seasonYear ?? null,
        format: source.format ?? null,
        episodes: source.episodes ?? null,
        externalIds: source.externalIds,
      })),
    });
    const storedCheckpoint = retryProvider ? null : readAutoScanCheckpoint();
    const resumedRecords = storedCheckpoint?.sourceSignature === sourceSignature
      ? storedCheckpoint.records.filter((record) =>
          sources.some((source) => source.id === record.id) &&
          record.providerErrors.length === 0
        )
      : [];
    // Keep every Anixart-only card out of the canonical target pool, even
    // when retrying only a subset of records.
    const localCandidates = library.filter((item) => !anixartOnlyItems.some((source) => source.id === item.id));
    const allProviders = createDefaultMetadataLookupProviders();
    const providers = retryProvider ? allProviders.filter((provider) => provider.service === retryProvider) : allProviders;
    const lookupSession = createCatalogueLookupSession();
    const scanRecords: AutoScanRecord[] = [...resumedRecords];
    const completedSourceIds = new Set(resumedRecords.map((record) => record.id));
    setScanning(true);
    setScanMode("catalogue");
    setError("");
    setMessage("");
    setAutoMigrationProgress({ completed: 0, total: sources.length });

    let completed = resumedRecords.length;
    const proposed: Array<{
      source: AnimeIdentity;
      target: AnimeIdentity;
      externalIdsToAdd: Partial<Record<ServiceId, string>>;
      sharedServices: ServiceId[];
      sharedExternalIds: Array<{ service: ServiceId; id: string }>;
    }> = [];
    for (const record of resumedRecords) {
      if (record.status !== "safe-match" || !record.safeTargetId) continue;
      const source = sources.find((item) => item.id === record.id);
      const target = localCandidates.find((item) => item.id === record.safeTargetId);
      const candidate = record.candidates.find((item) => item.targetId === record.safeTargetId);
      if (!source || !target || !candidate) continue;
      const sharedExternalIds = candidate.sharedExternalIds.map((item) => ({
        service: item.service as ServiceId,
        id: item.id,
      }));
      const externalIdsToAdd: Partial<Record<ServiceId, string>> = {};
      for (const sharedId of sharedExternalIds) {
        if (!target.externalIds[sharedId.service]?.trim()) {
          externalIdsToAdd[sharedId.service] = sharedId.id;
        }
      }
      proposed.push({
        source,
        target,
        externalIdsToAdd,
        sharedServices: candidate.providers as ServiceId[],
        sharedExternalIds,
      });
    }
    setAutoMigrationProgress({ completed, total: sources.length });
    let cursor = 0;

    const worker = async () => {
      while (true) {
        const index = cursor++;
        if (index >= sources.length) return;
        const source = sources[index]!;
        if (completedSourceIds.has(source.id)) continue;
        const sourceProviderErrors = new Map<string, string>();
        let matches: Awaited<ReturnType<typeof discoverSharedCatalogueMatches>> = [];
        const exactTitleMatches = localCandidates.filter((candidate) =>
          isSafeAutomaticExactTitleMatch(source, candidate)
        );
        let recordStatus: AutoScanRecordStatus = "no-candidates";
        let safeTargetId: string | undefined;
        const previousRecord = retryProvider ? previousReport?.records.find((record) => record.id === source.id) : undefined;
        try {
          // A single safe local title match is enough. Skip catalogue calls for
          // these records; only unresolved or ambiguous records need the network.
          if (exactTitleMatches.length !== 1) {
            matches = await discoverSharedCatalogueMatches(
              source,
              localCandidates,
              providers,
              {
                limit: 8,
                candidateLimit: 8,
                session: lookupSession,
                onProviderError: (provider, message) => {
                  sourceProviderErrors.set(provider, message);
                },
              },
            );
          }
          if (previousRecord && exactTitleMatches.length !== 1) {
            const restored: Awaited<ReturnType<typeof discoverSharedCatalogueMatches>> = previousRecord.candidates.flatMap((candidate) => {
              const possibleTargets = localCandidates.filter((item) =>
                candidate.targetId ? item.id === candidate.targetId : animeTitle(item) === candidate.title
              );
              const anime = possibleTargets.length === 1 ? possibleTargets[0] : undefined;
              if (!anime) return [];
              const providers = candidate.providers as typeof matches[number]["providers"];
              const sharedExternalIds = candidate.sharedExternalIds ?? providers.flatMap((provider) => {
                const id = anime.externalIds[provider as keyof AnimeIdentity["externalIds"]]?.trim();
                return id ? [{ service: provider, id }] : [];
              });
              return [{
                anime,
                score: candidate.score,
                providers,
                strongEvidenceProviders: (candidate.strongEvidenceProviders ?? []) as ServiceId[],
                sharedExternalIds: sharedExternalIds as typeof matches[number]["sharedExternalIds"],
                reasons: [],
              }];
            });
            for (const fresh of matches) {
              const existing = restored.find((item) => item.anime.id === fresh.anime.id);
              if (!existing) { restored.push(fresh); continue; }
              for (const provider of fresh.providers) if (!existing.providers.includes(provider)) existing.providers.push(provider);
              for (const provider of fresh.strongEvidenceProviders) {
                if (!existing.strongEvidenceProviders.includes(provider)) existing.strongEvidenceProviders.push(provider);
              }
              for (const sharedId of fresh.sharedExternalIds) {
                if (!existing.sharedExternalIds.some((item) => item.service === sharedId.service && item.id === sharedId.id)) existing.sharedExternalIds.push(sharedId);
              }
              existing.score = Math.min(95, Math.max(existing.score, fresh.score) + (fresh.providers.some((provider) => !previousRecord.candidates.find((item) => item.targetId === fresh.anime.id)?.providers.includes(provider)) ? 15 : 0));
              existing.reasons.push(...fresh.reasons);
            }
            matches = restored.sort((a, b) => b.score - a.score).slice(0, 8);
            for (const item of previousRecord.providerErrors) {
              if (item.provider !== retryProvider && item.provider !== "catalogues") sourceProviderErrors.set(item.provider, item.message);
            }
          }
          const safeCatalogueMatches = matches.filter((match) =>
            isSafeAutomaticAnixartMergeMatch(source, match.anime, match)
          );
          // Catalogue lookups are valuable corroboration, but some Anixart
          // records do not expose canonical IDs. In that case use the same
          // conservative exact-title gate as account imports: a unique title
          // alias plus matching known year and format, with no known
          // ID/year/format/season/part contradictions. Episode totals alone
          // never authorize an automatic merge.
          const safeByTargetId = new Map<string, typeof matches[number]>();
          for (const match of safeCatalogueMatches) safeByTargetId.set(match.anime.id, match);
          for (const candidate of exactTitleMatches) {
            const existingMatch = matches.find((match) => match.anime.id === candidate.id);
            const titleMatch = existingMatch ?? {
              anime: candidate,
              score: 90,
              providers: [] as ServiceId[],
              strongEvidenceProviders: [] as ServiceId[],
              sharedExternalIds: [] as Array<{ service: ServiceId; id: string }>,
              reasons: [translate(locale, "sync", "exactTitleMatch"), translate(locale, "sync", "knownYearFormatMatch")],
            };
            if (!existingMatch) matches.push(titleMatch);
            if (!safeByTargetId.has(candidate.id)) safeByTargetId.set(candidate.id, titleMatch);
          }
          const safe = [...safeByTargetId.values()];
          const top = safe[0];
          if (matches.length === 0 && sourceProviderErrors.size > 0) {
            recordStatus = "incomplete-no-candidates";
          } else if (matches.length === 0) {
            recordStatus = "no-candidates";
          } else if (!top && sourceProviderErrors.size > 0) {
            recordStatus = "incomplete-insufficient-evidence";
          } else if (!top) {
            recordStatus = "insufficient-evidence";
          } else if (safe.length !== 1) {
            recordStatus = "ambiguous";
          } else {
            const externalIdsToAdd: Partial<Record<ServiceId, string>> = {};
            for (const sharedId of top.sharedExternalIds) {
              const existingId = top.anime.externalIds[sharedId.service]?.trim();
              if (!existingId || existingId !== sharedId.id) externalIdsToAdd[sharedId.service] = sharedId.id;
            }
            proposed.push({
              source,
              target: top.anime,
              externalIdsToAdd,
              sharedServices: top.sharedExternalIds.length > 0 ? top.providers : [],
              sharedExternalIds: top.sharedExternalIds,
            });
            safeTargetId = top.anime.id;
            recordStatus = "safe-match";
          }
        } catch (err) {
          recordStatus = "full-failure";
          if (sourceProviderErrors.size === 0) sourceProviderErrors.set("catalogues", err instanceof Error ? err.message : translate(locale, "sync", "unknownSearchError"));
        } finally {
          scanRecords.push({
            id: source.id,
            title: animeTitle(source),
            year: source.year ?? source.seasonYear ?? null,
            status: recordStatus,
            ...(safeTargetId ? { safeTargetId } : {}),
            providersFound: [...new Set(matches.flatMap((match) => match.providers))],
            providerErrors: [...sourceProviderErrors].map(([provider, message]) => ({ provider, message })),
            candidates: [
              ...matches.slice(0, 5),
              ...(safeTargetId && !matches.slice(0, 5).some((match) => match.anime.id === safeTargetId)
                ? matches.filter((match) => match.anime.id === safeTargetId).slice(0, 1)
                : []),
            ].map((match) => ({
              targetId: match.anime.id,
              title: animeTitle(match.anime),
              score: match.score,
              providers: match.providers,
              sharedExternalIds: match.sharedExternalIds,
              strongEvidenceProviders: match.strongEvidenceProviders,
            })),
          });
          if (!retryProvider) {
            saveAutoScanCheckpoint({
              createdAt: storedCheckpoint?.createdAt ?? new Date().toISOString(),
              total: sources.length,
              sourceSignature,
              records: scanRecords,
            });
          }
          completed += 1;
          setAutoMigrationProgress({ completed, total: sources.length });
        }
      }
    };

    try {
      await Promise.all([worker(), worker()]);
      const targetUseCount = new Map<string, number>();
      for (const plan of proposed) {
        targetUseCount.set(plan.target.id, (targetUseCount.get(plan.target.id) ?? 0) + 1);
      }
      const uniquePlans = proposed.filter((plan) => targetUseCount.get(plan.target.id) === 1);
      const duplicateTargetPlans = proposed.length - uniquePlans.length;
      if (duplicateTargetPlans > 0) {
        const duplicateTargetIds = new Set(proposed
          .filter((plan) => targetUseCount.get(plan.target.id)! > 1)
          .map((plan) => plan.source.id));
        for (const record of scanRecords) {
          if (duplicateTargetIds.has(record.id)) record.status = "ambiguous";
        }
      }

      const mergedRecords = retryProvider
        ? [...(previousReport?.records.filter((record) => !sources.some((source) => source.id === record.id)) ?? []), ...scanRecords]
        : scanRecords;
      const records = mergedRecords.sort((a, b) => a.title.localeCompare(b.title, "ru"));
      // A retry must preserve the batch-wide uniqueness guarantee, not just
      // compare targets inside the subset currently being retried.
      const activeSourceIds = new Set(anixartOnlyItems.map((item) => item.id));
      const targetOwners = new Map<string, string[]>();
      for (const record of records) {
        const targetId = record.safeTargetId ?? record.candidates[0]?.targetId;
        if (record.status !== "safe-match" || !activeSourceIds.has(record.id) || !targetId) continue;
        targetOwners.set(targetId, [...(targetOwners.get(targetId) ?? []), record.id]);
      }
      const duplicateTargetSourceIds = new Set<string>();
      for (const owners of targetOwners.values()) {
        if (owners.length < 2) continue;
        for (const ownerId of owners) duplicateTargetSourceIds.add(ownerId);
      }
      for (const record of records) if (duplicateTargetSourceIds.has(record.id)) record.status = "ambiguous";
      const countStatus = (status: AutoScanRecordStatus) => records.filter((record) => record.status === status).length;
      const errorsByProvider: Record<string, number> = {};
      for (const record of records) for (const item of record.providerErrors) errorsByProvider[item.provider] = (errorsByProvider[item.provider] ?? 0) + 1;
      const now = new Date().toISOString();
      const report: AutoScanReport = {
        createdAt: now,
        total: records.length,
        safeMatches: countStatus("safe-match"),
        noCandidates: countStatus("no-candidates"),
        insufficientEvidence: countStatus("insufficient-evidence"),
        ambiguous: countStatus("ambiguous"),
        fullFailures: countStatus("full-failure"),
        partialErrorRecords: records.filter((record) => record.providerErrors.length > 0).length,
        providerErrorCounts: errorsByProvider,
        records,
        ...(retryProvider ? {
          originalFullScan: previousReport?.originalFullScan ?? {
            createdAt: previousReport?.createdAt ?? now,
            total: previousReport?.total ?? records.length,
            records: previousReport?.originalFullScan?.records ?? previousReport?.records ?? records,
          },
          retryAttempts: [...(previousReport?.retryAttempts ?? []), {
            createdAt: now, provider: retryProvider, checked: sources.length,
            remainingErrors: records.filter((record) => record.providerErrors.some((item) => item.provider === retryProvider)).length,
          }],
        } : {}),
      };
      saveAutoScanReport(report);
      if (!retryProvider) clearAutoScanCheckpoint();
      setAutoScanReport(report);
      setShowScanDetails(false);

      const safePlans = uniquePlans.filter((plan) =>
        !duplicateTargetSourceIds.has(plan.source.id)
      );
      if (safePlans.length === 0) {
        if (!retryProvider) clearAutoScanCheckpoint();
        setMessage(duplicateMessage(locale, "automaticScanSummary", { safe: report.safeMatches, noCandidates: report.noCandidates, incompleteNoCandidates: countStatus("incomplete-no-candidates"), incompleteWithCandidates: countStatus("incomplete-insufficient-evidence"), insufficient: report.insufficientEvidence, partialErrors: report.partialErrorRecords }));
        return;
      }

      const confirmed = window.confirm(
        duplicateMessage(locale, "automaticMergeConfirm", { safe: safePlans.length, total: sources.length })
      );
      if (!confirmed) {
        setMessage(duplicateMessage(locale, "automaticMergeCancelled", { safe: safePlans.length }));
        return;
      }

      const preMergeSnapshot = await repository.snapshot();
      const backupSaved = await downloadMergeBackup(preMergeSnapshot);
      if (!backupSaved) {
        setMessage(translate(locale, "sync", "backupCancelledNoChanges"));
        return;
      }
      let merged = 0;
      let blocked = 0;
      const blockedReasons: string[] = [];
      const blockedSourceIds = new Set<string>();
      for (const plan of safePlans) {
        const label = animeTitle(plan.source);
        try {
          // Let the repository build a lossless field-level local merge.
          // One-sided/equal values are preserved automatically; only fields
          // with two different known values remain blocked for manual review.
          const preview = await repository.previewAnimeMerge(
            plan.source.id,
            plan.target.id,
            {
              localEntryFieldChoices: {},
              externalIdsToAdd: plan.externalIdsToAdd,
            },
          );
          if (!preview.canMerge) {
            blocked += 1;
            blockedSourceIds.add(plan.source.id);
            blockedReasons.push(`${label}: ${preview.conflicts.join("; ") || translate(locale, "sync", "previewBlockedWithoutReason")}.`);
            continue;
          }
          await repository.confirmAnimeMerge(preview);
          merged += 1;
        } catch (mergeError) {
          blocked += 1;
          blockedSourceIds.add(plan.source.id);
          blockedReasons.push(`${label}: ${mergeError instanceof Error ? mergeError.message : String(mergeError)}.`);
        }
      }
      if (merged > 0) await onMerged();
      const blockedDetails = blockedReasons.length > 0
        ? duplicateMessage(locale, "blockedReasonsSummary", { reasons: blockedReasons.slice(0, 5).join(" | "), more: blockedReasons.length > 5 ? duplicateMessage(locale, "moreBlockedReasons", { count: blockedReasons.length - 5 }) : "" })
        : "";
      setMessage(duplicateMessage(locale, "automaticMergeSummary", { merged, unchanged: sources.length - merged, noCandidates: report.noCandidates, incompleteNoCandidates: countStatus("incomplete-no-candidates"), incompleteWithCandidates: countStatus("incomplete-insufficient-evidence"), insufficient: report.insufficientEvidence, ambiguous: report.ambiguous, blocked, blockedDetails }));
      const manualReviewCandidates: DuplicateCandidate[] = safePlans
        .filter((plan) => blockedSourceIds.has(plan.source.id))
        .map((plan) => ({
          first: plan.source,
          second: plan.target,
          classification: plan.sharedServices.length > 0 ? "confirmed" : "likely",
          confidence: 95,
          sharedServices: plan.sharedServices,
          sharedExternalIds: plan.sharedExternalIds,
          evidence: [
            plan.sharedServices.length > 0
              ? translate(locale, "sync", "safeMatchByExternalId")
              : translate(locale, "sync", "safeMatchByTitleAndEvidence"),
            translate(locale, "sync", "automaticMergeStoppedConflict"),
            translate(locale, "sync", "chooseLocalFieldValues"),
          ],
        }));
      setCandidates(manualReviewCandidates);
      setScanned(manualReviewCandidates.length > 0);
      setPreview(null);
      setSelectedKey(manualReviewCandidates[0] ? candidateKey(manualReviewCandidates[0]) : "");
      setTargetId(manualReviewCandidates[0]?.second.id ?? "");
      setLocalEntryFieldChoices({});
    } catch (err) {
      setError(err instanceof Error ? err.message : translate(locale, "sync", "automaticMergeFailed"));
    } finally {
      setScanning(false);
      setAutoMigrationProgress(null);
    }
  }

  function selectCandidate(candidate: DuplicateCandidate) {
    setSelectedKey(candidateKey(candidate));
    setTargetId("");
    setLocalEntryFieldChoices({});
    setPreview(null);
    setError("");
    setMessage("");
  }

  async function createPreview() {
    if (!selected || !targetId || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const sourceId = selected.first.id === targetId ? selected.second.id : selected.first.id;
      const externalIdsToAdd: Partial<Record<ServiceId, string>> = {};
      const selectedTarget = selected.first.id === targetId ? selected.first : selected.second;
      for (const sharedId of selected.sharedExternalIds ?? []) {
        const targetIdValue = selectedTarget.externalIds[sharedId.service]?.trim();
        if (!targetIdValue || targetIdValue !== sharedId.id) externalIdsToAdd[sharedId.service] = sharedId.id;
      }
      const result = await repository.previewAnimeMerge(
        sourceId,
        targetId,
        {
          localEntryFieldChoices,
          ...(Object.keys(externalIdsToAdd).length > 0 ? { externalIdsToAdd } : {}),
        },
      );
      setPreview(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : translate(locale, "sync", "mergePreviewFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function confirmMerge() {
    if (!preview || !preview.canMerge || busy) return;
    const sourceName = animeTitle(preview.sourceAnime);
    const targetName = animeTitle(preview.targetAnime);
    const idsSummary = Object.entries(preview.externalIdsToAdd ?? {})
      .map(([service, id]) => `${serviceLabel(locale, service)}: ${id}`)
      .join(", ");
    if (!window.confirm(duplicateMessage(locale, "mergeConfirmPrompt", { source: sourceName, target: targetName, ids: idsSummary ? duplicateMessage(locale, "mergeConfirmIds", { ids: idsSummary }) : "" }))) return;

    setBusy(true);
    setError("");
    setMessage("");
    try {
      const backup = await repository.snapshot();
      const backupSaved = await downloadMergeBackup(backup);
      if (!backupSaved) {
        setMessage(translate(locale, "sync", "backupCancelledMergeNotDone"));
        return;
      }
      await repository.confirmAnimeMerge(preview);
      setPreview(null);
      setSelectedKey("");
      setTargetId("");
      setLocalEntryFieldChoices({});
      await onMerged();
      setMessage(translate(locale, "sync", "mergeComplete"));
    } catch (err) {
      setError(err instanceof Error ? err.message : translate(locale, "sync", "mergeConfirmFailed"));
      setPreview(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="duplicate-review-panel">
      <div className="duplicate-review-heading">
        <div>
          <h3>{translate(locale, "sync", "duplicateReviewTitle")}</h3>
          <p>{scanned
            ? `${duplicateMessage(locale, "duplicateCandidatesSummary", { count: candidates.length, detail: scanMode === "anixart-only" ? duplicateMessage(locale, "anixartOnlyChecked", { count: anixartOnlyCount }) : scanMode === "catalogue" ? translate(locale, "sync", "selectedAnixartChecked") : duplicateMessage(locale, "libraryChecked", { count: library.length }) })}`
            : translate(locale, "sync", "duplicateScanNotStarted")}</p>
        </div>
        <span className="duplicate-count">{scanned ? candidates.length : "—"}</span>
      </div>

      <div className="duplicate-scan-prompt">
        <div className="anixart-only-summary">
          <div><span>Anixart-only</span><strong>{anixartOnlyCount}</strong></div>
          <p>{duplicateMessage(locale, "autoMergeSafetyDescription", { count: anixartOnlyCount })}</p>
        </div>
        <div className="duplicate-preview-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              const auditWindow = window.open("/__dev/duplicate-audit.html", "_blank");
              if (!auditWindow) window.location.assign("/__dev/duplicate-audit.html");
            }}
          >
            {translate(locale, "sync", "openLocalDuplicateAudit")}
          </button>
          <button type="button" className="secondary-button" onClick={() => void runCatalogueDiagnostic()} disabled={diagnosticRunning || scanning || busy || anixartOnlyCount === 0}>
            {diagnosticRunning ? translate(locale, "sync", "diagnosticsRunning") : duplicateMessage(locale, "diagnosticsButton", { count: Math.min(25, anixartOnlyCount) })}
          </button>
          <select
            value={catalogueSourceId}
            onChange={(event) => setCatalogueSourceId(event.target.value)}
            disabled={scanning || busy || anixartOnlyItems.length === 0}
            aria-label={translate(locale, "sync", "selectAnixartEntryLabel")}
          >
            <option value="">{translate(locale, "sync", "selectAnixartEntryPlaceholder")}</option>
            {anixartOnlyItems.map((item) => (
              <option key={item.id} value={item.id}>
                {animeTitle(item)} · {item.year ?? translate(locale, "sync", "yearUnknown")} · ID {item.externalIds.anixart}
              </option>
            ))}
          </select>
          <button type="button" className="primary-button" onClick={() => void runAutomaticAnixartMigration()} disabled={scanning || busy || anixartOnlyCount === 0}>{scanning && autoMigrationProgress ? duplicateMessage(locale, "automaticMergeProgress", { completed: autoMigrationProgress.completed, total: autoMigrationProgress.total }) : translate(locale, "sync", "automaticMergeButton")}</button>
          {(["anilist", "myanimelist", "shikimori"] as const).map((provider) => {
            const failedCount = (autoScanReport?.records ?? []).filter((record) =>
              anixartOnlyItems.some((item) => item.id === record.id) && record.providerErrors.some((item) => item.provider === provider)
            ).length;
            return failedCount > 0 ? (
              <button key={provider} type="button" className="secondary-button" onClick={() => void runAutomaticAnixartMigration(provider)} disabled={scanning || busy}>
                {translate(locale, "sync", "retryProvider")} {serviceLabel(locale, provider)} ({failedCount})
              </button>
            ) : null;
          })}
          <button type="button" className="primary-button" onClick={() => void searchAnixartCatalogueMatch()} disabled={!catalogueSourceId || scanning || busy}>
            {scanning && scanMode === "catalogue" ? translate(locale, "sync", "searchingCatalogs") : translate(locale, "sync", "findViaCatalogs")}
          </button>
        </div>
      </div>

      {autoMigrationProgress && <p className="duplicate-muted" role="status">{duplicateMessage(locale, "autoMigrationProgress", { completed: autoMigrationProgress.completed, total: autoMigrationProgress.total })}</p>}

      {diagnosticReport && (
        <section className="duplicate-scan-report" aria-label={translate(locale, "sync", "catalogDiagnosticReport")}>
          <div className="duplicate-review-heading">
            <div>
              <h4>{translate(locale, "sync", "networkDiagnosticsTitle")}</h4>
              <p>{duplicateMessage(locale, "networkDiagnosticsSaved", { date: new Date(diagnosticReport.createdAt).toLocaleString(locale === "ru" ? "ru-RU" : locale === "ja" ? "ja-JP" : "en-US"), checked: diagnosticReport.checkedRecords, total: diagnosticReport.sampleSize })}</p>
            </div>
          </div>
          <div className="duplicate-report-stats" aria-label={translate(locale, "sync", "catalogDiagnosticReport")}>
            <div className="duplicate-report-stat duplicate-report-stat--info"><span>{translate(locale, "sync", "requestsCount")}</span><strong>{diagnosticReport.requests}</strong></div>
            <div className="duplicate-report-stat duplicate-report-stat--success"><span>{translate(locale, "sync", "successCount")}</span><strong>{diagnosticReport.successes}</strong></div>
            <div className="duplicate-report-stat duplicate-report-stat--danger"><span>{translate(locale, "sync", "errorCount")}</span><strong>{diagnosticReport.failures}</strong></div>
            <div className="duplicate-report-stat"><span>{translate(locale, "sync", "cardsChecked")}</span><strong>{diagnosticReport.checkedRecords} / {diagnosticReport.sampleSize}</strong><small>{duplicateMessage(locale, "completeCount", { count: diagnosticReport.completeRecords })} · {duplicateMessage(locale, "incompleteCount", { count: diagnosticReport.incompleteRecords })}</small></div>
            <div className="duplicate-report-stat duplicate-report-stat--muted"><span>{translate(locale, "sync", "skippedUntitled")}</span><strong>{diagnosticReport.skippedRecords}</strong></div>
          </div>
          <p className="duplicate-muted">{translate(locale, "sync", "diagnosticTitleQueryNote")}</p>
          <div className="duplicate-report-records">
            {diagnosticReport.records.map((record) => (
              <details key={record.animeId} className="duplicate-report-record">
                <summary>
                  <strong>{record.title}</strong>
                  <span>{record.status === "complete" ? translate(locale, "sync", "completeCheck") : translate(locale, "sync", "incompleteCheck")}</span>
                  <small>{duplicateMessage(locale, "titleVariantsCount", { count: record.titleQueries })}</small>
                </summary>
                {Object.entries(record.providers).map(([provider, stats]) => (
                  <p key={provider} className="duplicate-muted">
                    {serviceLabel(locale, provider)}: {duplicateMessage(locale, "providerStatsSummary", { requests: stats.requests, successes: stats.successes, failures: stats.failures, results: stats.results })}
                  </p>
                ))}
              </details>
            ))}
          </div>
          {Object.entries(diagnosticReport.providerStats).map(([provider, stats]) => (
            <p className="duplicate-muted" key={provider}>
              {serviceLabel(locale, provider)}: {duplicateMessage(locale, "providerStatsSummary", { requests: stats.requests, successes: stats.successes, failures: stats.failures, results: stats.results })}
              {Object.keys(stats.errorKinds).length > 0 ? ` · ${Object.entries(stats.errorKinds).map(([kind, count]) => `${kind}: ${count}`).join(", ")}` : ""}
            </p>
          ))}
          {Object.entries(diagnosticReport.endpointStats).map(([endpoint, stats]) => (
            <p className="duplicate-muted" key={endpoint}>
              {endpoint}: {duplicateMessage(locale, "providerStatsSummary", { requests: stats.requests, successes: stats.successes, failures: stats.failures, results: stats.results })}
              {Object.keys(stats.errorKinds).length > 0 ? ` · ${Object.entries(stats.errorKinds).map(([kind, count]) => `${kind}: ${count}`).join(", ")}` : ""}
            </p>
          ))}
          {diagnosticReport.errors.length > 0 && (
            <div className="duplicate-report-records">
              {diagnosticReport.errors.map((item, index) => (
                <details key={`${item.animeId}-${item.provider}-${index}`} className="duplicate-report-record">
                  <summary>
                    <strong>{serviceLabel(locale, item.provider)} · {item.errorKind}</strong>
                    <small>{item.httpStatus ? `HTTP ${item.httpStatus} · ` : ""}{item.endpoint} · {item.title}</small>
                  </summary>
                  <p className="duplicate-error">{item.message}</p>
                  <small>{translate(locale, "sync", "cardId")}: {item.animeId}</small>
                </details>
              ))}
            </div>
          )}
        </section>
      )}

      {autoScanReport && (
        <section className="duplicate-scan-report" aria-label={translate(locale, "sync", "lastCatalogCheckReport")}>
          <div className="duplicate-review-heading">
            <div>
              <h4>{translate(locale, "sync", "lastAnixartReport")}</h4>
              <p>{duplicateMessage(locale, "savedLocalAndChecked", { date: new Date(autoScanReport.createdAt).toLocaleString(locale === "ru" ? "ru-RU" : locale === "ja" ? "ja-JP" : "en-US"), total: autoScanReport.total })}</p>
            </div>
            <button type="button" className="secondary-button" onClick={() => setShowScanDetails((value) => !value)}>
              {showScanDetails ? translate(locale, "sync", "hideDetails") : translate(locale, "sync", "showDetails")}
            </button>
          </div>
          <div className="duplicate-report-stats duplicate-report-stats--audit">
            <div className="duplicate-report-stat duplicate-report-stat--success"><span>{translate(locale, "sync", "safeMatches")}</span><strong>{autoScanReport.safeMatches}</strong></div>
            <div className="duplicate-report-stat duplicate-report-stat--info"><span>{translate(locale, "sync", "noCandidatesFullSearch")}</span><strong>{autoScanReport.noCandidates}</strong></div>
            <div className="duplicate-report-stat"><span>{translate(locale, "sync", "incompleteNoCandidates")}</span><strong>{autoScanReport.records.filter((record) => record.status === "incomplete-no-candidates").length}</strong></div>
            <div className="duplicate-report-stat"><span>{translate(locale, "sync", "incompleteWithCandidates")}</span><strong>{autoScanReport.records.filter((record) => record.status === "incomplete-insufficient-evidence").length}</strong></div>
            <div className="duplicate-report-stat"><span>{translate(locale, "sync", "insufficientEvidence")}</span><strong>{autoScanReport.insufficientEvidence}</strong></div>
            <div className="duplicate-report-stat duplicate-report-stat--warning"><span>{translate(locale, "sync", "ambiguousCandidates")}</span><strong>{autoScanReport.ambiguous}</strong></div>
            <div className="duplicate-report-stat duplicate-report-stat--danger"><span>{translate(locale, "sync", "fullFailures")}</span><strong>{autoScanReport.fullFailures}</strong></div>
            <div className="duplicate-report-stat duplicate-report-stat--danger"><span>{translate(locale, "sync", "cardsWithErrors")}</span><strong>{autoScanReport.partialErrorRecords}</strong></div>
          </div>
          {Object.keys(autoScanReport.providerErrorCounts).length > 0 && (
            <p className="duplicate-muted">{translate(locale, "sync", "cardsWithProviderErrors")}: {Object.entries(autoScanReport.providerErrorCounts)
              .map(([provider, count]) => `${serviceLabel(locale, provider)}: ${count}`).join(" · ")}. {translate(locale, "sync", "errorRecordCountExplanation")}</p>
          )}
          {autoScanReport.retryAttempts && autoScanReport.retryAttempts.length > 0 && (
            <p className="duplicate-muted">{translate(locale, "sync", "originalFullScan")}: {new Date(autoScanReport.originalFullScan?.createdAt ?? autoScanReport.createdAt).toLocaleString(locale === "ru" ? "ru-RU" : locale === "ja" ? "ja-JP" : "en-US")}. {translate(locale, "sync", "retryChecks")}: {autoScanReport.retryAttempts.map((attempt) => `${serviceLabel(locale, attempt.provider)}: ${attempt.checked}, ${translate(locale, "sync", "remainingErrors")} ${attempt.remainingErrors}`).join(" · ")}. {translate(locale, "sync", "originalResultsSaved")}.</p>
          )}
          {showScanDetails && (
            <div className="duplicate-report-records">
              {autoScanReport.records.map((record) => (
                <details key={record.id} className="duplicate-report-record">
                  <summary>
                    <strong>{record.title}</strong>
                    <span>{scanStatusLabel(locale, record.status)}</span>
                    <small>{record.year ?? translate(locale, "sync", "yearUnknown")} · ID {record.id}</small>
                  </summary>
                  {record.providersFound.length > 0 && <p>{translate(locale, "sync", "cataloguesFoundCandidates")}: {record.providersFound.map((provider) => serviceLabel(locale, provider)).join(", ")}.</p>}
                  {record.candidates.length > 0 && (
                    <ul>{record.candidates.map((candidate, index) => (
                      <li key={index}>{candidate.title} · {candidate.score}% · {candidate.providers.map((provider) => serviceLabel(locale, provider)).join(", ")}</li>
                    ))}</ul>
                  )}
                  {record.providerErrors.map((item, index) => (
                    <p className="duplicate-error" key={index}>{serviceLabel(locale, item.provider)}: {item.message}</p>
                  ))}
                  {record.candidates.length === 0 && record.providerErrors.length === 0 && <p className="duplicate-muted">{translate(locale, "sync", "allCataloguesNoCandidates")}</p>}
                  {record.candidates.length === 0 && record.providerErrors.length > 0 && <p className="duplicate-muted">{translate(locale, "sync", "incompleteSearchWarning")}</p>}
                </details>
              ))}
            </div>
          )}
        </section>
      )}

      {!scanned ? (
        <div className="duplicate-scan-prompt">
          <p className="duplicate-muted">{translate(locale, "sync", "localSearchPrompt")}</p>
          <div className="duplicate-preview-actions">
            <button type="button" className="primary-button" onClick={() => scanCandidates("anixart-only")} disabled={scanning || anixartOnlyCount === 0}>
              {scanning && scanMode === "anixart-only" ? translate(locale, "sync", "searchingAnixartMatches") : translate(locale, "sync", "findAnixartMatches")}
            </button>
            <button type="button" className="secondary-button" onClick={() => scanCandidates("all")} disabled={scanning}>
              {scanning && scanMode === "all" ? translate(locale, "sync", "searchingCandidates") : translate(locale, "sync", "checkEntireLibrary")}
            </button>
          </div>
        </div>
      ) : candidates.length === 0 ? (
        <p className="duplicate-muted">{translate(locale, "sync", "noMergeCandidates")}</p>
      ) : (
        <div className="duplicate-candidate-list">
          {candidates.map((candidate) => (
            <article className={selectedKey === candidateKey(candidate) ? "duplicate-candidate is-selected" : "duplicate-candidate"} key={candidateKey(candidate)}>
              <button type="button" className="duplicate-candidate-select" onClick={() => selectCandidate(candidate)}>
                <span className={"duplicate-classification " + candidate.classification}>{classificationLabel(locale, candidate.classification)}</span>
                <strong>{animeTitle(candidate.first)} <span>↔</span> {animeTitle(candidate.second)}</strong>
                <small>{translate(locale, "sync", "confidence")}: {candidate.confidence}% · {candidate.sharedServices.length ? candidate.sharedServices.map((service) => serviceLabel(locale, service)).join(", ") : translate(locale, "sync", "titleMetadataMatch")}</small>
              </button>
              {selectedKey === candidateKey(candidate) && (
                <div className="duplicate-candidate-details">
                  <div className="duplicate-evidence">
                    {candidate.evidence.map((item, index) => <span key={index}>{item}</span>)}
                  </div>
                  <div className="duplicate-target-choice">
                    <p>{translate(locale, "sync", "choosePrimaryCard")}</p>
                    <button type="button" className={targetId === candidate.first.id ? "secondary-button is-active" : "secondary-button"} onClick={() => { setTargetId(candidate.first.id); setLocalEntryFieldChoices({}); setPreview(null); }}>
                      {translate(locale, "sync", "keepCard")}: {animeTitle(candidate.first)}
                    </button>
                    <button type="button" className={targetId === candidate.second.id ? "secondary-button is-active" : "secondary-button"} onClick={() => { setTargetId(candidate.second.id); setLocalEntryFieldChoices({}); setPreview(null); }}>
                      {translate(locale, "sync", "keepCard")}: {animeTitle(candidate.second)}
                    </button>
                  </div>
                  <button type="button" className="primary-button" onClick={() => void createPreview()} disabled={!targetId || busy}>
                    {busy ? translate(locale, "sync", "checking") : translate(locale, "sync", "compareData")}
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      {preview && (
        <div className="duplicate-merge-preview">
          <div className="duplicate-review-heading">
            <div>
              <h3>{translate(locale, "sync", "mergePreview")}</h3>
              <p>{duplicateMessage(locale, "mergePreviewSummary", { target: animeTitle(preview.targetAnime), source: animeTitle(preview.sourceAnime) })}</p>
            </div>
            <span className={preview.canMerge ? "duplicate-preview-status safe" : "duplicate-preview-status blocked"}>
              {preview.canMerge ? translate(locale, "sync", "mergeAllowed") : translate(locale, "sync", "mergeBlocked")}
            </span>
          </div>
          <div className="duplicate-preview-grid">
            <div className="duplicate-preview-column">
              <h4>{translate(locale, "sync", "primaryCard")}</h4>
              <AnimeFacts anime={preview.targetAnime} locale={locale} />
              {preview.targetLocalEntry && <LocalEntrySummary entry={preview.targetLocalEntry} locale={locale} />}
              <EntriesColumn title={translate(locale, "sync", "serviceEntries")} entries={preview.targetEntries} locale={locale} />
            </div>
            <div className="duplicate-preview-column">
              <h4>{translate(locale, "sync", "sourceCard")}</h4>
              <AnimeFacts anime={preview.sourceAnime} locale={locale} />
              {preview.sourceLocalEntry && <LocalEntrySummary entry={preview.sourceLocalEntry} locale={locale} />}
              <EntriesColumn title={translate(locale, "sync", "serviceEntries")} entries={preview.sourceEntries} locale={locale} />
            </div>
          </div>
          {preview.mergedAnime && (
            <div className="duplicate-impact">
              <strong>{translate(locale, "sync", "externalIdsAfterMerge")}:</strong>
              {Object.entries(preview.mergedAnime.externalIds)
                .filter(([, id]) => Boolean(id?.trim()))
                .map(([service, id]) => (
                  <span key={service}>{serviceLabel(locale, service)}: {id}</span>
                ))}
              {Object.keys(preview.externalIdsToAdd ?? {}).length > 0 && (
                <p className="duplicate-preview-note">
                  {translate(locale, "sync", "confirmedIdsWillAdd")}: {Object.entries(preview.externalIdsToAdd!)
                    .map(([service, id]) => `${serviceLabel(locale, service)} ${id}`)
                    .join(", ")}.
                </p>
              )}
            </div>
          )}
          <p className="duplicate-episode-note">{translate(locale, "sync", "episodeCountEvidenceNote")}</p>
          <div className="duplicate-impact">
            <span>{translate(locale, "sync", "relationsCount")}: {preview.affectedRelations}</span>
            <span>{translate(locale, "sync", "syncOperationsCount")}: {preview.affectedSyncOperations}</span>
            <span>{translate(locale, "sync", "pendingDeletionCount")}: {preview.affectedDeletionIntents}</span>
          </div>
          {preview.conflicts.length > 0 && (
            <div className="duplicate-conflicts">
              <strong>{translate(locale, "sync", "mergeConflictHeading")}</strong>
              {preview.conflicts.map((conflict, index) => <p key={index}>{conflict}</p>)}
              {preview.localEntryMerge?.conflicts.length ? (
                <div className="duplicate-local-conflict-resolution">
                  <p>{translate(locale, "sync", "mergeConflictHelp")}</p>
                  {preview.localEntryMerge.conflicts.map((field) => (
                    <div className="duplicate-local-field-conflict" key={field.key}>
                      <strong>{field.label}</strong>
                      <label>
                        <input
                          type="radio"
                          name={`local-field-${field.key}`}
                          value="target"
                          checked={localEntryFieldChoices[field.key] === "target"}
                          onChange={() => setLocalEntryFieldChoices((current) => ({ ...current, [field.key]: "target" }))}
                        />
                        {translate(locale, "sync", "targetValue")}: {formatLocalFieldValue(field.targetValue, locale)}
                      </label>
                      <label>
                        <input
                          type="radio"
                          name={`local-field-${field.key}`}
                          value="source"
                          checked={localEntryFieldChoices[field.key] === "source"}
                          onChange={() => setLocalEntryFieldChoices((current) => ({ ...current, [field.key]: "source" }))}
                        />
                        {translate(locale, "sync", "sourceValue")}: {formatLocalFieldValue(field.sourceValue, locale)}
                      </label>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => void createPreview()}
                    disabled={preview.localEntryMerge.conflicts.some((field) => !localEntryFieldChoices[field.key]) || busy}
                  >
                    {translate(locale, "sync", "recalculatePreview")}
                  </button>
                </div>
              ) : null}
            </div>
          )}
          {preview.localEntryMerge?.mergedEntry && (
            <p className="duplicate-preview-note">
              {translate(locale, "sync", "localFieldsMergeNote")}
            </p>
          )}
          <div className="duplicate-preview-actions">
            <button type="button" className="secondary-button" onClick={() => { setPreview(null); setLocalEntryFieldChoices({}); }} disabled={busy}>{translate(locale, "sync", "changeSelection")}</button>
            <button type="button" className="primary-button" onClick={() => void confirmMerge()} disabled={!preview.canMerge || busy}>
              {busy ? translate(locale, "sync", "merging") : translate(locale, "sync", "confirmMergeAction")}
            </button>
          </div>
          <small className="duplicate-preview-note">{translate(locale, "sync", "previewStaleNote")}</small>
        </div>
      )}

      {error && <p className="duplicate-error" role="alert">{error}</p>}
      {message && <p className="duplicate-success" role="status">{message}</p>}
    </section>
  );
}
