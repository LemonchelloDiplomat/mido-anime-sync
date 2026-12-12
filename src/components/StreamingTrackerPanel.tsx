import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { translate, type AppLocale } from "../i18n.js";
import type { AnimeIdentity, AnimeListEntry, AnimeStatus } from "../core/types.js";
import { normalizeYummyLists, yummyTrackerApi, type YummyAccountStatus } from "../services/streaming-tracker-api.js";
import { ProviderWriteQueueRunner, yummyAnimeProviderWriteQueue } from "../services/durable-provider-write-queue.js";

type LibraryRow = { anime: AnimeIdentity; entry: AnimeListEntry | undefined };
type NormalizedRow = { anime: AnimeIdentity; entry: AnimeListEntry };
type YummySyncOperation =
  | { externalId: string; kind: "status"; listId: number; status: AnimeStatus }
  | { externalId: string; kind: "favorite"; favorite: boolean };

const STATUSES: AnimeStatus[] = ["PLANNING", "WATCHING", "COMPLETED", "ON_HOLD", "DROPPED", "REWATCHING"];
const STATUS_KEYS: Record<AnimeStatus, string> = {
  PLANNING: "statusPlanning",
  WATCHING: "statusWatching",
  COMPLETED: "statusCompleted",
  ON_HOLD: "statusOnHold",
  DROPPED: "statusDropped",
  REWATCHING: "statusRewatching",
};

