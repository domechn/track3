import { describe, expect, it } from "vitest"
import {
  canSetAsFiat, fiatCurrencyName, findOtherEntry, hasActiveCustomPrice, isFiatCode, isFiatOther,
  needsFiatKindAnswer, withOtherKind, withOtherSymbol,
} from "./others-fiat"

const manual = { kind: "manual" as const, usd: 2, setAt: "2026-01-01T00:00:00.000Z" }

describe("Others fiat kind", () => {
  it("recognises the fiat codes the app knows, in any case", () => {
    expect(isFiatCode("HKD")).toBe(true)
    expect(isFiatCode(" twd ")).toBe(true)
    expect(isFiatCode("ALL")).toBe(true)
    expect(isFiatCode("BTC")).toBe(false)
    expect(isFiatCode("USDT")).toBe(false)
    expect(isFiatCode("")).toBe(false)
  })

  it("asks only while a fiat-coded entry has no answer", () => {
    expect(needsFiatKindAnswer({ symbol: "HKD" })).toBe(true)
    expect(needsFiatKindAnswer({ symbol: "HKD", kind: "fiat", kindSymbol: "HKD" })).toBe(false)
    expect(needsFiatKindAnswer({ symbol: "HKD", kind: "crypto", kindSymbol: "HKD" })).toBe(false)
    expect(needsFiatKindAnswer({ symbol: "NOVA" })).toBe(false)
    expect(canSetAsFiat({ symbol: "cad" })).toBe(true)
    expect(canSetAsFiat({ symbol: "CAD", kind: "crypto", kindSymbol: "CAD" })).toBe(false)
  })

  it("treats only an answered fiat code as fiat", () => {
    expect(isFiatOther({ symbol: "HKD", kind: "fiat", kindSymbol: "HKD" })).toBe(true)
    expect(isFiatOther({ symbol: "HKD" })).toBe(false)
    expect(isFiatOther({ symbol: "NOVA", kind: "fiat", kindSymbol: "NOVA" })).toBe(false)
  })

  it("drops the answer when the symbol changes to another code, but not for a case change", () => {
    expect(withOtherSymbol({ symbol: "HKD", kind: "fiat" as const, kindSymbol: "HKD", amount: 1 }, "hkd"))
      .toEqual({ symbol: "hkd", kind: "fiat", kindSymbol: "HKD", amount: 1 })
    expect(withOtherSymbol({ symbol: "HKD", kind: "fiat" as const, kindSymbol: "HKD", amount: 1 }, "TWD"))
      .toEqual({ symbol: "TWD", amount: 1 })
    expect(needsFiatKindAnswer(withOtherSymbol({ symbol: "HKD", kind: "crypto" as const, kindSymbol: "HKD" }, "TWD"))).toBe(true)
  })

  it("counts an answer only for the symbol it was given for", () => {
    // A rename that kept the old answer (0.9.32 spreads the row) is the same as no answer.
    const stale = { symbol: "TWD", kind: "fiat" as const, kindSymbol: "HKD" }
    expect(isFiatOther(stale)).toBe(false)
    expect(needsFiatKindAnswer(stale)).toBe(true)
    expect(canSetAsFiat(stale)).toBe(true)
    expect(isFiatOther({ symbol: "HKD", kind: "fiat" })).toBe(false)
    expect(isFiatOther({ symbol: "hkd", kind: "fiat", kindSymbol: "HKD" })).toBe(true)
    expect(withOtherKind({ symbol: "twd" }, "crypto")).toEqual({ symbol: "twd", kind: "crypto", kindSymbol: "TWD" })
    expect(withOtherSymbol(stale, "HKD")).toEqual({ symbol: "HKD" })
  })

  it("keeps the stored price when switching to fiat and back", () => {
    const fiat = withOtherKind({ symbol: "hkd", amount: 3, price: manual }, "fiat")
    expect(fiat).toEqual({ symbol: "HKD", amount: 3, price: manual, kind: "fiat", kindSymbol: "HKD" })
    expect(hasActiveCustomPrice(fiat)).toBe(false)
    const crypto = withOtherKind(fiat, "crypto")
    expect(crypto).toEqual({ symbol: "HKD", amount: 3, price: manual, kind: "crypto", kindSymbol: "HKD" })
    expect(hasActiveCustomPrice(crypto)).toBe(true)
  })

  it("finds the Others entry for a holding by its type", () => {
    const others = [
      { symbol: "HKD", kind: "fiat" as const, kindSymbol: "HKD", alias: "cash" },
      { symbol: "HKD", alias: "token" },
    ]
    expect(findOtherEntry(others, "hkd", "fiat")?.alias).toBe("cash")
    expect(findOtherEntry(others, "HKD", "crypto")?.alias).toBe("token")
    expect(findOtherEntry([others[0]], "HKD", "crypto")).toBeUndefined()
  })

  it("names the currency in the active language", () => {
    expect(fiatCurrencyName("HKD", "en")).toMatch(/Hong Kong dollar/i)
    expect(fiatCurrencyName("HKD", "zh")).toMatch(/港/)
    expect(fiatCurrencyName("xdr", "en")).toMatch(/Special Drawing Rights/i)
  })
})
