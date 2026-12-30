import { describe, expect, it } from "vitest"
import { isHiddenAsset } from "./hidden-symbols"

describe("hide list", () => {
  it("hides crypto and stock rows by symbol but never a fiat holding with the same code", () => {
    const hidden = new Set(["CAD"])
    expect(isHiddenAsset(hidden, { symbol: "CAD", assetType: "crypto" })).toBe(true)
    expect(isHiddenAsset(hidden, { symbol: "cad" })).toBe(true)
    expect(isHiddenAsset(["CAD"], { symbol: "CAD", assetType: "stock" })).toBe(true)
    expect(isHiddenAsset(hidden, { symbol: "CAD", assetType: "fiat" })).toBe(false)
    expect(isHiddenAsset(["CAD"], { symbol: "CAD", assetType: "fiat" })).toBe(false)
    expect(isHiddenAsset(hidden, { symbol: "HKD", assetType: "crypto" })).toBe(false)
  })
})
