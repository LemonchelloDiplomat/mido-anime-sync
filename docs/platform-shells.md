# Windows and Android platform shells

## Confirmed architecture

- Windows desktop: Tauri 2 + Microsoft WebView2.
- Android: Capacitor 8 + Android WebView.
- Local library remains offline-first and remains the source of truth.
- Account session secrets are isolated from library data and are never synced between devices.

## Implemented in this stage

### Windows / Tauri

- Tauri 2 application configuration and Rust entry point.
- Windows Credential Manager-backed secure secret commands through the Rust `keyring` crate.
- Secret values are base64 chunked before being written to Credential Manager, so session payloads are not limited to one small credential blob. The manifest is switched only after all new chunks are written.
- Native HTTP command uses `reqwest`, binds the requested provider ID to its own HTTPS host allowlist (AnimeGO and its subdomains; Anixart only at the APK-derived `api-s.anixsekai.com` host), restricts methods and headers, caps request/response sizes, and only follows same-host redirects.
- Response headers are allowlisted; `Set-Cookie` is never returned to the web UI.

### Android / Capacitor

- Capacitor app configuration with native `CapacitorHttp` enabled.
- Platform adapter contracts for native HTTP and secure storage.
- Android secure storage is wired to the injected `@capnative/capacitor-secure-storage` plugin interface, which uses Android Keystore-backed AES-GCM storage and has no web fallback.
- Native HTTP is wired to the Capacitor native HTTP plugin interface, with the same provider-to-host checks enforced in the TypeScript adapter. Anixart requests are limited to `api-s.anixsekai.com`; old website/mirror domains remain blocked.

## First-time setup

Run from the repository root:

```powershell
npm run setup:platforms
```

The setup script installs:
- `@capacitor/core@^8`
- `@capacitor/android@^8`
- `@capnative/capacitor-secure-storage@^8`
- `@capacitor/cli@^8`
- `@tauri-apps/cli@^2`

It then creates the Android project with `npx cap add android`. The command updates `package.json` and `package-lock.json` locally.

Windows prerequisites:
- Rust stable MSVC toolchain.
- Microsoft C++ Build Tools with Desktop development with C++.
- Microsoft Edge WebView2 Runtime.

Android prerequisites:
- Android Studio.
- Android SDK / platform tools.
- JDK supported by the installed Android Gradle Plugin.

## Commands after setup

```powershell
npm run tauri:dev
npm run tauri:build
npm run cap:sync
npm run cap:open:android
```

## Data migration warning

Tauri WebView2 and Android WebView have separate application storage origins/profiles. The current browser IndexedDB library will not automatically appear inside the packaged Tauri or Capacitor app. Before asking users to switch to a native build, implement and test a one-time, non-destructive library migration from the browser build, preserving IDs, sync baselines, operation history, and schema versions.

## Important integration gap

The existing application still has a Node.js local API server (`server/index.mjs`) used by several existing integrations. Tauri's development command starts it through `npm run dev`, but a production Tauri bundle does not yet package or supervise that Node process. Android also cannot run the Node server as-is. Do not treat the native shells as feature-complete until the local API responsibilities have been moved into native commands or a properly packaged sidecar and the existing integrations have regression coverage.

The native adapters are composed by `src/services/platform/streaming-runtime.ts` into one shared runtime: `StreamingAccountManager`, `StreamingHttpClient`, and `StreamingRequestQueue`. Windows uses Tauri invoke + Credential Manager + native reqwest; Android uses the injected Capacitor secure-storage plugin + Capacitor native HTTP. The Anixart mobile adapter is registered by default in native runtimes and currently supports sign-in, token validation, and diagnostic list preview only. Its route/host evidence comes from an inspected APK; live response behavior and permission for third-party use still require verification. Native builds and device-level storage/network behavior must be tested on Windows and Android.

## Windows production Node.js sidecar and account data

The Windows production bundle prepares a pinned Node.js 22.23.5 x64 runtime and
copies the local API modules plus the AniList OAuth callback page into Tauri
resources. The preparation script verifies the runtime against the SHA-256
checksum published in the official Node.js release manifest.

In a packaged Windows build, Tauri starts the API process itself. It binds only
to `127.0.0.1:3001`, waits for an authenticated `/api/health` response, writes
stdout/stderr to the per-user application data folder, and terminates the child
process when the application exits. If startup fails, the local library remains
available; account API features are unavailable until the server starts.

Server token files and logs live under Tauri's per-user local application data
directory, not under Program Files or the bundled resources. The AES-256-GCM
data-encryption key is held in Windows Credential Manager and passed to the
Node.js child process only through its environment. The packaged server refuses
to create a plaintext-file fallback key. Optional user-managed OAuth settings
may be placed in the `config/.env.local` file under that same application data
directory. Developer `.env.local` files are not bundled.

This sidecar does not migrate browser IndexedDB library data. The local anime
library remains in its existing WebView storage and must be handled by the
separate non-destructive WebView data migration before users switch profiles.

## Branded Windows installer

The Windows bundle is a single NSIS `.exe` installer. It uses an original
anime-inspired Japanese night-scene sidebar illustration, the existing Windows
application icon, and the native NSIS installation progress page. The source
artwork is committed as PNG; a Windows PowerShell preparation step converts it
to the 164 × 314 BMP required by the NSIS welcome and finish pages.

The installer offers English and Russian language selection and installs for
the current Windows user by default, without requiring administrator privileges.
The standard Tauri NSIS wizard provides the installation-directory page and
Start Menu folder page. Its finish page includes the desktop-shortcut checkbox
and the launch-after-install checkbox. The app and Node.js sidecar are packaged
together in the same EXE. User data remains outside the installation directory
under the per-user application data location.
