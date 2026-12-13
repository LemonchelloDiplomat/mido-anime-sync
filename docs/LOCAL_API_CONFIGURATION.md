# Local API configuration

Mido reads `.env.local` from the repository root when the local Node API starts. Restart the local API (or restart `npm run tauri:dev`) after editing this file. Values already supplied by the parent process take precedence over values in `.env.local`.

1. Copy `.env.example` to `.env.local` in the repository root.
2. Fill only the credentials needed for the services you want to connect.
3. Restart the local API/application.
4. Open `http://127.0.0.1:3001/api/integrations/status` locally to verify configuration. The endpoint reports boolean configuration/connection state only; it never returns secrets or tokens.

## Provider requirements

| Provider | Public metadata lookup | Account connection / private lists |
| --- | --- | --- |
| AniList | No key required. Public GraphQL media search works without authentication. | `ANILIST_CLIENT_ID` and `ANILIST_CLIENT_SECRET` from [AniList developer settings](https://anilist.co/settings/developer). |
| MyAnimeList | Mido's current metadata lookup uses the public Tenrai catalogue endpoint; it does not use MAL OAuth credentials. | `MAL_CLIENT_ID` from [MAL API configuration](https://myanimelist.net/apiconfig). `MAL_CLIENT_SECRET` is optional for an app registered as type `other`; provide it if your registered app requires it. |
| Shikimori | Public catalogue search does not require OAuth. Mido sends a descriptive `SHIKIMORI_USER_AGENT`. | `SHIKIMORI_CLIENT_ID` and `SHIKIMORI_CLIENT_SECRET` from [Shikimori OAuth applications](https://shikimori.io/oauth/applications). |
| YummyAnime | Requires `YUMMY_APPLICATION_TOKEN`. Open [YummyAnime API documentation](https://api.yani.tv/swagger), expand **Applications**, and create a personal-use application. Copy its application token (`X-Application`). This is an application token, not your YummyAnime account password or the user access token returned by login. | The same application token is required before account login and list retrieval. |

## Example

```dotenv
MAL_CLIENT_ID=
MAL_CLIENT_SECRET=
ANILIST_CLIENT_ID=
ANILIST_CLIENT_SECRET=
SHIKIMORI_CLIENT_ID=
SHIKIMORI_CLIENT_SECRET=
SHIKIMORI_USER_AGENT=mido-anime-sync/0.5.0
YUMMY_APPLICATION_TOKEN=
PORT=3001
HOST=127.0.0.1
```

Do not commit `.env.local`, paste credentials into issues or chat, or share the encrypted `.local-data` token store. The repository's `.gitignore` should keep local credentials out of Git.

## Troubleshooting

- If the status endpoint reports a provider as unconfigured, check the variable spelling and confirm `.env.local` is in the repository root, not inside `src` or `server`.
- If `configuration.envFileLoaded` is false, the server did not find `.env.local`.
- If the server listens on the wrong port, check `PORT` and confirm the process was restarted after editing the file.
- AniList metadata lookup failures mentioning `isAdultSpoiler` indicate an outdated client build. The current schema uses `isMediaSpoiler` and `isAdult`.
- Shikimori catalogue lookup uses `https://shikimori.io/api/animes`. The old `shikimori.one` domain is not required for this lookup. Public search does not require OAuth credentials. If the site cannot be opened in the user's browser, test `https://shikimori.io` separately; if it is also unreachable, Mido should treat Shikimori as unavailable and continue with other catalogues. Failures should retain the original HTTP/network error, including status and a bounded response preview.
- A configured OAuth client is not the same as a connected user account. After adding the relevant client credentials, use the provider's Connect action in Mido and complete the browser authorization.
