import { describe, expect, it, vi } from "vitest"

const { listStoredCurrencyRates, listAllCurrencyRates } = vi.hoisted(() => ({
  listStoredCurrencyRates: vi.fn(), listAllCurrencyRates: vi.fn(),
}))
vi.mock("./configuration", () => ({ listStoredCurrencyRates, listAllCurrencyRates }))

import { fiatUnitPrice, storedFiatUnitPrices } from "./fiat-display-prices"

describe("storedFiatUnitPrices", () => {
  it("turns saved rates into USD per unit without fetching new ones", async () => {
    listStoredCurrencyRates.mockResolvedValue([
      { currency: "cad", rate: 1.25 }, { currency: "TWD", rate: 32 },
      { currency: "EUR", rate: 0 }, { currency: "JPY", rate: Number.NaN },
    ])
    const prices = await storedFiatUnitPrices()
    expect(prices).toEqual({ CAD: 0.8, TWD: 1 / 32, USD: 1 })
    expect(listAllCurrencyRates).not.toHaveBeenCalled()
  })

  it("keeps USD priced when the saved rates cannot be read", async () => {
    listStoredCurrencyRates.mockRejectedValue(new Error("db"))
    expect(await storedFiatUnitPrices()).toEqual({ USD: 1 })
  })
})

describe("fiatUnitPrice", () => {
  it("prefers the price the last refresh saved", () => {
    expect(fiatUnitPrice("cad", 0.7, { CAD: 0.8 })).toBe(0.7)
  })

  it("falls back to the saved rate for an entry the last refresh did not see", () => {
    expect(fiatUnitPrice(" cad ", undefined, { CAD: 0.8 })).toBe(0.8)
    expect(fiatUnitPrice("CAD", 0, { CAD: 0.8 })).toBe(0.8)
  })

  it("has no price without a saved price or rate", () => {
    expect(fiatUnitPrice("TWD", undefined, { CAD: 0.8 })).toBeNaN()
  })
})
