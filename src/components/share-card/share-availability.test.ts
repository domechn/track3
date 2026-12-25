import { describe, expect, it } from "vitest"
import en from "@/i18n/locales/en.json"
import zh from "@/i18n/locales/zh.json"
import { shareUnavailableKey } from "./share-availability"

describe("shareUnavailableKey", () => {
  it("has no reason when ready and a translated reason otherwise", () => {
    expect(shareUnavailableKey("ready")).toBeNull()
    for (const state of ["booting", "empty", "failed"] as const) {
      const key = shareUnavailableKey(state)!
      expect((en as Record<string, string>)[key]).toBeTruthy()
      expect((zh as Record<string, string>)[key]).toBeTruthy()
    }
  })
})
