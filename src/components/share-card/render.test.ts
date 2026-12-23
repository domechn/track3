import { describe, expect, it } from "vitest"
import { drawShareCard } from "./render"
import { buildShareCardModel, defaultShareOptions, type ShareInput, type ShareOptions } from "./model"
import { fakeCanvas } from "./test-canvas"
import en from "@/i18n/locales/en.json"

const t = (key: string) => (en as Record<string, string>)[key] ?? key
const input: ShareInput = {
  holdings: ["BTC", "ETH", "SOL", "BNB", "USDT", "AAPL", "NVDA", "DOGE", "LUNA", "XRP", "ADA"].map((symbol, index) => ({
    key: `crypto:${symbol}`, symbol, assetType: "crypto", amount: index + 1, value: 1000 - index * 50, percentage: 10 - index * 0.5,
  })),
  totalValue: 9_876.54,
  partial: false,
  asOf: new Date(2026, 9, 31),
  returns: { status: "ok", percentage: -2.5, pnl: -321.09, coins: { "crypto:BTC": { percentage: -4.1, value: -40.99 } } },
}

function draw(options: Partial<ShareOptions>) {
  const model = buildShareCardModel({ input, options: { ...defaultShareOptions("dark", "portrait"), ...options }, currency: { currency: "USD", alias: "USD", symbol: "$", rate: 1 }, quoteColor: "green-up-red-down", t, locale: "en" })
  const { ctx, texts } = fakeCanvas()
  drawShareCard(ctx, model)
  return texts
}

const layouts: Partial<ShareOptions>[] = []
for (const orientation of ["portrait", "landscape"] as const)
  for (const allocationStyle of ["pie", "bars"] as const)
    for (const theme of ["light", "dark"] as const) layouts.push({ orientation, allocationStyle, theme })

describe("drawShareCard", () => {
  it.each(layouts)("draws no amount with money hidden (%o)", (layout) => {
    const texts = draw({ ...layout, topN: 10 })
    expect(texts.length).toBeGreaterThan(10)
    for (const { text } of texts) {
      expect(text).not.toMatch(/\$\s?\d/)
      expect(text).not.toContain("9,876")
    }
    expect(texts.map(({ text }) => text)).toEqual(expect.arrayContaining(["Track3 · Built by AckaLabs", "track3.dev", "−2.50%", "Others (1)"]))
  })

  it.each(layouts)("keeps every text inside the card with money shown (%o)", (layout) => {
    const texts = draw({ ...layout, topN: 10, showTotal: true, showPnl: true, showCoinDetails: true })
    const width = layout.orientation === "portrait" ? 1080 : 1600
    const height = layout.orientation === "portrait" ? 1350 : 900
    for (const { x, y } of texts) {
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThanOrEqual(width)
      expect(y).toBeGreaterThan(0)
      expect(y).toBeLessThan(height)
    }
    expect(texts.map(({ text }) => text)).toEqual(expect.arrayContaining(["$9,876.54", "−$321.09", "−$40.99"]))
  })

  it("draws the rows above the footer rule", () => {
    for (const orientation of ["portrait", "landscape"] as const) {
      const texts = draw({ orientation, topN: 10, showCoinDetails: true, allocationStyle: "bars" })
      const footer = texts.find(({ text }) => text === "track3.dev")!
      const rows = texts.filter(({ text }) => / × /.test(text))
      expect(rows.length).toBe(10)
      for (const row of rows) expect(row.y).toBeLessThan(footer.y - 40)
    }
  })
})
