import { useEffect, useState } from "react";
import type { AnimeIdentity, AnimeSourceEntry, ServiceId } from "../core/types.js";
import { findAnixartOnlyDuplicateCandidatesAsync, findDuplicateCandidatesAsync, getExactIdentityDuplicateConflicts, groupDuplicateCandidates, isSafeAutomaticAnixartMergeMatch, isSafeAutomaticExactTitleMatch, type DuplicateCandidate } from "../core/identity-reconciliation.js";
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
  local: "Локально",
};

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

function getConnectedBatchMembers(candidates: readonly DuplicateCandidate[]): AnimeIdentity[] {
  if (candidates.length === 0) return [];
  const byId = new Map<string, AnimeIdentity>();
  const adjacency = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    byId.set(candidate.first.id, candidate.first);
    byId.set(candidate.second.id, candidate.second);
    const first = adjacency.get(candidate.first.id) ?? new Set<string>();
    const second = adjacency.get(candidate.second.id) ?? new Set<string>();
    first.add(candidate.second.id);
    second.add(candidate.first.id);
    adjacency.set(candidate.first.id, first);
    adjacency.set(candidate.second.id, second);
  }
  const start = candidates[0]!.first.id;
  const visited = new Set<string>([start]);
  const queue = [start];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const neighbor of adjacency.get(current) ?? []) {
      if (visited.has(neighbor)) continue;
      visited.add(neighbor);
      queue.push(neighbor);
    }
  }
  if (visited.size !== byId.size) return [];
  return [...visited].sort((a, b) => a.localeCompare(b)).map((id) => byId.get(id)!);
}

function classificationLabel(classification: DuplicateCandidate["classification"]): string {
  if (classification === "confirmed") return "Совпадает внешний ID";
  if (classification === "likely") return "Вероятный дубль";
  return "Нужна ручная проверка";
}

