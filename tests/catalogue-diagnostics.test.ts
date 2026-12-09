import { describe, expect, it } from "vitest";
import { classifyCatalogueDiagnosticError, getCatalogueDiagnosticTitles } from "../src/services/catalogue-diagnostics.js";

describe("catalogue diagnostic error classification", () => {
  it.each([
    ["HTTP 429: rate limit", "http429", 429],
    ["HTTP 403: forbidden", "http403", 403],
    ["HTTP 503: service unavailable", "http5xx", 503],
    ["request timed out", "timeout", undefined],
    ["getaddrinfo ENOTFOUND shikimori.one", "dns", undefined],
    ["SyntaxError: Unexpected token < in JSON", "parse", undefined],
    ["HTTP 401: unauthorized", "http4xx", 401],
    ["HTTP 404: not found", "http4xx", 404],
    ["connection reset", "other", undefined],
  ] as const)("classifies %s", (message, kind, status) => {
    expect(classifyCatalogueDiagnosticError(new Error(message))).toMatchObject({
      kind,
      ...(status !== undefined ? { status } : {}),
      message,
    });
  });

  it("classifies plain error strings without losing their message", () => {
    expect(classifyCatalogueDiagnosticError("ETIMEDOUT")).toMatchObject({
      kind: "timeout",
      message: "ETIMEDOUT",
    });
  });
});


describe("catalogue diagnostic title selection", () => {
  it("checks distinct localized titles and synonyms in priority order", () => {
    const titles = getCatalogueDiagnosticTitles({
      id: "anime-1",
      titles: {
        english: "English title",
        romaji: "Romaji title",
        native: "日本語",
        synonyms: ["English title", "Русское название", "  "],
      },
      externalIds: {},
      year: 2020,
      format: "TV",
      episodes: 12,
      averageScore: null,
    } as never);
    expect(titles).toEqual(["English title", "Romaji title", "日本語", "Русское название"]);
  });

  it("limits the number of diagnostic queries", () => {
    const anime = {
      id: "anime-2",
      titles: { english: "English", romaji: "Romaji", native: "Native", synonyms: ["Alias"] },
      externalIds: {},
    } as never;
    expect(getCatalogueDiagnosticTitles(anime, 2)).toEqual(["English", "Romaji"]);
  });
});
