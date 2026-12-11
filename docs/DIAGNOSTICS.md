# Mido diagnostics and AnimeGO investigation

## Scope

This work adds a persistent diagnostics pipeline for the React/Tauri desktop app without coupling diagnostics storage to the personal anime library.

- Frontend events are written to a dedicated IndexedDB database: `mido-anime-sync-diagnostics`.
- In Tauri, the same sanitized events are forwarded to the native shell and appended to `app_log_dir/mido-diagnostics.jsonl`.
- Native Rust `log` records use the same JSON-lines file.
- Native log rotation keeps the active file plus three rotated files, with a 5 MiB threshold per file.
- The diagnostics screen reads both the browser journal and native files, filters by severity and text, expands event details, and exports a JSON report.
- Browser-only mode continues to work with IndexedDB if the Tauri bridge is absent.
- The diagnostics database is separate from the library and is not included in library backup/export.

## Privacy and limits

- Sensitive object keys such as authorization, cookies, tokens, passwords, credentials, CSRF values and API keys are redacted before persistence.
- Bearer values and common token query parameters are redacted from text.
- Event size is bounded; nested details and stack traces are truncated.
- The browser journal retains at most 2,000 events.
- The native log file rotates at 5 MiB and keeps three older files.
- Do not attach raw provider session exports or credential-store contents to diagnostic reports.

## AnimeGO audit findings

1. The Windows adapter invokes native Tauri commands directly. Tauri command failures can reject the JavaScript promise with a string rather than an `Error` instance.
2. The AnimeGO sync panel previously only displayed `cause.message` when `cause instanceof Error`. String rejections therefore fell back to the generic text “Не удалось синхронизировать AnimeGO”, hiding the actual native error.
3. The account panel automatically starts a sync after a connected session is restored, and repeats it on its five-minute schedule, when the app becomes visible, and after network restoration.
4. The native `animego_auth_status` command deliberately validates only the stored session structure. It does not probe AnimeGO over the network, to avoid background anti-bot challenges. A structurally present cookie session can therefore appear connected until the first real list request.
5. The native list fetcher previously collapsed reqwest transport errors into one generic connectivity message. It now preserves timeout / connection-DNS-TLS / request / response-body context and attaches the failing list stage. An HTTP 200 page without the authenticated account marker now reports response length and whether login/challenge markers were detected, without logging page HTML or cookies.

## Native DNS selection and AnimeGO diagnostics

- Native HTTP clients now use the resolver explicitly selected in Connections settings.
- System DNS is the safe default. It preserves Windows DNS filtering, including local DNS filters such as uBlockDNS.
- Cloudflare and Google are opt-in DNS-over-HTTPS choices for native HTTP requests.
- On Windows, WebView2 uses a loopback-only HTTP CONNECT proxy initialized before the first WebView2 environment is created. It resolves HTTPS destinations through the currently selected DNS provider, so WebView2 no longer depends on the Windows resolver when Cloudflare or Google is selected.
- The proxy is shared by Mido's WebView2 windows so their browser arguments remain identical and the existing WebView2 profile/cookie store is preserved. Ordinary browsers and other Windows applications continue to use their existing DNS configuration.
- The proxy passes encrypted TLS bytes through unchanged. It does not inspect credentials, rewrite URLs, disable certificate validation, or change Windows DNS.
- The proxy accepts only HTTPS CONNECT requests to DNS hostnames, rejects local hostnames and non-public destination IPs, and binds only to IPv4 loopback. Local Tauri IPC and loopback development endpoints bypass the proxy. The existing WebView2 profile and cookie store are preserved.
- DoH bootstrap hostnames are pinned to the provider's published IP addresses so resolving the DNS provider itself does not depend on the system resolver.
- Unspecified and loopback answers are rejected as unusable DNS results.
- AnimeGO transport failures are written directly to the native diagnostics journal with an operation ID, failure category, selected DNS provider, and safe host context. Nested transport causes are included without the request URL.

## What remains to close the live AnimeGO investigation

A source audit cannot inspect the user's Windows Credential Manager, live WebView2 cookies, DNS route, or current AnimeGO response. The next Windows runtime launch must be used to reproduce the automatic sync once and export the diagnostics report. That report will distinguish among an expired cookie session, network/DNS/TLS failure, HTTP authorization/rate-limit response, anti-bot challenge, and parser/markup drift. Do not clear credentials or re-authorize before capturing the first failing report.