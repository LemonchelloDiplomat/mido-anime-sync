import { describe, expect, it } from "vitest";
import { StreamingHttpClient, type StreamingHttpRequest, type StreamingHttpResponse, type StreamingHttpTransport } from "../src/services/streaming-http-client.js";
import {
  ANIXART_API_BASE_URL,
  ANIXART_API_VERSION_CODE,
  ANIXART_LIST_STATUSES,
  ANIXART_USER_AGENT,
  AnixartMobileAccountAdapter,
} from "../src/services/anixart-mobile-api.js";

function createHttp(responses: Array<unknown>) {
  const requests: StreamingHttpRequest[] = [];
  const transport: StreamingHttpTransport = {
    platform: "windows-native",
    request: async <T = unknown>(request: StreamingHttpRequest): Promise<StreamingHttpResponse<T>> => {
      requests.push(request);
      const data = responses.shift();
      if (data instanceof Error) throw data;
      return { status: 200, headers: { "content-type": "application/json" }, data: data as T, url: request.url };
    },
  };
  return { http: new StreamingHttpClient(transport), requests };
}

describe("Anixart mobile account adapter", () => {
  it("uses the API host and version extracted from the APK", () => {
    expect(ANIXART_API_BASE_URL).toBe("https://api-s.anixsekai.com/");
    expect(ANIXART_API_VERSION_CODE).toBe("50160248");
    expect(ANIXART_LIST_STATUSES).toEqual([1, 2, 3, 4, 5]);
  });

  it("signs in with form data, verifies the token, and never persists the password", async () => {
    const { http, requests } = createHttp([
      { code: 0, profile: { id: 42, login: "mido" }, profileToken: { token: "private-token" } },
      { code: 0, profile: { id: 42, login: "mido" } },
    ]);
    const adapter = new AnixartMobileAccountAdapter(http);
    const result = await adapter.connect({ login: "mido", password: "not-persisted" });
    const authUrl = new URL(requests[0]!.url);
    expect(authUrl.pathname).toBe("/auth/signIn");
    expect(authUrl.searchParams.get("version_code")).toBe("50160248");
    expect(requests[0]!.method).toBe("POST");
    expect(requests[0]!.body).toBeInstanceOf(URLSearchParams);
    expect((requests[0]!.body as URLSearchParams).get("login")).toBe("mido");
    expect((requests[0]!.body as URLSearchParams).get("password")).toBe("not-persisted");
    expect(requests[0]!.headers?.["User-Agent"]).toBe(ANIXART_USER_AGENT);

    const session = JSON.parse(result.sessionPayload) as Record<string, unknown>;
    expect(session).toMatchObject({ version: 1, profileId: 42, login: "mido", token: "private-token" });
    expect(result.sessionPayload).not.toContain("not-persisted");

    const profileUrl = new URL(requests[1]!.url);
    expect(profileUrl.pathname).toBe("/profile/info");
    expect(profileUrl.searchParams.get("token")).toBe("private-token");
  });

  it("preserves a valid session after temporary network errors", async () => {
    const { http } = createHttp([
      { code: 0, profile: { id: 42, login: "mido" }, profileToken: { token: "private-token" } },
      { code: 0, profile: { id: 42 } },
      new Error("temporary network failure"),
    ]);
    const adapter = new AnixartMobileAccountAdapter(http);
    const result = await adapter.connect({ login: "mido", password: "password" });
    await expect(adapter.validateSession(result.sessionPayload)).rejects.toThrow("temporary network failure");
  });

  it("reads all five list statuses and treats total_page_count as the zero-based last page", async () => {
    const responses: unknown[] = [
      { code: 0, profile: { id: 42 }, profileToken: { token: "private-token" } },
      { code: 0, profile: { id: 42 } },
    ];
    for (const status of ANIXART_LIST_STATUSES) {
      responses.push(
        { code: 0, total_page_count: 2, content: [{ id: status * 100 + 1 }] },
        { code: 0, total_page_count: 2, content: [{ id: status * 100 + 2 }] },
        { code: 0, total_page_count: 2, content: [{ id: status * 100 + 3 }] },
      );
    }
    const { http, requests } = createHttp(responses);
    const adapter = new AnixartMobileAccountAdapter(http);
    await adapter.connect({ login: "mido", password: "password" });
    const snapshot = await adapter.fetchList();

    expect(snapshot.total).toBe(15);
    expect(snapshot.lists).toHaveLength(5);
    expect(snapshot.lists[0]!.items).toEqual([{ id: 101 }, { id: 102 }, { id: 103 }]);
    expect(snapshot.lists[0]!.pages).toBe(3);
    const listRequests = requests.slice(2);
    expect(listRequests).toHaveLength(15);
    expect(new URL(listRequests[0]!.url).pathname).toBe("/profile/list/all/1/0");
    expect(new URL(listRequests[1]!.url).pathname).toBe("/profile/list/all/1/1");
    expect(new URL(listRequests[2]!.url).pathname).toBe("/profile/list/all/1/2");
    expect(listRequests[0]!.url).toContain("token=private-token");
  });

  it("fetches the final page when Anixart reports 23 as the last index for 584 records", async () => {
    const responses: unknown[] = [
      { code: 0, profile: { id: 42 }, profileToken: { token: "private-token" } },
      { code: 0, profile: { id: 42 } },
    ];
    for (const status of ANIXART_LIST_STATUSES) {
      if (status !== 3) {
        responses.push({ code: 0, total_page_count: 0, total_count: 0, content: [] });
        continue;
      }
      for (let page = 0; page <= 23; page += 1) {
        const count = page === 23 ? 9 : 25;
        responses.push({
          code: 0,
          total_page_count: 23,
          total_count: 584,
          content: Array.from({ length: count }, (_, index) => ({ id: page * 25 + index + 1 })),
        });
      }
    }
    const { http, requests } = createHttp(responses);
    const adapter = new AnixartMobileAccountAdapter(http);
    await adapter.connect({ login: "mido", password: "password" });
    const snapshot = await adapter.fetchList();

    const completed = snapshot.lists.find((list) => list.status === 3)!;
    expect(completed.items).toHaveLength(584);
    expect(completed.pages).toBe(24);
    expect(completed.items.at(-1)).toEqual({ id: 584 });
    expect(snapshot.total).toBe(584);
    expect(new URL(requests.find((request) => new URL(request.url).pathname.endsWith("/3/23"))!.url).pathname)
      .toBe("/profile/list/all/3/23");
  });

  it("creates a bounded diagnostic report and redacts credential-like fields", async () => {
    const { createAnixartApiDiagnosticReport } = await import("../src/services/anixart-mobile-api.js");
    const report = createAnixartApiDiagnosticReport({
      provider: "anixart",
      profileId: 42,
      accountLabel: "mido",
      fetchedAt: "2026-12-03T00:00:00.000Z",
      total: 1,
      lists: [{
        status: 1,
        pages: 1,
        items: [{
          id: 7001,
          title: "Example anime",
          release: { name: "Example", year: 2024 },
          profileToken: { token: "must-not-appear" },
          password: "must-not-appear",
          nested: { values: [1, 2, 3, 4, 5] },
        }],
      }],
    });
    expect(report).toContain('"title": "Example anime"');
    expect(report).toContain('"id": 7001');
    expect(report).not.toContain("must-not-appear");
    expect(report).toContain('"values": [');
    expect(report).not.toContain("profileId");
  });

  it("keeps late catalog fields visible in the bounded diagnostic sample", async () => {
    const { createAnixartApiDiagnosticReport } = await import("../src/services/anixart-mobile-api.js");
    const item: Record<string, unknown> = Object.fromEntries(Array.from({ length: 40 }, (_, index) => ["field_" + index, index]));
    item.title = "A title after the first thirty fields";
    item.token = "must-not-appear";
    const report = createAnixartApiDiagnosticReport({
      provider: "anixart",
      profileId: 42,
      accountLabel: "mido",
      fetchedAt: "2026-12-03T00:00:00.000Z",
      total: 1,
      lists: [{ status: 1, pages: 1, items: [item] }],
    });
    expect(report).toContain('"title": "A title after the first thirty fields"');
    expect(report).not.toContain("must-not-appear");
  });

  it("rejects non-zero API result codes even when HTTP succeeds", async () => {
    const { http } = createHttp([
      { code: 401, message: "Invalid token" },
    ]);
    const adapter = new AnixartMobileAccountAdapter(http);
    await expect(adapter.connect({ login: "mido", password: "password" })).rejects.toThrow("API code 401");
  });
});
