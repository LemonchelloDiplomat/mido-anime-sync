# Local sync verification runbook

This is the manual acceptance pass after CI. Use the existing Mido library and authenticated provider accounts. Do not reset, migrate, clear, recreate, or replace the user's IndexedDB.

## 1. Prepare safely

1. Close other Mido instances.
2. In Mido, create a normal export backup of the current library and store it outside the application data directory. Do not restore it unless recovery is actually needed.
3. Record the current library title count and a few known entries with their status, progress, personal score, favorite state, and provider IDs.
4. Update the working tree to the verified PR branch:
   ```powershell
   git fetch origin
   git switch feature/ui-8-anime-cards-details-localization
   git pull --ff-only origin feature/ui-8-anime-cards-details-localization
   npm ci
   npm test
   npm run typecheck
   npm run build
   npm run tauri:dev
   ```
5. Confirm the original library loads with the same entries and counts before performing any provider operation.

## 2. Supported account-field matrix

Only test fields the current adapters actually support. A green HTTP response alone is not success; refresh the provider list and confirm the saved value.

| Provider | Read/import | Write/export | Do not test as writable |
|---|---|---|---|
| MyAnimeList | Status, episodes, score | Status, episodes, score | Favorite |
| AniList | Status, episodes, score, favorite | Status, episodes, score, favorite | None of these fields |
| Shikimori | Status, episodes, score | Status, episodes, score | Favorite |
| AnimeGO | Status, episodes, score | Status, episodes, score | Favorite |
| YummyAnime | Status, episodes, score, favorite | Status, favorite | Episodes and score |
| Anixart | List status, personal score, favorite | No account-list writes | Status, progress, score, favorite |

Notes:
- MAL and Shikimori scores use a 10-point provider scale. AniList score format is account-configured. Anixart personal score is 5-point.
- YummyAnime status writes require an explicit matching provider list. A status without a matching list must fail visibly.
- Anixart account import is read-only. Playback/last-view metadata is not treated as confirmed episode progress.
- Provider limitations are deliberate and must not be bypassed by guessed API routes or status mappings.

## 3. Per-provider round-trip

For each provider with write support:

1. Pick one existing title that already has the correct provider external ID. Do not use a title with uncertain identity matching.
2. Record its current provider status, progress, score and favorite where supported.
3. Change exactly one supported field in Mido to a harmless test value.
4. Wait for the write operation to finish. Confirm its journal entry reports a completed write.
5. Refresh/re-fetch the account list from the provider. Confirm the provider now returns the exact expected value.
6. Change that same field on the provider website/app, then refresh the provider list in Mido.
7. Confirm the local library reflects the provider-side edit without creating a duplicate title or losing other fields.
8. Restart Mido and confirm the final state and provider IDs remain intact.

Recommended first pass:
- MAL: status, then progress, then score.
- AniList: status, progress, score, favorite.
- Shikimori: status, progress, score.
- AnimeGO: status, progress, score.
- YummyAnime: status and favorite only.
- Anixart: import/read-only validation only.

Use one field at a time so a failed round-trip has an identifiable cause.

## 4. Queue and recovery checks

After basic round-trips succeed:

1. With a supported write queued, temporarily disconnect the network before the operation can complete.
2. Confirm the operation remains pending/retryable and the local value is not discarded.
3. Restore the network and wait for the queue runner.
4. Re-fetch the provider account list and confirm the remote value.
5. Restart Mido with no pending writes and confirm the queue/session recovery does not duplicate operations or roll back the library.

Do not use remote deletion as the first queue test. Test deletion only after normal writes and read-back verification pass, and only for providers whose capability matrix explicitly enables list deletion. YummyAnime and Anixart remote deletion are not supported.

## 5. Import, export and recovery checks

1. Re-import one provider snapshot without changing the user's library first. Confirm exact external IDs match existing canonical records rather than creating duplicates.
2. Export a fresh snapshot.
3. Validate that the export contains the canonical anime record, provider IDs, provider source entries, personal fields, and supported metadata.
4. Restore only into an isolated test profile/database if a restore round-trip is required. Never use the user's active library as a destructive restore-test target.
5. Confirm a restored test snapshot preserves provider entries, sync journal and pending-operation safety semantics.

## 6. Acceptance criteria

- The initial library count and existing records are unchanged unless an intentional user edit/import occurred.
- Exact provider IDs map to the same canonical Mido title; no duplicate is created for a known identity.
- Supported local edits reach the provider and are confirmed by a fresh provider read.
- Supported provider-side edits return to the local library.
- Unsupported fields remain unchanged and are not falsely reported as synchronized.
- Partial/failed writes do not advance a successful sync baseline.
- Offline operations recover without loss or duplicate execution.
- Restart, export and test-database restore preserve user data and provider identity.

Record each result as PASS, FAIL, or BLOCKED with provider, title ID, field, operation/journal ID, and the provider read-back value. Redact tokens, cookies and account credentials from any logs or screenshots.
