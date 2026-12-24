import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { SHARE_LOGO_HSL, chipGrid, drawShareCard, logoPolygon, namesOnly } from "./render"
import { trackLogoPeaks, trackLogoStrokeWidth } from "@/components/brand/track-logo-paths"
import { SHARE_CARD_SIZE, buildShareCardModel, defaultShareOptions, type ShareInput, type ShareOptions } from "./model"
import { fakeCanvas } from "./test-canvas"
import en from "@/i18n/locales/en.json"
import zh from "@/i18n/locales/zh.json"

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

function drawFull(options: Partial<ShareOptions>) {
  const model = buildShareCardModel({ input, options: { ...defaultShareOptions("light", "portrait"), ...options }, currency: { currency: "USD", alias: "USD", symbol: "$", rate: 1 }, quoteColor: "green-up-red-down", t, locale: "en" })
  const { ctx, texts, ops } = fakeCanvas()
  drawShareCard(ctx, model)
  return { model, texts, ops }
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

// Large CNY/JPY/VND-size amounts: money and percentages shrink to fit, never end in an ellipsis.
describe("drawShareCard with large amounts", () => {
  const zhT = (key: string) => (zh as Record<string, string>)[key] ?? (en as Record<string, string>)[key] ?? key
  const symbols = ["BTC", "ETH", "SOL", "VERYLONGTOKENNAME", "BNB", "USDT", "AAPL", "NVDA", "DOGE", "XRP", "ADA", "TRX"]
  const big: ShareInput = {
    holdings: symbols.map((symbol, index) => ({ key: `crypto:${symbol}`, symbol, assetType: "crypto", amount: 12_345.678_9 / (index + 1),
      value: 40_000_000_000 / (index + 1), percentage: 32.4 / (index + 1) })),
    totalValue: 123_456_789_012.34,
    partial: false,
    asOf: new Date(2026, 9, 31),
    returns: { status: "ok", percentage: -1234.56, pnl: -12_345_678_901.23,
      coins: Object.fromEntries(symbols.map((symbol, index) => [`crypto:${symbol}`, { percentage: index % 2 ? -987.65 : 1234.56, value: (index % 2 ? -1 : 1) * 1_234_567_890.12 }])) },
  }
  const cny = { currency: "CNY", alias: "CNY", symbol: "¥", rate: 1 }
  const cases: { locale: "en" | "zh"; options: Partial<ShareOptions> }[] = []
  for (const locale of ["en", "zh"] as const)
    for (const orientation of ["portrait", "landscape"] as const)
      for (const allocationStyle of ["pie", "bars"] as const)
        for (const showReturn of [true, false]) cases.push({ locale, options: { orientation, allocationStyle, showReturn } })

  const render = ({ locale, options }: typeof cases[number]) => {
    const model = buildShareCardModel({ input: big, options: { ...defaultShareOptions("light", "portrait"), topN: 10, showTotal: true, showPnl: true, showCoinDetails: true, ...options },
      currency: cny, quoteColor: "green-up-red-down", t: locale === "zh" ? zhT : t, locale })
    const { ctx, texts } = fakeCanvas()
    drawShareCard(ctx, model)
    return { model, texts }
  }
  const size = (font: string) => Number(/(\d+(?:\.\d+)?)px/.exec(font)![1])
  const span = (entry: { x: number; width: number; align: string }) =>
    entry.align === "right" ? [entry.x - entry.width, entry.x] : entry.align === "center" ? [entry.x - entry.width / 2, entry.x + entry.width / 2] : [entry.x, entry.x + entry.width]

  it.each(cases)("draws every amount, percentage and the date in full (%o)", (item) => {
    const { model, texts } = render(item)
    const drawn = texts.map(({ text }) => text)
    const numbers = [model.asOf, ...model.metrics.map((metric) => metric.value),
      ...model.rows.flatMap((row) => [row.share, row.returnText, row.pnlText, row.details])].filter((text): text is string => !!text)
    expect(numbers).toEqual(expect.arrayContaining(["¥123,456,789,012.34", "−¥12,345,678,901.23"]))
    for (const text of numbers) expect(drawn).toContain(text)
    for (const text of drawn) if (/\d/.test(text)) expect(text).not.toContain("…")
  })

  it.each(cases)("keeps amounts inside the card, apart from each other and readable (%o)", (item) => {
    const { model, texts } = render(item)
    const { width } = SHARE_CARD_SIZE[model.orientation]
    for (const entry of texts) {
      const [left, right] = span(entry)
      expect(left, entry.text).toBeGreaterThanOrEqual(0)
      expect(right, entry.text).toBeLessThanOrEqual(width)
    }
    const metricValues = new Set(model.metrics.map((metric) => metric.value))
    for (const entry of texts) if (metricValues.has(entry.text)) expect(size(entry.font), entry.text).toBeGreaterThanOrEqual(30)
    const rowValues = new Set(model.rows.flatMap((row) => [row.share, row.returnText, row.pnlText, row.details]).filter(Boolean))
    for (const entry of texts) if (rowValues.has(entry.text)) expect(size(entry.font), entry.text).toBeGreaterThanOrEqual(14)
    // Texts on one baseline never overlap.
    for (const [index, a] of texts.entries()) for (const b of texts.slice(index + 1)) {
      if (Math.abs(a.y - b.y) > 1) continue
      const [al, ar] = span(a)
      const [bl, br] = span(b)
      expect(ar <= bl + 0.5 || br <= al + 0.5, `${a.text} / ${b.text}`).toBe(true)
    }
  })
})

// Owner report: with every option off the card was a short list of names over a blank third.
describe("drawShareCard fills the body for every option combination", () => {
  const sizeOf = (font: string) => Number(/(\d+(?:\.\d+)?)px/.exec(font)![1])
  const off = { showAllocation: false, showReturn: false } as const

  it.each(["portrait", "landscape"] as const)("draws names only as tiles filling the body (%s)", (orientation) => {
    const { model, texts, ops } = drawFull({ ...off, orientation, topN: 3 })
    expect(namesOnly(model)).toBe(true)
    const footer = texts.find(({ text }) => text === "track3.dev")!
    const names = texts.filter(({ text }) => ["BTC", "ETH", "SOL", "Others (8)"].includes(text))
    expect(names).toHaveLength(4)
    for (const name of names) expect(sizeOf(name.font)).toBeGreaterThanOrEqual(44)
    // One tinted tile per name; together they reach down to the footer.
    const tiles = ops.filter((op) => op.op === "roundRect" && op.args[2] > 100 && op.args[3] > 80 && op.args[1] > 200)
    expect(tiles).toHaveLength(4)
    const lowest = Math.max(...tiles.map((tile) => tile.args[1] + tile.args[3]))
    expect(footer.y - lowest).toBeLessThan(110)
    // No number is drawn: no share, return, amount or anything derived from them.
    for (const { text } of texts) if (text !== model.asOf && !/^Track3/.test(text) && text !== "track3.dev") expect(text).not.toMatch(/\d(?![^(]*\))/)
  })

  it("spreads a short list over the body and grows its type", () => {
    const { texts } = drawFull({ showAllocation: false, topN: 3 })
    const footer = texts.find(({ text }) => text === "track3.dev")!
    const others = texts.find(({ text }) => text === "Others (8)")!
    expect(footer.y - others.y).toBeLessThan(160)
    const btc = texts.find(({ text }) => text === "BTC")!
    expect(sizeOf(btc.font)).toBeGreaterThan(40)
  })

  it("keeps the colour dot clear of the coin name at large sizes", () => {
    const { texts } = drawFull({ showAllocation: false, topN: 3 })
    const btc = texts.find(({ text }) => text === "BTC")!
    // The fake canvas does not record arcs; the widest dot is 2 × 11.7 px, plus a 12 px gap.
    expect(btc.x - 72).toBeGreaterThanOrEqual(35)
  })

  it("picks a tile grid close to 2.6 : 1 tiles", () => {
    expect(chipGrid(4, 936, 900, 20)).toEqual({ columns: 1, rows: 4 })
    expect(chipGrid(11, 936, 900, 20)).toEqual({ columns: 2, rows: 6 })
    expect(chipGrid(6, 1456, 470, 20)).toEqual({ columns: 3, rows: 2 })
  })
})
