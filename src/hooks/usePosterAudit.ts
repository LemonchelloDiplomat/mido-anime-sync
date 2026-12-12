import { useCallback, useState } from "react";

export interface PosterLoadInfo {
  source: string;
  url: string;
  naturalWidth: number;
  naturalHeight: number;
}

export interface PosterAuditRow extends PosterLoadInfo {
  id: string;
  host: string;
  loadedAt: string;
}

/** Collects actual decoded image dimensions for posters rendered by the library cards. */
export function usePosterAudit() {
  const [rows, setRows] = useState<PosterAuditRow[]>([]);

  const recordPosterLoad = useCallback((info: PosterLoadInfo) => {
    if (!info.url || info.naturalWidth <= 0 || info.naturalHeight <= 0) return;
    let host = "unknown";
    try { host = new URL(info.url).hostname.toLowerCase(); } catch { /* Keep the audit row even for malformed legacy URLs. */ }
    const row: PosterAuditRow = {
      ...info,
      id: JSON.stringify([info.source, info.url]),
      host,
      loadedAt: new Date().toLocaleTimeString(),
    };
    setRows((previous) => {
      const existingIndex = previous.findIndex((item) => item.id === row.id);
      if (existingIndex < 0) return [...previous, row];
      return previous.map((item, index) => index === existingIndex ? row : item);
    });
  }, []);

  const clearAudit = useCallback(() => setRows([]), []);

  return { rows, recordPosterLoad, clearAudit };
}
