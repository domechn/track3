import { describe, expect, it } from "vitest"
import {
  MONEY_OPTION_KEYS,
  SHARE_FOOTER,
  buildShareCardModel,
  defaultShareOptions,
  hasHistoryFor,
  selectHoldings,
  shareFileName,
  shareReturnFromProfit,
  type ShareHolding,
  type ShareInput,
  type ShareOptions,
} from "./model"
import en from "@/i18n/locales/en.json"

const t = (key: string) => (en as Record<string, string>)[key] ?? key
const usd = { currency: "USD", alias: "USD", symbol: "$", rate: 1 }
const holding = (symbol: string, value: number, percentage: number, amount = 1): ShareHolding =>
  ({ key: `crypto:${symbol}`, symbol, assetType: "crypto", amount, value, percentage })
const holdings = [
  holding("BTC", 50_000, 50, 0.8), holding("ETH", 20_000, 20, 8), holding("SOL", 12_000, 12, 70),
  holding("DOGE", 8_000, 8, 50_000), holding("LUNA", 6_000, 6, 1000), holding("XRP", 4_000, 4, 3000),
]
const input = (overrides: Partial<ShareInput> = {}): ShareInput => ({
  holdings,
  totalValue: 100_000,
  partial: false,
  asOf: new Date(2026, 9, 31),
  returns: {
    status: "ok", percentage: 4.75, pnl: 4_534.21,
    coins: {
      "crypto:BTC": { percentage: 7.32, value: 3_412.5 },
      "crypto:ETH": { percentage: -3.4, value: -704.12 },
      "crypto:LUNA": { percentage: -61.2, value: -9_465.8 },
    },
  },
  ...overrides,
})
const build = (options: Partial<ShareOptions> = {}, data = input()) => buildShareCardModel({
  input: data, options: { ...defaultShareOptions("dark", "portrait"), ...options }, currency: usd, quoteColor: "green-up-red-down", t, locale: "en",
})
const allText = (model: ReturnType<typeof build>) => JSON.stringify(model)

describe("share card options", () => {
  it("starts with every money option off and allocation and return on", () => {
    const options = defaultShareOptions("light", "landscape")
    for (const key of MONEY_OPTION_KEYS) expect(options[key]).toBe(false)
    expect(options).toMatchObject({ showAllocation: true, showReturn: true, holdings: "top", topN: 5, range: "30D", theme: "light", orientation: "landscape" })
  })
})

describe("selectHoldings", () => {
  it("lists the top N by value and merges the rest", () => {
    const { listed, rest } = selectHoldings(holdings, { holdings: "top", topN: 3, picked: [] })
    expect(listed.map((row) => row.symbol)).toEqual(["BTC", "ETH", "SOL"])
    expect(rest.map((row) => row.symbol)).toEqual(["DOGE", "LUNA", "XRP"])
  })

  it("keeps hand-picked coins, including losing ones, in value order", () => {
    const { listed, rest } = selectHoldings(holdings, { holdings: "pick", topN: 5, picked: ["crypto:LUNA", "crypto:ETH"] })
    expect(listed.map((row) => row.symbol)).toEqual(["ETH", "LUNA"])
    expect(rest).toHaveLength(4)
  })
})

