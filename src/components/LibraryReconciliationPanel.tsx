import { useState } from "react";
import type { AnimeIdentity, ServiceId } from "../core/types.js";
import { getIdentityExternalIds, isProviderKeyedIdentity } from "../core/catalog-identity.js";
import {
  findPotentialDuplicates,
  getExactIdentityDuplicateConflicts,
  isSafeAutomaticCatalogueMergeMatch,
  isSafeAutomaticExactTitleOrEpisodeMatch,
} from "../core/identity-reconciliation.js";
import type { AnimeRepositoryPort } from "../storage/anime-repository-port.js";
import {
  createCatalogueLookupSession,
  createDefaultMetadataLookupProviders,
  discoverSharedCatalogueMatches,
} from "../services/anime-metadata-enrichment.js";

type Props = {
  library: AnimeIdentity[];
  repository: AnimeRepositoryPort;
  onReconciled: () => Promise<void>;
};

type ScanResult = {
  merged: number;
  unmatched: number;
  ambiguous: number;
  blocked: number;
  failed: number;
  lookupErrors: string[];
  blockedReasons: string[];
};

type MergePlan = {
  source: AnimeIdentity;
  target: AnimeIdentity;
  externalIdsToAdd: Partial<Record<ServiceId, string>>;
};

function titleOf(anime: AnimeIdentity): string {
  return anime.titles.english || anime.titles.romaji || anime.titles.native || anime.titles.russian || anime.id;
}

function isAnixartOnly(anime: AnimeIdentity): boolean {
  return Boolean(anime.externalIds.anixart?.trim()) &&
    !(["myanimelist", "anilist", "shikimori", "animego", "yummyanime"] as const)
      .some((service) => Boolean(anime.externalIds[service]?.trim()));
}

function isProviderStub(anime: AnimeIdentity): boolean {
  if (isProviderKeyedIdentity(anime) || isAnixartOnly(anime)) return true;
  if (anime.id.startsWith("mido:")) return false;
  const hasProviderId = Object.values(getIdentityExternalIds(anime)).some((value) => Boolean(value?.trim()));
  return hasProviderId &&
    !anime.posterUrl?.trim() &&
    (anime.year ?? anime.seasonYear ?? null) === null &&
    !anime.synopsis?.trim();
}

function chooseCanonicalPair(first: AnimeIdentity, second: AnimeIdentity): { source: AnimeIdentity; target: AnimeIdentity } {
  const firstStub = isProviderStub(first);
  const secondStub = isProviderStub(second);
  if (firstStub !== secondStub) return firstStub ? { source: first, target: second } : { source: second, target: first };
  if (first.id.startsWith("mido:") !== second.id.startsWith("mido:")) {
    return first.id.startsWith("mido:") ? { source: second, target: first } : { source: first, target: second };
  }
  return first.id.localeCompare(second.id) <= 0
    ? { source: second, target: first }
    : { source: first, target: second };
}

function idsToAdd(source: AnimeIdentity, target: AnimeIdentity, additional: Array<{ service: ServiceId; id: string }> = []): Partial<Record<ServiceId, string>> {
  const output: Partial<Record<ServiceId, string>> = {};
  const sourceIds = getIdentityExternalIds(source);
  for (const [service, rawId] of Object.entries(sourceIds)) {
    const id = rawId?.trim();
    if (!id) continue;
    const existing = target.externalIds[service as ServiceId]?.trim();
    if (!existing) output[service as ServiceId] = id;
  }
  for (const item of additional) {
    const existing = target.externalIds[item.service]?.trim();
    if (!existing) output[item.service] = item.id;
  }
  return output;
}

