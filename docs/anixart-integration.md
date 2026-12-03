# AnixART integration

The app has two separate AnixART integrations: the public desktop website at https://anixart.site/ for catalog/playback, and a native Windows/Android mobile-account adapter using the API host recovered from the user-supplied APK.

## Supported capabilities

- Public website search.
- Public title cards and details (title, poster, synopsis, year, genres where present).
- Full season, episode, and voice catalog fetched directly by the local server from the public CVH playlist API.
- Local interface display of seasons and expandable episode rows with voice names and types.
- Watch-progress events through the existing browser extension. The extension is not required for catalog search, title details, seasons, episodes, or voices.
- Opening the original website page.
- Resolving a selected voice's CVH video metadata on demand.
- Playing CVH MP4 sources in the app's HTML5 video player through a local byte-range-aware proxy.

The local server reads the public player metadata attributes data-title-id, data-publisher-id, and optional data-aggregator from the title page, then requests the corresponding playlist from plapi.cdnvideohub.com. Each voice row receives a temporary local playback route based on its CVH video id. When playback starts, the server requests /player/sv/video/<vkId>, selects the highest available MP4 source, and proxies the media bytes with Range/Content-Range support and the required player Referer. Signed CDN URLs are not sent to the browser or persisted.

The proxy currently targets CVH MP4 variants. If a title only exposes HLS/DASH and no MP4 source, playback returns a clear error rather than showing a broken player.

## Mobile account integration

The native Windows and Android runtimes use the Anixart mobile API host `https://api-s.anixsekai.com/`, restored from the user-supplied APK (version code `50160248`). The account adapter implements:

- Sign-in via `auth/signIn` using form-encoded login/password.
- Session validation via `profile/info`.
- Secure session persistence through Windows Credential Manager or Android Keystore. The password is never persisted.
- Paginated retrieval of all five personal bookmark lists through `profile/list/all/{status}/{page}`.
- Local-first normalization of title metadata, Anixart IDs, list statuses, available personal vote, and favorite state.
- Preview and explicit import into the local library. Missing progress/score/favorite values remain unknown and do not overwrite existing provider data.

The mobile API is not a published third-party API contract. Its request format and version requirements may change when the official app is updated. The implementation is isolated behind a provider adapter and a strict HTTPS host allowlist.

### Current account limitations

- Remote status changes and rating writes are not implemented. The recovered mobile account branch explicitly left remote writes disabled.
- Episode progress is not imported as a confirmed numeric value and is not written.
- Browser/local web mode does not register the native Anixart account adapter. Direct account access is available only in native Windows Tauri and Android Capacitor runtimes.
- Public website catalog/playback and browser-extension watch events remain separate from mobile account synchronization.

## Data safety and stability

- The catalog adapter reads public website HTML and the public CVH playlist endpoint. The account adapter separately calls the mobile API host over HTTPS.
- CVH video ids are used only in temporary local playback routes and are not stored in the local library. Signed CDN stream URLs remain server-side and are not exposed to the browser UI.
- Passwords and cookies are not persisted. The mobile API session token is stored only in Windows Credential Manager or Android Keystore and is never included in library exports or cross-device sync.
- Watch progress remains a separate AnixART source entry and still uses the existing browser extension.
- Website markup and the CVH playlist response are not a stable third-party API contract and may change without notice.

Reference: https://anixart.site/7004-magicheskaja-bitva-2.html
