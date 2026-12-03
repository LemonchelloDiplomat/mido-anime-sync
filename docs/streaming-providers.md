# Streaming provider integrations

Catalog providers (MAL, AniList, Shikimori) and streaming websites (YummyAnime, AnimeGO, AnixART) are separate integration families. The account-connections screen uses the same row layout for all six services, but only displays actions that have a working implementation.

## App architecture

- `src/services/streaming-provider.ts` defines provider-neutral catalog/account contracts.
- `src/services/yummyanime.ts`, `animego.ts`, and `anixart.ts` implement catalog clients.
- Local-server routes proxy website requests and keep account tokens away from browser UI.
- The Streaming catalogs panel is integrated into the app search screen.
- Streaming progress is mapped to the existing source-entry model using the provider's `ServiceId`. It does not overwrite MAL, AniList, Shikimori, or local entries.
- Exact shared external IDs may reconcile imported account records with the existing library. Title-only and ambiguous matches remain separate.
- Signed media URLs, iframe URLs, player tokens, cookies, and other transient playback secrets are not stored.

## Current provider capabilities

| Provider | Search/details | Episodes/voices | Account lists | Remote writes | Watch progress |
| --- | --- | --- | --- | --- | --- |
| YummyAnime | Yes | Yes | Import supported via API | Status-list mapping and favorite add | Account progress not currently confirmed |
| AnimeGO | Public website pages | Public episode metadata and dubbing labels | No verified account API | Not available | Browser extension events only |
| AnixART | Public website pages | Full seasons, episodes, voice variants, and CVH MP4 playback through local proxy | Native mobile API sign-in and list import | Not implemented | Browser extension events; mobile account progress not yet normalized |

## YummyAnime

Official API documentation: https://api.yani.tv/. The API requires an application token and is documented as personal-use only unless commercial permission is obtained. The app stores the user's Bearer token in the encrypted local server token store. Passwords are not persisted. The current integration imports lists and writes explicitly mapped status lists and favorite additions. Watched-episode progress is not currently confirmed by live account responses and must not be shown as synchronized.

## AnimeGO

No authoritative public account API has been verified. The adapter reads public site HTML and the page's episode metadata response. The browser extension can capture viewing events from supported pages, but this is not account-list import or remote synchronization. Website markup may change without notice.

## AnixART

The public desktop website at https://anixart.site/ provides catalog and playback. Native Windows/Android runtimes additionally restore the mobile account adapter recovered from the user-supplied APK (API host https://api-s.anixsekai.com/, version code 50160248). It supports sign-in, secure session restoration, fetching all five personal bookmark lists, and explicit import of list statuses and available personal votes into the local library. Passwords are not persisted; session tokens use OS-backed secure storage.

This is an undocumented mobile protocol, not an official third-party API contract, and may change with app updates. Remote status/rating writes and episode-progress sync are not implemented. Browser-local mode does not register the native account adapter.

## Safety and data-integrity requirements

- Never silently merge based on fuzzy title matching.
- Never overwrite another provider's source entry.
- Keep provider-specific errors isolated from local library and other integrations.
- Make remote writes explicit and separately confirmed.
- Do not store passwords or transient playback secrets.
- Never label a catalog scraper or browser event bridge as account API synchronization.
