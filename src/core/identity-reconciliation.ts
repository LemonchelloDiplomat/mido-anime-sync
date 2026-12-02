import type { AnimeIdentity } from "./types.js";

export interface ExactIdentityDuplicatePair {
  first: AnimeIdentity;
  second: AnimeIdentity;
  sharedServices: string[];
}

/**
 * Finds pairs that share an exact external identifier from the same service.
 * Similar titles are deliberately ignored: seasons, movies and specials may
 * have similar names while representing different works.
 */
export function findExactIdentityDuplicatePairs(
  anime: AnimeIdentity[],
): ExactIdentityDuplicatePair[] {
  const pairs: ExactIdentityDuplicatePair[] = [];

  for (let firstIndex = 0; firstIndex < anime.length; firstIndex += 1) {
    const first = anime[firstIndex];
    if (!first) continue;

    for (let secondIndex = firstIndex + 1; secondIndex < anime.length; secondIndex += 1) {
      const second = anime[secondIndex];
      if (!second || first.id === second.id) continue;

      const sharedServices = Object.entries(first.externalIds)
        .filter(([service, externalId]) => {
          if (!externalId?.trim()) return false;
          const otherId = second.externalIds[service as keyof AnimeIdentity["externalIds"]];
          return Boolean(otherId?.trim() && otherId.trim() === externalId.trim());
        })
        .map(([service]) => service);

      if (sharedServices.length > 0) {
        pairs.push({ first, second, sharedServices });
      }
    }
  }

  return pairs;
}

/**
 * Finds only high-confidence Anixart-import duplicates:
 * one record must be Anixart-only, the other must have an ID from another
 * catalog, and titles must match exactly with compatible year/episode data.
 */
export function findAnixartTitleDuplicatePairs(
  anime: AnimeIdentity[],
): ExactIdentityDuplicatePair[] {
  const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase()
    .replace(/[’‘'".,!?()[\]{}:;_+\\/-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const titleKeys = (item: AnimeIdentity) => new Set([
    item.titles.english, item.titles.romaji, item.titles.native, ...item.titles.synonyms,
  ].filter((value): value is string => typeof value === "string")
    .map(normalize).filter((value) => value.length >= 5));
  const hasOtherProviderId = (item: AnimeIdentity) =>
    Object.entries(item.externalIds).some(([service, value]) => service !== "anixart" && Boolean(value?.trim()));
  const isAnixartOnly = (item: AnimeIdentity) =>
    Boolean(item.externalIds.anixart?.trim()) && !hasOtherProviderId(item);

  const pairs: ExactIdentityDuplicatePair[] = [];
  for (let firstIndex = 0; firstIndex < anime.length; firstIndex += 1) {
    const first = anime[firstIndex];
    if (!first) continue;
    for (let secondIndex = firstIndex + 1; secondIndex < anime.length; secondIndex += 1) {
      const second = anime[secondIndex];
      if (!second || first.id === second.id) continue;
      if (!(isAnixartOnly(first) && hasOtherProviderId(second)) &&
          !(isAnixartOnly(second) && hasOtherProviderId(first))) continue;
      if (first.year != null && second.year != null && first.year !== second.year) continue;
      if (first.episodes != null && second.episodes != null && first.episodes !== second.episodes) continue;
      if ((first.year == null || second.year == null) &&
          (first.episodes == null || second.episodes == null || first.episodes !== second.episodes)) continue;
      const firstTitles = titleKeys(first);
      const secondTitles = titleKeys(second);
      if (![...firstTitles].some((title) => secondTitles.has(title))) continue;
      pairs.push({ first, second, sharedServices: ["anixart-title"] });
    }
  }
  return pairs;
}
