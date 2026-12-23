import { beforeEach, describe, expect, it, vi } from "vitest"

const charts = vi.hoisted(() => ({
  calculateTotalProfit: vi.fn(),
  getAvailableDates: vi.fn(),
  queryLatestAssetsPercentage: vi.fn(),
  queryTotalValue: vi.fn(),
}))
vi.mock("@/middlelayers/charts", () => charts)

import { loadShareBase, loadShareReturn, positiveShares, toShareHoldings } from "./use-share-data"

const day = 86_400_000
const latest = new Date("2026-10-31T08:00:00Z")
const dates = Array.from({ length: 40 }, (_, index) => new Date(latest.getTime() - (39 - index) * day))

beforeEach(() => vi.clearAllMocks())

describe("share card data", () => {
  it("copies only symbol, type, amount, value and share from holdings rows", () => {
    const rows = [{ coin: "BTC", assetType: "crypto" as const, amount: 1, value: 10, percentage: 100, chartColor: "red", wallet: "0xsecret", walletAlias: "Binance" }]
    expect(toShareHoldings(rows)).toEqual([{ key: "crypto:BTC", symbol: "BTC", assetType: "crypto", amount: 1, value: 10, percentage: 100 }])
  })

  it("loads the latest snapshot holdings and total", async () => {
    charts.queryLatestAssetsPercentage.mockResolvedValue([{ coin: "ETH", assetType: "crypto", amount: 2, value: 5, percentage: 100, chartColor: "x" }])
    charts.queryTotalValue.mockResolvedValue({ totalValue: 5, partial: true })
    charts.getAvailableDates.mockResolvedValue(dates)
    const base = await loadShareBase()
    expect(charts.queryTotalValue).toHaveBeenCalledWith()
    expect(base).toMatchObject({ totalValue: 5, partial: true, asOf: latest, holdings: [{ key: "crypto:ETH", symbol: "ETH" }] })
  })

  it("asks calculateTotalProfit for the preset range and maps its result", async () => {
    charts.calculateTotalProfit.mockResolvedValue({ total: 30, percentage: 3, coins: [{ symbol: "BTC", assetType: "crypto", value: 30, percentage: 3 }], unknownCoins: [] })
    const result = await loadShareReturn(dates, "30D")
    const range = charts.calculateTotalProfit.mock.calls[0][0]
    expect(range.end).toEqual(latest)
    expect(range.start.getTime()).toBe(latest.getTime() - 30 * day)
    expect(result).toEqual({ status: "ok", percentage: 3, pnl: 30, coins: { "crypto:BTC": { percentage: 3, value: 30 } } })
  })

  it("does not query a range the history does not cover", async () => {
    expect(await loadShareReturn(dates, "1Y")).toEqual({ status: "unavailable", reason: "history" })
    expect(charts.calculateTotalProfit).not.toHaveBeenCalled()
  })

  it("reports a failed calculation instead of a number", async () => {
    charts.calculateTotalProfit.mockRejectedValue(new Error("db"))
    expect(await loadShareReturn(dates, "7D")).toEqual({ status: "unavailable", reason: "error" })
  })

  it("takes the total from the listed rows, so a blacklisted coin left in the snapshot is in neither", async () => {
    // queryLatestAssetsPercentage drops the blacklisted coin; queryTotalValue still counts it.
    charts.queryLatestAssetsPercentage.mockResolvedValue([
      { coin: "BTC", assetType: "crypto", amount: 1, value: 60, percentage: 60, chartColor: "x" },
      { coin: "ETH", assetType: "crypto", amount: 2, value: 40, percentage: 40, chartColor: "x" },
    ])
    charts.queryTotalValue.mockResolvedValue({ totalValue: 1_100, partial: false })
    charts.getAvailableDates.mockResolvedValue(dates)
    const base = await loadShareBase()
    expect(base.totalValue).toBe(100)
    expect(base.holdings.reduce((sum, row) => sum + row.value, 0)).toBe(base.totalValue)
    expect(base.holdings.map((row) => row.percentage)).toEqual([60, 40])
  })

  it("takes shares of the positive holdings so the listed shares add up to 100%", async () => {
    charts.queryLatestAssetsPercentage.mockResolvedValue([
      { coin: "BTC", assetType: "crypto", amount: 1, value: 75, percentage: 150, chartColor: "x" },
      { coin: "ETH", assetType: "crypto", amount: 1, value: 25, percentage: 50, chartColor: "x" },
      { coin: "USDT", assetType: "crypto", amount: -50, value: -50, percentage: -100, chartColor: "x" },
    ])
    charts.queryTotalValue.mockResolvedValue({ totalValue: 50 })
    charts.getAvailableDates.mockResolvedValue(dates)
    const base = await loadShareBase()
    expect(base.totalValue).toBe(50)
    expect(base.holdings.map((row) => row.percentage)).toEqual([75, 25, 0])
    expect(positiveShares([])).toEqual([])
    expect(positiveShares(toShareHoldings([{ coin: "X", assetType: "crypto", amount: -1, value: -1, percentage: 100 }]))[0].percentage).toBe(0)
  })

  it("drops the P/L and return of coins with unknown cost basis", async () => {
    charts.calculateTotalProfit.mockResolvedValue({ total: null, percentage: null, unknownCoins: [{ symbol: "BTC", assetType: "crypto" }],
      coins: [{ symbol: "BTC", assetType: "crypto", value: 30, percentage: 3, isUnknown: true }] })
    expect(await loadShareReturn(dates, "30D")).toEqual({ status: "unavailable", reason: "costBasis", pnl: null, coins: { "crypto:BTC": { percentage: null, value: null } } })
  })
})
