import type { AssetType } from "@/middlelayers/datafetch/types"
import type { CurrencyRateDetail, QuoteColor } from "@/middlelayers/types"
import { currencyWrapper, prettyPriceNumberToLocaleString } from "@/utils/currency"
import { directionPhysicalTone } from "@/utils/color"

// Share card: a locally rendered PNG of the portfolio. This module is pure: it turns loaded
// numbers and the user's options into the exact strings the canvas draws. Anything the
// options hide is never copied into the model, so the renderer, alt text and file name
// cannot leak it.

export type ShareRange = "7D" | "30D" | "1Y" | "All"
export const SHARE_RANGES: readonly ShareRange[] = ["7D", "30D", "1Y", "All"]
export type ShareTopN = 3 | 5 | 10
export const SHARE_TOP_N: readonly ShareTopN[] = [3, 5, 10]

export type ShareOptions = {
  // Money options: always start OFF (see defaultShareOptions) and are never persisted.
  showTotal: boolean
  showPnl: boolean
  showCoinDetails: boolean
  // Non-money options.
  holdings: "top" | "pick"
  topN: ShareTopN
  picked: string[]
  showAllocation: boolean
  allocationStyle: "pie" | "bars"
  showReturn: boolean
  range: ShareRange
  theme: "light" | "dark"
  orientation: "portrait" | "landscape"
}

export const MONEY_OPTION_KEYS = ["showTotal", "showPnl", "showCoinDetails"] as const

// Per-coin amount and price, multiplied out and divided by the allocation share, give the
// total. So they are only allowed together with Total value: turning them on turns Total on,
// and turning Total off turns them off.
export function applyShareOption<K extends keyof ShareOptions>(options: ShareOptions, key: K, value: ShareOptions[K]): ShareOptions {
  const next = { ...options, [key]: value }
  if (key === "showCoinDetails" && value === true) next.showTotal = true
  if (key === "showTotal" && value === false) next.showCoinDetails = false
  return next
}

export function defaultShareOptions(theme: "light" | "dark", orientation: "portrait" | "landscape"): ShareOptions {
  return {
    showTotal: false,
    showPnl: false,
    showCoinDetails: false,
    holdings: "top",
    topN: 5,
    picked: [],
    showAllocation: true,
    allocationStyle: "pie",
    showReturn: true,
    range: "30D",
    theme,
    orientation,
  }
}

// Only the fields below are read from the database rows; wallet and source fields are dropped
// by the loader before they reach this module.
export type ShareHolding = {
  key: string
  symbol: string
  assetType: AssetType
  amount: number
  value: number
  // Share of the portfolio in percent, from queryLatestAssetsPercentage().
  percentage: number
}

export type ShareCoinReturn = { percentage: number | null | undefined; value: number | null }

export type ShareReturnData =
  | { status: "ok"; percentage: number; pnl: number; coins: Record<string, ShareCoinReturn> }
  | { status: "unavailable"; reason: ShareReturnReason; coins?: Record<string, ShareCoinReturn>; pnl?: number | null }
  | { status: "loading" }

export type ShareReturnReason = "history" | "costBasis" | "noCost" | "error"

export type ShareInput = {
  holdings: ShareHolding[]
  totalValue: number
  partial: boolean
  asOf: Date | null
  returns: ShareReturnData
}

export type Tone = "gain" | "loss" | "neutral"

export type ShareMetric = { label: string; value: string; tone: Tone; note?: string }

export type ShareRow = {
  key: string
  symbol: string
  color: string
  others: boolean
  share?: string
  // 0..1 relative to the largest listed share, used for bar length.
  barRatio?: number
  // Percent share used for pie slices.
  slice?: number
  returnText?: string
  returnTone?: Tone
  pnlText?: string
  pnlTone?: Tone
  details?: string
}

