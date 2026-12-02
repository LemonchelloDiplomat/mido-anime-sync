import { useEffect, useMemo, useState } from "react";
import type { AnimeIdentity, AnimeStatus } from "../core/types.js";
import type { BrowserAnimeRepository } from "../storage/browser-repository.js";
import { applyYummyAnimeLibrarySync, getYummyAnimeSyncFieldLabel, linkYummyAnimeTitle, prepareYummyAnimeLibrarySync, resolveYummyAnimeLibraryConflict, suggestYummyAnimeLibraryMatches, type YummyAnimeLibrarySyncPreview } from "../services/yummyanime-bidirectional-sync.js";
import { normalizeYummyLists, yummyTrackerApi, type YummyRawLists } from "../services/streaming-tracker-api.js";
import { getYummyAnimeTitle, updateYummyAnimeProgress, updateYummyAnimeRating } from "../services/yummyanime-api.js";
import type { StreamingTitleDetails } from "../services/streaming-provider.js";

function getRowListId(row: Record<string, unknown>, expectedAnimeId: string): string {
  const nested = row.anime && typeof row.anime === "object" ? row.anime as Record<string, unknown> : {};
  const rowAnimeId = String(row.anime_id ?? row.animeId ?? nested.anime_id ?? nested.id ?? row.id ?? "");
  return rowAnimeId === expectedAnimeId ? String(row.list_id ?? row.listId ?? "") : "";
}

const STATUS_LABELS: Record<AnimeStatus, string> = {
  PLANNING: "В планах",
  WATCHING: "Смотрю",
  COMPLETED: "Просмотрено",
  ON_HOLD: "Отложено",
  DROPPED: "Брошено",
  REWATCHING: "Пересматриваю",
};

function formatYummyConflictValue(field: "status" | "progress" | "score" | "favorite", value: unknown): string {
  if (field === "status" && typeof value === "string") return STATUS_LABELS[value as AnimeStatus] ?? value;
  if (field === "progress" && typeof value === "number") return value + " эп.";
  if (field === "score" && typeof value === "number") return value === 0 ? "Без оценки" : (value / 10).toFixed(value % 10 === 0 ? 0 : 1) + "/10";
  if (field === "favorite" && typeof value === "boolean") return value ? "В избранном" : "Не в избранном";
  return value == null ? "Не указано" : String(value);
}

type ProgressOption = {
  videoId: string;
  episodeNumber: number;
  seasonNumber: number;
  voiceName: string;
  durationSeconds: number;
};

type Props = { anime: AnimeIdentity; repository: BrowserAnimeRepository | null };

