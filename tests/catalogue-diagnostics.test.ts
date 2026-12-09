import { describe, expect, it } from "vitest";
import { classifyCatalogueDiagnosticError } from "../src/services/catalogue-diagnostics.js";

describe("catalogue diagnostic error classification", () => {
  it.each([
    ["HTTP 429: rate limit", "http429", 429],
    ["HTTP 403: forbidden", "http403", 403],
    ["HTTP 503: service unavailable", "http5xx", 503],
    ["request timed out", "timeout", undefined],
    ["getaddrinfo ENOTFOUND shikimori.one", "dns", undefined],
    ["SyntaxError: Unexpected token < in JSON", "parse", undefined],
    ["HTTP 401: unauthorized", "other", 401],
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
