import { describe, expect, it } from "vitest";
import {
  normalizeDiagnosticError,
  redactDiagnosticDetails,
  redactDiagnosticText,
} from "../src/services/diagnostics.js";

describe("diagnostics redaction", () => {
  it("preserves native string errors instead of replacing them with a generic message", () => {
    expect(normalizeDiagnosticError("AnimeGO request failed: HTTP 401")).toMatchObject({
      name: "NativeError",
      message: "AnimeGO request failed: HTTP 401",
    });
  });

  it("normalizes Error instances and keeps a safe stack", () => {
    const result = normalizeDiagnosticError(new Error("request timed out"));
    expect(result.name).toBe("Error");
    expect(result.message).toBe("request timed out");
    expect(result.stack).toContain("Error: request timed out");
  });

  it("redacts bearer credentials, cookies and query tokens", () => {
    const value = redactDiagnosticText("Authorization: Bearer abc123 access_token=secret Cookie: sid=private");
    expect(value).not.toContain("abc123");
    expect(value).not.toContain("secret");
    expect(value).not.toContain("sid=private");
    expect(value).toContain("[REDACTED]");
  });

  it("redacts sensitive object properties recursively", () => {
    expect(redactDiagnosticDetails({
      provider: "animego",
      accessToken: "private",
      nested: { cookie: "session-cookie", status: 401 },
    })).toEqual({
      provider: "animego",
      accessToken: "[REDACTED]",
      nested: { cookie: "[REDACTED]", status: 401 },
    });
  });
});
