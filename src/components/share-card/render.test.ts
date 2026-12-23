import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { SHARE_LOGO_HSL, drawShareCard, logoPolygon } from "./render"
import { trackLogoPeaks, trackLogoStrokeWidth } from "@/components/brand/track-logo-paths"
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

function drawOps(theme: "light" | "dark") {
  const model = buildShareCardModel({ input, options: defaultShareOptions(theme, "portrait"), currency: { currency: "USD", alias: "USD", symbol: "$", rate: 1 }, quoteColor: "green-up-red-down", t, locale: "en" })
  const { ctx, ops } = fakeCanvas()
  drawShareCard(ctx, model)
  return ops
}

// Reads --accent-data and --track-logo-tint for one theme block of src/style.css.
function cssLogoColors(theme: "light" | "dark") {
  const css = readFileSync(resolve(process.cwd(), "src/style.css"), "utf8")
  const block = theme === "light" ? /:root\s*\{([^}]*)\}/.exec(css)![1] : /\.dark\s*\{([^}]*)\}/.exec(css)![1]
  const read = (name: string) => new RegExp(`--${name}:\\s*([^;]+);`).exec(block)![1].trim()
  return { primary: read("accent-data"), tint: read("track-logo-tint") }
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
      const texts = draw({ orientation, topN: 10, showTotal: true, showCoinDetails: true, allocationStyle: "bars" })
      const footer = texts.find(({ text }) => text === "track3.dev")!
      const rows = texts.filter(({ text }) => / × /.test(text))
      expect(rows.length).toBe(10)
      for (const row of rows) expect(row.y).toBeLessThan(footer.y - 40)
    }
  })

  it.each(["light", "dark"] as const)("uses the TrackLogo colours from style.css (%s)", (theme) => {
    expect(SHARE_LOGO_HSL[theme]).toEqual(cssLogoColors(theme))
  })

  it.each(["light", "dark"] as const)("draws the Track3 mark from the shared geometry with no tile (%s)", (theme) => {
    const ops = drawOps(theme)
    const scale = 56 / 28
    const [x0, y0] = [72, 64]
    // The first two polygons drawn are the logo peaks, in order.
    const paths: typeof ops[] = []
    let current: typeof ops = []
    for (const op of ops) {
      if (op.op === "moveTo") current = [op]
      else if (op.op === "lineTo") current.push(op)
      else if (op.op === "stroke" && current.length) { paths.push(current); current = [] }
      if (paths.length === 2) break
    }
    const colors = SHARE_LOGO_HSL[theme]
    trackLogoPeaks.forEach((points, index) => {
      const expected = logoPolygon(points).map(([px, py]) => [x0 + px * scale, y0 + py * scale])
      expect(paths[index].map((op) => op.args)).toEqual(expected)
      const color = `hsl(${(index === 0 ? colors.primary : colors.tint).split(" ").join(", ")})`
      expect(paths[index][0].fillStyle).toBe(color)
      expect(paths[index][0].strokeStyle).toBe(color)
      expect(paths[index][0].lineWidth).toBeCloseTo(trackLogoStrokeWidth * scale)
      expect(paths[index][0].lineJoin).toBe("round")
    })
    // No rounded tile behind the mark.
    const tile = ops.find((op) => op.op === "roundRect" && op.args[0] >= x0 - 1 && op.args[0] <= x0 + 1 && op.args[1] < 140)
    expect(tile).toBeUndefined()
  })
})