async function saveAutomaticBackup(repository: AnimeRepositoryPort): Promise<boolean> {
  const snapshot = await repository.snapshot();
  const json = JSON.stringify(snapshot, null, 2);
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const fileName = `mido-before-automatic-reconciliation-${timestamp}.json`;
  const host = window as Window & {
    __TAURI__?: { core?: { invoke?: <T>(command: string, args?: Record<string, unknown>) => Promise<T> } };
  };
  const invoke = host.__TAURI__?.core?.invoke;
  if (invoke) return (await invoke<string | null>("backup_save_json", { fileName, contents: json })) !== null;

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

export function LibraryReconciliationPanel({ library, repository, onReconciled }: Props) {
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ completed: 0, total: 0 });
  const [result, setResult] = useState<ScanResult | null>(null);
  const [error, setError] = useState("");

  async function runReconciliation() {
    if (running || library.length < 2) return;
    setRunning(true);
    setError("");
    setResult(null);
    const localPairs = findPotentialDuplicates(library);
    const sourceMap = new Map(library.filter(isProviderStub).map((item) => [item.id, item]));
    for (const candidate of localPairs) {
      const exactId = candidate.sharedServices.length > 0 && candidate.classification === "confirmed";
      const exactTitle = isSafeAutomaticExactTitleOrEpisodeMatch(
        { ...candidate.first, externalIds: getIdentityExternalIds(candidate.first) },
        { ...candidate.second, externalIds: getIdentityExternalIds(candidate.second) },
      );
      if (exactId || exactTitle) {
        const pair = chooseCanonicalPair(candidate.first, candidate.second);
        sourceMap.set(pair.source.id, pair.source);
      }
    }
    const sources = [...sourceMap.values()];
    const sourceIds = new Set(sources.map((item) => item.id));
    const targets = library.filter((item) => !sourceIds.has(item.id));
    setProgress({ completed: 0, total: sources.length });

    const proposed = new Map<string, MergePlan>();
    const ambiguousSourceIds = new Set<string>();
    let unmatched = 0;
    let failed = 0;
    const lookupErrors: string[] = [];
    const providers = createDefaultMetadataLookupProviders();
    const lookupSession = createCatalogueLookupSession();

    try {
      let cursor = 0;
      const worker = async () => {
        while (true) {
          const index = cursor++;
          if (index >= sources.length) return;
          const source = sources[index]!;
          const normalizedSource = { ...source, externalIds: getIdentityExternalIds(source) };
          const safeTargets = new Map<string, { target: AnimeIdentity; sharedIds: Array<{ service: ServiceId; id: string }> }>();

          for (const candidate of localPairs) {
            if (candidate.first.id !== source.id && candidate.second.id !== source.id) continue;
            const other = candidate.first.id === source.id ? candidate.second : candidate.first;
            if (sourceIds.has(other.id)) continue;
            const normalizedOther = { ...other, externalIds: getIdentityExternalIds(other) };
            const exactIdMatch = candidate.sharedServices.length > 0 &&
              candidate.classification === "confirmed" &&
              getExactIdentityDuplicateConflicts(normalizedSource, normalizedOther).length === 0;
            const exactTitleMatch = isSafeAutomaticExactTitleOrEpisodeMatch(normalizedSource, normalizedOther);
            if (!exactIdMatch && !exactTitleMatch) continue;
            const pair = chooseCanonicalPair(source, other);
            safeTargets.set(pair.target.id, { target: pair.target, sharedIds: [] });
          }

          // Exact title plus equal positive episode totals is also a valid
          // local corroboration when year or format metadata is unavailable.
          for (const other of targets) {
            if (safeTargets.has(other.id)) continue;
            const normalizedOther = { ...other, externalIds: getIdentityExternalIds(other) };
            if (!isSafeAutomaticExactTitleOrEpisodeMatch(normalizedSource, normalizedOther)) continue;
            const pair = chooseCanonicalPair(source, other);
            safeTargets.set(pair.target.id, { target: pair.target, sharedIds: [] });
          }

          let catalogueMatches: Awaited<ReturnType<typeof discoverSharedCatalogueMatches>> = [];
          let sourceLookupFailed = false;
          if (safeTargets.size === 0 && targets.length > 0) {
            try {
              catalogueMatches = await discoverSharedCatalogueMatches(
                normalizedSource,
                targets.map((item) => ({ ...item, externalIds: getIdentityExternalIds(item) })),
                providers,
                {
                  limit: 8,
                  candidateLimit: 12,
                  session: lookupSession,
                  onProviderError: (provider, message) => {
                    sourceLookupFailed = true;
                    lookupErrors.push(provider + ': ' + message);
                  },
                },
              );
            } catch {
              sourceLookupFailed = true;
            }
            if (sourceLookupFailed) failed += 1;
            for (const match of catalogueMatches) {
              const normalizedTarget = { ...match.anime, externalIds: getIdentityExternalIds(match.anime) };
              if (!isSafeAutomaticCatalogueMergeMatch(normalizedSource, normalizedTarget, match)) continue;
              const pair = chooseCanonicalPair(source, match.anime);
              safeTargets.set(pair.target.id, { target: pair.target, sharedIds: match.sharedExternalIds });
            }
          }

          if (safeTargets.size === 1) {
            const match = [...safeTargets.values()][0]!;
            const pair = chooseCanonicalPair(source, match.target);
            proposed.set(source.id, {
              source: pair.source,
              target: pair.target,
              externalIdsToAdd: idsToAdd(pair.source, pair.target, match.sharedIds),
            });
          } else if (safeTargets.size > 1) {
            ambiguousSourceIds.add(source.id);
          } else if (!sourceLookupFailed) {
            unmatched += 1;
          }

          setProgress((current) => ({ ...current, completed: Math.min(sources.length, current.completed + 1) }));
        }
      };

      await Promise.all([worker(), worker()]);

      const targetOwners = new Map<string, string[]>();
      for (const plan of proposed.values()) {
        targetOwners.set(plan.target.id, [...(targetOwners.get(plan.target.id) ?? []), plan.source.id]);
      }
      for (const owners of targetOwners.values()) {
        if (owners.length > 1) for (const owner of owners) ambiguousSourceIds.add(owner);
      }

      const plans = [...proposed.values()].filter((plan) => !ambiguousSourceIds.has(plan.source.id));
      const mergeablePlans: MergePlan[] = [];
      let blocked = 0;
      const blockedReasons: string[] = [];
      for (const plan of plans) {
        try {
          const preview = await repository.previewAnimeMerge(plan.source.id, plan.target.id, {
            localEntryFieldChoices: {},
            externalIdsToAdd: plan.externalIdsToAdd,
          });
          if (!preview.canMerge) {
            blocked += 1;
            blockedReasons.push(titleOf(plan.source) + ': ' + (preview.conflicts.join('; ') || 'Merge preview blocked.'));
            continue;
          }
          mergeablePlans.push(plan);
        } catch (cause) {
          blocked += 1;
          blockedReasons.push(titleOf(plan.source) + ': ' + (cause instanceof Error ? cause.message : String(cause)));
        }
      }

      let merged = 0;
      if (mergeablePlans.length > 0) {
        const backupSaved = await saveAutomaticBackup(repository);
        if (!backupSaved) throw new Error("Не удалось сохранить резервную копию. Библиотека не изменена.");
        for (const plan of mergeablePlans) {
          try {
            // Merge fingerprints cover the whole repository snapshot. Rebuild
            // the preview after every preceding merge so it cannot go stale.
            const freshPreview = await repository.previewAnimeMerge(plan.source.id, plan.target.id, {
              localEntryFieldChoices: {},
              externalIdsToAdd: plan.externalIdsToAdd,
            });
            if (!freshPreview.canMerge) {
              blocked += 1;
              blockedReasons.push(titleOf(plan.source) + ': ' + (freshPreview.conflicts.join('; ') || 'Merge preview became blocked.'));
              continue;
            }
            await repository.confirmAnimeMerge(freshPreview);
            merged += 1;
          } catch (cause) {
            blocked += 1;
            blockedReasons.push(titleOf(plan.source) + ': ' + (cause instanceof Error ? cause.message : String(cause)));
          }
        }
      }

      if (merged > 0) await onReconciled();
      setResult({
        merged,
        unmatched,
        ambiguous: ambiguousSourceIds.size,
        blocked,
        failed,
        lookupErrors: [...new Set(lookupErrors)].slice(0, 5),
        blockedReasons: [...new Set(blockedReasons)].slice(0, 5),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось завершить проверку библиотеки.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <section className="duplicate-review-panel library-reconciliation-panel">
      <div className="duplicate-review-heading">
        <div>
          <h3>Проверка библиотеки</h3>
          <p>Найдём старые записи каталогов, проверим совпадения и безопасно объединим подтверждённые дубликаты.</p>
        </div>
        <span className="duplicate-count">{library.length}</span>
      </div>
      <button type="button" className="primary-button" onClick={() => void runReconciliation()} disabled={running || library.length < 2}>
        {running ? "Проверяем библиотеку…" : "Найти и исправить дубликаты"}
      </button>
      {running && (
        <div className="metadata-progress" role="status">
          <progress value={progress.completed} max={Math.max(1, progress.total)} />
          <p>Проверено записей: {progress.completed} / {progress.total}</p>
        </div>
      )}
      {error && <p className="duplicate-error" role="alert">{error}</p>}
      {result && (
        <div className="duplicate-report-stats" role="status">
          <div className="duplicate-report-stat duplicate-report-stat--success"><span>Объединено</span><strong>{result.merged}</strong></div>
          <div className="duplicate-report-stat"><span>Не найдено совпадений</span><strong>{result.unmatched}</strong></div>
          <div className="duplicate-report-stat"><span>Неоднозначные</span><strong>{result.ambiguous}</strong></div>
          <div className="duplicate-report-stat"><span>Заблокировано проверкой данных</span><strong>{result.blocked}</strong></div>
          <div className="duplicate-report-stat duplicate-report-stat--danger"><span>Записи с ошибками поиска</span><strong>{result.failed}</strong></div>
        </div>
      )}
      {result && result.blockedReasons.length > 0 && (
        <div className="duplicate-error" role="status">
          <strong>Некоторые объединения остановлены из-за конфликтов:</strong>
          <ul>{result.blockedReasons.map((item) => <li key={item}>{item}</li>)}</ul>
        </div>
      )}
      {result && result.lookupErrors.length > 0 && (
        <div className="duplicate-error" role="status">
          <strong>Некоторые каталоги не ответили:</strong>
          <ul>{result.lookupErrors.map((item) => <li key={item}>{item}</li>)}</ul>
        </div>
      )}
      <p className="duplicate-muted">Объединение выполняется только при точном совпадении внешнего ID без противоречий или при точном совпадении названия, известного года и формата. Неоднозначные записи остаются без изменений. Перед объединением автоматически сохраняется резервная копия.</p>
    </section>
  );
}
