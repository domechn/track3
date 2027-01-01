import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@tauri-apps/plugin-sql", async () => (await import("@/test/sqljs-app-db")).pluginSqlMock)
vi.mock("@tauri-apps/api/core", async () => (await import("@/test/sqljs-app-db")).coreMock)

import { createAppDb, run } from "@/test/sqljs-app-db"
import {
  queryCombinedFiatDetail,
  queryCoinDataByUUID,
  queryLatestAssets,
  queryLatestAssetsPercentage,
} from "./charts-assets"
import {
  queryAssetsPercentageChange,
  queryCoinsAmountChange,
  queryTopCoinsPercentageChangeData,
  queryTopCoinsRank,
  queryTopNAssets,
} from "./charts-timeseries"
import { combinedFiatChange } from "./fiat-combine"

const range = { start: new Date("2026-01-01T00:00:00.000Z"), end: new Date("2026-01-03T00:00:00.000Z") }
const day1 = { start: new Date("2026-01-01T00:00:00.000Z"), end: new Date("2026-01-01T23:59:59.999Z") }

// [wallet, asset_type, symbol, amount, value, price]
type Row = [string, string, string, number, number, number]
const snapshot1: Row[] = [
  ["w1", "crypto", "BTC", 1, 40000, 40000],
  ["w1", "crypto", "USDT", 300, 300, 1],
  ["w1", "crypto", "USD", 7, 3.5, 0.5],
  ["others", "stock", "EUR..FIAT", 1000, 1100, 1.1],
  ["ibkr", "stock", "USD", 500, 500, 1],
  ["ibkr", "stock", "GBP", 100, 125, 1.25],
  ["ibkr", "stock", "AAPL", 2, 400, 200],
]
// Nothing moved; the euro went from 1.10 to 1.20 USD and BTC rose.
const snapshot2: Row[] = snapshot1.map((row) =>
  row[2] === "EUR..FIAT" ? [row[0], row[1], row[2], 1000, 1200, 1.2]
    : row[2] === "BTC" ? [row[0], row[1], row[2], 1, 41000, 41000] : row)

