# Anixart mobile-account integration

The legacy `anixart.site` website scraper and CVH playback bridge have been retired. They were not connected to the Anixart mobile account and must not be described as account synchronization.

## Preserved functionality

- Import of the user's own official Anixart CSV/TXT bookmark export through `src/services/anixart-export-import.ts`.
- Exact release-ID extraction when the export contains a release URL or ID.
- Separate Anixart source entries in the local library; imports do not overwrite other provider records.

The importer does not sign in to an account, call a mobile API, or perform remote writes.

## New integration direction

The new account integration is designed around direct HTTPS requests to the Anixart mobile API using the native transport:

- Windows: Rust `reqwest` through Tauri commands.
- Android: Capacitor native HTTP transport, with the same provider-specific host restrictions.
- Session material: device-local secure storage, never browser localStorage or library data.
- Account adapter: `src/services/anixart-account-adapter.ts`.

The mobile API host, authentication flow, request schemas, list endpoints, and write semantics must be established from a verified mobile-client/API contract before enabling requests. No guessed endpoint or mirror domain is allowed. The Anixart provider currently has no enabled account capabilities and the adapter is not registered.

## Planned account capabilities

1. Account connection and session validation.
2. Bookmark/list import with exact mobile release IDs.
3. Status, score, favorite, and episode-progress reads.
4. Explicit remote writes and deletion.
5. Diff preview, conflict handling, durable queue, and the unified sync journal.

Do not treat the CSV/TXT importer as live account sync.
