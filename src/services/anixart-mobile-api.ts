import type { StreamingAccountAdapter, StreamingAccountConnectResult } from "./streaming-account-manager.js";
import { StreamingHttpError, type StreamingHttpClient } from "./streaming-http-client.js";

export const ANIXART_API_BASE_URL = "https://api-s.anixsekai.com/";
/** Extracted from the uploaded Anixart APK: version_code = 50160248. */
export const ANIXART_API_VERSION_CODE = "50160248";
/** Candidate supplied by the user from external research; exact UA is not yet verified against the APK. */
export const ANIXART_USER_AGENT = "AnixartApp/9.0-25062213 (Android 13; SDK 33; arm64-v8a; Xiaomi; ru)";

export const ANIXART_LIST_STATUSES = [1, 2, 3, 4, 5] as const;
export type AnixartListStatus = typeof ANIXART_LIST_STATUSES[number];

export interface AnixartApiEnvelope<T = unknown> {
  code?: number;
  message?: string;
  content?: T;
  total_page_count?: number;
  profile?: { id?: number; login?: string };
  profileToken?: { token?: string };
  [key: string]: unknown;
}

export interface AnixartAccountList {
  status: AnixartListStatus;
  pages: number;
  items: unknown[];
}

export interface AnixartAccountListSnapshot {
  provider: "anixart";
  profileId: number;
  accountLabel: string;
  fetchedAt: string;
  total: number;
  lists: AnixartAccountList[];
}

function sanitizeAnixartDiagnosticValue(value: unknown, depth = 0): unknown {
  if (depth >= 5) return "[max depth]";
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return value.length > 240 ? value.slice(0, 237) + "..." : value;
  if (Array.isArray(value)) return value.slice(0, 5).map((item) => sanitizeAnixartDiagnosticValue(item, depth + 1));
  if (!isRecord(value)) return String(value);
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !/(?:token|password|cookie|authorization|secret|session)/i.test(key))
      .slice(0, 100)
      .map(([key, item]) => [key, sanitizeAnixartDiagnosticValue(item, depth + 1)]),
  );
}

/**
 * Build a bounded, credential-redacted sample of the actual account-list API
 * response. This is diagnostic only; it deliberately does not guess field
 * names or turn unverified payloads into library entries.
 */
export function createAnixartApiDiagnosticReport(snapshot: AnixartAccountListSnapshot): string {
  return JSON.stringify({
    provider: snapshot.provider,
    accountLabel: snapshot.accountLabel,
    total: snapshot.total,
    lists: snapshot.lists.map((list) => ({
      status: list.status,
      pagesFetched: list.pages,
      itemCount: list.items.length,
      sample: list.items.slice(0, 2).map((item) => sanitizeAnixartDiagnosticValue(item)),
    })),
  }, null, 2);
}

interface AnixartSession {
  version: 1;
  baseUrl: string;
  token: string;
  profileId: number;
  login: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function parseSession(value: string): AnixartSession | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!isRecord(parsed) || parsed.version !== 1 ||
        typeof parsed.baseUrl !== "string" || typeof parsed.token !== "string" ||
        !Number.isSafeInteger(parsed.profileId) || typeof parsed.login !== "string") return null;
    const base = new URL(parsed.baseUrl);
    if (base.protocol !== "https:" || base.hostname !== "api-s.anixsekai.com") return null;
    return parsed as unknown as AnixartSession;
  } catch {
    return null;
  }
}

function assertApiSuccess<T>(payload: AnixartApiEnvelope<T>, operation: string): void {
  if (typeof payload.code === "number" && payload.code !== 0) {
    const detail = typeof payload.message === "string" ? payload.message : "Anixart API rejected the request.";
    throw new Error(`Anixart ${operation} failed (API code ${payload.code}): ${detail}`);
  }
}

function asEnvelope(value: unknown, operation: string): AnixartApiEnvelope {
  if (!isRecord(value)) throw new Error(`Anixart ${operation} returned an unexpected response.`);
  return value as AnixartApiEnvelope;
}

/**
 * Native mobile API account adapter. Passwords are used only for the sign-in
 * request; the opaque session persisted by StreamingAccountManager contains
 * the API token and profile ID, never the password.
 */
export class AnixartMobileAccountAdapter implements StreamingAccountAdapter {
  readonly provider = "anixart" as const;
  private session: AnixartSession | null = null;

  constructor(
    private readonly http: StreamingHttpClient,
    private readonly baseUrl = ANIXART_API_BASE_URL,
  ) {}

