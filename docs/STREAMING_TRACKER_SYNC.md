# Streaming account synchronization

> Historical implementation note. For the current audited state, see
> [TECHNICAL_AUDIT_IMPORT_EXPORT_SYNC.md](./TECHNICAL_AUDIT_IMPORT_EXPORT_SYNC.md),
> [ANIXART_INTEGRATION.md](./anixart-integration.md), and
> [DEVELOPMENT_ROADMAP.md](./DEVELOPMENT_ROADMAP.md).

## Current provider boundaries

| Provider | Current account path | Read | Writes | Important distinction |
| --- | --- | --- | --- | --- |
| YummyAnime | Local Node API + legacy tracker adapter | Lists and separate watch history | List membership/status and favorite; playback position endpoint is separate | List episode progress, watch-history episode number and playback position in seconds are different fields |
| AnimeGO | Native Windows WebView2 / local server account routes | Authenticated personal lists | Native write queue contains status, rating, progress and delete operations; confirm each operation against the current integration docs and live read-back | Not a public stable third-party API; WebView2 adapter is Windows-specific |
| Anixart | Native mobile API adapter in Tauri/Capacitor runtime | Login, session validation and five paginated lists | No confirmed account writes | Mobile API is recovered from APK and version-sensitive; progress is not a confirmed numeric value |

## Shared safety rules

- Exact provider IDs are the only automatic cross-record identity match.
- Fuzzy title matches are suggestions for user review, not automatic merges.
- Year, format and season conflicts must prevent unsafe merges.
- Missing remote rows are not deletions.
- Missing fields are unknown, not false, zero or null unless the provider explicitly supplies those values.
- Remote writes require a verified operation contract and read-back.
- A sync baseline advances only after successful writes and conflict resolution.
- Credentials and tokens stay in the trusted native/local-server secret store and never enter renderer state or library exports.

## Architecture status

The project currently has multiple overlapping registries and adapter contracts. The legacy `streaming-tracker-registry.ts` only provides YummyAnime account operations and intentionally marks AnimeGO/Anixart as unavailable through that legacy interface. Newer account integrations exist separately in `StreamingAccountManager` and native runtime composition. Do not use the legacy registry as the authoritative capability matrix.

The target architecture separates:
1. shared anime catalog metadata;
2. the user's personal library entries;
3. provider-owned account entries and sync baselines.

See `CATALOG_LIBRARY_ARCHITECTURE.md`. No storage migration has been performed.
