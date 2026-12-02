# YummyAnime integration

This branch adds a local-server adapter for the official YummyAnime API.


## Bidirectional library sync
- Unmatched remote titles can be manually linked to a local title after reviewing title/year/format suggestions. Suggestions never create a mapping automatically; duplicate YummyAnime IDs are rejected.

- The library sync preview matches titles only by a unique exact YummyAnime external ID. Title similarity suggestions are not applied automatically.
- Episode progress is read from the authenticated `/video/watch-history` endpoint and merged into the matching list row by exact YummyAnime anime ID. This reflects the site's player-driven episode history (including concrete video IDs) rather than assuming the list endpoint exposes a MAL-style watched-episode counter.
- It compares the local source entry, the last stored YummyAnime source entry (baseline), and the freshly fetched account list.
- Remote changes are written to the YummyAnime source entry and the library aggregate; local changes are sent to YummyAnime only after the user confirms the preview.
- Status, rating (1–10) and favorite can be written automatically. Progress received from YummyAnime can be applied locally when the provider reports it as known.
- A local progress change is not sent as an episode number: it requires a real video ID, duration and playback position. Such fields remain blocked in bulk sync and must be sent from the title's episode/voice selector.
- Conflicts are shown and excluded from automatic writes. Each field can be resolved explicitly by keeping the local value or accepting YummyAnime's value; stale previews are rejected, and each resolution is written to the sync journal. Local progress cannot be bulk-pushed without selecting a concrete episode and voice track. Missing remote rows never cause local deletion; unmatched remote rows are not auto-imported.
- Each applied sync writes a provider journal session and per-title operations. Failed/blocked operations remain visible in the sync journal.

## Setup

1. Create a personal-use developer application at https://yummyani.me/dev/applications.
2. Copy its public application token into `.env.local` as `YUMMY_APPLICATION_TOKEN`.
3. Restart the local API server.
4. Connect an account through `POST /api/yummyanime/login`. The password is used only for the login request and is never persisted. The returned Bearer token is stored in the existing AES-256-GCM encrypted local token file.

The API owner documents the API as personal-use only. Commercial use requires permission from YummyAnime. Do not publish the application token or use this integration in a hosted multi-user service without authorization.

## Local API routes

| Route | Purpose |
| --- | --- |
| `GET /api/yummyanime/status` | Application configuration and connection status, without returning tokens |
| `POST /api/yummyanime/login` | Login; returns an explicit hCaptcha challenge when the API responds with HTTP 420 |
| `POST /api/yummyanime/logout` | Revoke the remote session and clear the local token |
| `GET /api/yummyanime/search?q=...` | Public catalog search |
| `GET /api/yummyanime/anime/:id` | Title details plus episode/dubbing metadata |
| `GET /api/yummyanime/profile` | Current account profile |
| `GET /api/yummyanime/lists` | Read all available user lists |
| `GET /api/yummyanime/history` | Read account watch history |
| `POST /api/yummyanime/list` | Explicitly change a title's list |
| `POST /api/yummyanime/rating` | Set a 1–10 personal rating or remove it with `rating: null` |
| `POST /api/yummyanime/progress` | Explicitly update one episode's watch position |

## Data integrity and security

- The account Bearer token stays in the local server's encrypted token store. It is never returned by the status endpoint or sent to React state.
- The password is not stored.
- hCaptcha/HTTP 420 is surfaced to the client; the server does not retry a blocked login automatically.
- List import and watch-history import are separate from remote writes.
- The parser creates YummyAnime-owned identities and source entries. It does not overwrite MAL, AniList, Shikimori, or local entries.
- Anime matching must use exact external IDs. Title-only matches are suggestions, not automatic merges.
- Episode parsing keeps episode IDs, numbering and dubbing names only. It deliberately discards iframe/player URLs and does not resolve or persist media streams.
- Progress import is read-only. Remote list/progress writes are separate explicit operations.
- Rating writes use the documented `/anime/{id}/rate` PUT/DELETE methods.
- Episode progress writes require a concrete `/anime/{id}/videos` `video_id` and its duration; the UI never fabricates a video ID or sends an episode count as a video ID.

## Provider support

| Capability | Status |
| --- | --- |
| Search | Implemented |
| Title details | Implemented |
| Episodes and dubbing labels | Implemented |
| Account connection | Implemented through local server; requires the user's application token |
| Personal-list read | Implemented |
| Watch-history read | Implemented |
| List write | Implemented as an explicit API operation |
| Personal rating write/remove | Implemented through `/anime/{id}/rate` PUT/DELETE |
| Watch-progress write | Implemented as an explicit API operation using concrete video IDs and durations |
| Captcha login | Challenge is detected and returned; interactive captcha UI remains a follow-up |

References:
- Official API documentation: https://api.yani.tv/
- Official YummyAnime Lampa plugin and anonymized API fixtures: https://github.com/yummyanime/yummy-lampa-plugin
- API client reference: https://github.com/IM1corp/YummyAPI
