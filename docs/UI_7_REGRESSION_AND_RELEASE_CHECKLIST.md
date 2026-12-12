# UI-7 Regression and Release Validation

## Scope

UI-7 closes the interface migration with regression coverage and release checks. It must not change the user's IndexedDB schema, library records, provider adapters, sync orchestration, import semantics, or credentials.

## Automated regression coverage

- Workspace navigation is centralized in `src/core/app-navigation.ts`.
- `tests/app-navigation.test.ts` verifies all eight workspace routes, the Home fallback, and deterministic active-page precedence if stale flags overlap.
- Existing provider, repository, import, restore, duplicate-review, sync recovery, browser extension, runtime bootstrap, and storage suites remain part of `npm test`.
- The data-management screen disables file and backup actions while a local-library cleanup is in progress.
- Collapsed sidebar actions retain accessible names, title hints, active-page semantics, and visible keyboard focus.
- File-picker controls receive a visible focus indicator.

## Required CI checks

The pull-request workflow must pass:

1. `npm ci`
2. `npm test`
3. `npm run typecheck`
4. `npm run check:extension`
5. `npm run check:server`
6. `npm run build`
7. Windows `cargo check --manifest-path src-tauri/Cargo.toml`\n8. Windows `npm run tauri:build` with NSIS installed, producing the configured NSIS installer\n9. Upload the NSIS installer as the `mido-windows-nsis-installer` CI artifact (7-day retention)

## Manual release smoke checklist

These checks require the user's actual Windows installation, existing IndexedDB library, and authenticated provider sessions. CI cannot safely impersonate those accounts or inspect/modify the user's local data.

- [ ] Launch the Windows Tauri app against the existing library; verify title count and sample personal progress/ratings.
- [ ] Navigate through Home, Library, Catalog, Sync Center, Connections, Sync History, Data Management, and Settings. Verify the active navigation state and browser back/close behavior where applicable.
- [ ] Open the app offline. Confirm the local library remains readable and queued local changes are not lost.
- [ ] For each connected provider (MAL, AniList, Shikimori, AnimeGO, YummyAnime, Anixart), inspect connection state and perform only a safe read/list refresh. Do not force writes as a release smoke test.
- [ ] Export a JSON backup. Confirm the file is created and has a non-zero size.
- [ ] Import a test JSON or MAL XML file and inspect the preview. Cancel it; confirm the existing library count and records remain unchanged.
- [ ] Open restore preview from a known backup and cancel before applying it. Confirm no data replacement occurred.
- [ ] At a narrow browser width (360 px or greater), verify no horizontal page overflow, navigation labels are exposed to assistive technology, and all controls remain keyboard reachable. The native Tauri window currently enforces a 960 px minimum width in `src-tauri/tauri.conf.json`; verify the desktop layout at that supported minimum.
- [ ] Verify that cleanup is disabled while sync/import/restore/export is active. Do not execute full-library deletion as a release smoke test.

## Release gate

Automated CI success is necessary but not sufficient for a production release. The manual checklist above must be completed against the user's real Windows app and existing data before declaring a production release. No real provider credentials or personal library data are included in CI.
