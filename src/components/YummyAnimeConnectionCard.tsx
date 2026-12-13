import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { translate, type AppLocale } from "../i18n.js";
import { yummyTrackerApi, type YummyAccountStatus } from "../services/streaming-tracker-api.js";

export function YummyAnimeConnectionCard({ locale }: { locale: AppLocale }) {
  const tr = (key: string) => translate(locale, "settings", key);
  const [status, setStatus] = useState<YummyAccountStatus | null>(null);
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [captcha, setCaptcha] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function refresh() {
    setStatus(await yummyTrackerApi.status());
  }

  useEffect(() => {
    let active = true;
    void yummyTrackerApi.status()
      .then((next) => { if (active) setStatus(next); })
      .catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : tr("yummyStatusCheckFailed"));
      });
    return () => { active = false; };
  }, []);

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await yummyTrackerApi.login(login.trim(), password, captcha.trim() || undefined);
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

  async function disconnect() {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await yummyTrackerApi.logout();
      await refresh();
      setMessage(tr("yummyAccountDisconnected"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("yummyDisconnectFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="native-account-card native-account-card--yummyanime">
      <div className="native-account-logo native-account-logo--yummyanime" aria-hidden="true">YA</div>
      <div className="native-account-info">
        <div className="native-account-title-row">
          <h3>YummyAnime</h3>
          <span className={"integration-state" + (status?.connected ? " connected" : "")}>
            {!status ? tr("checking") : status.connected ? tr("connected") : status.configured ? tr("notConnected") : tr("notConfigured")}
          </span>
        </div>
        <p>{status?.connected
          ? tr("connectedAccount").replace("{{username}}", status.username || tr("user"))
          : tr("yummyApiAuthorization")}</p>
        {!status?.connected && (
          <form className="native-account-connect-form yummy-connection-form" onSubmit={(event) => void connect(event)}>
            <label>
              <span>{tr("yummyLogin")}</span>
              <input required autoComplete="username" value={login} onChange={(event) => setLogin(event.target.value)} disabled={busy} />
            </label>
            <label>
              <span>{tr("password")}</span>
              <input required type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} disabled={busy} />
            </label>
            <label>
              <span>{tr("captchaAnswerPlaceholder")}</span>
              <input autoComplete="off" value={captcha} onChange={(event) => setCaptcha(event.target.value)} disabled={busy} />
            </label>
            <button className="secondary-button" type="submit" disabled={busy || !login.trim() || !password}>
              {busy ? tr("connecting") : tr("connect")}
            </button>
          </form>
        )}
        {status?.connected && (
          <div className="native-account-actions">
            <button className="secondary-button" type="button" onClick={() => void disconnect()} disabled={busy}>
              {busy ? tr("disconnecting") : tr("disconnect")}
            </button>
          </div>
        )}
        {error && <small className="connection-error" role="alert">{error}</small>}
        {message && <small className="connection-success" role="status">{message}</small>}
      </div>
    </article>
  );
}
