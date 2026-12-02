import { useMemo, useState } from "react";
import type { AnimeIdentity } from "../core/types.js";
import {
  applyApprovedMetadataEnrichment,
  createDefaultMetadataLookupProviders,
  discoverExternalIdEnrichment,
  type MetadataEnrichmentCandidate,
  type MetadataEnrichmentReport,
} from "../services/anime-metadata-enrichment.js";

type Props = {
  library: AnimeIdentity[];
  onApply: (target: AnimeIdentity, candidate: MetadataEnrichmentCandidate) => Promise<void>;
};

const providers = ["myanimelist", "anilist", "shikimori"] as const;
const providerLabels: Record<(typeof providers)[number], string> = {
  myanimelist: "MyAnimeList",
  anilist: "AniList",
  shikimori: "Shikimori",
};

function titleOf(anime: AnimeIdentity): string {
  return anime.titles.english ?? anime.titles.romaji ?? anime.titles.native ?? anime.id;
}

function externalId(anime: AnimeIdentity, provider: string): string {
  return anime.externalIds[provider as keyof AnimeIdentity["externalIds"]] ?? "—";
}

export function MetadataEnrichmentPanel({ library, onApply }: Props) {
  const [open, setOpen] = useState(false);
  const [targetId, setTargetId] = useState("");
  const [report, setReport] = useState<MetadataEnrichmentReport | null>(null);
  const [selectedCandidate, setSelectedCandidate] = useState("");
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const targets = useMemo(() => library
    .filter((anime) => providers.some((provider) => !anime.externalIds[provider]))
    .sort((a, b) => titleOf(a).localeCompare(titleOf(b))), [library]);
  const duplicateTitleCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const anime of targets) {
      const key = titleOf(anime).trim().toLocaleLowerCase() + "\\u0000" + (anime.year ?? "unknown");
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [targets]);
  const target = library.find((anime) => anime.id === targetId) ?? null;
  const targetLabel = (anime: AnimeIdentity) => {
    const key = titleOf(anime).trim().toLocaleLowerCase() + "\\u0000" + (anime.year ?? "unknown");
    const duplicate = (duplicateTitleCounts.get(key) ?? 0) > 1;
    const knownIds = providers
      .filter((provider) => anime.externalIds[provider])
      .map((provider) => provider + ":" + anime.externalIds[provider]);
    return titleOf(anime) + " · " + (anime.year ?? "год неизвестен") +
      (duplicate ? " · локальный ID: " + anime.id + (knownIds.length ? " · " + knownIds.join(", ") : "") : "");
  };
  const candidate = report?.candidates.find((item) => item.provider + ":" + item.externalId === selectedCandidate) ?? null;

  async function search() {
    if (!target) return;
    setLoading(true);
    setError("");
    setMessage("");
    setReport(null);
    setSelectedCandidate("");
    try {
      const next = await discoverExternalIdEnrichment(target, createDefaultMetadataLookupProviders());
      setReport(next);
      if (next.candidates.length) setSelectedCandidate(next.candidates[0]!.provider + ":" + next.candidates[0]!.externalId);
      if (!next.candidates.length && !next.errors.length) {
        setMessage("Совпадений не найдено. Никакие данные не изменены.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось выполнить поиск кандидатов.");
    } finally {
      setLoading(false);
    }
  }

  async function approve() {
    if (!target || !candidate || applying) return;
    setApplying(true);
    setError("");
    setMessage("");
    try {
      // Revalidate identity at the approval boundary. Discovery is read-only.
      applyApprovedMetadataEnrichment(target, candidate, true);
      await onApply(target, candidate);
      setMessage("Связь подтверждена. Внешние ID сохранены, личные статусы и прогресс не затронуты.");
      setReport(null);
      setSelectedCandidate("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось сохранить подтверждённую связь.");
    } finally {
      setApplying(false);
    }
  }

  return (
    <section className="metadata-enrichment-panel">
      <div className="metadata-enrichment-heading">
        <div>
          <strong>Поиск и связывание внешних ID</strong>
          <p>Найди карточку в каталоге, сравни идентификаторы и подтверди связь вручную.</p>
        </div>
        <button className="secondary-button" type="button" onClick={() => setOpen((value) => !value)}>
          {open ? "Скрыть" : "Открыть Diff Preview"}
        </button>
      </div>

      {open && (
        <div className="metadata-enrichment-body">
          <label className="metadata-enrichment-target">
            <span>Локальная карточка без полного набора ID</span>
            <select value={targetId} onChange={(event) => { setTargetId(event.target.value); setReport(null); setSelectedCandidate(""); setMessage(""); }}>
              <option value="">Выбери аниме</option>
              {targets.map((anime) => <option key={anime.id} value={anime.id}>{targetLabel(anime)}</option>)}
            </select>
          </label>
          <button className="add-button" type="button" disabled={!target || loading || applying} onClick={() => void search()}>
            {loading ? "Ищем кандидатов…" : "Найти MAL / AniList / Shikimori ID"}
          </button>

          {error && <p className="metadata-progress-error" role="alert">{error}</p>}
          {message && <p className="metadata-progress-success" role="status">{message}</p>}
          {report && (
            <>
              {report.errors.map((item) => <p className="metadata-progress-error" key={item.provider}>{providerLabels[item.provider as keyof typeof providerLabels] ?? item.provider}: {item.message}</p>)}
              {report.candidates.length > 0 && (
                <div className="metadata-candidate-list">
                  <strong>Найденные кандидаты ({report.candidates.length})</strong>
                  {report.candidates.map((item) => (
                    <label className={selectedCandidate === item.provider + ":" + item.externalId ? "metadata-candidate selected" : "metadata-candidate"} key={item.provider + ":" + item.externalId}>
                      <input type="radio" name="metadata-candidate" checked={selectedCandidate === item.provider + ":" + item.externalId} onChange={() => setSelectedCandidate(item.provider + ":" + item.externalId)} />
                      <span><b>{titleOf(item.anime)}</b><small>{providerLabels[item.provider as keyof typeof providerLabels] ?? item.provider} ID: {item.externalId} · совпадение {item.score}% · {item.status === "suggested" ? "сильное" : "требует проверки"}</small></span>
                    </label>
                  ))}
                </div>
              )}

              {candidate && target && (
                <div className="metadata-diff-preview">
                  <div className="metadata-diff-title">
                    <strong>Diff Preview: проверка связи</strong>
                    <span>Ничего не сохранится до подтверждения</span>
                  </div>
                  <div className="metadata-diff-columns">
                    <div><b>Твоя библиотека</b><strong>{titleOf(target)}</strong><small>{target.year ?? "Год неизвестен"} · {target.format ?? "Формат неизвестен"} · {target.episodes ?? "?"} эп.</small></div>
                    <div><b>Кандидат каталога</b><strong>{titleOf(candidate.anime)}</strong><small>{candidate.anime.year ?? "Год неизвестен"} · {candidate.anime.format ?? "Формат неизвестен"} · {candidate.anime.episodes ?? "?"} эп.</small></div>
                  </div>
                  <div className="metadata-id-diff">
                    {providers.map((provider) => (
                      <div className="metadata-id-row" key={provider}>
                        <span>{providerLabels[provider]}</span>
                        <code>{externalId(target, provider)}</code>
                        <span aria-hidden="true">→</span>
                        <code>{externalId(candidate.anime, provider)}</code>
                      </div>
                    ))}
                  </div>
                  <ul className="metadata-match-reasons">{candidate.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
                  <p className="metadata-diff-warning">Существующие внешние ID не перезаписываются. Количество эпизодов не используется как критерий идентичности.</p>
                  <button className="add-button" type="button" disabled={applying} onClick={() => void approve()}>
                    {applying ? "Сохраняем связь…" : "Подтвердить связь и сохранить ID"}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
