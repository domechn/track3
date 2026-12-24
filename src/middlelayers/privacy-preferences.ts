// Device-local privacy and update preferences. They live in localStorage, like the UI locale,
// so they are read synchronously at startup, are never synced and never touch the database.

export const analyticsOptInStorageKey = "track3-analytics-opt-in"
export const updateInstallModeStorageKey = "track3-update-install-mode"
export const privacyPreferencesChangedEvent = "track3:privacy-preferences-changed"

export type UpdateInstallMode = "automatic" | "manual"

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Storage can be unavailable; the defaults (analytics off, automatic install) still apply.
  }
  window.dispatchEvent(new CustomEvent(privacyPreferencesChangedEvent))
}

// Anonymous usage analytics are off unless the user turned them on.
export function isAnalyticsEnabled(): boolean {
  return read(analyticsOptInStorageKey) === "true"
}

export function setAnalyticsEnabled(enabled: boolean) {
  write(analyticsOptInStorageKey, enabled ? "true" : null)
}

// The startup update check always runs. In manual mode an available update waits for the user.
export function getUpdateInstallMode(): UpdateInstallMode {
  return read(updateInstallModeStorageKey) === "manual" ? "manual" : "automatic"
}

export function setUpdateInstallMode(mode: UpdateInstallMode) {
  write(updateInstallModeStorageKey, mode === "manual" ? "manual" : null)
}