export type ShareCardModel = {
  theme: "light" | "dark"
  orientation: "portrait" | "landscape"
  quoteColor: QuoteColor
  brand: string
  title: string
  asOf: string
  partialNote?: string
  metrics: ShareMetric[]
  allocation?: "pie" | "bars"
  columns: { asset: string; share?: string; ret?: string; pnl?: string }
  rows: ShareRow[]
  emptyNote?: string
  footer: [string, string]
  altText: string
}

export type Translate = (key: string) => string

// Categorical slots (dataviz reference palette, light / dark steps). There are seven, so rows
// from the eighth on take the neutral "Others" colour instead of a new hue, and the donut
// merges their slices with "Others".
const LIGHT_SLOTS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2"]
const DARK_SLOTS = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef"]
const OTHERS_LIGHT = "#9a9a9a"
const OTHERS_DARK = "#6f6f6f"

export const SHARE_FOOTER: [string, string] = ["Track3 · Built by AckaLabs", "track3.dev"]

const MINUS = "\u2212"

export function formatSignedPercent(value: number, digits = 2): string {
  const rounded = Number(value.toFixed(digits))
  const sign = rounded > 0 ? "+" : rounded < 0 ? MINUS : ""
  return `${sign}${Math.abs(rounded).toFixed(digits)}%`
}

export function formatShare(value: number): string {
  const safe = Math.max(0, value)
  return `${safe < 0.1 && safe > 0 ? "<0.1" : safe.toFixed(1)}%`
}

