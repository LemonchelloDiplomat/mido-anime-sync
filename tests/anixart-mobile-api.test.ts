import { describe, expect, it, vi } from "vitest";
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
    request: vi.fn<StreamingHttpTransport["request"]>(async <T = unknown>(request: StreamingHttpRequest): Promise<StreamingHttpResponse<T>> => {
      requests.push(request);
      const data = responses.shift();
      if (data instanceof Error) throw data;
      return { status: 200, headers: { "content-type": "application/json" }, data: data as T, url: request.url };
    }),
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

  it("reads all five list statuses and paginates the returned content", async () => {
    const responses: unknown[] = [
      { code: 0, profile: { id: 42 }, profileToken: { token: "private-token" } },
      { code: 0, profile: { id: 42 } },
    ];
    for (const status of ANIXART_LIST_STATUSES) {
      responses.push(
        { code: 0, total_page_count: 2, content: [{ id: status * 10 + 1 }] },
        { code: 0, total_page_count: 2, content: [{ id: status * 10 + 2 }] },
      );
    }
    const { http, requests } = createHttp(responses);
    const adapter = new AnixartMobileAccountAdapter(http);
    await adapter.connect({ login: "mido", password: "password" });
    const snapshot = await adapter.fetchList();

    expect(snapshot.total).toBe(10);
    expect(snapshot.lists).toHaveLength(5);
    expect(snapshot.lists[0]!.items).toEqual([{ id: 11 }, { id: 12 }]);
    const listRequests = requests.slice(2);
    expect(listRequests).toHaveLength(10);
    expect(new URL(listRequests[0]!.url).pathname).toBe("/profile/list/all/1/0");
    expect(new URL(listRequests[1]!.url).pathname).toBe("/profile/list/all/1/1");
    expect(new URL(listRequests[0]!.url).searchParams.get("token")).toBe("private-token");
  });

  it("rejects non-zero API result codes even when HTTP succeeds", async () => {
    const { http } = createHttp([
      { code: 401, message: "Invalid token" },
    ]);
    const adapter = new AnixartMobileAccountAdapter(http);
    await expect(adapter.connect({ login: "mido", password: "password" })).rejects.toThrow("API code 401");
  });
});
