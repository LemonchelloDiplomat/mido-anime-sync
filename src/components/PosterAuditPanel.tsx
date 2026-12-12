import type { PosterAuditRow } from "../hooks/usePosterAudit.js";

export function PosterAuditPanel({
  rows,
  onClear,
}: {
  rows: PosterAuditRow[];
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
          <h3 id="poster-audit-title">Аудит разрешения постеров</h3>
          <p>Фактические размеры загруженных изображений в карточках библиотеки. Один URL учитывается один раз для каждого источника.</p>
        </div>
        <div className="poster-audit-actions">
          <strong>{rows.length} изображений</strong>
          <button type="button" className="small-action" onClick={onClear} disabled={rows.length === 0}>Очистить</button>
        </div>
      </header>

      {rows.length === 0 ? (
        <p className="poster-audit-empty">Дождитесь загрузки постеров в библиотеке, чтобы собрать размеры изображений.</p>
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
                  <th>Источник</th>
                  <th>CDN / host</th>
                  <th>Размер</th>
                  <th>Соотношение</th>
                  <th>Загружен</th>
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
                    <td><a href={row.url} target="_blank" rel="noreferrer">Открыть</a></td>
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
