import { describe, expect, it } from "vitest";
import {
  getActiveAppPage,
  getAppNavigationState,
  type AppPage,
} from "../src/core/app-navigation.js";

const pages: AppPage[] = [
  "home",
  "library",
  "catalog",
  "sync",
  "data",
  "connections",
  "history",
  "settings",
];

describe("application navigation", () => {
  it.each(pages)("maps the %s page to one exclusive route state", (page) => {
    const state = getAppNavigationState(page);
    expect(getActiveAppPage(state)).toBe(page);
    expect(Object.values(state).filter(Boolean)).toHaveLength(page === "home" ? 0 : 1);
  });

  it("falls back to Home when no workspace is active", () => {
    expect(
      getActiveAppPage({
        searchPageOpen: false,
        syncCenterOpen: false,
        historyOpen: false,
        settingsOpen: false,
        dataOpen: false,
        preferencesOpen: false,
        libraryOpen: false,
      }),
    ).toBe("home");
  });

  it("uses the same priority as the rendered workspace when stale flags overlap", () => {
    const state = {
      ...getAppNavigationState("library"),
      dataOpen: true,
      preferencesOpen: true,
    };
    expect(getActiveAppPage(state)).toBe("settings");
  });
});
