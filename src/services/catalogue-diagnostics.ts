import type { AnimeIdentity } from "../core/types.js";

export type CatalogueDiagnosticErrorKind = "http429" | "http403" | "http4xx" | "http5xx" | "timeout" | "dns" | "parse" | "other";

export interface CatalogueDiagnosticError {
  kind: CatalogueDiagnosticErrorKind;
  status?: number;
  message: string;
}

export const CATALOGUE_DIAGNOSTIC_ENDPOINTS: Record<string, string> = {
  anilist: "https://graphql.anilist.co",
  myanimelist: "https://api.tenrai.org/v1/anime",
  shikimori: "https://shikimori.one/api/animes",
};

/**
 * Classifies the original provider error without guessing from the provider.
 * HTTP status is retained separately, and every 4xx response has its own
 * category instead of being mistaken for a network failure.
 */
export function classifyCatalogueDiagnosticError(error: unknown): CatalogueDiagnosticError {
  const message = error instanceof Error ? error.message : String(error ?? "Неизвестная ошибка");
  const statusMatch = message.match(/\bHTTP\s+(\d{3})\b/i);
  const status = statusMatch ? Number(statusMatch[1]) : undefined;

  if (status === 429) return { kind: "http429", status, message };
  if (status === 403) return { kind: "http403", status, message };
  if (status !== undefined && status >= 400 && status < 500) return { kind: "http4xx", status, message };
  if (status !== undefined && status >= 500) return { kind: "http5xx", status, message };
  if (/timeout|timed out|deadline exceeded|etimedout|aborterror/i.test(message)) {
    return { kind: "timeout", ...(status !== undefined ? { status } : {}), message };
  }
  if (/enotfound|err_name_not_resolved|getaddrinfo|dns lookup|dns error|failed to lookup address|could not resolve host|no such host|name or service not known|name resolution/i.test(message)) {
    return { kind: "dns", ...(status !== undefined ? { status } : {}), message };
  }
  if (/syntaxerror|json parse|unexpected token|unexpected end of json|catalogue parse error|неожиданн.{0,20}формат/i.test(message)) {
    return { kind: "parse", ...(status !== undefined ? { status } : {}), message };
  }
  return { kind: "other", ...(status !== undefined ? { status } : {}), message };
}


/**
 * Returns distinct searchable names in the same order used by enrichment.
 * The limit bounds diagnostic traffic while still checking localized aliases.
 */
export function getCatalogueDiagnosticTitles(anime: AnimeIdentity, limit = 3): string[] {
  const values = [
    anime.titles.english,
    anime.titles.romaji,
    anime.titles.native,
    ...anime.titles.synonyms,
  ];
  const seen = new Set<string>();
  const titles: string[] = [];
  for (const value of values) {
    const title = value?.trim();
    if (!title) continue;
    const key = title.normalize("NFKC").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    titles.push(title);
    if (titles.length >= Math.max(1, limit)) break;
  }
  return titles;
}