export function StreamingTrackerPanel({ items, onImport, locale }: {
  items: LibraryRow[];
  locale: AppLocale;
  onImport: (rows: NormalizedRow[]) => Promise<void>;
  /** Kept temporarily for compatibility with the previous Anixart file-import caller. */
  onImportAnixart: (file: File) => Promise<{ imported: number; skipped: number }>;
}) {
  const tr = (key: string) => translate(locale, "settings", key);
  const fmt = (key: string, values: Record<string, string | number>) =>
    Object.entries(values).reduce((message, [name, value]) => message.replaceAll("{{" + name + "}}", String(value)), tr(key));

  const [status, setStatus] = useState<YummyAccountStatus | null>(null);
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [captcha, setCaptcha] = useState("");
  const [lists, setLists] = useState<Array<Record<string, unknown>>>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [importCount, setImportCount] = useState<number | null>(null);
  const [queuedWrites, setQueuedWrites] = useState(0);
  const [failedWrites, setFailedWrites] = useState(0);
  const unverifiedFavoriteWrites = useRef(0);

  const refreshQueueCounts = useCallback(async () => {
    const jobs = await yummyAnimeProviderWriteQueue.list();
    setQueuedWrites(jobs.filter((job) => job.state === "pending" || job.state === "processing").length);
    setFailedWrites(jobs.filter((job) => job.state === "failed").length);
  }, []);

  const yummyQueueRunner = useMemo(() => new ProviderWriteQueueRunner(
    yummyAnimeProviderWriteQueue,
    async (job) => {
      if (job.provider !== "yummyanime") throw new Error(tr("yummyWriteUnavailable"));

      if (job.kind === "status") {
        const expectedStatus = job.payload.status;
        const listId = job.payload.listId;
        if (!expectedStatus || typeof listId !== "number") throw new Error(tr("yummyWriteUnavailable"));
        await yummyTrackerApi.setList(job.externalId, listId);
        const refreshedRows = normalizeYummyLists(await yummyTrackerApi.lists());
        const remote = refreshedRows.find((row) => row.anime.externalIds.yummyanime === job.externalId);
        if (!remote || remote.entry.status !== expectedStatus || String(remote.entry.sourceMetadata?.listId ?? "") !== String(listId)) {
          throw new Error(tr("yummyStatusVerificationFailed"));
        }
        return;
      }

      if (job.kind === "favorite") {
        const expectedFavorite = job.payload.favorite;
        if (typeof expectedFavorite !== "boolean") throw new Error(tr("yummyWriteUnavailable"));
        await yummyTrackerApi.setFavorite(job.externalId, expectedFavorite);
        const refreshedRows = normalizeYummyLists(await yummyTrackerApi.lists());
        const remote = refreshedRows.find((row) => row.anime.externalIds.yummyanime === job.externalId);
        if (!remote) throw new Error(tr("yummyFavoriteEntryMissing"));
        if (remote.entry.sourceMetadata?.favoriteKnown === true) {
          if (remote.entry.favorite !== expectedFavorite) throw new Error(tr("yummyFavoriteVerificationFailed"));
        } else {
          // Some YummyAnime responses acknowledge the write but omit the favorite
          // field. Do not claim readback verification when the API does not expose it.
          unverifiedFavoriteWrites.current += 1;
        }
        return;
      }

      throw new Error(tr("yummyWriteUnavailable"));
    },
    refreshQueueCounts,
  ), [locale, refreshQueueCounts]);

  const options = useMemo(() => lists.flatMap((list) => {
    const id = String(list.id ?? "");
    const label = String(list.name ?? list.title ?? list.label ?? (tr("listName") + " " + id));
    return ["0", "1", "2", "3", "5"].includes(id) ? [{ value: id, label }] : [];
  }), [lists, locale]);

  const refresh = useCallback(async () => {
    const next = await yummyTrackerApi.status();
    setStatus(next);
    if (next.connected) {
      const payload = await yummyTrackerApi.lists();
      setLists(payload.lists);
      setImportCount(normalizeYummyLists(payload).length);
    } else {
      setLists([]);
    }
    await refreshQueueCounts();
  }, [refreshQueueCounts]);

  useEffect(() => {
    void refresh().catch((cause) => setError(cause instanceof Error ? cause.message : tr("yummyStatusCheckFailed")));
  }, [refresh, locale]);

  useEffect(() => {
    if (status && !status.connected) return;
    void yummyQueueRunner.start().catch((cause) => {
      setError(cause instanceof Error ? cause.message : tr("yummySyncFailed"));
    });
    return () => yummyQueueRunner.stop();
  }, [status?.connected, yummyQueueRunner, locale]);

  async function connect() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await yummyTrackerApi.login(login, password, captcha.trim() || undefined);
      setPassword("");
      setCaptcha("");
      await refresh();
      setMessage(tr("yummyAccountConnected"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("yummyConnectFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function importList() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const payload = await yummyTrackerApi.lists();
      const rows = normalizeYummyLists(payload);
      await onImport(rows);
      setLists(payload.lists);
      setImportCount(rows.length);
      if (rows.length) {
        setMessage(fmt("yummyImportCountSummary", {
          imported: rows.length,
          fetched: payload.diagnostics?.fetchedRows ?? payload.entries.length,
        }));
      } else {
        const diagnostics = payload.diagnostics;
        const summary = diagnostics?.lists.map((list) =>
          "#" + (list.listId ?? "?") + " " + (list.label || tr("untitledList")) + ": " + list.rowCount +
          (list.skipped ? " (" + tr("skipped") + " " + list.skipped + ")" : "") +
          (list.firstRowKeys?.length
            ? " [" + tr("fields") + ": " + list.firstRowKeys.join(", ") +
              (list.firstAnimeKeys?.length ? "; " + tr("animeFields") + ": " + list.firstAnimeKeys.join(", ") : "") +
              (list.firstUserKeys?.length ? "; " + tr("userFields") + ": " + list.firstUserKeys.join(", ") : "") + "]"
            : "")
        ).join("; ");
        setMessage(fmt("yummyImportZeroSummary", {
          fetched: diagnostics?.fetchedRows ?? payload.entries.length,
          lists: diagnostics?.definitionsCount ?? payload.lists.length,
          details: summary ? fmt("yummyImportDiagnostics", { summary }) : tr("yummyImportCheckApi"),
        }));
        console.info("[Mido] YummyAnime safe import diagnostics", diagnostics ?? {
          listCount: payload.lists.length,
          entryCount: payload.entries.length,
        });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("yummyImportFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function syncStatuses() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const payload = await yummyTrackerApi.lists();
      setLists(payload.lists);
      const remoteRows = normalizeYummyLists(payload);
      const remoteById = new Map<string, NormalizedRow>();
      for (const row of remoteRows) {
        const externalId = row.anime.externalIds.yummyanime;
        if (externalId) remoteById.set(externalId, row);
      }

      let skipped = 0;
      const counts = new Map<string, number>();
      for (const item of items) {
        const externalId = item.anime.externalIds.yummyanime;
        if (externalId) counts.set(externalId, (counts.get(externalId) || 0) + 1);
      }
      const duplicateIds = new Set([...counts].filter(([, count]) => count > 1).map(([id]) => id));
      const operations: YummySyncOperation[] = [];

      for (const item of items) {
        const externalId = item.anime.externalIds.yummyanime;
        if (!externalId || !item.entry || duplicateIds.has(externalId)) {
          skipped += 1;
          continue;
        }

        const remote = remoteById.get(externalId);
        const rawListId = mapping[item.entry.status];
        let statusQueued = false;
        if (rawListId === undefined || rawListId === "") {
          skipped += 1;
        } else {
          const listId = Number(rawListId);
          if (!Number.isSafeInteger(listId) || listId < 0) {
            skipped += 1;
          } else if (!remote || remote.entry.status !== item.entry.status || String(remote.entry.sourceMetadata?.listId ?? "") !== String(listId)) {
            operations.push({ externalId, kind: "status", listId, status: item.entry.status });
            statusQueued = true;
          }
        }

        const favoriteKnown = remote?.entry.sourceMetadata?.favoriteKnown === true;
        if (item.entry.favorite) {
          if (remote && (!favoriteKnown || !remote.entry.favorite)) {
            operations.push({ externalId, kind: "favorite", favorite: true });
          } else if (!remote && statusQueued) {
            operations.push({ externalId, kind: "favorite", favorite: true });
          }
        } else if (remote && favoriteKnown && remote.entry.favorite) {
          operations.push({ externalId, kind: "favorite", favorite: false });
        }
      }

      if (operations.length === 0) {
        setMessage(fmt("yummyNoChanges", { skipped }));
        await refreshQueueCounts();
        return;
      }

      const enqueued = [];
      for (const operation of operations) {
        enqueued.push(await yummyAnimeProviderWriteQueue.enqueue({
          provider: "yummyanime",
          externalId: operation.externalId,
          kind: operation.kind,
          payload: operation.kind === "status"
            ? { listId: operation.listId, status: operation.status }
            : { favorite: operation.favorite },
        }));
      }

      unverifiedFavoriteWrites.current = 0;
      await yummyQueueRunner.wake();
      const remaining = await yummyAnimeProviderWriteQueue.list();
      const enqueuedIds = new Set(enqueued.map((job) => job.id));
      const pendingIds = new Set(remaining
        .filter((job) => enqueuedIds.has(job.id) && (job.state === "pending" || job.state === "processing"))
        .map((job) => job.id));
      const failedIds = new Set(remaining
        .filter((job) => enqueuedIds.has(job.id) && job.state === "failed")
        .map((job) => job.id));
      const succeeded = enqueued.length - pendingIds.size - failedIds.size;
      setMessage(fmt("yummySyncDurableSummary", {
        succeeded,
        queued: pendingIds.size,
        failed: failedIds.size,
        skipped,
        unverified: unverifiedFavoriteWrites.current,
      }));
      await refreshQueueCounts();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("yummySyncFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function retryFailedWrites() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const count = await yummyAnimeProviderWriteQueue.retryFailed();
      await refreshQueueCounts();
      if (count > 0) {
        await yummyQueueRunner.wake();
        setMessage(fmt("yummyRetrySummary", { count }));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("yummySyncFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await yummyTrackerApi.logout();
      setStatus({ ...status!, connected: false, username: null });
      setLists([]);
      setMessage(tr("yummyAccountDisconnected"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("yummyDisconnectFailed"));
    } finally {
      setBusy(false);
    }
  }

  return <div className="streaming-provider-list">
    <article className="integration-provider streaming-provider-row streaming-tracker-provider" data-provider="yummyanime">
      <div className="integration-provider-mark integration-provider-mark--yummyanime" aria-hidden="true"><span>YA</span></div>
      <div className="integration-provider-info">
        <h3>YummyAnime</h3>
        <p>{status?.connected
          ? fmt("connectedAccount", { username: status.username || tr("user") })
          : tr("yummyApiAuthorization")}{!status?.configured ? " " + tr("yummyTokenMissing") : ""}</p>
      </div>
      <div className={"integration-state " + (status?.connected ? "connected" : "")}>
        {!status ? tr("checking") : status.connected ? tr("connected") : status.configured ? tr("notConnected") : tr("notConfigured")}
      </div>
      {status?.connected ? <div className="streaming-provider-actions">
        <button className="add-button" disabled={busy} onClick={() => void importList()}>{busy ? tr("pleaseWait") : tr("importList")}</button>
        <button className="secondary-button" disabled={busy || options.length === 0} onClick={() => void syncStatuses()}>{tr("syncNow")}</button>
        <button className="secondary-button" disabled={busy} onClick={() => void disconnect()}>{tr("disconnect")}</button>
      </div> : <div className="streaming-provider-actions">
        <button className="add-button" disabled={busy || !status?.configured || !login.trim() || !password} onClick={() => void connect()}>
          {busy ? tr("connecting") : tr("connect")}
        </button>
      </div>}
    </article>
    {status?.connected && <div className="streaming-provider-expanded">
      <p>{fmt("yummyImportProgressNote", { count: importCount ?? tr("notChecked") })}</p>
      <div className="streaming-tracker-mapping">
        {STATUSES.map((value) => <label key={value}>{tr(STATUS_KEYS[value])}
          <select value={mapping[value] || ""} onChange={(event) => setMapping((previous) => ({ ...previous, [value]: event.target.value }))}>
            <option value="">{tr("doNotSend")}</option>
            {options.map((option) => <option
              key={option.value}
              value={option.value}
              disabled={Object.entries(mapping).some(([mappedStatus, mappedId]) => mappedId === option.value && mappedStatus !== value)}
            >{option.label}</option>)}
          </select>
        </label>)}
      </div>
      <p className="integration-security-note">{tr("yummySyncSafetyNote")}</p>
      {(queuedWrites > 0 || failedWrites > 0) && <div className="streaming-tracker-queue-status">
        <p>{fmt("yummyQueueStatus", { pending: queuedWrites, failed: failedWrites })}</p>
        {failedWrites > 0 && <button className="secondary-button" disabled={busy} onClick={() => void retryFailedWrites()}>
          {tr("yummyRetryFailed")}
        </button>}
      </div>}
    </div>}
    {!status?.connected && <div className="streaming-provider-login">
      <input value={login} onChange={(event) => setLogin(event.target.value)} placeholder={tr("yummyLogin")} autoComplete="username" />
      <input value={password} onChange={(event) => setPassword(event.target.value)} placeholder={tr("password")} type="password" autoComplete="current-password" />
      <input value={captcha} onChange={(event) => setCaptcha(event.target.value)} placeholder={tr("captchaAnswerPlaceholder")} autoComplete="off" />
    </div>}
    {message && <p className="streaming-provider-feedback" role="status">{message}</p>}
    {error && <p className="error-message" role="alert">{error}</p>}
  </div>;
}
