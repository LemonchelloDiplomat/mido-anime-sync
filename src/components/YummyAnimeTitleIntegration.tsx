import { useEffect, useMemo, useState } from "react";
import type { AnimeIdentity, AnimeStatus } from "../core/types.js";
import { normalizeYummyLists, yummyTrackerApi, type YummyRawLists } from "../services/streaming-tracker-api.js";

function getRowListId(row: Record<string, unknown>, expectedAnimeId: string): string {\n  const nested = row.anime && typeof row.anime === "object" ? row.anime as Record<string, unknown> : {};\n  const rowAnimeId = String(row.anime_id ?? row.animeId ?? nested.anime_id ?? nested.id ?? row.id ?? "");\n  return rowAnimeId === expectedAnimeId ? String(row.list_id ?? row.listId ?? "") : "";\n}\n\nconst STATUS_LABELS: Record<AnimeStatus, string> = {
  PLANNING: "В планах",
  WATCHING: "Смотрю",
  COMPLETED: "Просмотрено",
  ON_HOLD: "Отложено",
  DROPPED: "Брошено",
  REWATCHING: "Пересматриваю",
};

type Props = {
  anime: AnimeIdentity;
};

export function YummyAnimeTitleIntegration({ anime }: Props) {
  const externalId = anime.externalIds.yummyanime;
  const [connected, setConnected] = useState<boolean | null>(null);
  const [snapshot, setSnapshot] = useState<YummyRawLists | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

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

  async function refresh() {
    setError("");
    const status = await yummyTrackerApi.status();
    setConnected(status.connected);
    if (!status.connected) {
      setSnapshot(null);
      return;
    }
    const lists = await yummyTrackerApi.lists();
    setSnapshot(lists);
  }

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const status = await yummyTrackerApi.status();
        if (!active) return;
        setConnected(status.connected);
        if (status.connected) {
          const lists = await yummyTrackerApi.lists();
          if (active) setSnapshot(lists);
        }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "Не удалось загрузить данные YummyAnime.");
      }
    })();
    return () => { active = false; };
  }, []);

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
    setBusy(true); setError(""); setNotice("");
    try {
      await yummyTrackerApi.setFavorite(externalId, !remoteEntry.favorite);
      await refresh();
      setNotice(remoteEntry.favorite ? "Удалено из избранного YummyAnime." : "Добавлено в избранное YummyAnime.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Не удалось обновить избранное YummyAnime.");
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
            <div className="yummy-title-controls">
              <label>
                <span>Статус в YummyAnime</span>
                <select disabled={busy} value={snapshot?.entries.map((row) => getRowListId(row, externalId)).find(Boolean) ?? ""} onChange={(event) => void updateList(Number(event.target.value))}>
                  <option value="" disabled>Не определён</option>
                  {availableLists.map((list) => <option value={list.id} key={list.id}>{list.name}</option>)}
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
          )}
        </>
      )}
      {connected && !externalId && <button type="button" className="yummy-title-refresh" disabled={busy} onClick={() => void refresh()}>Обновить данные аккаунта</button>}
      {notice && <p className="yummy-title-notice" role="status">{notice}</p>}
      {error && <p className="yummy-title-error" role="alert">{error}</p>}
      {connected && externalId && <p className="yummy-title-footnote">Статус и избранное можно менять здесь. Оценка и прогресс пока отображаются из аккаунта, запись этих полей подключим следующим этапом.</p>}
    </section>
  );
}
