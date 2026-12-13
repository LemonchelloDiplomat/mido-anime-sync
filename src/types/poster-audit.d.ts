import type { PosterAuditRow } from "../hooks/usePosterAudit.js";

declare global {
  interface Window {
    __MIDO_POSTER_AUDIT__?: PosterAuditRow[];
  }
}

export {};