  async connect(input: unknown): Promise<StreamingAccountConnectResult> {
    if (!isRecord(input) || typeof input.login !== "string" || !input.login.trim() ||
        typeof input.password !== "string" || !input.password) {
      throw new Error("Укажи логин и пароль Anixart.");
    }

    const url = this.buildUrl("auth/signIn");
    const form = new URLSearchParams({ login: input.login.trim(), password: input.password });
    const response = await this.http.request<unknown>({
      provider: "anixart",
      url: url.toString(),
      method: "POST",
      headers: this.headers("application/x-www-form-urlencoded; charset=UTF-8"),
      body: form,
      responseType: "json",
    });
    const payload = asEnvelope(response.data, "sign-in");
    assertApiSuccess(payload, "sign-in");

    const profile = isRecord(payload.profile) ? payload.profile : null;
    const profileToken = isRecord(payload.profileToken) ? payload.profileToken : null;
    const profileId = profile?.id;
    const token = profileToken?.token;
    const login = typeof profile?.login === "string" ? profile.login : input.login.trim();
    if (!Number.isSafeInteger(profileId) || typeof token !== "string" || !token.trim()) {
      throw new Error("Anixart sign-in response did not contain profile.id and profileToken.token.");
    }

    const session: AnixartSession = {
      version: 1,
      baseUrl: new URL(this.baseUrl).origin + "/",
      token,
      profileId: profileId as number,
      login,
    };
    this.session = session;

    // Confirm the returned token before the account manager persists it.
    await this.fetchMyProfile(session);
    return {
      sessionPayload: JSON.stringify(session),
      accountLabel: login,
    };
  }

  async validateSession(sessionPayload: string): Promise<boolean> {
    const session = parseSession(sessionPayload);
    if (!session) {
      this.session = null;
      return false;
    }
    try {
      await this.fetchMyProfile(session);
      this.session = session;
      return true;
    } catch (error) {
      const invalidToken = error instanceof StreamingHttpError && (error.status === 401 || error.status === 402);
      const apiRejectedToken = error instanceof Error && /API code (401|402)/.test(error.message);
      if (invalidToken || apiRejectedToken) {
        this.session = null;
        return false;
      }
      // A timeout, DNS failure, or server error must not erase a valid saved token.
      throw error;
    }
  }

  async getSessionInfo(): Promise<{ accountLabel?: string | null }> {
    return { accountLabel: this.session?.login ?? null };
  }

  async disconnect(): Promise<void> {
    this.session = null;
  }

  async fetchList(): Promise<AnixartAccountListSnapshot> {
    const session = this.requireSession();
    const lists: AnixartAccountList[] = [];

    for (const status of ANIXART_LIST_STATUSES) {
      const items: unknown[] = [];
      let page = 0;
      // Anixart's total_page_count is the zero-based LAST page index, not a
      // page count. For example, 584 records report 23 and use pages 0..23.
      let lastPageIndex = 0;
      while (page <= lastPageIndex && page < 200) {
        const path = `profile/list/all/${status}/${page}`;
        const response = await this.http.request<unknown>({
          provider: "anixart",
          url: this.buildUrl(path, session.token).toString(),
          method: "GET",
          headers: this.headers(),
          responseType: "json",
        });
        const payload = asEnvelope(response.data, `list status ${status}`);
        assertApiSuccess(payload, `list status ${status}`);
        if (!Array.isArray(payload.content)) {
          throw new Error(`Anixart list response for status ${status} did not contain a content array.`);
        }
        items.push(...payload.content);

        const reportedLastPage = payload.total_page_count;
        if (typeof reportedLastPage === "number" && Number.isFinite(reportedLastPage)) {
          lastPageIndex = Math.max(0, Math.min(199, Math.floor(reportedLastPage)));
        } else if (payload.content.length === 0) {
          break;
        } else {
          // If the API omits pagination metadata, probe the next page and stop
          // when it returns an empty content array.
          lastPageIndex = page + 1;
        }
        if (payload.content.length === 0) break;
        page += 1;
      }
      lists.push({ status, pages: page, items });
    }

    return {
      provider: "anixart",
      profileId: session.profileId,
      accountLabel: session.login,
      fetchedAt: new Date().toISOString(),
      total: lists.reduce((sum, list) => sum + list.items.length, 0),
      lists,
    };
  }

  private async fetchMyProfile(session: AnixartSession): Promise<AnixartApiEnvelope> {
    const response = await this.http.request<unknown>({
      provider: "anixart",
      url: this.buildUrl("profile/info", session.token, session.baseUrl).toString(),
      method: "GET",
      headers: this.headers(),
      responseType: "json",
    });
    const payload = asEnvelope(response.data, "profile validation");
    assertApiSuccess(payload, "profile validation");
    return payload;
  }

  private requireSession(): AnixartSession {
    if (!this.session) throw new Error("Сначала подключи аккаунт Anixart.");
    return this.session;
  }

  private buildUrl(path: string, token?: string, baseUrl = this.baseUrl): URL {
    const base = new URL(baseUrl);
    if (base.protocol !== "https:" || base.hostname !== "api-s.anixsekai.com") {
      throw new Error("Anixart API host is outside the verified APK host allowlist.");
    }
    const url = new URL(path.replace(/^\/+/, ""), base);
    url.searchParams.set("version_code", ANIXART_API_VERSION_CODE);
    if (token) url.searchParams.set("token", token);
    return url;
  }

  private headers(contentType = "application/json; charset=UTF-8"): Record<string, string> {
    return {
      Accept: "application/json",
      "Content-Type": contentType,
      "User-Agent": ANIXART_USER_AGENT,
    };
  }
}