export function formatMoney(valueInUsd: number, currency: CurrencyRateDetail, signed = false): string {
  const converted = currencyWrapper(currency)(valueInUsd)
  const rounded = Number(converted.toFixed(2))
  const sign = rounded < 0 ? MINUS : signed && rounded > 0 ? "+" : ""
  return `${sign}${currency.symbol}${Math.abs(rounded).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function formatAmount(amount: number): string {
  const abs = Math.abs(amount)
  const digits = abs >= 1000 ? 2 : abs >= 1 ? 4 : 8
  return amount.toLocaleString("en-US", { maximumFractionDigits: digits })
}

// value ÷ amount carries floating-point noise (182446.74 / 182446.74000000002 is
// 0.9999999999999999) and the price formatter truncates, so round to 12 significant digits first.
export function formatPrice(valueInUsd: number, currency: CurrencyRateDetail): string {
  const price = currencyWrapper(currency)(valueInUsd)
  return `${currency.symbol}${prettyPriceNumberToLocaleString(Number.isFinite(price) ? Number(price.toPrecision(12)) : price)}`
}

function tone(value: number | null | undefined, quoteColor: QuoteColor): Tone {
  return directionPhysicalTone(value, quoteColor)
}

// Positive holdings, largest first; the order the card and the coin picker use.
export function sortedHoldings(holdings: readonly ShareHolding[]): ShareHolding[] {
  return holdings.filter((holding) => holding.value > 0)
    .sort((a, b) => b.value - a.value || a.symbol.localeCompare(b.symbol))
}

// Top N or hand-picked holdings, largest first; everything else is merged into one row.
export function selectHoldings(holdings: readonly ShareHolding[], options: Pick<ShareOptions, "holdings" | "topN" | "picked">): {
  listed: ShareHolding[]
  rest: ShareHolding[]
} {
  const sorted = sortedHoldings(holdings)
  if (options.holdings === "top") return { listed: sorted.slice(0, options.topN), rest: sorted.slice(options.topN) }
  const picked = new Set(options.picked)
  return { listed: sorted.filter((holding) => picked.has(holding.key)), rest: sorted.filter((holding) => !picked.has(holding.key)) }
}

const reasonKey: Record<ShareReturnReason, string> = {
  history: "share.reason.history",
  costBasis: "share.reason.costBasis",
  noCost: "share.reason.noCost",
  error: "share.reason.error",
}

function coinReturnText(coin: ShareCoinReturn | undefined): { text: string; value?: number } {
  const value = coin?.percentage
  return typeof value === "number" && Number.isFinite(value) ? { text: formatSignedPercent(value), value } : { text: "—" }
}

export function buildShareCardModel({ input, options, currency, quoteColor, t, locale }: {
  input: ShareInput
  options: ShareOptions
  currency: CurrencyRateDetail
  quoteColor: QuoteColor
  t: Translate
  locale: string
}): ShareCardModel {
  const slots = options.theme === "dark" ? DARK_SLOTS : LIGHT_SLOTS
  const othersColor = options.theme === "dark" ? OTHERS_DARK : OTHERS_LIGHT
  const rangeLabel = t(`share.range.${options.range}`)
  const returns = input.returns
  const coins = returns.status === "loading" ? undefined : returns.coins
  const historyMissing = returns.status === "unavailable" && returns.reason === "history"
  const metrics: ShareMetric[] = []

  if (options.showReturn) {
    const label = t("share.card.return").replace("{range}", rangeLabel)
    if (returns.status === "ok") {
      metrics.push({ label, value: formatSignedPercent(returns.percentage), tone: tone(returns.percentage, quoteColor), note: t("share.card.returnNote") })
    } else {
      metrics.push({ label, value: "—", tone: "neutral", note: returns.status === "loading" ? t("share.card.loading") : t(reasonKey[returns.reason]) })
    }
  }
  if (options.showPnl) {
    const label = t("share.card.pnl").replace("{range}", rangeLabel)
    const pnl = returns.status === "ok" ? returns.pnl
      : returns.status === "unavailable" && returns.reason === "noCost" && typeof returns.pnl === "number" ? returns.pnl : null
    if (pnl !== null) {
      metrics.push({ label, value: formatMoney(pnl, currency, true), tone: tone(pnl, quoteColor) })
    } else {
      metrics.push({ label, value: "—", tone: "neutral", note: returns.status === "loading" ? t("share.card.loading") : t(reasonKey[returns.status === "unavailable" ? returns.reason : "error"]) })
    }
  }
  if (options.showTotal) {
    metrics.push({ label: t("share.card.total"), value: formatMoney(input.totalValue, currency), tone: "neutral" })
  }

  const { listed, rest } = selectHoldings(input.holdings, options)
  const shares = [...listed.map((holding) => holding.percentage), rest.reduce((sum, holding) => sum + holding.percentage, 0)]
  const maxShare = Math.max(...shares, 0)
  const rows: ShareRow[] = listed.map((holding, index) => {
    const row: ShareRow = {
      key: holding.key,
      symbol: holding.symbol,
      color: index < slots.length ? slots[index] : othersColor,
      others: false,
    }
    if (options.showAllocation) {
      row.share = formatShare(holding.percentage)
      row.slice = Math.max(0, holding.percentage)
      row.barRatio = maxShare > 0 ? Math.max(0, holding.percentage) / maxShare : 0
    }
    const coin = historyMissing ? undefined : coins?.[holding.key]
    if (options.showReturn) {
      const result = coinReturnText(coin)
      row.returnText = result.text
      row.returnTone = tone(result.value, quoteColor)
    }
    if (options.showPnl) {
      const value = coin?.value
      row.pnlText = typeof value === "number" && Number.isFinite(value) ? formatMoney(value, currency, true) : "—"
      row.pnlTone = tone(typeof value === "number" ? value : undefined, quoteColor)
    }
    // Coin details never appear without Total value (see applyShareOption).
    if (options.showCoinDetails && options.showTotal && holding.amount !== 0) {
      row.details = `${formatAmount(holding.amount)} × ${formatPrice(holding.value / holding.amount, currency)}`
    }
    return row
  })
  if (rest.length > 0) {
    const restShare = shares[shares.length - 1]
    rows.push({
      key: "others",
      symbol: t("share.card.others").replace("{count}", String(rest.length)),
      color: othersColor,
      others: true,
      ...(options.showAllocation ? { share: formatShare(restShare), slice: Math.max(0, restShare), barRatio: maxShare > 0 ? Math.max(0, restShare) / maxShare : 0 } : {}),
    })
  }

  const asOf = input.asOf
    ? t("share.card.asOf").replace("{date}", new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-GB", { day: "numeric", month: "short", year: "numeric" }).format(input.asOf))
    : ""
  const columns = {
    asset: t("share.card.asset"),
    ...(options.showAllocation ? { share: t("share.card.share") } : {}),
    ...(options.showReturn ? { ret: rangeLabel } : {}),
    ...(options.showPnl ? { pnl: t("share.card.pnlShort") } : {}),
  }
  const model: ShareCardModel = {
    theme: options.theme,
    orientation: options.orientation,
    quoteColor,
    brand: "Track3",
    title: t("share.card.title"),
    asOf,
    ...(input.partial ? { partialNote: t("share.card.partial") } : {}),
    metrics,
    ...(options.showAllocation ? { allocation: options.allocationStyle } : {}),
    columns,
    rows,
    ...(listed.length === 0 ? { emptyNote: t("share.card.empty") } : {}),
    footer: SHARE_FOOTER,
    altText: "",
  }
  model.altText = shareAltText(model, t)
  return model
}

// Alt text is assembled only from strings already on the card.
export function shareAltText(model: ShareCardModel, t: Translate): string {
  const parts = [`${model.brand} — ${model.title}`]
  if (model.asOf) parts.push(model.asOf)
  for (const metric of model.metrics) parts.push(`${metric.label}: ${metric.value}${metric.note && metric.value === "—" ? ` (${metric.note})` : ""}`)
  const rows = model.rows.map((row) => [row.symbol, row.details, row.share, row.returnText, row.pnlText].filter(Boolean).join(" "))
  if (rows.length) parts.push(`${t("share.card.holdings")}: ${rows.join(", ")}`)
  parts.push(model.footer.join(" · "))
  return parts.join(". ")
}

// The file name only carries the snapshot date, never an amount.
export function shareFileName(asOf: Date | null, now = new Date()): string {
  const date = asOf ?? now
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${["track3", "share", date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join("-")}.png`
}

