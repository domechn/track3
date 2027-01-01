import { describe, expect, it } from "vitest"
import {
  COMBINED_FIAT_SYMBOL,
  combineFiatRows,
  combinedFiatChange,
  fiatBreakdown,
  isCombinedFiatRow,
  isCombinableFiat,
} from "./fiat-combine"

const eur = { symbol: "EUR", assetType: "fiat" as const, amount: 1000, value: 1100, price: 1.1, wallet: "w1" }
const jpy = { symbol: "JPY", assetType: "fiat" as const, amount: 150000, value: 1000, price: 1 / 150, wallet: "w1" }
const ibkrUsd = { symbol: "USD", assetType: "stock" as const, amount: 500, value: 500, price: 1, wallet: "ibkr" }
const ibkrGbp = { symbol: "GBP", assetType: "stock" as const, amount: 100, value: 125, price: 1.25, wallet: "ibkr" }
const usdt = { symbol: "USDT", assetType: "crypto" as const, amount: 300, value: 300, price: 1, wallet: "w2" }
const usdc = { symbol: "USDC", assetType: "crypto" as const, amount: 200, value: 200, price: 1, wallet: "w2" }
const cryptoUsd = { symbol: "USD", assetType: "crypto" as const, amount: 7, value: 3.5, price: 0.5, wallet: "w2" }
const aapl = { symbol: "AAPL", assetType: "stock" as const, amount: 2, value: 400, price: 200, wallet: "ibkr" }

describe("isCombinableFiat", () => {
  it("accepts fiat Others entries and IBKR cash, nothing else", () => {
    expect(isCombinableFiat(eur)).toBe(true)
    expect(isCombinableFiat(ibkrUsd)).toBe(true)
    expect(isCombinableFiat(ibkrGbp)).toBe(true)
    expect(isCombinableFiat(usdt)).toBe(false)
    expect(isCombinableFiat(usdc)).toBe(false)
    expect(isCombinableFiat(cryptoUsd)).toBe(false)
    expect(isCombinableFiat(aapl)).toBe(false)
    // rows without a type are crypto
    expect(isCombinableFiat({ symbol: "EUR" })).toBe(false)
  })
})

describe("combineFiatRows", () => {
  it("returns the same rows when disabled", () => {
    const rows = [eur, usdt, aapl]
    expect(combineFiatRows(rows, false)).toBe(rows)
  })

  it("returns the same rows when there is no fiat", () => {
    const rows = [usdt, usdc, cryptoUsd, aapl]
    expect(combineFiatRows(rows, true)).toBe(rows)
  })

  it("merges every fiat and broker cash row into one USD fiat row valued at its USD sum", () => {
    const rows = [usdt, eur, aapl, jpy, ibkrUsd, ibkrGbp, usdc, cryptoUsd]
    const out = combineFiatRows(rows, true)
    const combined = out.filter(isCombinedFiatRow)
    expect(combined).toHaveLength(1)
    expect(combined[0]).toMatchObject({
      symbol: COMBINED_FIAT_SYMBOL, assetType: "fiat", amount: 2725, value: 2725, price: 1,
    })
    // stablecoins, the crypto token USD and real stocks stay as they are
    expect(out.filter((row) => !isCombinedFiatRow(row))).toEqual([usdt, aapl, usdc, cryptoUsd])
    // the combined row takes the place of the first fiat row
    expect(out.map((row) => row.symbol)).toEqual(["USDT", "USD", "AAPL", "USDC", "USD"])
    expect(out[1].assetType).toBe("fiat")
    expect(out[4].assetType).toBe("crypto")
  })

  it("keeps the input rows unchanged", () => {
    const rows = [{ ...eur }, { ...jpy }]
    const before = JSON.stringify(rows)
    combineFiatRows(rows, true)
    expect(JSON.stringify(rows)).toBe(before)
  })

  it("combines per group when a key is given", () => {
    const out = combineFiatRows([eur, jpy, ibkrUsd, ibkrGbp, aapl], true, (row) => row.wallet)
    expect(out.map((row) => [row.wallet, row.symbol, row.value])).toEqual([
      ["w1", "USD", 2100], ["ibkr", "USD", 625], ["ibkr", "AAPL", 400],
    ])
  })
})

describe("fiatBreakdown", () => {
  it("lists each currency with its own amount, rate and USD value", () => {
    const parts = fiatBreakdown([eur, jpy, ibkrUsd, ibkrGbp, usdt, cryptoUsd, { ...eur, amount: 10, value: 11, wallet: "w3" }])
    expect(parts.map((part) => part.currency)).toEqual(["EUR", "JPY", "USD", "GBP"])
    const byCode = Object.fromEntries(parts.map((part) => [part.currency, part]))
    expect(byCode.EUR).toMatchObject({ amount: 1010, value: 1111 })
    expect(byCode.EUR.rate).toBeCloseTo(1010 / 1111, 12)
    expect(byCode.JPY.rate).toBeCloseTo(150, 12)
    expect(byCode.USD).toMatchObject({ amount: 500, value: 500, rate: 1 })
  })
})