describe("buildShareCardModel", () => {
  it("shows no amounts anywhere when money options are off", () => {
    const model = build({ topN: 10 })
    const text = allText(model)
    expect(text).not.toMatch(/\$\s?\d/)
    expect(text).not.toContain("100,000")
    expect(model.metrics.map((metric) => metric.label)).toEqual(["Return · 30D"])
    expect(model.rows.every((row) => row.pnlText === undefined && row.details === undefined)).toBe(true)
    expect(model.altText).not.toMatch(/\d{1,3},\d{3}\.\d\d/)
  })

  it("adds total, P/L and per-coin amount and price only when switched on", () => {
    const model = build({ showTotal: true, showPnl: true, showCoinDetails: true })
    expect(model.metrics.map((metric) => [metric.label, metric.value])).toEqual([
      ["Return · 30D", "+4.75%"], ["Profit/loss · 30D", "+$4,534.21"], ["Total value", "$100,000.00"],
    ])
    expect(model.rows[0]).toMatchObject({ symbol: "BTC", share: "50.0%", returnText: "+7.32%", pnlText: "+$3,412.50", details: "0.8 × $62,500.00" })
    expect(model.altText).toContain("Total value: $100,000.00")
  })

  it("shows losses as negative numbers for hand-picked losing coins", () => {
    const model = build({ holdings: "pick", picked: ["crypto:LUNA"], showPnl: true })
    expect(model.rows[0]).toMatchObject({ symbol: "LUNA", share: "6.0%", returnText: "−61.20%", returnTone: "loss", pnlText: "−$9,465.80", pnlTone: "loss" })
    expect(model.rows[1]).toMatchObject({ others: true, symbol: "Others (5)", share: "94.0%" })
  })

  it("follows the quote colour setting for tones", () => {
    const model = buildShareCardModel({ input: input(), options: defaultShareOptions("dark", "portrait"), currency: usd, quoteColor: "red-up-green-down", t, locale: "en" })
    expect(model.metrics[0].tone).toBe("loss")
  })

  it("shows a dash with a reason instead of a guessed return", () => {
    const history = build({ showPnl: true }, input({ returns: { status: "unavailable", reason: "history" } }))
    expect(history.metrics).toEqual([
      { label: "Return · 30D", value: "—", tone: "neutral", note: "Not enough history for this range" },
      { label: "Profit/loss · 30D", value: "—", tone: "neutral", note: "Not enough history for this range" },
    ])
    expect(history.rows.slice(0, -1).every((row) => row.returnText === "—" && row.pnlText === "—")).toBe(true)
    const cost = build({}, input({ returns: { status: "unavailable", reason: "costBasis", coins: { "crypto:BTC": { percentage: 7.32, value: 3412.5 }, "crypto:ETH": { percentage: null, value: null } }, pnl: null } }))
    expect(cost.metrics[0]).toMatchObject({ value: "—", note: "Cost basis missing for some coins" })
    expect(cost.rows[0].returnText).toBe("+7.32%")
    expect(cost.rows[1].returnText).toBe("—")
    expect(cost.altText).toContain("Return · 30D: — (Cost basis missing for some coins)")
  })

  it("scales the money in the display currency", () => {
    const model = buildShareCardModel({
      input: input(), options: { ...defaultShareOptions("dark", "portrait"), showTotal: true },
      currency: { currency: "CNY", alias: "CNY", symbol: "¥", rate: 7.1 }, quoteColor: "green-up-red-down", t, locale: "en",
    })
    expect(model.metrics.at(-1)!.value).toBe("¥710,000.00")
  })

  it("hides allocation columns when the option is off", () => {
    const model = build({ showAllocation: false })
    expect(model.allocation).toBeUndefined()
    expect(model.columns.share).toBeUndefined()
    expect(model.rows.every((row) => row.share === undefined && row.slice === undefined)).toBe(true)
  })

  it("never contains wallet or exchange fields even if a row carries them", () => {
    const leaky = holdings.map((row) => ({ ...row, wallet: "0xabc123wallet", walletAlias: "Binance main" }))
    const model = build({ showTotal: true, showPnl: true, showCoinDetails: true, topN: 10 }, input({ holdings: leaky }))
    expect(allText(model)).not.toContain("0xabc123wallet")
    expect(allText(model)).not.toContain("Binance")
  })

  it("always carries the footer", () => {
    expect(build().footer).toEqual(SHARE_FOOTER)
    expect(SHARE_FOOTER).toEqual(["Track3 · Built by AckaLabs", "track3.dev"])
  })

  it("folds rows past the seventh into the neutral colour", () => {
    const many = Array.from({ length: 10 }, (_, index) => holding(`C${index}`, 1000 - index, 10))
    const model = build({ topN: 10 }, input({ holdings: many }))
    expect(new Set(model.rows.slice(0, 7).map((row) => row.color)).size).toBe(7)
    expect(new Set(model.rows.slice(7).map((row) => row.color)).size).toBe(1)
  })
})

describe("shareFileName", () => {
  it("only carries the snapshot date", () => {
    expect(shareFileName(new Date(2026, 9, 31))).toBe("track3-share-2026-10-31.png")
  })
})

describe("hasHistoryFor", () => {
  const day = 86_400_000
  const latest = new Date("2026-10-31T08:00:00Z").getTime()
  const dates = (days: number[]) => days.map((offset) => new Date(latest - offset * day))
  it("needs at least two snapshots", () => {
    expect(hasHistoryFor(dates([0]), "All")).toBe(false)
    expect(hasHistoryFor(dates([1, 0]), "All")).toBe(true)
  })
  it("needs history that spans the range", () => {
    expect(hasHistoryFor(dates([6, 0]), "7D")).toBe(true)
    expect(hasHistoryFor(dates([5, 0]), "7D")).toBe(false)
    expect(hasHistoryFor(dates([31, 0]), "30D")).toBe(true)
    expect(hasHistoryFor(dates([200, 0]), "1Y")).toBe(false)
    expect(hasHistoryFor(dates([365, 0]), "1Y")).toBe(true)
  })
})

describe("shareReturnFromProfit", () => {
  const identity = (coin: { symbol: string; assetType: string }) => `${coin.assetType}:${coin.symbol}`
  it("passes calculateTotalProfit numbers through unchanged", () => {
    expect(shareReturnFromProfit({ total: 12.5, percentage: 3.2, coins: [{ symbol: "BTC", assetType: "crypto", value: 12.5, percentage: 3.2 }] }, identity))
      .toEqual({ status: "ok", percentage: 3.2, pnl: 12.5, coins: { "crypto:BTC": { percentage: 3.2, value: 12.5 } } })
  })
  it("reports missing cost basis and zero cost instead of a number", () => {
    expect(shareReturnFromProfit({ total: null, percentage: null, coins: [] }, identity)).toMatchObject({ status: "unavailable", reason: "costBasis" })
    expect(shareReturnFromProfit({ total: 5, percentage: undefined, coins: [] }, identity)).toMatchObject({ status: "unavailable", reason: "noCost", pnl: 5 })
  })
})
