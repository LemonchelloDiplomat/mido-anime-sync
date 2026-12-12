import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import ruCommon from "./locales/ru/common.json";
import enCommon from "./locales/en/common.json";
import jaCommon from "./locales/ja/common.json";
import ruLibrary from "./locales/ru/library.json";
import enLibrary from "./locales/en/library.json";
import jaLibrary from "./locales/ja/library.json";
import ruCatalog from "./locales/ru/catalog.json";
import enCatalog from "./locales/en/catalog.json";
import jaCatalog from "./locales/ja/catalog.json";
import ruSettings from "./locales/ru/settings.json";
import enSettings from "./locales/en/settings.json";
import jaSettings from "./locales/ja/settings.json";
import ruSync from "./locales/ru/sync.json";
import enSync from "./locales/en/sync.json";
import jaSync from "./locales/ja/sync.json";

export type AppLocale = "ru" | "en" | "ja";
export type TranslationNamespace = "common" | "library" | "catalog" | "settings" | "sync";

const STORAGE_KEY = "mido-anime-sync:locale";

export function getAppLocale(): AppLocale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "ru" || saved === "en" || saved === "ja") return saved;
    const browserLanguage = navigator.language.toLowerCase();
    if (browserLanguage.startsWith("ja")) return "ja";
    if (browserLanguage.startsWith("en")) return "en";
  } catch {
    // Storage may be unavailable in private or restricted browsing contexts.
  }
  return "ru";
}

export const i18n = i18next.createInstance();

export const i18nReady = i18n.use(initReactI18next).init({
  resources: {
    ru: { common: ruCommon, library: ruLibrary, catalog: ruCatalog, settings: ruSettings, sync: ruSync },
    en: { common: enCommon, library: enLibrary, catalog: enCatalog, settings: enSettings, sync: enSync },
    ja: { common: jaCommon, library: jaLibrary, catalog: jaCatalog, settings: jaSettings, sync: jaSync },
  },
  lng: getAppLocale(),
  fallbackLng: "ru",
  supportedLngs: ["ru", "en", "ja"],
  ns: ["common", "library", "catalog", "settings", "sync"],
  defaultNS: "common",
  interpolation: { escapeValue: false },
  returnNull: false,
  react: { useSuspense: false },
});

export function saveAppLocale(locale: AppLocale): void {
  try {
    localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // The current session still uses the selected locale when storage is blocked.
  }
  void i18n.changeLanguage(locale);
}

export function translate(locale: AppLocale, namespace: TranslationNamespace, key: string): string {
  return String(i18n.getFixedT(locale, namespace)(key));
}

export function translateCount(locale: AppLocale, namespace: TranslationNamespace, key: string, count: number): string {
  return String(i18n.getFixedT(locale, namespace)(key, { count }));
}

/** Compatibility helper for streaming-catalog labels while components migrate to namespaces. */
export function t(locale: AppLocale, key: string): string {
  return translate(locale, "catalog", key);
}

/** Preserve native scripts and punctuation when preparing provider search input. */
export function normalizeCatalogQuery(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ");
}
