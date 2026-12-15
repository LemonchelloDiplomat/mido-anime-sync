export type PlaybackProviderPreference = "animego" | "yummyanime" | "anixart";

const STORAGE_KEY = "mido.catalog.playback-provider";

export function getPlaybackProviderPreference(): PlaybackProviderPreference {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === "yummyanime" || value === "anixart" || value === "animego" ? value : "animego";
  } catch {
    return "animego";
  }
}

export function setPlaybackProviderPreference(value: PlaybackProviderPreference): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // The preference is non-critical; the default provider remains available.
  }
}
