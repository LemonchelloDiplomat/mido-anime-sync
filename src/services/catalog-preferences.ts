export type PlaybackProviderPreference = "animego" | "yummyanime" | "anixart";
export type PlaybackProviderOrder = PlaybackProviderPreference[];

const STORAGE_KEY = "mido.catalog.playback-provider";
const FALLBACK_KEY = "mido.catalog.playback-fallback-enabled";
const ORDER_KEY = "mido.catalog.playback-order";
const DEFAULT_ORDER: PlaybackProviderOrder = ["animego", "yummyanime", "anixart"];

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

export function getPlaybackFallbackEnabled(): boolean {
  try {
    return window.localStorage.getItem(FALLBACK_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setPlaybackFallbackEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(FALLBACK_KEY, String(enabled));
  } catch {
    // The preference is non-critical.
  }
}

export function getPlaybackProviderOrder(): PlaybackProviderOrder {
  try {
    const raw = window.localStorage.getItem(ORDER_KEY);
    if (!raw) return [...DEFAULT_ORDER];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_ORDER];
    const valid = parsed.filter((value): value is PlaybackProviderPreference =>
      value === "animego" || value === "yummyanime" || value === "anixart",
    );
    return [...new Set([...valid, ...DEFAULT_ORDER])].slice(0, DEFAULT_ORDER.length);
  } catch {
    return [...DEFAULT_ORDER];
  }
}

export function setPlaybackProviderOrder(order: PlaybackProviderOrder): void {
  const normalized = [...new Set(order.filter((value) =>
    value === "animego" || value === "yummyanime" || value === "anixart",
  ))];
  for (const provider of DEFAULT_ORDER) {
    if (!normalized.includes(provider)) normalized.push(provider);
  }
  try {
    window.localStorage.setItem(ORDER_KEY, JSON.stringify(normalized));
  } catch {
    // The preference is non-critical.
  }
}
