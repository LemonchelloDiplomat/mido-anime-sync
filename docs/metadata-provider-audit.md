# Metadata provider audit

Audit scope: metadata imported into the local anime identity, metadata lookup providers, score normalization, and Anixart API boundaries.

## Shared metadata merge

- Non-empty title variants are preferred; blank title values no longer erase populated titles.
- Title synonyms are unioned across sources.
- External IDs are merged per service; blank IDs do not overwrite known IDs.
- Genres, themes, demographics, tags, studios, producers, licensors, and staff are merged instead of replaced wholesale.
- Empty strings and `UNKNOWN` format values do not overwrite known metadata.
- Zero values for catalogue year, episode count, duration, season year, and average score are treated as unavailable where applicable.
- A zero average score is not shown as a real rating. Positive fallback scores are retained when another provider returns an empty or zero score.
- Personal list status, progress, rating, and favorite state remain separate from catalogue metadata.

## Provider coverage

| Provider | Current metadata coverage | Known limits |
| --- | --- | --- |
| MyAnimeList | Official account import plus the existing title lookup adapter. Titles, MAL ID, year, format, episodes, synopsis, poster, average score, genres, themes, demographics, studios, producers, licensors, source material, country, duration, age rating, season, dates, release status, banner/background when supplied by lookup data. | The title lookup adapter currently uses the existing Tenrai service, not the official MAL API. The account-list mapper does not provide the full staff/banner detail available from some catalog lookups. Staff is not currently mapped by the generic MAL lookup mapper. |
| AniList | GraphQL metadata and account import. Title variants, AniList/MAL IDs, year, format, episodes, synopsis, poster, banner, average/mean scores, genres, themes, demographics, tags, studios, staff, source material, country, season, dates, and release status. | AniList's adult flag is retained as provider metadata; it is not converted into a universal age-rating value. |
| Shikimori | Account import and title lookup. Title variants, Shikimori/MAL IDs, year, format, episodes, synopsis, poster, banner/background, average score, genres, themes, demographics, studios, licensors, source material, country, duration, age rating, season, dates, and release status. | Staff and producers are not currently mapped by the shared Shikimori account mapper. Do not claim these fields are available until the adapter requests and validates the provider's person-role payload. |
| AnimeGO | Account-list import plus server-side detail-page parsing. Title variants, AnimeGO ID, year, format, episodes, synopsis, poster, average score, genres, themes, studios, available author/director/screenplay/music credits, producers, source material, country, duration, season/year, age rating, and release status. | This is parsed from available page labels, not a documented public metadata API. Banner, background, tags, demographics, and licensors are not currently supplied by this parser. |
| YummyAnime | Account import and catalog detail lookup. Title variants, YummyAnime ID, available MAL/Shikimori IDs, year, format, episodes, synopsis, poster, banner/background, average score, genres, themes, demographics, tags, studios, staff, producers, licensors, source material, country, duration, age rating, season/dates, and release status. Staff is normalized from `staff` (or fallback `people`); companies are normalized from `producers` and `licensors` when present. | These credit fields are optional and depend on the detail payload. An omitted array stays unavailable; the adapter does not infer credits. Other remote IDs are only added when the API actually returns a recognized field. |
| Anixart | Account-list import through the mobile API reconstructed from the Anixart APK. Anixart ID, title variants, year, format, episodes, synopsis, poster, provider rating, genres, studio, available staff, source material, country, age rating, release details, and retained raw provider metadata. The Anixart metadata migration only fills supported missing fields already present in stored provider metadata: format, release date, and age rating. | No live Anixart metadata lookup provider is registered. The app does not invent a public endpoint or use the removed legacy `anixart.site`/CVH routes. Existing account-imported Anixart metadata remains usable. |

## Lookup and ID linking

Manual ID linking now searches five supported catalogs: MAL, AniList, Shikimori, AnimeGO, and YummyAnime. It allows one candidate per catalog to be selected in a single review. Anixart is intentionally excluded from live lookup because a supported public metadata endpoint has not been verified; Anixart IDs continue to arrive through account import.

## Validation added

- Provider adapters treat missing and zero catalogue averages as unavailable rather than manufacturing a 0/10 rating.
- The poster-score selector ignores zero-valued averages and provider metrics.
- Metadata merging can recover a positive score from another provider when the preferred source has an empty/zero value.
- Tests cover zero-score handling for MAL, AniList, Shikimori, AnimeGO, YummyAnime, and Anixart.
- AnimeGO detail parsing now captures additional fields when the page exposes them: themes, source material, studio, available credits, producers, country, duration, and season/year.
- YummyAnime detail parsing normalizes optional staff/people, producer, and licensor arrays; regression tests cover populated and omitted credit payloads.
- Snapshot validation continues to validate the complete identity payload, including provider scores and provider metadata; imported provider metadata is not discarded by the merge layer.
