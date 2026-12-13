# Stage 4: six-provider synchronization verification

This document is the acceptance boundary for Stage 4. It describes account-list synchronization, not catalog metadata enrichment or playback streaming.

## Canonical capability matrix

The source of truth is `src/core/adapter-capabilities-v2.ts`. A capability is enabled only when the current adapter implements it. `read/write` refer to provider account data; `import/export` refer to direction relative to Mido.

| Provider | Account list | Status | Episode progress | Personal score | Favorite | Remote write boundary |
| --- | --- | --- | --- | --- | --- | --- |
| MyAnimeList | Read/write | Read/write | Read/write | Read/write, 1–10 | Unsupported | Create/update/delete supported; file import/export supported |
| AniList | Read/write | Read/write | Read/write | Read/write, account-configured scale | Read/write | Create/update/delete supported; file import/export supported |
| Shikimori | Read/write | Read/write | Read/write | Read/write, 1–10 | Unsupported | Create/update/delete supported; no file import/export adapter |
| AnimeGO | Read/write | Read/write | Read/write | Read/write, 1–10 | Unsupported | Native authenticated Windows WebView session; each write must be confirmed by provider read-back |
| YummyAnime | Read/write | Read/write | Read-only | Read-only, 1–10 | Read/write | Status and favorite writes are followed by a fresh account-list read-back; no episode-count or personal-score write |
| Anixart | Read-only | Read-only | Not supported as confirmed progress | Read-only, 1–5 | Read-only | Native account list import only; no remote mutations |

### Important field distinctions

- YummyAnime's account-list `progress` is the watched-episode count. Its separate video playback-position endpoint is not the same field and must not be used to claim episode-count synchronization.
- AnimeGO's episode progress write uses the authenticated site's observed episode-watched operation. The adapter verifies the account, title, translation, every mutation response, and the complete episode state after writing. This is a site interaction, not a documented public API.
- AnimeGO currently exposes a list-fetch timestamp, not a reliable per-entry modification timestamp. The fetch time must not be mistaken for the time of the user's remote edit. A local edit provably newer than the fetched snapshot can be sent; otherwise, if both sides changed since the baseline, the result remains ambiguous and is not overwritten by guesswork.
- Anixart's last-view/playback metadata is not imported as confirmed episode progress.
- Unsupported fields are not translated into guesses. In particular, REWATCHING has no matching YummyAnime list and is not mapped to WATCHING.
- Provider scores remain provider-native values with their own scale and vote counts. They are not substituted for the user's personal score.

## Reconciliation rules

1. The local library is the primary user-facing record. Provider-owned source entries remain separate.
2. Only personal fields may be synchronized: status, episode progress, personal score and favorite, subject to the provider matrix above.
3. Catalog metadata is never edited by personal-list synchronization.
4. Missing, null or unknown provider values do not erase known values or become zero/false.
5. Exact external IDs are required for automatic matching. Title-only matches remain suggestions.
6. When both local and remote sides changed a field since the stored baseline, the newer valid timestamp wins. Equal or invalid timestamps remain explicitly ambiguous rather than being guessed.
7. A baseline advances only after the relevant remote mutation has been confirmed. Partial writes must remain retryable.
8. Deletes are separate intents and must not be inferred from a missing row unless the provider's complete list snapshot has been fetched successfully.

## Verification checklist

### Automated

- [ ] All six capability records match the implemented adapters.
- [ ] First sync, one-sided edits, two-sided edits, timestamp ties and invalid timestamps are covered.
- [ ] Score normalization is provider-aware and does not create false updates.
- [ ] Null/omitted fields preserve previously known provider data.
- [ ] Provider-specific write operations validate input and verify the remote state where supported.
- [ ] Queue retries, interrupted-job recovery and deduplication are covered.
- [ ] TypeScript, unit tests, frontend build, server/extension checks and Windows Tauri installer pass on the same PR head.

### Real-account Windows smoke tests

Automated mocks cannot prove that an external site still accepts a request or that the user's session is valid. Before Stage 4 is marked complete, verify each supported operation against the user's connected account:

- MyAnimeList: import, status, progress, score, create and delete.
- AniList: import, status, progress, score, favorite, create and delete, using the account's configured score format.
- Shikimori: import, status, progress, score, create and delete; confirm favorite remains unsupported.
- AnimeGO: authenticated list read; status, progress, score writes with read-back; delete with absence verification.
- YummyAnime: list import; status and favorite writes with list read-back; confirm score and episode-count writes remain unavailable.
- Anixart: native sign-in, session restoration and import of all five lists; confirm no unsupported remote writes are offered.

Record provider name, operation, before/after values, confirmation result and sanitized error. Never include passwords, cookies, bearer tokens or session payloads.

## Completion rule

Stage 4 is complete only when the automated checklist passes on the same commit and the real-account smoke tests are recorded for the supported operations. A green CI run alone is not proof of live provider compatibility.
