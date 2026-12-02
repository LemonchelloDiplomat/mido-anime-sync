# Unified External ID Resolver

## Identity resolution

Streaming-account imports and generic snapshot import previews use `src/core/external-id-resolver.ts`.

Resolution is intentionally conservative:

- Match only on exact IDs from the same provider namespace.
- Multiple local targets are reported as ambiguous and are never auto-selected.
- A shared ID combined with a conflicting ID from another shared namespace is sent to review.
- Titles, years, formats and episode counts are not identity keys in the resolver.
- Episode-count differences do not block a confirmed external-ID match.
- A manually confirmed target can be supplied through `confirmedTargetId`.
- Newly discovered IDs are added only when the target does not already have an ID for that provider.

This prevents an AnimeGO-only record and an Anixart-only record from being merged merely because their titles look alike. They become linkable after a trusted shared ID (for example MAL or AniList) is established, or after a user explicitly confirms the target.

## Metadata enrichment is a separate phase

`src/services/anime-metadata-enrichment.ts` performs read-only provider searches and returns candidate IDs with evidence. It does not write to the library.

The built-in lookup adapters search AniList, MyAnimeList's public catalogue through Jikan, and Shikimori's public catalogue. These are public catalogue lookups only: no account credentials or watch-list data are accessed. Additional platform-specific providers can implement `AnimeMetadataLookupProvider` and be passed to `discoverExternalIdEnrichment`.

The library UI exposes this as **Open Diff Preview**. Select a local record, run discovery, compare candidate titles/year/format/episode totals and the MAL/AniList/Shikimori IDs side by side, then explicitly confirm one candidate. Search results are read-only until confirmation. The approved candidate is revalidated and saved through the repository metadata update path; local record IDs and personal list entries remain unchanged.

Candidate checks:
- Exact normalized title or synonym is required.
- If both records have a year, it must match.
- If both records have a known format, it must match.
- Any conflicting already-known provider ID rejects the candidate.
- Episode totals are deliberately ignored because sites may count split shorts or alternate cuts differently.

A candidate with exact title, year and format receives score 100, but still requires explicit approval. Apply it with `applyApprovedMetadataEnrichment`. Existing external IDs are never overwritten.

## Important limitation

The resolver cannot infer missing IDs by itself. Metadata enrichment must first discover a trusted provider record. If two services expose no shared ID and title search returns ambiguous candidates, the records remain separate until the user confirms a link.