function insert(uuid: string, createdAt: string, assets: Row[]) {
  for (const [wallet, type, symbol, amount, value, price] of assets) {
    run("INSERT INTO assets_v2 (uuid, createdAt, wallet, asset_type, symbol, amount, value, price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [uuid, createdAt, wallet, type, symbol, amount, value, price])
  }
}

beforeEach(async () => {
  await createAppDb()
  insert("s1", "2026-01-01T12:00:00.000Z", snapshot1)
  insert("s2", "2026-01-02T12:00:00.000Z", snapshot2)
})

const identities = (rows: Array<{ symbol?: string; coin?: string; assetType: string }>) =>
  rows.map((row) => `${row.assetType}:${row.symbol ?? row.coin}`).sort()

describe("display queries with groupFiat", () => {
  it("leave every result unchanged when off", async () => {
    expect(await queryLatestAssetsPercentage(undefined, { groupFiat: false })).toEqual(await queryLatestAssetsPercentage())
    expect(await queryLatestAssets(range, { groupFiat: false })).toEqual(await queryLatestAssets(range))
    expect(await queryCoinDataByUUID("s1", { groupFiat: false })).toEqual(await queryCoinDataByUUID("s1"))
    expect(await queryTopNAssets(range, 3, { groupFiat: false })).toEqual(await queryTopNAssets(range, 3))
    expect(await queryAssetsPercentageChange(range, 3, { groupFiat: false })).toEqual(await queryAssetsPercentageChange(range, 3))
    expect(identities(await queryLatestAssets())).toEqual([
      "crypto:BTC", "crypto:USD", "crypto:USDT", "fiat:EUR", "stock:AAPL", "stock:GBP", "stock:USD",
    ])
  })

  it("show all fiat and broker cash as one fiat USD row, keeping stablecoins and the USD token apart", async () => {
    const latest = await queryLatestAssets(undefined, { groupFiat: true })
    expect(identities(latest)).toEqual(["crypto:BTC", "crypto:USD", "crypto:USDT", "fiat:USD", "stock:AAPL"])
    expect(latest.find((row) => row.assetType === "fiat")).toEqual({
      symbol: "USD", assetType: "fiat", amount: 1825, value: 1825, price: 1,
    })
    expect(latest.find((row) => row.assetType === "crypto" && row.symbol === "USD")).toMatchObject({ amount: 7, value: 3.5 })

    const ranged = await queryLatestAssets(day1, { groupFiat: true })
    expect(ranged.find((row) => row.assetType === "fiat")).toMatchObject({ amount: 1725, value: 1725, price: 1 })

    const percentage = await queryLatestAssetsPercentage(undefined, { groupFiat: true })
    expect(identities(percentage)).toEqual(["crypto:BTC", "crypto:USD", "crypto:USDT", "fiat:USD", "stock:AAPL"])
    expect(percentage.reduce((sum, row) => sum + row.percentage, 0)).toBeCloseTo(100, 8)
    expect(percentage.find((row) => row.assetType === "fiat")).toMatchObject({ coin: "USD", amount: 1825, value: 1825 })
    expect(percentage.map((row) => row.value)).toEqual([...percentage.map((row) => row.value)].sort((a, b) => b - a))

    const byUuid = await queryCoinDataByUUID("s1", { groupFiat: true })
    expect(byUuid.find((row) => row.assetType === "fiat")).toEqual({ symbol: "USD", assetType: "fiat", amount: 1725, value: 1725, price: 1 })
  })

  it("rank the combined row by its summed value in the trend queries", async () => {
    // Alone, none of EUR (1200), USD cash (500) or GBP (125) beats AAPL (400) twice over; combined they do.
    expect(await queryTopNAssets(range, 2, { groupFiat: true })).toEqual([
      { symbol: "BTC", assetType: "crypto" }, { symbol: "USD", assetType: "fiat" },
    ])
    expect(await queryTopNAssets(range, 2)).toEqual([
      { symbol: "BTC", assetType: "crypto" }, { symbol: "EUR", assetType: "fiat" },
    ])
    const change = await queryAssetsPercentageChange(range, 2, { groupFiat: true })
    const last = change[1].percentages
    const total = 41000 + 300 + 3.5 + 1200 + 500 + 125 + 400
    expect(last.find((row) => row.assetType === "fiat")?.percentage).toBeCloseTo(1825 / total * 100, 8)
    expect(last.reduce((sum, row) => sum + row.percentage, 0)).toBeCloseTo(100, 8)
  })

  it("track the combined row in the rank and percentage-change charts with a USD price of 1", async () => {
    const rank = await queryTopCoinsRank(range, 10, { groupFiat: true })
    expect(rank.coins.map((coin) => `${coin.assetType}:${coin.coin}`)).toContain("fiat:USD")
    expect(rank.coins.map((coin) => `${coin.assetType}:${coin.coin}`)).not.toContain("fiat:EUR")
    // BTC, fiat USD, AAPL, USDT, crypto USD
    expect(rank.coins.find((coin) => coin.assetType === "fiat")?.rankData.map((point) => point.rank)).toEqual([2, 2])

    const change = await queryTopCoinsPercentageChangeData(range, 10, { groupFiat: true })
    const fiat = change.coins.find((coin) => coin.assetType === "fiat")!
    expect(fiat.percentageData.map((point) => point.price)).toEqual([0, 0])
    expect(fiat.percentageData[1].value).toBeCloseTo((1825 - 1725) / 1725 * 100, 8)
  })

  it("rank the combined row by value when a short currency outweighs it in units", async () => {
    // IBKR JPY -150,000 (about -$1,000) plus USD $5,000: worth $4,000, but the units add up to -145,000.
    await createAppDb()
    for (const uuid of ["s1", "s2"]) {
      insert(uuid, uuid === "s1" ? "2026-01-01T12:00:00.000Z" : "2026-01-02T12:00:00.000Z", [
        ["w1", "crypto", "BTC", 1, 40000, 40000],
        ["ibkr", "stock", "JPY", -150000, -1000, 1 / 150],
        ["ibkr", "stock", "USD", 5000, 5000, 1],
      ])
    }
    const rank = await queryTopCoinsRank(range, 10, { groupFiat: true })
    expect(rank.coins.find((coin) => coin.assetType === "fiat")?.rankData.map((point) => point.rank)).toEqual([2, 2])
    const change = await queryTopCoinsPercentageChangeData(range, 10, { groupFiat: true })
    expect(change.coins.map((coin) => `${coin.assetType}:${coin.coin}`)).toContain("fiat:USD")
  })

  it("leave the coin amount series to stored rows (the combined row opens CombinedFiatDetail instead)", async () => {
    // A fiat USD query only matches a real fiat USD entry (there is none here).
    expect(await queryCoinsAmountChange("USD", range, Infinity, "fiat")).toBeUndefined()
  })

  it("an FX move shows as a value change with no flow", async () => {
    const before = await queryCoinDataByUUID("s1")
    const after = await queryCoinDataByUUID("s2")
    const change = combinedFiatChange(before, after)
    expect(change.valueChange).toBeCloseTo(100, 10)
    expect(change.flow).toBe(0)
    expect(change.fxEffect).toBeCloseTo(100, 10)
  })

  it("detail lists each currency of the latest snapshot and the change since the first one in range", async () => {
    insert("s3", "2026-01-02T18:00:00.000Z", [
      ...snapshot2.filter((row) => row[2] !== "GBP"),
      ["others", "stock", "JPY..FIAT", 15000, 100, 1 / 150],
    ])
    const detail = await queryCombinedFiatDetail(range)
    expect(detail.latestAt).toBe("2026-01-02T18:00:00.000Z")
    expect(detail.firstAt).toBe("2026-01-01T12:00:00.000Z")
    expect(detail.parts.map((part) => [part.currency, part.amount, part.value])).toEqual([
      ["EUR", 1000, 1200], ["USD", 500, 500], ["JPY", 15000, 100],
    ])
    expect(detail.parts[2].rate).toBeCloseTo(150, 10)
    expect(detail.total).toBe(1800)
    // 1725 -> 1800: +100 EUR rate move, -125 GBP gone, +100 JPY came in
    expect(detail.change?.valueChange).toBeCloseTo(75, 10)
    expect(detail.change?.flow).toBeCloseTo(-125 + 100, 10)
    expect(detail.change?.fxEffect).toBeCloseTo(100, 10)
  })

  it("detail is empty without cash", async () => {
    const detail = await queryCombinedFiatDetail({ start: new Date("2030-01-01"), end: new Date("2030-01-02") })
    expect(detail).toEqual({ parts: [], total: 0 })
  })
})
