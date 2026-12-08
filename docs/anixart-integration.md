# Anixart integration

Mido integrates Anixart through its native mobile-account API adapter only. The legacy public website scraper, desktop catalog mirror, Anixart-specific CVH playlist parser and local MP4 proxy, and browser-extension website playback bridge have been removed.

## Supported capabilities

- Native Windows Tauri and Android Capacitor account sign-in.
- Session validation through `profile/info`.
- Secure session persistence through Windows Credential Manager or Android Keystore. The password is never persisted.
- Paginated retrieval of all five personal bookmark lists through `profile/list/all/{status}/{page}`.
- Preview and explicit import of list statuses and available personal votes into the local library.
- CSV/TXT export import remains available through the separate file-import flow.

The native account adapter uses the HTTPS host `api-s.anixsekai.com`, restored from the user-supplied APK (version code `50160248`). The request format and version requirements are undocumented and may change when the official app is updated. Requests are isolated behind a provider adapter and a strict HTTPS host allowlist.

## Current account limitations

- Remote status changes, rating writes, favorite writes, and list deletion are not implemented.
- Episode progress is not imported as a confirmed numeric value and is not written.
- Browser/local web mode does not register the native Anixart account adapter. Direct account access is available only in native Windows Tauri and Android Capacitor runtimes.
- The removed public website scraper and Anixart-specific CVH playback proxy are not part of the supported integration.

## Data safety

- Passwords are used only for sign-in and are never persisted.
- The mobile API session token is stored only in OS-backed secure storage and is never included in library exports or cross-device sync.
- Missing progress, score, and favorite values remain unknown and do not overwrite existing provider data.
- Anixart account list rows remain separate provider source entries; CSV/TXT import remains independent from account authentication.
