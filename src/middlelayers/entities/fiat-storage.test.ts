import { describe, expect, it } from "vitest"
import {
  decodeStoredAssetRow, decodeStoredAssetRows, encodeStoredAssetRow, isStoredFiatSymbol,
  storedFiatSymbol, storedIdentity,
} from "./fiat-storage"

describe("fiat holding storage form", () => {
  it("stores a fiat code as a stock symbol no ticker can have", () => {
    expect(storedFiatSymbol("cad")).toBe("CAD..FIAT")
    expect(isStoredFiatSymbol("CAD..FIAT")).toBe(true)
    // Within the 0.9.32 symbol rules: insight summaries keep [A-Z0-9.]{1,12}, Rust needs no padding.
    for (const code of ["USD", "HKD", "XDR", "ALL"]) {
      expect(storedFiatSymbol(code)).toMatch(/^[A-Z0-9.]{1,12}$/)
      expect(storedFiatSymbol(code)).toBe(storedFiatSymbol(code).trim())
    }
    for (const symbol of ["CAD", "CAD.FIAT", "BRK.B", "CA..FIAT", "cad..fiat", " CAD..FIAT", "CADX..FIAT"]) {
      expect(isStoredFiatSymbol(symbol)).toBe(false)
    }
  })

  it("encodes only fiat rows and keeps the key style of the row", () => {
    expect(encodeStoredAssetRow({ asset_type: "fiat" as const, symbol: "cad", amount: 1 }))
      .toEqual({ asset_type: "stock", symbol: "CAD..FIAT", amount: 1 })
    expect(encodeStoredAssetRow({ assetType: "fiat" as const, symbol: "HKD" }))
      .toEqual({ assetType: "stock", symbol: "HKD..FIAT" })
    const crypto = { assetType: "crypto" as const, symbol: "CAD" }
    expect(encodeStoredAssetRow(crypto)).toBe(crypto)
    const stock = { asset_type: "stock" as const, symbol: "CAD" }
    expect(encodeStoredAssetRow(stock)).toBe(stock)
  })

  it("updates both type keys when a row carries asset_type and assetType", () => {
    const row = { asset_type: "fiat" as const, assetType: "fiat" as const, symbol: "CAD" }
    const stored = encodeStoredAssetRow(row)
    expect(stored).toEqual({ asset_type: "stock", assetType: "stock", symbol: "CAD..FIAT" })
    expect(decodeStoredAssetRow(stored)).toEqual(row)
  })

  it("throws for a fiat row whose symbol is not a known currency code", () => {
    expect(() => encodeStoredAssetRow({ assetType: "fiat" as const, symbol: "NOVA" })).toThrow(/fiat/)
  })

  it("decodes stored fiat rows and leaves every real crypto or stock row alone", () => {
    expect(decodeStoredAssetRow({ asset_type: "stock", symbol: "CAD..FIAT", value: 2 }))
      .toEqual({ asset_type: "fiat", symbol: "CAD", value: 2 })
    expect(decodeStoredAssetRow({ assetType: "stock", symbol: "HKD..FIAT" }))
      .toEqual({ assetType: "fiat", symbol: "HKD" })
    // A crypto row never decodes, whatever its symbol.
    expect(decodeStoredAssetRow({ asset_type: "crypto", symbol: "CAD..FIAT" }))
      .toEqual({ asset_type: "crypto", symbol: "CAD..FIAT" })
    expect(decodeStoredAssetRow({ asset_type: "stock", symbol: "CAD" }))
      .toEqual({ asset_type: "stock", symbol: "CAD" })
    expect(decodeStoredAssetRows([{ id: 1 }, { asset_type: "stock", symbol: "EUR..FIAT" }]))
      .toEqual([{ id: 1 }, { asset_type: "fiat", symbol: "EUR" }])
  })

  it("round-trips every currency code", () => {
    for (const code of ["USD", "CAD", "JPY", "ALL", "TRY"]) {
      const row = { assetType: "fiat" as const, symbol: code }
      expect(decodeStoredAssetRow(encodeStoredAssetRow(row))).toEqual(row)
    }
  })

  it("gives the stored identity used by persisted rows", () => {
    expect(storedIdentity({ assetType: "fiat", symbol: "cad" })).toEqual({ assetType: "stock", symbol: "CAD..FIAT" })
    expect(storedIdentity({ assetType: "crypto", symbol: "CAD" })).toEqual({ assetType: "crypto", symbol: "CAD" })
  })
})
