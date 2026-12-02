import { useEffect, useMemo, useState } from "react";
import type { AnimeIdentity, AnimeStatus } from "../core/types.js";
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

type ProgressOption = {
  videoId: string;
  episodeNumber: number;
  seasonNumber: number;
  voiceName: string;
  durationSeconds: number;
};

type Props = { anime: AnimeIdentity };

export function YummyAnimeTitleIntegration({ anime }: Props) {
  const externalId = anime.externalIds.yummyanime;
  const [connected, setConnected] = useState<boolean | null>(null);
  const [snapshot, setSnapshot] = useState<YummyRawLists | null>(null);
  const [details, setDetails] = useState<StreamingTitleDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedVideoId, setSelectedVideoId] = useState("");
  const [progressPercent, setProgressPercent] = useState(100);

  const remoteEntry = useMemo(() => {
    if (!snapshot || !externalId) return undefined;
    return normalizeYummyLists(snapshot).find((row) => row.anime.externalIds.yummyanime === externalId)?.entry;
  }, [snapshot, externalId]);

  const availableLists = useMemo(() => snapshot?.lists
    .map((list) => ({
      id: Number(list.id ?? list.list_id ?? list.listId),
      name: String(list.name ?? list.title ?? list.label ?? "Список"),
    }))
    .filter((list) => Number.isSafeInteger(list.id) && [0, 1, 2, 3, 5].includes(list.id)) ?? [], [snapshot]);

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
        </>
      )}
      {connected && !externalId && <button type="button" className="yummy-title-refresh" disabled={busy} onClick={() => void refresh()}>Обновить данные аккаунта</button>}
      {notice && <p className="yummy-title-notice" role="status">{notice}</p>}
      {error && <p className="yummy-title-error" role="alert">{error}</p>}
      {connected && externalId && <p className="yummy-title-footnote">Оценка записывается по шкале 1–10. Прогресс отправляется для конкретного эпизода и выбранной озвучки, используя реальный video ID и длительность из YummyAnime.</p>}
    </section>
  );
}
