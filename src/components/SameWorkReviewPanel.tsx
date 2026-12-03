import { useMemo, useState } from "react";
import type { AnimeIdentity, AnimeRelation } from "../core/types.js";
import {
  createDefaultMetadataLookupProviders,
  discoverSharedCatalogueMatches,
  type CatalogueIdentityMatch,
} from "../services/anime-metadata-enrichment.js";

type Props = {
  library: AnimeIdentity[];
  relations: AnimeRelation[];
  onApprove: (relation: AnimeRelation) => Promise<void>;
};

const providerLabels: Record<string, string> = {
  myanimelist: "MyAnimeList",
  anilist: "AniList",
  shikimori: "Shikimori",
  animego: "AnimeGO",
  anixart: "Anixart",
  yummyanime: "YummyAnime",
};

function titleOf(anime: AnimeIdentity): string {
  return anime.titles.english ?? anime.titles.romaji ?? anime.titles.native ?? anime.id;
}

function pairKey(first: string, second: string): string {
  return [first, second].sort().join("\u0000");
}

export function SameWorkReviewPanel({ library, relations, onApprove }: Props) {
  const [open, setOpen] = useState(false);
  const [sourceId, setSourceId] = useState("");
  const [matches, setMatches] = useState<CatalogueIdentityMatch[]>([]);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [savingId, setSavingId] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const source = library.find((anime) => anime.id === sourceId) ?? null;
  const linkedPairs = useMemo(() => new Set(relations
    .filter((relation) => relation.type === "SAME_WORK")
    .map((relation) => pairKey(relation.sourceAnimeId, relation.targetAnimeId))), [relations]);
  const availableSources = useMemo(() => library
    .filter((anime) => library.some((other) => other.id !== anime.id))
    .sort((a, b) => titleOf(a).localeCompare(titleOf(b))), [library]);
  const visibleMatches = matches.filter((match) =>
    !linkedPairs.has(pairKey(sourceId, match.anime.id)) &&
    !dismissed.includes(pairKey(sourceId, match.anime.id)));

  async function search() {
    if (!source) return;
    setLoading(true);
    setError("");
    setMessage("");
    setMatches([]);
    setDismissed([]);
    try {
      const found = await discoverSharedCatalogueMatches(
        source,
        library.filter((anime) => anime.id !== source.id),
        createDefaultMetadataLookupProviders(),
        { limit: 20, candidateLimit: Math.max(20, library.length) },
      );
      setMatches(found);
      if (found.length === 0) {
        setMessage("Подтверждённых общими ID кандидатов не найдено. Библиотека не изменена.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось найти межкаталожные совпадения.");
    } finally {
      setLoading(false);
    }
  }

  async function approve(match: CatalogueIdentityMatch) {
    if (!source || savingId) return;
    if (match.sharedExternalIds.length === 0) {
      setError("Нельзя подтвердить связь без общего ID внешнего каталога.");
      return;
    }
    const confirmedAt = new Date().toISOString();
    const relation: AnimeRelation = {
      id: `same-work:${[source.id, match.anime.id].sort().map(encodeURIComponent).join(":")}`,
      sourceAnimeId: source.id,
      targetAnimeId: match.anime.id,
      type: "SAME_WORK",
      identityEvidence: match.sharedExternalIds.map((item) => ({
        provider: item.service,
        externalId: item.id,
        method: "shared_catalogue_record",
        confirmedAt,
      })),
    };
    setSavingId(match.anime.id);
    setError("");
    setMessage("");
    try {
      await onApprove(relation);
      setMessage(`Связь сохранена: «${titleOf(source)}» ↔ «${titleOf(match.anime)}». Карточки и личные данные не объединялись.`);
      setMatches((previous) => previous.filter((item) => item.anime.id !== match.anime.id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось сохранить связь.");
    } finally {
      setSavingId("");
    }
  }

  return (
    <section className="metadata-enrichment-panel same-work-review-panel">
      <div className="metadata-enrichment-heading">
        <div>
          <strong>Проверка идентичности между каталогами</strong>
          <p>Ищи общие MAL / AniList / Shikimori ID и вручную подтверждай, что две карточки описывают один тайтл.</p>
        </div>
        <button className="secondary-button" type="button" onClick={() => setOpen((value) => !value)}>
          {open ? "Скрыть" : "Проверить связи"}
        </button>
      </div>

      {open && (
        <div className="metadata-enrichment-body">
          <label className="metadata-enrichment-target">
            <span>Исходная карточка библиотеки</span>
            <select value={sourceId} onChange={(event) => {
              setSourceId(event.target.value);
              setMatches([]);
              setDismissed([]);
              setError("");
              setMessage("");
            }}>
              <option value="">Выбери аниме</option>
              {availableSources.map((anime) => (
                <option key={anime.id} value={anime.id}>{titleOf(anime)} · {anime.year ?? "год неизвестен"} · {anime.id}</option>
              ))}
            </select>
          </label>
          <button className="add-button" type="button" disabled={!source || loading || Boolean(savingId)} onClick={() => void search()}>
            {loading ? "Ищем общие ID…" : "Найти возможные связи"}
          </button>

          {error && <p className="metadata-progress-error" role="alert">{error}</p>}
          {message && <p className="metadata-progress-success" role="status">{message}</p>}

          {visibleMatches.length > 0 && (
            <div className="metadata-candidate-list">
              <strong>Кандидаты для ручной проверки ({visibleMatches.length})</strong>
              {visibleMatches.map((match) => (
                <article className="metadata-diff-preview" key={match.anime.id}>
                  <div className="metadata-diff-columns">
                    <div>
                      <b>Карточка библиотеки</b>
                      <strong>{source ? titleOf(source) : ""}</strong>
                      <small>{source?.year ?? "Год неизвестен"} · {source?.format ?? "Формат неизвестен"} · {source?.episodes ?? "?"} эп.</small>
                    </div>
                    <div>
                      <b>Возможное совпадение</b>
                      <strong>{titleOf(match.anime)}</strong>
                      <small>{match.anime.year ?? "Год неизвестен"} · {match.anime.format ?? "Формат неизвестен"} · {match.anime.episodes ?? "?"} эп.</small>
                    </div>
                  </div>
                  <div className="metadata-id-diff">
                    {match.sharedExternalIds.map((evidence) => (
                      <div className="metadata-id-row" key={evidence.service + ":" + evidence.id}>
                        <span>{providerLabels[evidence.service] ?? evidence.service}</span>
                        <code>ID: {evidence.id}</code>
                        <span>Общий ID каталога</span>
                      </div>
                    ))}
                  </div>
                  <ul className="metadata-match-reasons">{match.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
                  <p className="metadata-diff-warning">Подтверждение создаст только связь SAME_WORK. Карточки, внешние ID, оценки и прогресс останутся отдельными. Количество серий не является критерием совпадения.</p>
                  <div className="metadata-enrichment-actions">
                    <button className="add-button" type="button" disabled={Boolean(savingId)} onClick={() => void approve(match)}>
                      {savingId === match.anime.id ? "Сохраняем…" : "Это один тайтл"}
                    </button>
                    <button className="secondary-button" type="button" disabled={Boolean(savingId)} onClick={() => setDismissed((previous) => [...previous, pairKey(sourceId, match.anime.id)])}>
                      Не связывать
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
