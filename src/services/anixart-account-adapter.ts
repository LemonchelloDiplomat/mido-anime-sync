import type { StreamingAccountAdapter, StreamingAccountConnectResult } from "./streaming-account-manager.js";

/**
 * Account-only Anixart adapter boundary.
 * No endpoint is guessed: the mobile API host, authentication contract, and
 * list/write schemas must be verified before requests are enabled.
 */
export class AnixartMobileAccountAdapter implements StreamingAccountAdapter {
  readonly provider = "anixart" as const;

  async connect(_input: unknown): Promise<StreamingAccountConnectResult> {
    throw new Error("Anixart mobile API contract is not configured yet.");
  }

  async validateSession(_sessionPayload: string): Promise<boolean> {
    return false;
  }

  async disconnect(_sessionPayload: string | null): Promise<void> {
    // No session can exist until the mobile API authentication flow is implemented.
  }
}
