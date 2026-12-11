import { useCallback, useEffect, useMemo, useState } from "react";
import {
  clearDiagnosticEvents,
  exportDiagnosticEvents,
  getDiagnosticEvents,
  type DiagnosticEvent,
  type DiagnosticLevel,
} from "../services/diagnostics.js";
import "./diagnostics.css";

const LEVELS: DiagnosticLevel[] = ["ERROR", "WARN", "INFO", "DEBUG", "TRACE"];

export function DiagnosticsPanel() {
  const [events, setEvents] = useState<DiagnosticEvent[]>([]);
  const [level, setLevel] = useState<"ALL" | DiagnosticLevel>("ALL");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setEvents(await getDiagnosticEvents(2_000));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const visibleEvents = useMemo(() => events.filter((event) => {
    if (level !== "ALL" && event.level !== level) return false;
    const haystack = [event.category, event.operation, event.message, event.correlationId]
      .filter(Boolean).join(" ").toLocaleLowerCase();
    return haystack.includes(query.trim().toLocaleLowerCase());
  }), [events, level, query]);

  async function downloadReport() {
    const content = await exportDiagnosticEvents();
    const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "mido-diagnostics-" + new Date().toISOString().replaceAll(":", "-") + ".json";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  async function clearLogs() {
    if (!window.confirm("Удалить все локальные диагностические события? Это не затронет библиотеку и аккаунты.")) return;
    await clearDiagnosticEvents();
    await refresh();
  }

  const errors = events.filter((event) => event.level === "ERROR").length;
  const warnings = events.filter((event) => event.level === "WARN").length;

  return (
    <section className="diagnostics-panel">
      <div className="section-heading">
        <div>
          <div className="eyebrow">APPLICATION OBSERVABILITY</div>
          <h2>Диагностика приложения</h2>
          <p>Локальный журнал ошибок и событий. Секреты и токены маскируются.</p>
        </div>
        <div className="diagnostics-actions">
          <button className="secondary-button" type="button" onClick={() => void refresh()} disabled={loading}>Обновить</button>
          <button className="secondary-button" type="button" onClick={() => void downloadReport()} disabled={events.length === 0}>Экспорт отчёта</button>
          <button className="secondary-button" type="button" onClick={() => void clearLogs()} disabled={events.length === 0}>Очистить</button>
        </div>
      </div>

      <div className="diagnostics-summary">
        <div><strong>{events.length}</strong><span>Событий</span></div>
        <div className="is-error"><strong>{errors}</strong><span>Ошибок</span></div>
        <div className="is-warning"><strong>{warnings}</strong><span>Предупреждений</span></div>
      </div>

      <div className="diagnostics-toolbar">
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Поиск по компоненту, операции или ошибке…" aria-label="Поиск в журнале диагностики" />
        <select value={level} onChange={(event) => setLevel(event.target.value as "ALL" | DiagnosticLevel)} aria-label="Фильтр уровня">
          <option value="ALL">Все уровни</option>
          {LEVELS.map((item) => <option value={item} key={item}>{item}</option>)}
        </select>
      </div>

      {error && <div className="error-message" role="alert">{error}</div>}
      {loading ? <p className="catalog-hint">Загружаем журнал…</p> : visibleEvents.length === 0 ? (
        <div className="diagnostics-empty">
          <strong>Записей пока нет</strong>
          <span>{events.length ? "По заданным фильтрам ничего не найдено." : "Ошибки и важные события появятся здесь."}</span>
        </div>
      ) : (
        <div className="diagnostics-list">
          {visibleEvents.map((event, index) => {
            // Native JSONL events may not have an IndexedDB id, and several
            // events can share the same ISO timestamp. Include the position
            // as a final fallback so React always receives a unique key.
            const eventKey = event.id != null
              ? "diagnostic-" + event.id
              : "diagnostic-" + event.timestamp + "-" + event.category + "-" + event.operation + "-" + index;
            return (
            <article className={"diagnostic-event diagnostic-event--" + event.level.toLowerCase()} key={eventKey}>
              <button type="button" className="diagnostic-event-main" onClick={() => setExpandedKey(expandedKey === eventKey ? null : eventKey)}>
                <span className={"diagnostic-level diagnostic-level--" + event.level.toLowerCase()}>{event.level}</span>
                <span className="diagnostic-event-copy">
                  <strong>{event.category} · {event.operation}</strong>
                  <span>{event.message}</span>
                  <small>{new Date(event.timestamp).toLocaleString()} {event.durationMs == null ? "" : "· " + event.durationMs + " мс"} {event.correlationId ? "· " + event.correlationId.slice(0, 8) : ""}</small>
                </span>
                <span className="diagnostic-expand">{expandedKey === eventKey ? "−" : "+"}</span>
              </button>
              {expandedKey === eventKey && (
                <pre className="diagnostic-details">{JSON.stringify(event.details ?? {}, null, 2)}</pre>
              )}
            </article>
            );
          })}
        </div>
      )}
      <p className="diagnostics-footnote">Хранится отдельно от библиотеки: до 2 000 событий в IndexedDB и ротация native JSONL-файла в Windows. Экспортируй отчёт перед отправкой на проверку.</p>
    </section>
  );
}
