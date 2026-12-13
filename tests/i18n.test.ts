import { describe, expect, it } from "vitest";
import { i18n, i18nReady, normalizeCatalogQuery, translate, translateCount } from "../src/i18n.js";

describe("application localization and multilingual catalog search", () => {
  it("normalizes spacing without stripping Japanese or other native scripts", () => {
    expect(normalizeCatalogQuery("  葬送のフリーレン   第２期  ")).toBe("葬送のフリーレン 第2期");
    expect(normalizeCatalogQuery("  Naruto   Shippuden  ")).toBe("Naruto Shippuden");
    expect(normalizeCatalogQuery("  Наруто   Шиппуден  ")).toBe("Наруто Шиппуден");
  });

  it("loads the three supported UI locales from their namespace resources", async () => {
    await i18nReady;
    expect(translate("ru", "common", "home")).toBe("Главная");
    expect(translate("en", "common", "home")).toBe("Home");
    expect(translate("ja", "common", "home")).toBe("ホーム");
    expect(translate("ru", "settings", "language")).toBe("Язык приложения");
    expect(translate("en", "catalog", "streamingTitle")).toBe("Streaming catalogs");
  });

  it("keeps every translation namespace complete across ru, en, and ja", async () => {
    await i18nReady;
    const namespaces = ["common", "library", "catalog", "settings", "sync"] as const;
    for (const namespace of namespaces) {
      const normalizedKeys = (locale: "ru" | "en" | "ja") =>
        Object.keys(i18n.getResourceBundle(locale, namespace) ?? {})
          .map((key) => key.replace(/_(one|few|many|other)$/u, ""))
          .filter((key, index, keys) => keys.indexOf(key) === index)
          .sort();
      expect(normalizedKeys("en"), namespace + " English resources").toEqual(normalizedKeys("ru"));
      expect(normalizedKeys("ja"), namespace + " Japanese resources").toEqual(normalizedKeys("ru"));
    }
  });

  it("uses locale plural rules for library title counts", async () => {
    await i18nReady;
    expect(translateCount("ru", "library", "localTitleCount", 1)).toBe("1 тайтл в локальной библиотеке");
    expect(translateCount("ru", "library", "localTitleCount", 3)).toBe("3 тайтла в локальной библиотеке");
    expect(translateCount("ru", "library", "localTitleCount", 5)).toBe("5 тайтлов в локальной библиотеке");
    expect(translateCount("en", "library", "localTitleCount", 2)).toBe("2 titles in your local library");
    expect(translateCount("ja", "library", "localTitleCount", 12)).toBe("ローカルライブラリに12作品");
  });

  it("uses native locale plural rules for episode counts", async () => {
    await i18nReady;
    expect(i18n.t("episodeCount", { ns: "library", lng: "ru", count: 1 })).toBe("1 серия");
    expect(i18n.t("episodeCount", { ns: "library", lng: "ru", count: 3 })).toBe("3 серии");
    expect(i18n.t("episodeCount", { ns: "library", lng: "ru", count: 5 })).toBe("5 серий");
    expect(i18n.t("episodeCount", { ns: "library", lng: "en", count: 2 })).toBe("2 episodes");
    expect(i18n.t("episodeCount", { ns: "library", lng: "ja", count: 12 })).toBe("12話");
  });
});
