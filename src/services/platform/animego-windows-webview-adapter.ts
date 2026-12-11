import type {
  StreamingAccountAdapter,
  StreamingAccountConnectResult,
  AnimeGoWriteInspection,
  AnimeGoNetworkInspection,
  AnimeGoRatingWriteResult,
  AnimeGoStatusWriteResult,
  AnimeGoDeleteWriteResult,
  AnimeGoProgressSnapshot,
  AnimeGoProgressWriteResult,
} from "../streaming-account-manager.js";
import type { NativeInvoke } from "./native-platform-adapters.js";
import { withDiagnosticSpan } from "../diagnostics.js";

interface NativeAnimeGoAuthStatus {
  connected: boolean;
  accountLabel: string | null;
  state: "connected" | "disconnected" | "expired";
}

interface AnimeGoAccountListItem {
  provider: string;
  listEntryId: string;
  animeId: string | null;
  animeSlug: string;
  url: string;
  title: string;
  alternativeTitle: string | null;
  posterUrl: string | null;
  listType: number;
  releaseStatus: string | null;
  episodesWatched: number | null;
  episodesTotal: number | null;
  progressText: string | null;
  score: number | null;
}

interface AnimeGoAccountListSummary {
  listType: number;
  pageCount: number;
  itemCount: number;
}

interface AnimeGoAccountListResponse {
  provider: string;
  account: {
    userId: string;
    accountLabel: string | null;
  };
  fetchedAt: string;
  lists: AnimeGoAccountListSummary[];
  total: number;
  items: AnimeGoAccountListItem[];
}

/**
 * Windows sign-in happens in a dedicated Tauri WebView2 window.
 * The HttpOnly cookies never leave Rust: commands validate and persist them
 * directly through Windows Credential Manager. The shared vault stores only
 * a non-secret marker so the common account lifecycle can restore state.
 */
export class AnimeGoWindowsWebViewAdapter implements StreamingAccountAdapter {
  readonly provider = "animego" as const;
  private static readonly SESSION_MARKER = "windows-webview-session:v1";
  private lastStatus: NativeAnimeGoAuthStatus | null = null;

  constructor(private readonly invoke: NativeInvoke) {}

  private invokeDiagnostic<T>(command: string, args?: Record<string, unknown>): Promise<T> {
    return withDiagnosticSpan("AnimeGO", command, () => this.invoke<T>(command, args), {
      platform: "windows-native",
      ...(args && "titleUrl" in args ? { titleUrl: String(args.titleUrl) } : {}),
    });
  }

  async connect(): Promise<StreamingAccountConnectResult> {
    throw new Error("AnimeGO uses the embedded website sign-in flow. Open the sign-in window first.");
  }

  async beginConnect(): Promise<void> {
    await this.invokeDiagnostic<void>("animego_auth_open");
  }

  async completeConnect(): Promise<StreamingAccountConnectResult> {
    const status = await this.invokeDiagnostic<NativeAnimeGoAuthStatus>("animego_auth_complete");
    this.lastStatus = status;
    if (!status.connected) throw new Error("AnimeGO не подтвердил авторизацию.");
    return {
      sessionPayload: AnimeGoWindowsWebViewAdapter.SESSION_MARKER,
      accountLabel: status.accountLabel,
    };
  }

  async validateSession(sessionPayload: string): Promise<boolean> {
    if (sessionPayload !== AnimeGoWindowsWebViewAdapter.SESSION_MARKER) return false;
    const status = await this.invokeDiagnostic<NativeAnimeGoAuthStatus>("animego_auth_status");
    this.lastStatus = status;
    return status.connected;
  }

  async getSessionInfo(): Promise<{ accountLabel?: string | null }> {
    const status = this.lastStatus ?? await this.invokeDiagnostic<NativeAnimeGoAuthStatus>("animego_auth_status");
    this.lastStatus = status;
    return { accountLabel: status.accountLabel };
  }

  async openSessionWindow(): Promise<void> {
    await this.invokeDiagnostic<void>("animego_auth_open");
  }

  async inspectNetwork(): Promise<AnimeGoNetworkInspection> {
    return this.invokeDiagnostic<AnimeGoNetworkInspection>("animego_network_inspect");
  }

  async inspectWriteCapabilities(titleUrl: string): Promise<AnimeGoWriteInspection> {
    return this.invokeDiagnostic<AnimeGoWriteInspection>("animego_account_write_inspect", { titleUrl });
  }

  async fetchProgress(titleUrl: string): Promise<AnimeGoProgressSnapshot> {
    return this.invokeDiagnostic<AnimeGoProgressSnapshot>("animego_account_progress_fetch", { titleUrl });
  }

  async setProgress(titleUrl: string, progress: number): Promise<AnimeGoProgressWriteResult> {
    return this.invokeDiagnostic<AnimeGoProgressWriteResult>("animego_account_progress_write", { titleUrl, progress });
  }

  async setRating(titleUrl: string, rating: number): Promise<AnimeGoRatingWriteResult> {
    return this.invokeDiagnostic<AnimeGoRatingWriteResult>("animego_account_rating_write", { titleUrl, rating });
  }

  async setStatus(titleUrl: string, status: AnimeGoStatusWriteResult["status"]): Promise<AnimeGoStatusWriteResult> {
    return this.invokeDiagnostic<AnimeGoStatusWriteResult>("animego_account_status_write", { titleUrl, status });
  }

  async deleteFromList(titleUrl: string): Promise<AnimeGoDeleteWriteResult> {
    return this.invokeDiagnostic<AnimeGoDeleteWriteResult>("animego_account_delete", { titleUrl });
  }

  async fetchList(): Promise<AnimeGoAccountListResponse> {
    return this.invokeDiagnostic<AnimeGoAccountListResponse>("animego_account_list_fetch");
  }

  async disconnect(): Promise<void> {
    await this.invokeDiagnostic<void>("animego_auth_disconnect");
    this.lastStatus = { connected: false, accountLabel: null, state: "disconnected" };
  }
}