describe("combinedFiatChange", () => {
  it("takes the change from per-currency USD values, so an FX move is not a quantity change", () => {
    // Same 1000 EUR, the euro moves from 1.10 to 1.20 USD.
    const before = [{ ...eur, amount: 1000, value: 1100 }]
    const after = [{ ...eur, amount: 1000, value: 1200 }]
    const change = combinedFiatChange(before, after)
    expect(change.valueBefore).toBe(1100)
    expect(change.valueAfter).toBe(1200)
    expect(change.valueChange).toBe(100)
    // No currency moved in or out: no flow, the whole change is FX.
    expect(change.flow).toBe(0)
    expect(change.fxEffect).toBeCloseTo(100, 10)
    expect(change.parts).toEqual([
      expect.objectContaining({ currency: "EUR", amountBefore: 1000, amountAfter: 1000, valueBefore: 1100, valueAfter: 1200 }),
    ])
  })

  it("separates a deposit valued at the new rate from the FX effect", () => {
    const before = [{ ...eur, amount: 1000, value: 1100 }]
    const after = [{ ...eur, amount: 1500, value: 1800 }, { ...jpy, amount: 15000, value: 100 }]
    const change = combinedFiatChange(before, after)
    expect(change.valueChange).toBe(800)
    // 500 EUR at 1.20 plus 15000 JPY at 1/150
    expect(change.flow).toBeCloseTo(600 + 100, 10)
    expect(change.fxEffect).toBeCloseTo(100, 10)
  })
})

describe("combinedFiatChange fxBase", () => {
  it("is the earlier value of the currencies held at both ends", () => {
    const before = [
      { symbol: "JPY", assetType: "fiat" as const, amount: 150000, value: 1000 },
      { symbol: "EUR", assetType: "fiat" as const, amount: 9000, value: 10000 },
    ]
    const after = [
      { symbol: "JPY", assetType: "fiat" as const, amount: 150000, value: 1100 },
      { symbol: "GBP", assetType: "fiat" as const, amount: 100, value: 125 },
    ]
    const change = combinedFiatChange(before, after)
    expect(change.fxBase).toBe(1000)
    expect(change.fxEffect).toBeCloseTo(100, 10)
    expect(change.valueBefore).toBe(11000)
  })
})

describe("relabelFiatRows", () => {
  it("gives every cash row the combined identity and leaves the rest", async () => {
    const { relabelFiatRows } = await import("./fiat-combine")
    const rows = [eur, ibkrUsd, usdt, cryptoUsd]
    expect(relabelFiatRows(rows, false)).toBe(rows)
    expect(relabelFiatRows(rows, true).map((row) => `${row.assetType}:${row.symbol}:${row.value}`)).toEqual([
      "fiat:USD:1100", "fiat:USD:500", "crypto:USDT:300", "crypto:USD:3.5",
    ])
  })
})

describe("combineProfitCoins", () => {
  const coin = (symbol: string, assetType: "fiat" | "stock" | "crypto", value: number | null, buyAmount = 0, costAvgPrice = 0) =>
    ({ symbol, assetType, value, buyAmount, sellAmount: 0, costAvgPrice, sellAvgPrice: 0, realSpentValue: buyAmount * costAvgPrice })

  it("sums each currency's P&L into the combined row, valuing trades in USD", async () => {
    const { combineProfitCoins } = await import("./fiat-combine")
    const coins = [coin("EUR", "fiat", 100, 1000, 1.1), coin("USD", "stock", 0, 500, 1), coin("GBP", "stock", -5, 100, 1.3), coin("BTC", "crypto", 50)]
    expect(combineProfitCoins(coins, false)).toBe(coins)
    const out = combineProfitCoins(coins, true)
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({
      symbol: "USD", assetType: "fiat", value: 95, buyAmount: 1100 + 500 + 130, costAvgPrice: 1, realSpentValue: 1730,
    })
    // null renders as "—"; undefined would read as an infinite return
    expect(out[0]).toHaveProperty("percentage", null)
    expect(out[1]).toBe(coins[3])
  })

  it("is unknown when any currency's P&L is unknown", async () => {
    const { combineProfitCoins } = await import("./fiat-combine")
    const out = combineProfitCoins([coin("EUR", "fiat", 100), { ...coin("JPY", "fiat", null), isUnknown: true as const }], true)
    expect(out[0]).toMatchObject({ value: null, isUnknown: true })
  })
})
