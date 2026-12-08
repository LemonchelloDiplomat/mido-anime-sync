# Streaming provider integrations

Catalog providers (MAL, AniList, Shikimori) and streaming websites (YummyAnime, AnimeGO) are separate integration families. Anixart is supported as a native mobile-account import provider, not as a website catalog.

## App architecture

- `src/services/streaming-provider.ts` defines provider-neutral catalog/account contracts.
- `src/services/yummyanime.ts` and `animego.ts` implement streaming catalog clients. Anixart account access is isolated in `anixart-mobile-api.ts`.
- Local-server routes proxy website requests and keep account tokens away from browser UI.
- The Streaming catalogs panel is integrated into the app search screen.
- Streaming progress is mapped to the existing source-entry model using the provider's `ServiceId`. It does not overwrite MAL, AniList, Shikimori, or local entries.
- Exact shared external IDs may reconcile imported account records with the existing library. Title-only and ambiguous matches remain separate.
- Signed media URLs, iframe URLs, player tokens, cookies, and other transient playback secrets are not stored.

## Current provider capabilities

| Provider | Search/details | Episodes/voices | Account lists | Remote writes | Watch progress |
| --- | --- | --- | --- | --- | --- |
| YummyAnime | Yes | Yes | Account list import via API | Explicit status-list mapping and favorite write | List progress and score read; playback history is separate |
| AnimeGO | Yes | Yes | Authenticated account list import | Status, episode progress, score and delete operations are implemented in the account manager; verify each write with read-back | Account progress read/write in episodes |
| Anixart account | No website catalog | No | Native mobile API sign-in and list import | Status, score, favorite and delete writes are not implemented | Not imported as confirmed progress |

## YummyAnime

Official API documentation: https://api.yani.tv/. The API requires an application token and is documented as personal-use only unless commercial permission is obtained. The app stores the user's Bearer token in the encrypted local server token store. Passwords are not persisted. The current integration imports list status, list progress, score and favorite state where supplied. It writes explicitly mapped status lists and favorite changes. Score writes are not implemented. List progress must not be conflated with playback position.

## AnimeGO

The current account manager uses an authenticated website session and local server routes for account list reads and explicit status, progress, score and delete operations. This is not a documented public API contract. Writes require successful provider response and read-back verification. The account integration remains subject to site markup/protocol changes and provider terms.

## AnixART

Native Windows/Android runtimes use the mobile account adapter recovered from the user-supplied APK (API host https://api-s.anixsekai.com/, version code 50160248). The legacy public website scraper, CVH catalog/playback proxy and browser-extension website bridge have been removed. It supports sign-in, secure session restoration, fetching all five personal bookmark lists, and explicit import of list statuses and available personal votes into the local library. Passwords are not persisted; session tokens use OS-backed secure storage.

This is an undocumented mobile protocol, not an official third-party API contract, and may change with app updates. Remote status/rating/favorite writes and confirmed episode-progress synchronization are not implemented. Browser-local mode does not register the native account adapter.

## Safety and data-integrity requirements

- Never silently merge based on fuzzy title matching.
- Never overwrite another provider's source entry.
- Keep provider-specific errors isolated from local library and other integrations.
- Make remote writes explicit and separately confirmed.
- Do not store passwords or transient playback secrets.
- Never label a catalog scraper or browser event bridge as account API synchronization.


## Canonical capability source

`src/core/adapter-capabilities-v2.ts` is the canonical per-provider/per-field capability registry for all six external services. Each field declares read, write, import and export separately, including score scale and progress unit where known. The older `src/core/provider-capabilities.ts` module is only a backward-compatible projection for the existing MAL/AniList/Shikimori sync UI. The unused `streaming-tracker-registry.ts` has been removed after confirming it had no runtime imports or call sites; streaming account lifecycle and writes are owned by `StreamingAccountManager`.