export const SHARE_CARD_SIZE = {
  portrait: { width: 1080, height: 1350 },
  landscape: { width: 1600, height: 900 },
} as const

// A return is only shown when the stored history spans the requested range.
export const DAY_MS = 86_400_000
const RANGE_DAYS: Record<Exclude<ShareRange, "All">, number> = { "7D": 7, "30D": 30, "1Y": 365 }

export function hasHistoryFor(dates: readonly Date[], range: ShareRange): boolean {
  if (dates.length < 2) return false
  const times = dates.map((date) => date.getTime()).sort((a, b) => a - b)
  if (range === "All") return true
  const latest = times[times.length - 1]
  // One day of slack: daily snapshots are not taken at the same minute.
  return times[0] <= latest - RANGE_DAYS[range] * DAY_MS + DAY_MS
}

type ProfitLike = {
  total: number | null
  knownTotal?: number | null
  percentage?: number | null
  coins: { symbol: string; assetType: AssetType; value: number | null; percentage?: number | null; isUnknown?: true }[]
}

// Maps calculateTotalProfit() into card data without computing any new number.
export function shareReturnFromProfit(profit: ProfitLike, identity: (coin: { symbol: string; assetType: AssetType }) => string): ShareReturnData {
  const coins: Record<string, ShareCoinReturn> = {}
  // A coin with unknown cost basis has only a partial P/L; show a dash, as the Profit page does.
  for (const coin of profit.coins) coins[identity(coin)] = coin.isUnknown ? { percentage: null, value: null } : { percentage: coin.percentage, value: coin.value }
  if (profit.total === null) return { status: "unavailable", reason: "costBasis", coins, pnl: null }
  if (typeof profit.percentage !== "number" || !Number.isFinite(profit.percentage)) {
    return { status: "unavailable", reason: "noCost", coins, pnl: profit.total }
  }
  return { status: "ok", percentage: profit.percentage, pnl: profit.total, coins }
}
