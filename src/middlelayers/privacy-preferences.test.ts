import { afterEach, describe, expect, it, vi } from "vitest"
import {
  analyticsOptInStorageKey,
  getUpdateInstallMode,
  isAnalyticsEnabled,
  privacyPreferencesChangedEvent,
  setAnalyticsEnabled,
  setUpdateInstallMode,
  updateInstallModeStorageKey,
} from "./privacy-preferences"

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

describe("analytics preference", () => {
  it("is off when nothing was stored", () => {
    expect(isAnalyticsEnabled()).toBe(false)
  })

  it("is on only after an explicit opt-in", () => {
    localStorage.setItem(analyticsOptInStorageKey, "1")
    expect(isAnalyticsEnabled()).toBe(false)
    setAnalyticsEnabled(true)
    expect(localStorage.getItem(analyticsOptInStorageKey)).toBe("true")
    expect(isAnalyticsEnabled()).toBe(true)
    setAnalyticsEnabled(false)
    expect(localStorage.getItem(analyticsOptInStorageKey)).toBeNull()
    expect(isAnalyticsEnabled()).toBe(false)
  })

  it("stays off when storage cannot be read", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked") })
    expect(isAnalyticsEnabled()).toBe(false)
  })
})

describe("update install mode", () => {
  it("keeps automatic install by default", () => {
    expect(getUpdateInstallMode()).toBe("automatic")
  })

  it("stores manual mode and ignores unknown values", () => {
    setUpdateInstallMode("manual")
    expect(localStorage.getItem(updateInstallModeStorageKey)).toBe("manual")
    expect(getUpdateInstallMode()).toBe("manual")
    localStorage.setItem(updateInstallModeStorageKey, "never")
    expect(getUpdateInstallMode()).toBe("automatic")
    setUpdateInstallMode("automatic")
    expect(localStorage.getItem(updateInstallModeStorageKey)).toBeNull()
  })

  it("announces changes so open screens can follow", () => {
    const listener = vi.fn()
    window.addEventListener(privacyPreferencesChangedEvent, listener)
    setUpdateInstallMode("manual")
    setAnalyticsEnabled(true)
    window.removeEventListener(privacyPreferencesChangedEvent, listener)
    expect(listener).toHaveBeenCalledTimes(2)
  })
})