function formatStatus(status: string): string {
  const labels: Record<string, string> = {
    PLANNING: "В планах",
    WATCHING: "Смотрю",
    COMPLETED: "Просмотрено",
    ON_HOLD: "Отложено",
    DROPPED: "Брошено",
    REWATCHING: "Пересматриваю",
  };
  return labels[status] ?? status;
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

function scanStatusLabel(status: AutoScanRecordStatus): string {
  switch (status) {
    case "safe-match": return "Безопасное совпадение";
    case "no-candidates": return "Кандидаты не найдены";
    case "incomplete-no-candidates": return "Неполный поиск: кандидаты не найдены";
    case "insufficient-evidence": return "Недостаточно подтверждений";
    case "incomplete-insufficient-evidence": return "Неполный поиск: недостаточно подтверждений";
    case "ambiguous": return "Несколько возможных совпадений";
    case "full-failure": return "Полный сбой поиска";
  }
}

function EntrySummary({ entry }: { entry: AnimeSourceEntry }) {
  const metadata = (entry.sourceMetadata ?? {}) as Record<string, unknown>;
  const progressKnown = metadata.progressKnown !== false;
  const scoreKnown = metadata.scoreKnown !== false;
  const favoriteKnown = metadata.favoriteKnown !== false;

  return (
    <div className="duplicate-entry-row">
      <strong>{serviceLabels[entry.source] ?? entry.source}</strong>
      <span>Статус: {metadata.statusKnown === false ? "неизвестен" : formatStatus(entry.status)}</span>
      <span>Прогресс: {progressKnown ? entry.progress : "неизвестен"}</span>
      <span>Оценка: {scoreKnown ? (entry.score ?? "нет") : "неизвестна"}</span>
      <span>Избранное: {favoriteKnown ? (entry.favorite ? "да" : "нет") : "неизвестно"}</span>
      {(metadata.progressKnown === false || metadata.statusKnown === false ||
        metadata.scoreKnown === false || metadata.favoriteKnown === false) && (
        <small className="duplicate-unknown-note">Есть поля, которые источник не сообщил. Они не считаются достоверным нулём или пустым значением.</small>
      )}
    </div>
  );
}

function AnimeFacts({ anime }: { anime: AnimeIdentity }) {
  const externalIds = Object.entries(anime.externalIds).filter(([, value]) => Boolean(value));
  return (
    <div className="duplicate-anime-facts">
      <strong>{animeTitle(anime)}</strong>
      <span>Год: {anime.year ?? anime.seasonYear ?? "не указан"}</span>
      <span>Формат: {anime.format ?? "не указан"}</span>
      <span>Эпизоды: {anime.episodes ?? "не указано"}</span>
      <div className="duplicate-external-ids">
        <b>Внешние ID</b>
        {externalIds.length
          ? externalIds.map(([service, value]) => <span key={service}>{serviceLabels[service] ?? service}: {value}</span>)
          : <span>Нет внешних ID</span>}
      </div>
    </div>
  );
}

function localProgressLabel(entry?: AnimeSourceEntry): string {
  if (!entry || entry.sourceMetadata?.progressKnown === false) return "неизвестен";
  return String(entry.progress);
}

function formatLocalFieldValue(value: unknown): string {
  if (value === undefined) return "не задано";
  if (value === null) return "нет";
  if (typeof value === "boolean") return value ? "Да" : "Нет";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function LocalEntrySummary({ entry }: { entry: AnimeSourceEntry }) {
  return (
    <div className="duplicate-local-entry">
      <strong>Локальная запись</strong>
      <span>Статус: {formatStatus(entry.status)}</span>
      <span>Прогресс: {localProgressLabel(entry)}</span>
      <span>Оценка: {entry.score ?? "нет"}</span>
      <span>Избранное: {entry.favorite ? "да" : "нет"}</span>
    </div>
  );
}

function EntriesColumn({ title, entries }: { title: string; entries: AnimeSourceEntry[] }) {
  return (
    <div className="duplicate-preview-column">
      <h4>{title}</h4>
      {entries.filter((entry) => entry.source !== "local").length === 0
        ? <p className="duplicate-muted">Нет отдельных записей внешних сервисов</p>
        : entries.filter((entry) => entry.source !== "local").map((entry, index) => <EntrySummary key={entry.source + "-" + index} entry={entry} />)}
    </div>
  );
}

export function DuplicateReviewPanel({ library, repository, onMerged }: Props) {
  // Duplicate matching is intentionally user-triggered. Running the O(n²)
  // matcher during the initial App render can freeze the WebView for large
  // libraries and make the whole interface appear stuck on "loading".
  const [candidates, setCandidates] = useState<DuplicateCandidate[]>([]);
  const [scanned, setScanned] = useState(false);
  const [scanMode, setScanMode] = useState<"all" | "anixart-only" | "catalogue">("all");
  const [catalogueSourceId, setCatalogueSourceId] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<{ completed: number; total: number } | null>(null);
  const [catalogueVerifyProgress, setCatalogueVerifyProgress] = useState<{ completed: number; total: number } | null>(null);
  const [selectedKey, setSelectedKey] = useState("");
  const [batchSelection, setBatchSelection] = useState<string[]>([]);
  const [batchTargetId, setBatchTargetId] = useState("");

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
    setBatchSelection([]);
    setBatchTargetId("");
    setTargetId("");
    setLocalEntryFieldChoices({});
    setPreview(null);
  }, [library.length]);

  const candidateGroups = groupDuplicateCandidates(candidates);
  const selected = candidates.find((candidate) => candidateKey(candidate) === selectedKey);
  const selectedBatchCandidates = candidates.filter((candidate) => batchSelection.includes(candidateKey(candidate)));
  const batchTargetOptions = getConnectedBatchMembers(selectedBatchCandidates);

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
      const summary = report.failures === 0
        ? `Диагностика завершена: успешно ${report.successes}/${report.requests} запросов на ${report.checkedRecords} карточках. Ошибок не обнаружено. Библиотека не изменена.`
        : `Диагностика завершена: ${report.failures} ошибок из ${report.requests} запросов на ${report.checkedRecords} карточках. Библиотека не изменена.`;
      setMessage(reportSaved ? summary : `${summary} Не удалось сохранить отчёт локально, поэтому скопируй результаты до перезапуска.`);
    } catch (diagnosticError) {
      setError(diagnosticError instanceof Error ? diagnosticError.message : "Не удалось завершить диагностику каталогов.");
    } finally {
      setDiagnosticRunning(false);
    }
  }

  async function scanCandidates(mode: "all" | "anixart-only" = "all") {
    if (scanning) return;
    setScanMode(mode);
    setScanning(true);
    setScanProgress({ completed: 0, total: library.length * 2 });
    setError("");
    setMessage("");
    setCandidates([]);
    setScanned(false);

    try {
      const onProgress = (progress: { completed: number; total: number }) => {
        setScanProgress(progress);
      };
      const results = mode === "anixart-only"
        ? await findAnixartOnlyDuplicateCandidatesAsync(library, onProgress)
        : await findDuplicateCandidatesAsync(library, onProgress);
      setCandidates(results);
      setScanned(true);
      setMessage(`Проверка завершена. Проверено карточек: ${library.length}. Найдено пар-кандидатов: ${results.length}. Библиотека не изменена.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось проверить дубликаты.");
    } finally {
      setScanning(false);
      setScanProgress(null);
    }
  }

  async function verifyCandidateGroupsAgainstCatalogues() {
    if (scanning || busy || candidateGroups.length === 0) return;
    const providers = createDefaultMetadataLookupProviders();
    const lookupSession = createCatalogueLookupSession();
    const total = candidateGroups.reduce((sum, group) => sum + group.members.length, 0);
    const updated = new Map(candidates.map((candidate) => [candidateKey(candidate), {
      ...candidate,
      evidence: [...candidate.evidence],
      sharedServices: [...candidate.sharedServices],
      sharedExternalIds: [...(candidate.sharedExternalIds ?? [])],
    }]));
    const providerErrors = new Map<string, Set<string>>();
    let completed = 0;
    let newlyConfirmedPairs = 0;
    let searchedRecords = 0;

    setScanning(true);
    setScanMode("catalogue");
    setCatalogueVerifyProgress({ completed: 0, total });
    setError("");
    setMessage("");

    try {
      for (const group of candidateGroups) {
        for (const source of group.members) {
          const targets = group.members.filter((item) => {
            if (item.id === source.id) return false;
            const existingPair = group.candidates.find((candidate) =>
              (candidate.first.id === source.id && candidate.second.id === item.id) ||
              (candidate.second.id === source.id && candidate.first.id === item.id),
            );
            return !existingPair ||
              (existingPair.sharedServices.length === 0 && !(existingPair.sharedExternalIds?.length));
          });
          // Only query a provider when at least one side lacks its native ID.
          // Two different known IDs are a hard reason to skip that provider.
          const relevantProviders = providers.filter((provider) =>
            targets.some((target) => {
              const sourceId = source.externalIds[provider.service]?.trim();
              const targetId = target.externalIds[provider.service]?.trim();
              return !(sourceId && targetId);
            }),
          );

          if (relevantProviders.length > 0 && targets.length > 0) {
            searchedRecords += 1;
            try {
              const matches = await discoverSharedCatalogueMatches(
                source,
                targets,
                relevantProviders,
                {
                  limit: targets.length,
                  candidateLimit: Math.max(12, targets.length),
                  session: lookupSession,
                  onProviderError: (provider, message) => {
                    const errors = providerErrors.get(provider) ?? new Set<string>();
                    errors.add(message);
                    providerErrors.set(provider, errors);
                  },
                },
              );

              for (const match of matches) {
                const key = [source.id, match.anime.id].sort().join("\u0000");
                const existing = updated.get(key);
                const conflicts = getExactIdentityDuplicateConflicts(source, match.anime);
                const evidence = [
                  ...match.reasons,
                  ...match.sharedExternalIds.map((item) => `Общий ID каталога: ${item.service} = ${item.id}`),
                  ...conflicts,
                  "Найдено адресным поиском внутри локальной группы. Объединение не выполняется автоматически.",
                ];
                if (existing) {
                  const before = existing.sharedExternalIds?.length ?? 0;
                  existing.sharedServices = [...new Set([...existing.sharedServices, ...match.providers])];
                  existing.sharedExternalIds = [...(existing.sharedExternalIds ?? [])];
                  for (const sharedId of match.sharedExternalIds) {
                    if (!existing.sharedExternalIds.some((item) => item.service === sharedId.service && item.id === sharedId.id)) {
                      existing.sharedExternalIds.push(sharedId);
                    }
                  }
                  existing.confidence = Math.max(existing.confidence, match.score);
                  existing.classification = conflicts.length > 0
                    ? "manual_review"
                    : existing.sharedExternalIds.length > 0 ? "confirmed" : existing.classification;
                  existing.evidence = [...new Set([...existing.evidence, ...evidence])];
                  if ((existing.sharedExternalIds?.length ?? 0) > before) newlyConfirmedPairs += 1;
                } else {
                  updated.set(key, {
                    first: source,
                    second: match.anime,
                    classification: conflicts.length > 0 ? "manual_review" : "confirmed",
                    confidence: match.score,
                    sharedServices: [...match.providers],
                    sharedExternalIds: [...match.sharedExternalIds],
                    evidence,
                  });
                  newlyConfirmedPairs += 1;
                }
              }
            } catch (lookupError) {
              const errors = providerErrors.get("catalogue-search") ?? new Set<string>();
              errors.add(lookupError instanceof Error ? lookupError.message : String(lookupError));
              providerErrors.set("catalogue-search", errors);
            }
          }
          completed += 1;
          setCatalogueVerifyProgress({ completed, total });
        }
      }

      const rank = (candidate: DuplicateCandidate) =>
        candidate.classification === "confirmed" ? 0 : candidate.classification === "likely" ? 1 : 2;
      const nextCandidates = [...updated.values()].sort((a, b) =>
        rank(a) - rank(b) ||
        b.confidence - a.confidence ||
        a.first.id.localeCompare(b.first.id) ||
        a.second.id.localeCompare(b.second.id),
      );
      setCandidates(nextCandidates);
      setScanned(true);
      const errors = [...providerErrors.entries()].map(([provider, messages]) =>
        `${serviceLabels[provider] ?? provider}: ${[...messages].join(" / ")}`,
      );
      const unresolved = nextCandidates.filter((candidate) => candidate.sharedServices.length === 0 && !(candidate.sharedExternalIds?.length));
      setMessage(
        `Углублённая проверка завершена. Локальных групп: ${candidateGroups.length}. Карточек в группах: ${total}. Карточек, для которых понадобился поиск: ${searchedRecords}. Новых подтверждений общими ID: ${newlyConfirmedPairs}. Осталось без общего ID: ${unresolved.length}. ${errors.length > 0 ? `Ошибки/неполные ответы: ${errors.length}. ${errors.slice(0, 3).join(" | ")}. Отсутствие совпадения при ошибке не считается доказанным.` : "Ошибок каталогов не обнаружено."} Библиотека не изменена.`,
      );
    } catch (lookupError) {
      setError(lookupError instanceof Error ? lookupError.message : "Не удалось выполнить углублённую проверку групп.");
    } finally {
      setScanning(false);
      setCatalogueVerifyProgress(null);
    }
  }

  async function searchAnixartCatalogueMatch() {
    if (scanning || busy || !catalogueSourceId) return;
    const source = anixartOnlyItems.find((item) => item.id === catalogueSourceId);
    if (!source) {
      setError("Anixart-запись больше не найдена. Обнови библиотеку.");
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
          ...match.sharedExternalIds.map((item) => `Общая запись каталога: ${item.service} ID ${item.id}`),
          "Связь найдена через общий внешний каталог. Объединение требует ручного подтверждения.",
        ],
      }));
      setCandidates(catalogueCandidates);
      setScanned(true);
      if (catalogueCandidates.length > 0) {
        setSelectedKey(candidateKey(catalogueCandidates[0]!));
      } else {
        setMessage("Общие записи в AniList, MAL и Shikimori не найдены. Библиотека не изменена.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось найти Anixart-соответствия через каталоги.");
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
              reasons: ["Точное совпадение названия", "Совпадают известные год и формат"],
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
          if (sourceProviderErrors.size === 0) sourceProviderErrors.set("catalogues", err instanceof Error ? err.message : "Неизвестная ошибка поиска");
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
        setMessage(`Проверка завершена. Безопасных совпадений: ${report.safeMatches}. Полностью проверено без кандидатов: ${report.noCandidates}. Неполный поиск без кандидатов: ${countStatus("incomplete-no-candidates")}. Неполный поиск с кандидатами: ${countStatus("incomplete-insufficient-evidence")}. Недостаточно подтверждений: ${report.insufficientEvidence}. Ошибки запросов остаются у ${report.partialErrorRecords} карточек. Библиотека не изменена.`);
        return;
      }

      const confirmed = window.confirm(
        `Найдено ${safePlans.length} безопасных совпадений из ${sources.length} Anixart-only карточек. Каждое совпадение подтверждено точным общим ID каталога и названием либо уникальным точным совпадением названия с одинаковыми известными годом и форматом. Количество эпизодов не используется как доказательство идентичности. Известные противоречия по ID, году, формату, сезону и части, а также неоднозначные кандидаты блокируют объединение. Конфликтующие пользовательские данные будут оставлены без изменений. Создать резервную копию и объединить найденные совпадения?`
      );
      if (!confirmed) {
        setMessage(`Проверка завершена без изменений. Подготовлено безопасных объединений: ${safePlans.length}. Библиотека не изменена.`);
        return;
      }

      const preMergeSnapshot = await repository.snapshot();
      const backupSaved = await downloadMergeBackup(preMergeSnapshot);
      if (!backupSaved) {
        setMessage("Сохранение резервной копии отменено. Библиотека не изменена.");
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
            blockedReasons.push(`${label}: ${preview.conflicts.join("; ") || "предпросмотр запретил объединение без описания причины"}.`);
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
        ? ` Причины блокировки: ${blockedReasons.slice(0, 5).join(" | ")}${blockedReasons.length > 5 ? ` Ещё: ${blockedReasons.length - 5}.` : ""}`
        : "";
      setMessage(`Автоматическое объединение завершено. Объединено: ${merged}. Оставлено без изменений: ${sources.length - merged}. Полностью проверено без кандидатов: ${report.noCandidates}. Неполный поиск без кандидатов: ${countStatus("incomplete-no-candidates")}. Неполный поиск с кандидатами: ${countStatus("incomplete-insufficient-evidence")}. Недостаточно подтверждений: ${report.insufficientEvidence}. Неоднозначных: ${report.ambiguous}. Заблокировано конфликтами: ${blocked}. Резервная копия создана до изменений.${blockedDetails}`);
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
              ? "Совпадение подтверждено точным общим ID внешнего каталога."
              : "Совпадение подтверждено точным названием и независимым совпадением года или количества эпизодов.",
            "Автоматическое объединение остановлено из-за конфликтующих исходных данных.",
            "Выбери значения локальных полей в предварительном просмотре.",
          ],
        }));
      setCandidates(manualReviewCandidates);
      setScanned(manualReviewCandidates.length > 0);
      setPreview(null);
      setSelectedKey(manualReviewCandidates[0] ? candidateKey(manualReviewCandidates[0]) : "");
      setTargetId(manualReviewCandidates[0]?.second.id ?? "");
      setLocalEntryFieldChoices({});
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось выполнить автоматическое объединение Anixart.");
    } finally {
      setScanning(false);
      setAutoMigrationProgress(null);
    }
  }

  async function mergeSelectedIntoOne() {
    if (busy || selectedBatchCandidates.length < 2 || !batchTargetOptions.some((item) => item.id === batchTargetId)) return;

    const target = batchTargetOptions.find((item) => item.id === batchTargetId)!;
    const memberIds = new Set(batchTargetOptions.map((item) => item.id));
    const remaining = new Set([...memberIds].filter((id) => id !== batchTargetId));
    const mergedIds = new Set([batchTargetId]);
    const orderedSources: Array<{ sourceId: string; candidate: DuplicateCandidate }> = [];
    while (remaining.size > 0) {
      const connectingEdge = selectedBatchCandidates.find((candidate) =>
        (mergedIds.has(candidate.first.id) && remaining.has(candidate.second.id)) ||
        (mergedIds.has(candidate.second.id) && remaining.has(candidate.first.id)),
      );
      if (!connectingEdge) break;
      const sourceId = mergedIds.has(connectingEdge.first.id)
        ? connectingEdge.second.id
        : connectingEdge.first.id;
      orderedSources.push({ sourceId, candidate: connectingEdge });
      mergedIds.add(sourceId);
      remaining.delete(sourceId);
    }
    if (remaining.size > 0 || orderedSources.length < 2) {
      setError("Выбранные связи должны образовывать одну группу минимум из трёх карточек. Выбери все связи нужной группы.");
      return;
    }
    const sources = orderedSources.map((item) => item.sourceId);

    if (!window.confirm(`Объединить ${sources.length} карточки в одну запись «${animeTitle(target)}»? Перед изменениями будет создана резервная копия. Каждая карточка пройдёт отдельный предпросмотр; конфликтующие записи останутся в библиотеке без изменений.`)) return;

    setBusy(true);
    setError("");
    setMessage("");
    let merged = 0;
    const blocked: string[] = [];
    try {
      const backup = await repository.snapshot();
      const backupSaved = await downloadMergeBackup(backup);
      if (!backupSaved) {
        setMessage("Сохранение резервной копии отменено. Объединение не выполнено.");
        return;
      }

      for (const { sourceId, candidate } of orderedSources) {
        try {
          const currentTarget = await repository.getAnime(batchTargetId);
          if (!currentTarget) throw new Error("Основная карточка больше не существует.");
          const externalIdsToAdd: Partial<Record<ServiceId, string>> = {};
          for (const sharedId of candidate.sharedExternalIds ?? []) {
            if (currentTarget.externalIds[sharedId.service]?.trim() !== sharedId.id) externalIdsToAdd[sharedId.service] = sharedId.id;
          }
          const mergePreview = await repository.previewAnimeMerge(sourceId, batchTargetId, {
            localEntryFieldChoices: {},
            ...(Object.keys(externalIdsToAdd).length > 0 ? { externalIdsToAdd } : {}),
          });
          if (!mergePreview.canMerge) {
            blocked.push(`${animeTitle(mergePreview.sourceAnime)}: ${mergePreview.conflicts.join("; ") || "объединение заблокировано"}`);
            continue;
          }
          await repository.confirmAnimeMerge(mergePreview);
          merged += 1;
        } catch (mergeError) {
          blocked.push(`${sourceId}: ${mergeError instanceof Error ? mergeError.message : String(mergeError)}`);
        }
      }

      if (merged > 0) await onMerged();
      setCandidates([]);
      setScanned(false);
      setSelectedKey("");
      setBatchSelection([]);
      setBatchTargetId("");
      setPreview(null);
      setTargetId("");
      setLocalEntryFieldChoices({});
      setMessage(`Групповое объединение завершено. Перенесено в одну запись: ${merged} из ${sources.length}. ${blocked.length > 0 ? `Оставлено без изменений из-за конфликтов: ${blocked.length}. ${blocked.slice(0, 4).join(" | ")}` : "Все выбранные карточки объединены."} Резервная копия создана до изменений. Запусти повторную проверку, чтобы увидеть оставшиеся дубликаты.`);
    } catch (mergeError) {
      setError(mergeError instanceof Error ? mergeError.message : "Не удалось выполнить групповое объединение.");
    } finally {
      setBusy(false);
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
      setError(err instanceof Error ? err.message : "Не удалось создать предварительный просмотр объединения.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmMerge() {
    if (!preview || !preview.canMerge || busy) return;
    const sourceName = animeTitle(preview.sourceAnime);
    const targetName = animeTitle(preview.targetAnime);
    const idsSummary = Object.entries(preview.externalIdsToAdd ?? {})
      .map(([service, id]) => `${serviceLabels[service] ?? service}: ${id}`)
      .join(", ");
    if (!window.confirm(`Объединить «${sourceName}» в «${targetName}»? Исходная карточка будет удалена, а её данные перенесены в выбранную целевую карточку.${idsSummary ? ` Также будут сохранены подтверждённые внешние ID: ${idsSummary}.` : ""}`)) return;

    setBusy(true);
    setError("");
    setMessage("");
    try {
      const backup = await repository.snapshot();
      const backupSaved = await downloadMergeBackup(backup);
      if (!backupSaved) {
        setMessage("Сохранение резервной копии отменено. Объединение не выполнено.");
        return;
      }
      await repository.confirmAnimeMerge(preview);
      setPreview(null);
      setSelectedKey("");
      setTargetId("");
      setLocalEntryFieldChoices({});
      await onMerged();
      setMessage("Объединение выполнено. Внешние ID и отдельные записи сервисов сохранены. Резервная копия скачана.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось подтвердить объединение. Создай новый preview.");
      setPreview(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="duplicate-review-panel">
      <div className="duplicate-review-heading">
        <div>
          <h3>Проверка дубликатов</h3>
          <p>{scanned
            ? `Найдено кандидатов: ${candidates.length}. ${scanMode === "anixart-only" ? `Проверены ${anixartOnlyCount} Anixart-only карточек.` : scanMode === "catalogue" ? "Проверена выбранная Anixart-запись через общие каталоги." : `Проверено записей библиотеки: ${library.length}.`} Ручной поиск только предлагает совпадения; пакетная миграция объединяет уникальные подтверждённые совпадения по каталожным ID либо точному названию с независимым подтверждением.`
            : "Проверка запускается отдельно, чтобы не задерживать загрузку библиотеки."}</p>
        </div>
        <span className="duplicate-count">{scanned ? candidates.length : "—"}</span>
      </div>

      <div className="duplicate-scan-prompt">
        <p className="duplicate-muted">Anixart-only карточек в библиотеке: {anixartOnlyCount}. Автоматическое объединение разрешено только при уникальном подтверждении: точный общий ID каталога либо точное совпадение названия с одинаковыми известными годом и форматом либо одинаковым положительным количеством эпизодов. Известные противоречия, разные сезоны/части и неоднозначные кандидаты блокируют слияние. Неизвестный прогресс Anixart не заменяет данные других сервисов.</p>
        <div className="duplicate-preview-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              const auditWindow = window.open("/__dev/duplicate-audit.html", "_blank");
              if (!auditWindow) window.location.assign("/__dev/duplicate-audit.html");
            }}
          >
            Открыть локальный аудит дубликатов
          </button>
          <button type="button" className="secondary-button" onClick={() => void runCatalogueDiagnostic()} disabled={diagnosticRunning || scanning || busy || anixartOnlyCount === 0}>
            {diagnosticRunning ? "Проверяем каталоги..." : `Диагностика каталогов (до ${Math.min(25, anixartOnlyCount)} карточек)`}
          </button>
          <select
            value={catalogueSourceId}
            onChange={(event) => setCatalogueSourceId(event.target.value)}
            disabled={scanning || busy || anixartOnlyItems.length === 0}
            aria-label="Выбрать Anixart-запись для поиска"
          >
            <option value="">Выбрать Anixart-запись...</option>
            {anixartOnlyItems.map((item) => (
              <option key={item.id} value={item.id}>
                {animeTitle(item)} · {item.year ?? "год неизвестен"} · ID {item.externalIds.anixart}
              </option>
            ))}
          </select>
          <button type="button" className="primary-button" onClick={() => void runAutomaticAnixartMigration()} disabled={scanning || busy || anixartOnlyCount === 0}>{scanning && autoMigrationProgress ? `Проверяем ${autoMigrationProgress.completed}/${autoMigrationProgress.total}...` : "Автоматически объединить безопасные совпадения"}</button>
          {(["anilist", "myanimelist", "shikimori"] as const).map((provider) => {
            const failedCount = (autoScanReport?.records ?? []).filter((record) =>
              anixartOnlyItems.some((item) => item.id === record.id) && record.providerErrors.some((item) => item.provider === provider)
            ).length;
            return failedCount > 0 ? (
              <button key={provider} type="button" className="secondary-button" onClick={() => void runAutomaticAnixartMigration(provider)} disabled={scanning || busy}>
                Повторить {serviceLabels[provider]} ({failedCount})
              </button>
            ) : null;
          })}
          <button type="button" className="primary-button" onClick={() => void searchAnixartCatalogueMatch()} disabled={!catalogueSourceId || scanning || busy}>
            {scanning && scanMode === "catalogue" ? "Ищем общие каталоги..." : "Найти через AniList / MAL / Shikimori"}
          </button>
        </div>
      </div>

      {autoMigrationProgress && <p className="duplicate-muted" role="status">Проверено Anixart-карточек: {autoMigrationProgress.completed} из {autoMigrationProgress.total}.</p>}

      {diagnosticReport && (
        <section className="duplicate-scan-report" aria-label="Диагностический отчёт каталогов">
          <div className="duplicate-review-heading">
            <div>
              <h4>Диагностика сетевых запросов</h4>
              <p>Сохранено локально: {new Date(diagnosticReport.createdAt).toLocaleString()} · Проверено карточек: {diagnosticReport.checkedRecords}/{diagnosticReport.sampleSize}. Это отдельная проверка доступности каталогов, библиотека не изменялась.</p>
            </div>
          </div>
          <div className="duplicate-report-stats">
            <span>Запросов: <strong>{diagnosticReport.requests}</strong></span>
            <span>Успешно: <strong>{diagnosticReport.successes}</strong></span>
            <span>Ошибок: <strong>{diagnosticReport.failures}</strong></span>
            <span>Карточки: <strong>{diagnosticReport.completeRecords} полностью проверены</strong> · <strong>{diagnosticReport.incompleteRecords} неполных</strong></span>
            <span>Пропущено карточек без названия: <strong>{diagnosticReport.skippedRecords}</strong></span>
          </div>
          <p className="duplicate-muted">Для каждой карточки проверяются до 5 разных названий (английское, ромадзи, оригинальное и синонимы). Число «результатов» ниже означает количество найденных записей каталога, а не подтверждённых дублей.</p>
          <div className="duplicate-report-records">
            {diagnosticReport.records.map((record) => (
              <details key={record.animeId} className="duplicate-report-record">
                <summary>
                  <strong>{record.title}</strong>
                  <span>{record.status === "complete" ? "Полная проверка" : "Неполная проверка"}</span>
                  <small>{record.titleQueries} вариантов названия</small>
                </summary>
                {Object.entries(record.providers).map(([provider, stats]) => (
                  <p key={provider} className="duplicate-muted">
                    {serviceLabels[provider] ?? provider}: запросов {stats.requests}, успешно {stats.successes}, ошибок {stats.failures}, результатов каталога {stats.results}
                  </p>
                ))}
              </details>
            ))}
          </div>
          {Object.entries(diagnosticReport.providerStats).map(([provider, stats]) => (
            <p className="duplicate-muted" key={provider}>
              {serviceLabels[provider] ?? provider}: запросов {stats.requests}, успешно {stats.successes}, ошибок {stats.failures}, результатов каталога {stats.results}
              {Object.keys(stats.errorKinds).length > 0 ? ` · ${Object.entries(stats.errorKinds).map(([kind, count]) => `${kind}: ${count}`).join(", ")}` : ""}
            </p>
          ))}
          {Object.entries(diagnosticReport.endpointStats).map(([endpoint, stats]) => (
            <p className="duplicate-muted" key={endpoint}>
              {endpoint}: запросов {stats.requests}, успешно {stats.successes}, ошибок {stats.failures}, результатов каталога {stats.results}
              {Object.keys(stats.errorKinds).length > 0 ? ` · ${Object.entries(stats.errorKinds).map(([kind, count]) => `${kind}: ${count}`).join(", ")}` : ""}
            </p>
          ))}
          {diagnosticReport.errors.length > 0 && (
            <div className="duplicate-report-records">
              {diagnosticReport.errors.map((item, index) => (
                <details key={`${item.animeId}-${item.provider}-${index}`} className="duplicate-report-record">
                  <summary>
                    <strong>{serviceLabels[item.provider] ?? item.provider} · {item.errorKind}</strong>
                    <small>{item.httpStatus ? `HTTP ${item.httpStatus} · ` : ""}{item.endpoint} · {item.title}</small>
                  </summary>
                  <p className="duplicate-error">{item.message}</p>
                  <small>ID карточки: {item.animeId}</small>
                </details>
              ))}
            </div>
          )}
        </section>
      )}

      {autoScanReport && (
        <section className="duplicate-scan-report" aria-label="Отчёт последней проверки каталога">
          <div className="duplicate-review-heading">
            <div>
              <h4>Отчёт последней проверки Anixart</h4>
              <p>Сохранён локально: {new Date(autoScanReport.createdAt).toLocaleString()} · Проверено записей: {autoScanReport.total}. Отчёт переживает перезапуск приложения и не изменяет библиотеку.</p>
            </div>
            <button type="button" className="secondary-button" onClick={() => setShowScanDetails((value) => !value)}>
              {showScanDetails ? "Скрыть детали" : "Показать детали"}
            </button>
          </div>
          <div className="duplicate-report-stats">
            <span>Безопасные: <strong>{autoScanReport.safeMatches}</strong></span>
            <span>Нет кандидатов (полный поиск): <strong>{autoScanReport.noCandidates}</strong></span>
            <span>Неполный поиск без кандидатов: <strong>{autoScanReport.records.filter((record) => record.status === "incomplete-no-candidates").length}</strong></span>
            <span>Неполный поиск с кандидатами: <strong>{autoScanReport.records.filter((record) => record.status === "incomplete-insufficient-evidence").length}</strong></span>
            <span>Недостаточно подтверждений: <strong>{autoScanReport.insufficientEvidence}</strong></span>
            <span>Неоднозначные: <strong>{autoScanReport.ambiguous}</strong></span>
            <span>Полные сбои: <strong>{autoScanReport.fullFailures}</strong></span>
            <span>Карточки с ошибками: <strong>{autoScanReport.partialErrorRecords}</strong></span>
          </div>
          {Object.keys(autoScanReport.providerErrorCounts).length > 0 && (
            <p className="duplicate-muted">Карточки с ошибками по каталогам: {Object.entries(autoScanReport.providerErrorCounts)
              .map(([provider, count]) => `${serviceLabels[provider] ?? provider}: ${count}`).join(" · ")}. Счётчик показывает записи с ошибками, а не число HTTP-запросов.</p>
          )}
          {autoScanReport.retryAttempts && autoScanReport.retryAttempts.length > 0 && (
            <p className="duplicate-muted">Исходное полное сканирование: {new Date(autoScanReport.originalFullScan?.createdAt ?? autoScanReport.createdAt).toLocaleString()}. Повторные проверки: {autoScanReport.retryAttempts.map((attempt) => `${serviceLabels[attempt.provider] ?? attempt.provider}: ${attempt.checked}, осталось ошибок ${attempt.remainingErrors}`).join(" · ")}. Исходные результаты сохранены.</p>
          )}
          {showScanDetails && (
            <div className="duplicate-report-records">
              {autoScanReport.records.map((record) => (
                <details key={record.id} className="duplicate-report-record">
                  <summary>
                    <strong>{record.title}</strong>
                    <span>{scanStatusLabel(record.status)}</span>
                    <small>{record.year ?? "год неизвестен"} · ID {record.id}</small>
                  </summary>
                  {record.providersFound.length > 0 && <p>Каталоги подтвердили кандидатов: {record.providersFound.map((provider) => serviceLabels[provider] ?? provider).join(", ")}.</p>}
                  {record.candidates.length > 0 && (
                    <ul>{record.candidates.map((candidate, index) => (
                      <li key={index}>{candidate.title} · {candidate.score}% · {candidate.providers.map((provider) => serviceLabels[provider] ?? provider).join(", ")}</li>
                    ))}</ul>
                  )}
                  {record.providerErrors.map((item, index) => (
                    <p className="duplicate-error" key={index}>{serviceLabels[item.provider] ?? item.provider}: {item.message}</p>
                  ))}
                  {record.candidates.length === 0 && record.providerErrors.length === 0 && <p className="duplicate-muted">Все проверенные каталоги успешно ответили и не вернули подходящих кандидатов.</p>}
                  {record.candidates.length === 0 && record.providerErrors.length > 0 && <p className="duplicate-muted">Это не подтверждение отсутствия совпадения: поиск неполный из-за ошибок каталогов.</p>}
                </details>
              ))}
            </div>
          )}
        </section>
      )}

      {!scanned ? (
        <div className="duplicate-scan-prompt">
          <p className="duplicate-muted">Можно также выполнить локальный поиск по названию, году и формату.</p>
          {scanning && scanProgress && (
            <div className="duplicate-scan-progress" role="status" aria-live="polite">
              <div className="duplicate-scan-progress-label">
                <strong>Проверяем дубликаты...</strong>
                <span>{Math.round(scanProgress.completed / Math.max(1, scanProgress.total) * 100)}%</span>
              </div>
              <progress max={scanProgress.total} value={scanProgress.completed} />
              <small>Этап {scanProgress.completed <= library.length ? "1/2: поиск совпадающих внешних ID" : "2/2: сравнение названий и метаданных"} · {scanProgress.completed <= library.length ? scanProgress.completed : scanProgress.completed - library.length} из {library.length} карточек</small>
              <small>Проверка выполняется частями. Интерфейс должен оставаться доступным.</small>
            </div>
          )}
          <div className="duplicate-preview-actions">
            <button type="button" className="primary-button" onClick={() => scanCandidates("anixart-only")} disabled={scanning || anixartOnlyCount === 0}>
              {scanning && scanMode === "anixart-only" ? "Ищем Anixart-соответствия..." : "Найти соответствия Anixart-only"}
            </button>
            <button type="button" className="secondary-button" onClick={() => scanCandidates("all")} disabled={scanning}>
              {scanning && scanMode === "all" ? "Ищем кандидатов..." : "Проверить всю библиотеку"}
            </button>
          </div>
        </div>
      ) : candidates.length === 0 ? (
        <p className="duplicate-muted">Кандидатов на объединение не найдено.</p>
      ) : (
        <>
        <div className="duplicate-catalogue-verification">
          <div>
            <strong>Локальный этап завершён: {candidateGroups.length} групп, {candidateGroups.reduce((sum, group) => sum + group.members.length, 0)} уникальных карточек.</strong>
            <p className="duplicate-muted">Сеть не использовалась при первичном сканировании. Углублённый поиск проверяет только карточки внутри найденных групп и только каталоги, где не хватает внешнего ID.</p>
          </div>
          <button type="button" className="primary-button" onClick={() => void verifyCandidateGroupsAgainstCatalogues()} disabled={scanning || busy}>
            {scanning && scanMode === "catalogue" ? "Проверяем локальные группы..." : "Углублённая проверка найденных групп"}
          </button>
          {catalogueVerifyProgress && (
            <div className="duplicate-scan-progress" role="status" aria-live="polite">
              <div className="duplicate-scan-progress-label">
                <strong>Проверка каталогов только для кандидатов</strong>
                <span>{Math.round(catalogueVerifyProgress.completed / Math.max(1, catalogueVerifyProgress.total) * 100)}%</span>
              </div>
              <progress max={catalogueVerifyProgress.total} value={catalogueVerifyProgress.completed} />
              <small>Обработано карточек групп: {catalogueVerifyProgress.completed} из {catalogueVerifyProgress.total}. Повторные запросы используют общий кэш.</small>
            </div>
          )}
        </div>
        <div className="duplicate-candidate-list">
          {candidateGroups.map((group, groupIndex) => (
            <section className="duplicate-candidate-group" key={group.key}>
              <div className="duplicate-candidate-group-heading">
                <strong>Группа {groupIndex + 1}: {group.members.length} карточек · {group.candidates.length} связей</strong>
                <button type="button" className="secondary-button" onClick={() => {
                  const keys = group.candidates.map(candidateKey);
                  setBatchSelection((current) => [...new Set([...current, ...keys])]);
                  setBatchTargetId("");
                }} disabled={busy || scanning}>Выбрать всю группу</button>
              </div>
              {group.candidates.map((candidate) => (
            <article className={selectedKey === candidateKey(candidate) ? "duplicate-candidate is-selected" : "duplicate-candidate"} key={candidateKey(candidate)}>
              <label className="duplicate-batch-select">
                <input
                  type="checkbox"
                  checked={batchSelection.includes(candidateKey(candidate))}
                  onChange={(event) => {
                    const key = candidateKey(candidate);
                    setBatchSelection((current) => event.target.checked
                      ? [...current, key]
                      : current.filter((item) => item !== key));
                    setBatchTargetId("");
                  }}
                />
                Включить в групповое объединение
              </label>
              <button type="button" className="duplicate-candidate-select" onClick={() => selectCandidate(candidate)}>
                <span className={"duplicate-classification " + candidate.classification}>{classificationLabel(candidate.classification)}</span>
                <strong>{animeTitle(candidate.first)} <span>↔</span> {animeTitle(candidate.second)}</strong>
                <small>Уверенность: {candidate.confidence}% · {candidate.sharedServices.length ? candidate.sharedServices.map((service) => serviceLabels[service] ?? service).join(", ") : "Совпадение по названию и метаданным"}</small>
              </button>
              {selectedKey === candidateKey(candidate) && (
                <div className="duplicate-candidate-details">
                  <div className="duplicate-evidence">
                    {candidate.evidence.map((item, index) => <span key={index}>{item}</span>)}
                  </div>
                  <div className="duplicate-target-choice">
                    <p>Какую карточку оставить основной?</p>
                    <button type="button" className={targetId === candidate.first.id ? "secondary-button is-active" : "secondary-button"} onClick={() => { setTargetId(candidate.first.id); setLocalEntryFieldChoices({}); setPreview(null); }}>
                      Оставить: {animeTitle(candidate.first)}
                    </button>
                    <button type="button" className={targetId === candidate.second.id ? "secondary-button is-active" : "secondary-button"} onClick={() => { setTargetId(candidate.second.id); setLocalEntryFieldChoices({}); setPreview(null); }}>
                      Оставить: {animeTitle(candidate.second)}
                    </button>
                  </div>
                  <button type="button" className="primary-button" onClick={() => void createPreview()} disabled={!targetId || busy}>
                    {busy ? "Проверяем..." : "Сравнить данные"}
                  </button>
                </div>
              )}
            </article>
              ))}
            </section>
          ))}
          {selectedBatchCandidates.length > 0 && (
            <div className="duplicate-batch-merge">
              <p><strong>Выбрано связей: {selectedBatchCandidates.length}.</strong> Они образуют одну связанную группу из {batchTargetOptions.length} карточек. Выбери любую основную карточку. Остальные будут переноситься в неё последовательно по цепочке подтверждённых связей.</p>
              <select value={batchTargetId} onChange={(event) => setBatchTargetId(event.target.value)} disabled={busy || batchTargetOptions.length === 0} aria-label="Основная карточка для группового объединения">
                <option value="">Выбрать основную карточку...</option>
                {batchTargetOptions.map((item) => <option key={item.id} value={item.id}>{animeTitle(item)} · {item.id}</option>)}
              </select>
              {batchTargetOptions.length === 0 && <p className="duplicate-muted">Выбранные связи не образуют одну непрерывную группу. Выбери все связи одной группы или убери несвязанные пары.</p>}
              <button type="button" className="primary-button" onClick={() => void mergeSelectedIntoOne()} disabled={busy || selectedBatchCandidates.length < 2 || !batchTargetOptions.some((item) => item.id === batchTargetId)}>
                {busy ? "Объединяем..." : "Объединить выбранные карточки в одну запись"}
              </button>
              <button type="button" className="secondary-button" onClick={() => { setBatchSelection([]); setBatchTargetId(""); }} disabled={busy}>Сбросить выбор</button>
            </div>
          )}
        </div>
        </>
      )}

      {preview && (
        <div className="duplicate-merge-preview">
          <div className="duplicate-review-heading">
            <div>
              <h3>Предварительный просмотр</h3>
              <p>Основная карточка: {animeTitle(preview.targetAnime)}. Удаляемая карточка: {animeTitle(preview.sourceAnime)}.</p>
            </div>
            <span className={preview.canMerge ? "duplicate-preview-status safe" : "duplicate-preview-status blocked"}>
              {preview.canMerge ? "Можно объединить" : "Объединение заблокировано"}
            </span>
          </div>
          <div className="duplicate-preview-grid">
            <div className="duplicate-preview-column">
              <h4>Основная карточка</h4>
              <AnimeFacts anime={preview.targetAnime} />
              {preview.targetLocalEntry && <LocalEntrySummary entry={preview.targetLocalEntry} />}
              <EntriesColumn title="Записи сервисов" entries={preview.targetEntries} />
            </div>
            <div className="duplicate-preview-column">
              <h4>Переносимая карточка</h4>
              <AnimeFacts anime={preview.sourceAnime} />
              {preview.sourceLocalEntry && <LocalEntrySummary entry={preview.sourceLocalEntry} />}
              <EntriesColumn title="Записи сервисов" entries={preview.sourceEntries} />
            </div>
          </div>
          {preview.mergedAnime && (
            <div className="duplicate-impact">
              <strong>Внешние идентификаторы после объединения:</strong>
              {Object.entries(preview.mergedAnime.externalIds)
                .filter(([, id]) => Boolean(id?.trim()))
                .map(([service, id]) => (
                  <span key={service}>{serviceLabels[service] ?? service}: {id}</span>
                ))}
              {Object.keys(preview.externalIdsToAdd ?? {}).length > 0 && (
                <p className="duplicate-preview-note">
                  Будут добавлены подтверждённые каталогами ID: {Object.entries(preview.externalIdsToAdd!)
                    .map(([service, id]) => `${serviceLabels[service] ?? service} ${id}`)
                    .join(", ")}.
                </p>
              )}
            </div>
          )}
          <p className="duplicate-episode-note">Совпадение количества эпизодов даёт небольшой дополнительный балл. Различие в количестве не снижает уверенность и не блокирует совпадение: сервисы могут по-разному считать короткие, специальные и разделённые серии.</p>
          <div className="duplicate-impact">
            <span>Связи: {preview.affectedRelations}</span>
            <span>Операции синхронизации: {preview.affectedSyncOperations}</span>
            <span>Ожидающие удаления: {preview.affectedDeletionIntents}</span>
          </div>
          {preview.conflicts.length > 0 && (
            <div className="duplicate-conflicts">
              <strong>Нельзя объединить без исправления конфликтов:</strong>
              {preview.conflicts.map((conflict, index) => <p key={index}>{conflict}</p>)}
              {preview.localEntryMerge?.conflicts.length ? (
                <div className="duplicate-local-conflict-resolution">
                  <p>Выбери значение отдельно для каждого конфликтующего поля. Остальные поля будут объединены автоматически, без удаления непересекающихся данных.</p>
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
                        Основная карточка: {formatLocalFieldValue(field.targetValue)}
                      </label>
                      <label>
                        <input
                          type="radio"
                          name={`local-field-${field.key}`}
                          value="source"
                          checked={localEntryFieldChoices[field.key] === "source"}
                          onChange={() => setLocalEntryFieldChoices((current) => ({ ...current, [field.key]: "source" }))}
                        />
                        Переносимая карточка: {formatLocalFieldValue(field.sourceValue)}
                      </label>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => void createPreview()}
                    disabled={preview.localEntryMerge.conflicts.some((field) => !localEntryFieldChoices[field.key]) || busy}
                  >
                    Пересчитать предпросмотр с выбранными полями
                  </button>
                </div>
              ) : null}
            </div>
          )}
          {preview.localEntryMerge?.mergedEntry && (
            <p className="duplicate-preview-note">
              Локальные данные будут объединены по полям. При совпадающих значениях они сохраняются автоматически, а все различающиеся значения требуют явного выбора. Данные внешних сервисов сохраняются отдельно.
            </p>
          )}
          <div className="duplicate-preview-actions">
            <button type="button" className="secondary-button" onClick={() => { setPreview(null); setLocalEntryFieldChoices({}); }} disabled={busy}>Изменить выбор</button>
            <button type="button" className="primary-button" onClick={() => void confirmMerge()} disabled={!preview.canMerge || busy}>
              {busy ? "Объединяем..." : "Подтвердить объединение"}
            </button>
          </div>
          <small className="duplicate-preview-note">Если библиотека изменилась после preview, подтверждение будет отклонено. Создай новый preview и проверь данные заново.</small>
        </div>
      )}

      {error && <p className="duplicate-error" role="alert">{error}</p>}
      {message && <p className="duplicate-success" role="status">{message}</p>}
    </section>
  );
}
