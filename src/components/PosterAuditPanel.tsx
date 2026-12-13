import type { PosterAuditRow } from "../hooks/usePosterAudit.js";
import { translate, type AppLocale } from "../i18n.js";

export function PosterAuditPanel({
  rows,
  locale,
  onClear,
}: {
  rows: PosterAuditRow[];
  locale: AppLocale;
  onClear: () => void;
}) {
  const sourceCounts = new Map<string, number>();
  const hostCounts = new Map<string, number>();
  for (const row of rows) {
    sourceCounts.set(row.source, (sourceCounts.get(row.source) ?? 0) + 1);
    hostCounts.set(row.host, (hostCounts.get(row.host) ?? 0) + 1);
  }

  return (
    <section className="poster-audit" aria-labelledby="poster-audit-title">
      <header className="poster-audit-header">
        <div>
          <h3 id="poster-audit-title">{translate(locale, "common", "posterAuditTitle")}</h3>
          <p>{translate(locale, "common", "posterAuditDescription")}</p>
        </div>
        <div className="poster-audit-actions">
          <strong>{rows.length} {translate(locale, "common", "posterAuditImages")}</strong>
          <button type="button" className="small-action" onClick={onClear} disabled={rows.length === 0}>{translate(locale, "common", "clear")}</button>
        </div>
      </header>

      {rows.length === 0 ? (
        <p className="poster-audit-empty">{translate(locale, "common", "posterAuditEmpty")}</p>
      ) : (
        <>
          <div className="poster-audit-sources">
            {[...sourceCounts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([source, count]) => (
              <span key={source}><strong>{source}</strong> {count}</span>
            ))}
            {[...hostCounts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([host, count]) => (
              <span key={host}><strong>{host}</strong> {count}</span>
            ))}
          </div>
          <div className="poster-audit-table-wrap">
            <table className="poster-audit-table">
              <thead>
                <tr>
                  <th>{translate(locale, "common", "source")}</th>
                  <th>{translate(locale, "common", "posterAuditHost")}</th>
                  <th>{translate(locale, "common", "posterAuditDimensions")}</th>
                  <th>{translate(locale, "common", "posterAuditRatio")}</th>
                  <th>{translate(locale, "common", "posterAuditLoaded")}</th>
                  <th>URL</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td>{row.source}</td>
                    <td>{row.host}</td>
                    <td>{row.naturalWidth} × {row.naturalHeight}</td>
                    <td>{(row.naturalWidth / row.naturalHeight).toFixed(3)}</td>
                    <td>{row.loadedAt}</td>
                    <td><a href={row.url} target="_blank" rel="noreferrer">{translate(locale, "common", "open")}</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