export function YummyAnimeTitleIntegration({ anime, repository }: Props) {
  const externalId = anime.externalIds.yummyanime;
  const [connected, setConnected] = useState<boolean | null>(null);
  const [snapshot, setSnapshot] = useState<YummyRawLists | null>(null);
  const [details, setDetails] = useState<StreamingTitleDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedVideoId, setSelectedVideoId] = useState("");
  const [progressPercent, setProgressPercent] = useState(100);
  const [syncPreview, setSyncPreview] = useState<YummyAnimeLibrarySyncPreview | null>(null);
  const [mappingSelections, setMappingSelections] = useState<Record<string, string>>({});

  const remoteEntry = useMemo(() => {
    if (!snapshot || !externalId) return undefined;
    return normalizeYummyLists(snapshot).find((row) => row.anime.externalIds.yummyanime === externalId)?.entry;
  }, [snapshot, externalId]);

  const availableLists = [
    { id: 0, name: "Смотрю" },
    { id: 1, name: "В планах" },
    { id: 2, name: "Просмотрено" },
    { id: 3, name: "Брошено" },
    { id: 5, name: "Отложено" },
  ];

  const progressOptions = useMemo<ProgressOption[]>(() => details?.seasons.flatMap((season) =>
    season.episodes.flatMap((episode) => (episode.voiceTracks ?? []).map((track) => ({
      videoId: track.externalId,
      episodeNumber: episode.number,
      seasonNumber: episode.seasonNumber ?? season.number,
      voiceName: track.name,
      durationSeconds: Math.round(track.durationSeconds ?? episode.durationSeconds ?? 0),
    })).filter((option) => /^\d+$/.test(option.videoId) && option.durationSeconds > 0)),
  ) ?? [], [details]);

  const selectedProgress = useMemo(
    () => progressOptions.find((option) => option.videoId === selectedVideoId),
    [progressOptions, selectedVideoId],
  );

  async function refresh() {
    setError("");
    const status = await yummyTrackerApi.status();
    setConnected(status.connected);
    if (!status.connected) {
      setSnapshot(null);
      setDetails(null);
      return;
    }
    const lists = await yummyTrackerApi.lists();
    setSnapshot(lists);
    if (externalId) {
      try { setDetails(await getYummyAnimeTitle(externalId)); }
      catch (cause) {
        setDetails(null);
        setError(cause instanceof Error ? cause.message : "Не удалось загрузить эпизоды YummyAnime.");
      }
    }
  }

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const status = await yummyTrackerApi.status();
        if (!active) return;
        setConnected(status.connected);
        if (!status.connected) return;
        const lists = await yummyTrackerApi.lists();
        if (!active) return;
        setSnapshot(lists);
        if (externalId) {
          try {
            const title = await getYummyAnimeTitle(externalId);
            if (active) setDetails(title);
          } catch (cause) {
            if (active) setError(cause instanceof Error ? cause.message : "Не удалось загрузить эпизоды YummyAnime.");
          }
        }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Не удалось загрузить данные YummyAnime.");
      }
    })();
    return () => { active = false; };
  }, [externalId]);

  useEffect(() => {
    if (!progressOptions.length) {
      setSelectedVideoId("");
      return;
    }
    if (progressOptions.some((option) => option.videoId === selectedVideoId)) return;
    const targetEpisode = Math.max(1, remoteEntry?.progress ?? 1);
    const preferred = progressOptions
      .filter((option) => option.episodeNumber <= targetEpisode)
      .sort((a, b) => b.episodeNumber - a.episodeNumber)[0] ?? progressOptions[0];
    setSelectedVideoId(preferred?.videoId ?? "");
  }, [progressOptions, remoteEntry?.progress, selectedVideoId]);

  async function updateList(listId: number) {
    if (!externalId) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await yummyTrackerApi.setList(externalId, listId);
      await refresh();
      setNotice("Статус обновлён в YummyAnime.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось обновить статус YummyAnime.");
    } finally { setBusy(false); }
  }

  async function updateFavorite() {
    if (!externalId || !remoteEntry) return;
    const wasFavorite = remoteEntry.favorite;
    setBusy(true); setError(""); setNotice("");
    try {
      await yummyTrackerApi.setFavorite(externalId, !wasFavorite);
      await refresh();
      setNotice(wasFavorite ? "Удалено из избранного YummyAnime." : "Добавлено в избранное YummyAnime.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось обновить избранное YummyAnime.");
    } finally { setBusy(false); }
  }

  async function updateRating(value: string) {
    if (!externalId) return;
    const rating = value === "" ? null : Number(value);
    setBusy(true); setError(""); setNotice("");
    try {
      await updateYummyAnimeRating(externalId, rating);
      await refresh();
      setNotice(rating === null ? "Оценка удалена из YummyAnime." : "Оценка " + rating + "/10 сохранена в YummyAnime.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось сохранить оценку YummyAnime.");
    } finally { setBusy(false); }
  }

  async function prepareLibrarySync() {
    if (!repository) return;
    setBusy(true); setError(""); setNotice(""); setSyncPreview(null);
    try {
      const preview = await prepareYummyAnimeLibrarySync(repository);
      setSyncPreview(preview);
      setNotice("Предпросмотр синхронизации готов. Ничего ещё не изменено.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось сравнить библиотеку с YummyAnime.");
    } finally { setBusy(false); }
  }

  async function linkUnmatchedTitle(remoteAnime: AnimeIdentity) {
    if (!repository || !syncPreview) return;
    const localAnimeId = mappingSelections[remoteAnime.id];
    if (!localAnimeId) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await linkYummyAnimeTitle(repository, remoteAnime, localAnimeId);
      const nextPreview = await prepareYummyAnimeLibrarySync(repository);
      setSyncPreview(nextPreview);
      setMappingSelections((current) => {
        const next = { ...current };
        delete next[remoteAnime.id];
        return next;
      });
      setNotice("Связь с YummyAnime сохранена. Предпросмотр обновлён.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось связать тайтлы.");
    } finally { setBusy(false); }
  }

  async function applyLibrarySync() {
    if (!repository || !syncPreview) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await applyYummyAnimeLibrarySync(repository, syncPreview);
      await refresh();
      setSyncPreview(null);
      setNotice(
        "Синхронизация завершена: " + result.succeeded + " операций успешно, " +
        result.failed + " требуют внимания, конфликтов: " + result.conflicts +
        ", без изменений: " + result.unchanged + ". Журнал сохранён.",
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось применить синхронизацию.");
    } finally { setBusy(false); }
  }


  async function resolveConflict(conflict: YummyAnimeLibrarySyncPreview["plan"]["conflicts"][number], choice: "local" | "remote") {
    if (!repository || !syncPreview) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await resolveYummyAnimeLibraryConflict(repository, syncPreview, conflict, choice);
      const nextPreview = await prepareYummyAnimeLibrarySync(repository);
      setSyncPreview(nextPreview);
      setNotice(
        "Конфликт («" + getYummyAnimeSyncFieldLabel(conflict.field) + "») разрешён: " +
        (choice === "local" ? "сохранено значение библиотеки." : "принято значение YummyAnime.") +
        " Решение записано в журнал.",
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось разрешить конфликт.");
    } finally { setBusy(false); }
  }

  async function updateProgress() {
    if (!selectedProgress) return;
    const duration = selectedProgress.durationSeconds;
    const time = Math.min(duration, Math.max(0, Math.round(duration * progressPercent / 100)));
    setBusy(true); setError(""); setNotice("");
    try {
      await updateYummyAnimeProgress(selectedProgress.videoId, time, duration);
      await refresh();
      setNotice(
        "Прогресс серии " + selectedProgress.episodeNumber + " отправлен в YummyAnime (" +
        Math.round(time / 60) + " из " + Math.round(duration / 60) + " мин).",
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось отправить прогресс YummyAnime.");
    } finally { setBusy(false); }
  }

  return (
    <section className="yummy-title-integration" aria-label="YummyAnime">
      <div className="yummy-title-heading">
        <div>
          <span className="yummy-title-eyebrow">ПОДКЛЮЧЁННЫЙ СЕРВИС</span>
          <h2><span className="yummy-title-mark">YA</span> YummyAnime</h2>
        </div>
        <span className={"yummy-title-state " + (connected ? "is-connected" : "")}>
          {connected === null ? "Проверка" : connected ? "Подключён" : "Не подключён"}
        </span>
      </div>
      {connected === false && <p className="yummy-title-muted">Подключи аккаунт YummyAnime в разделе «Подключённые сервисы», чтобы управлять этой записью прямо из библиотеки.</p>}
      {connected && !externalId && <p className="yummy-title-muted">Этот тайтл ещё не связан с записью YummyAnime. Импортируй список аккаунта и сопоставь тайтл, чтобы включить синхронизацию.</p>}
      {connected && externalId && (
        <>
          {!remoteEntry ? (
            <p className="yummy-title-muted">Тайтл с ID {externalId} не найден в текущем списке аккаунта YummyAnime.</p>
          ) : (
            <>
              <div className="yummy-title-controls">
                <label>
                  <span>Статус в YummyAnime</span>
                  <select disabled={busy} value={snapshot?.entries.map((row) => getRowListId(row, externalId)).find(Boolean) ?? ""} onChange={(event) => void updateList(Number(event.target.value))}>
                    <option value="" disabled>Не определён</option>
                    {availableLists.map((list) => <option value={list.id} key={list.id}>{list.name}</option>)}
                  </select>
                </label>
                <label>
                  <span>Моя оценка</span>
                  <select disabled={busy} value={remoteEntry.score ? String(Math.round(remoteEntry.score / 10)) : "0"} onChange={(event) => void updateRating(event.target.value === "0" ? "" : event.target.value)}>
                    <option value="0">Без оценки</option>
                    {Array.from({ length: 10 }, (_, index) => index + 1).map((rating) => <option value={rating} key={rating}>{rating}/10</option>)}
                  </select>
                </label>
                <div className="yummy-title-facts">
                  <span>{STATUS_LABELS[remoteEntry.status]}</span>
                  {remoteEntry.sourceMetadata?.progressKnown !== false && <span>{remoteEntry.progress} эп.</span>}
                  {remoteEntry.score !== null && remoteEntry.score !== undefined && <span>Оценка {remoteEntry.score}/100</span>}
                </div>
                <button type="button" className={remoteEntry.favorite ? "yummy-favorite active" : "yummy-favorite"} disabled={busy} onClick={() => void updateFavorite()}>
                  {remoteEntry.favorite ? "★ В избранном" : "☆ В избранное"}
                </button>
              </div>
              <div className="yummy-title-progress">
                <label>
                  <span>Эпизод и озвучка</span>
                  <select disabled={busy || !progressOptions.length} value={selectedVideoId} onChange={(event) => setSelectedVideoId(event.target.value)}>
                    {!progressOptions.length && <option value="">Эпизоды недоступны</option>}
                    {progressOptions.map((option) => (
                      <option value={option.videoId} key={option.videoId}>
                        {option.seasonNumber > 1 ? "С" + option.seasonNumber + " · " : ""}{option.episodeNumber} серия · {option.voiceName}
                      </option>
                    ))}
                  </select>
                </label>
                {selectedProgress ? (
                  <>
                    <label className="yummy-progress-range">
                      <span>Позиция эпизода <strong>{progressPercent}%</strong></span>
                      <input type="range" min="0" max="100" step="1" value={progressPercent} disabled={busy} onChange={(event) => setProgressPercent(Number(event.target.value))} />
                    </label>
                    <button type="button" className="yummy-title-refresh" disabled={busy} onClick={() => void updateProgress()}>
                      {busy ? "Сохраняем..." : "Синхронизировать прогресс"}
                    </button>
                  </>
                ) : (
                  <p className="yummy-title-muted">YummyAnime не вернул длительность и ID видео для записи прогресса. Запись не будет отправлена с выдуманными данными.</p>
                )}
              </div>
            </>
          )}
          <div className="yummy-library-sync">
            <div className="yummy-library-sync-heading">
              <div>
                <strong>Двусторонняя синхронизация библиотеки</strong>
                <p>Сверяет все сопоставленные тайтлы по точному YummyAnime ID. Отсутствие записи не считается удалением.</p>
              </div>
              <button type="button" className="yummy-title-refresh" disabled={busy || !repository} onClick={() => void prepareLibrarySync()}>
                {busy ? "Подождите..." : "Сравнить библиотеку"}
              </button>
            </div>
            {syncPreview && (
              <div className="yummy-library-preview">
                {syncPreview.historyWarning && <p className="yummy-title-muted" role="status">{syncPreview.historyWarning}</p>}
                <div className="yummy-library-stats">
                  <span><strong>{syncPreview.matchedCount}</strong> сопоставлено</span>
                  <span><strong>{syncPreview.plan.localUpdates.length}</strong> обновить локально</span>
                  <span><strong>{syncPreview.plan.remoteUpdates.length}</strong> отправить в YummyAnime</span>
                  <span><strong>{syncPreview.plan.conflicts.length}</strong> конфликтов</span>
                </div>
                {[...syncPreview.plan.localUpdates.map((change) => ({ ...change, direction: "В библиотеку" })),
                  ...syncPreview.plan.remoteUpdates.map((change) => ({ ...change, direction: "В YummyAnime" }))].slice(0, 8).map((change) => (
                  <div className="yummy-library-change" key={change.animeId + change.direction}>
                    <span>{syncPreview.animeById.get(change.animeId)?.titles.english || syncPreview.animeById.get(change.animeId)?.titles.romaji || change.animeId}</span>
                    <span>{change.direction}: {change.fields.map(getYummyAnimeSyncFieldLabel).join(", ")}</span>
                  </div>
                ))}
                {syncPreview.plan.unmatchedRemote.length > 0 && (
                  <div className="yummy-unmatched-matches">
                    <strong>Сопоставить несвязанные тайтлы</strong>
                    <p>Предложения основаны на названиях, годе и формате. Они ничего не меняют, пока ты не выберешь локальный тайтл и не подтвердишь связь.</p>
                    {syncPreview.plan.unmatchedRemote.map((remoteAnime) => {
                      const suggestions = suggestYummyAnimeLibraryMatches(remoteAnime, [...syncPreview.animeById.values()]);
                      const selectedId = mappingSelections[remoteAnime.id] ?? "";
                      return (
                        <div className="yummy-unmatched-row" key={remoteAnime.id}>
                          <div className="yummy-unmatched-source">
                            <strong>{remoteAnime.titles.english || remoteAnime.titles.romaji || remoteAnime.titles.native || "Без названия"}</strong>
                            <span>YummyAnime ID: {remoteAnime.externalIds.yummyanime ?? "неизвестен"}{remoteAnime.year ? " · " + remoteAnime.year : ""}</span>
                          </div>
                          {suggestions.length ? (
                            <div className="yummy-unmatched-action">
                              <select disabled={busy} value={selectedId} onChange={(event) => setMappingSelections((current) => ({ ...current, [remoteAnime.id]: event.target.value }))}>
                                <option value="">Выбрать тайтл в библиотеке...</option>
                                {suggestions.map(({ anime: candidate, score }) => (
                                  <option value={candidate.id} key={candidate.id}>
                                    {(candidate.titles.english || candidate.titles.romaji || candidate.titles.native || candidate.id) + " · " + Math.round(score * 100) + "%"}
                                  </option>
                                ))}
                              </select>
                              <button type="button" className="yummy-title-refresh" disabled={busy || !selectedId} onClick={() => void linkUnmatchedTitle(remoteAnime)}>
                                Связать
                              </button>
                            </div>
                          ) : (
                            <span className="yummy-title-muted">Подходящих кандидатов нет. Автоматическое связывание не выполнялось.</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {syncPreview.plan.conflicts.length > 0 && (
                  <div className="yummy-conflict-list">
                    <strong>Требуют решения ({syncPreview.plan.conflicts.length})</strong>
                    <p>Для каждого поля выбери, какое значение оставить. Перед записью приложение повторно проверит актуальность конфликта.</p>
                    {syncPreview.plan.conflicts.map((conflict) => {
                      const title = syncPreview.animeById.get(conflict.animeId);
                      const titleName = title?.titles.english || title?.titles.romaji || conflict.animeId;
                      return (
                        <div className="yummy-conflict-card" key={conflict.animeId + ":" + conflict.field}>
                          <div className="yummy-conflict-title">
                            <strong>{titleName}</strong>
                            <span>{getYummyAnimeSyncFieldLabel(conflict.field)}</span>
                          </div>
                          <div className="yummy-conflict-values">
                            <div><span>Библиотека</span><strong>{formatYummyConflictValue(conflict.field, conflict.localValue)}</strong></div>
                            <div><span>YummyAnime</span><strong>{formatYummyConflictValue(conflict.field, conflict.remoteValue)}</strong></div>
                          </div>
                          <div className="yummy-conflict-actions">
                            <button type="button" className="yummy-title-refresh" disabled={busy || conflict.field === "progress"} title={conflict.field === "progress" ? "Для отправки прогресса требуется выбрать конкретную серию и озвучку в карточке тайтла." : undefined} onClick={() => void resolveConflict(conflict, "local")}>Оставить значение библиотеки</button>
                            <button type="button" className="yummy-title-refresh" disabled={busy} onClick={() => void resolveConflict(conflict, "remote")}>Принять значение YummyAnime</button>
                          </div>
                          {conflict.field === "progress" && <span className="yummy-title-muted">Локальный прогресс нельзя отправить без выбора конкретной серии и озвучки. Принять удалённый прогресс можно безопасно.</span>}
                        </div>
                      );
                    })}
                  </div>
                )}
                {syncPreview.plan.unmatchedLocal.length > 0 && <p className="yummy-title-muted">{syncPreview.plan.unmatchedLocal.length} локальных записей отсутствуют в удалённом списке. Они не будут удалены или автоматически добавлены.</p>}
                {syncPreview.remoteOnlyCount > 0 && <p className="yummy-title-muted">{syncPreview.remoteOnlyCount} записей YummyAnime пока не сопоставлены с библиотекой. Они не будут автоматически импортированы.</p>}
                {syncPreview.plan.remoteUpdates.some((change) => change.fields.includes("progress")) && (
                  <p className="yummy-library-warning">Прогресс из библиотеки требует выбора конкретной серии и озвучки. Он не будет отправлен автоматически через неподходящий ID.</p>
                )}
                <button type="button" className="yummy-title-refresh" disabled={busy || syncPreview.plan.localUpdates.length + syncPreview.plan.remoteUpdates.length === 0} onClick={() => void applyLibrarySync()}>
                  {busy ? "Синхронизируем..." : "Применить безопасные изменения"}
                </button>
              </div>
            )}
          </div>
        </>
      )}
      {connected && !externalId && <button type="button" className="yummy-title-refresh" disabled={busy} onClick={() => void refresh()}>Обновить данные аккаунта</button>}
      {notice && <p className="yummy-title-notice" role="status">{notice}</p>}
      {error && <p className="yummy-title-error" role="alert">{error}</p>}
      {connected && externalId && <p className="yummy-title-footnote">Оценка записывается по шкале 1–10. Прогресс отправляется для конкретного эпизода и выбранной озвучки, используя реальный video ID и длительность из YummyAnime.</p>}
    </section>
  );
}
