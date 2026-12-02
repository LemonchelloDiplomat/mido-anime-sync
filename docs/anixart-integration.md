# Anixart mobile-account integration

The legacy `anixart.site` website scraper, catalog client, and CVH playback bridge have been retired. They were not connected to the Anixart mobile account and must not be described as account synchronization.

## Preserved functionality

- Import of the user's own official Anixart CSV/TXT bookmark export through `src/services/anixart-export-import.ts`.
- Exact release-ID extraction when the export contains a release URL or ID.
- Separate Anixart source entries in the local library; imports do not overwrite other provider records.

## APK-derived mobile API foundation

The uploaded Android APK was inspected locally. The following values are directly present in its DEX resources:

- API base URL: `https://api-s.anixsekai.com/`.
- `config/urls` endpoint and a URL-list reference at `https://anixhelper.github.io/pages/urls.json`.
- Client build/version code: `50160248`.
- Account and list routes including `auth/signIn`, `profile/info`, `profile/list/all/{status}/{page}`, `profile/list/add/{status}/{r_id}`, and `profile/list/delete/{status}/{r_id}`.
- Episode routes including `episode/{releaseId}`, `episode/{releaseId}/{typeId}`, `episode/watch/{releaseId}/{sourceId}/{position}`, and `episode/unwatch/{releaseId}/{sourceId}/{position}`.
- Favorite and rating routes including `favorite/all/{page}`, `favorite/add/{r_id}`, `favorite/delete/{r_id}`, `release/vote/add/{r_id}/{vote}`, and `release/vote/delete/{r_id}`.
- Search route `search/releases/{page}`.

These APK strings confirm that the routes are used by the mobile client, but strings alone do not prove each request's HTTP method, payload, response schema, or authorization behavior.

## Implemented native account foundation

- `src/services/anixart-mobile-api.ts` contains the mobile API client and account adapter.
- Windows uses the existing Tauri `reqwest` transport; Android uses Capacitor native HTTP.
- The native allowlist permits only HTTPS requests to `api-s.anixsekai.com` for Anixart. The retired `anixart.site` host remains blocked.
- Sign-in sends login/password as a form request. The password is not included in the saved session payload.
- The returned token and profile ID are saved through the existing secure session vault: Windows Credential Manager or Android secure storage.
- Session restoration checks `profile/info`. Temporary network errors do not clear a stored token; API/HTTP authentication failures mark it invalid.
- The account panel can connect an account and fetch a diagnostic preview of list statuses 1–5 with pagination.
- The adapter treats `total_page_count` as a zero-based last-page index. The user's live response for status 3 reported `total_count: 584` and `total_page_count: 23`, so pages 0 through 23 must be fetched. This corrects the previous off-by-one pagination bug.
- No remote write is enabled. Raw API list items are not yet imported into the local library.

The version code `50160248` is extracted from the APK. The current User-Agent string is a candidate supplied by external research and has not yet been verified against the APK's actual request construction. The suggested alternate hosts `anixsekai.com` and `anixart.app` are not allowlisted. The adapter currently uses only the APK's exact API host.

## Not yet implemented

1. Verify live sign-in and session restoration against a test account.
2. Normalize release IDs, names, statuses, scores, and favorites from the confirmed account-list response schema.
3. Map release IDs to the shared catalog and create an import preview with exact-match safeguards.
4. Read per-source episode progress and determine how Anixart selects source/type IDs.
5. Add and verify explicit writes for statuses, favorites, ratings, and episode progress.
6. Add deletion safeguards, diff preview, durable queue, conflict handling, and unified sync journal.

Do not treat the CSV/TXT importer or the diagnostic list preview as completed account synchronization.
