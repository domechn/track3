import { beforeEach, describe, expect, it, vi } from "vitest"

const charts = vi.hoisted(() => ({
  calculateTotalProfit: vi.fn(),
  getAvailableDates: vi.fn(),
  queryLatestAssetsPercentage: vi.fn(),
  queryTotalValue: vi.fn(),
}))
vi.mock("@/middlelayers/charts", () => charts)

import { loadShareBase, loadShareReturn, toShareHoldings } from "./use-share-data"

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
})
