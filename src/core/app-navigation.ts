export type AppPage =
  | "home"
  | "library"
  | "catalog"
  | "sync"
  | "data"
  | "connections"
  | "history"
  | "settings";

export type AppNavigationState = {
  searchPageOpen: boolean;
  syncCenterOpen: boolean;
  historyOpen: boolean;
  settingsOpen: boolean;
  dataOpen: boolean;
  preferencesOpen: boolean;
  libraryOpen: boolean;
};

export function getAppNavigationState(page: AppPage): AppNavigationState {
  return {
    searchPageOpen: page === "catalog",
    syncCenterOpen: page === "sync",
    historyOpen: page === "history",
    settingsOpen: page === "connections",
    dataOpen: page === "data",
    preferencesOpen: page === "settings",
    libraryOpen: page === "library",
  };
}

export function getActiveAppPage(state: AppNavigationState): AppPage {
  if (state.preferencesOpen) return "settings";
  if (state.dataOpen) return "data";
  if (state.syncCenterOpen) return "sync";
  if (state.searchPageOpen) return "catalog";
  if (state.historyOpen) return "history";
  if (state.settingsOpen) return "connections";
  if (state.libraryOpen) return "library";
  return "home";
}
