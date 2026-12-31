import type { AssetType } from "./datafetch/types"
import { getAssetType } from "./datafetch/utils/coins"
import { brokerCashSymbols, isCashHolding } from "./entities/currency"

// Display-only "Combine fiat into USD" (configs.groupFiat). Every fiat Others entry and every
// IBKR cash balance is shown as one fiat USD row whose amount and value are the sum of the
// USD values. Nothing here is ever written back: stored snapshots, transactions, sync,
// exports and cost basis inputs keep each currency. Stablecoins are crypto and never merge;
// a crypto token named USD keeps its crypto identity. Stock rows whose symbol is a broker
// cash code are IBKR cash by the app's rule (isCashHolding), so they merge.
export const COMBINED_FIAT_SYMBOL = "USD"
export const COMBINED_FIAT_TYPE: AssetType = "fiat"

type Typed = { symbol: string; assetType?: AssetType }
type Valued = Typed & { amount: number; value: number; price?: number }

export function isCombinableFiat(asset: Typed): boolean {
  return isCashHolding({ assetType: getAssetType(asset), symbol: asset.symbol })
}

export function isCombinedFiatRow(asset: Typed): boolean {
  return asset.assetType === COMBINED_FIAT_TYPE && asset.symbol === COMBINED_FIAT_SYMBOL
}

// The combined row (fiat:USD) is also the identity a plain fiat USD Others entry has, so the
// rows a detail view should list for it are all combinable fiat rows.
export function rowsForCombinedFiat<T extends Typed>(rows: readonly T[]): T[] {
  return rows.filter(isCombinableFiat)
}

// Replaces the fiat rows of each group (all rows by default) with one fiat USD row placed
// where the group's first fiat row was. Returns the input array when nothing changes.
export function combineFiatRows<T extends Valued>(
  rows: T[],
  enabled: boolean,
  groupKey: (row: T) => string | undefined = () => "",
): T[] {
  if (!enabled || !rows.some(isCombinableFiat)) return rows
  const totals = new Map<string, { index: number; value: number }>()
  const out: (T | undefined)[] = []
  rows.forEach((row) => {
    if (!isCombinableFiat(row)) {
      out.push(row)
      return
    }
    const key = groupKey(row) ?? ""
    const total = totals.get(key)
    if (total) {
      total.value += row.value
      return
    }
    totals.set(key, { index: out.length, value: row.value })
    out.push(row)
  })
  for (const total of totals.values()) {
    const first = out[total.index] as T
    out[total.index] = {
      ...first,
      symbol: COMBINED_FIAT_SYMBOL,
      assetType: COMBINED_FIAT_TYPE,
      amount: total.value,
      value: total.value,
      ...("price" in first ? { price: 1 } : {}),
    }
  }
  return out as T[]
}

export type FiatPart = {
  currency: string
  amount: number
  value: number
  // units of the currency per 1 USD (0 when the value is 0)
  rate: number
}

// One entry per currency code, largest USD value first. IBKR USD cash and a fiat USD Others
// entry are both "USD".
export function fiatBreakdown(rows: readonly Valued[]): FiatPart[] {
  const parts = new Map<string, FiatPart>()
  for (const row of rows) {
    if (!isCombinableFiat(row)) continue
    const currency = row.symbol.toUpperCase()
    const part = parts.get(currency) ?? { currency, amount: 0, value: 0, rate: 0 }
    part.amount += row.amount
    part.value += row.value
    parts.set(currency, part)
  }
  return [...parts.values()]
    .map((part) => ({ ...part, rate: part.value ? part.amount / part.value : 0 }))
    .sort((a, b) => b.value - a.value || a.currency.localeCompare(b.currency))
}

export type CombinedFiatChange = {
  valueBefore: number
  valueAfter: number
  valueChange: number
  // USD value of currency that moved in (or out), each at its own later rate
  flow: number
  // the rest of the change: exchange-rate movement on held currency
  fxEffect: number
  // earlier USD value of the currencies held at both ends: the base fxEffect is a move on
  // (currency that arrived or left has no exchange-rate effect)
  fxBase: number
  parts: Array<{ currency: string; amountBefore: number; amountAfter: number; valueBefore: number; valueAfter: number }>
}

// The change of the combined row between two snapshots, built per currency: the combined
// "amount" is a USD figure, so its delta would turn exchange-rate movement into a trade.
export function combinedFiatChange(before: readonly Valued[], after: readonly Valued[]): CombinedFiatChange {
  const then = new Map(fiatBreakdown(before).map((part) => [part.currency, part]))
  const now = new Map(fiatBreakdown(after).map((part) => [part.currency, part]))
  const currencies = [...new Set([...now.keys(), ...then.keys()])]
  let flow = 0
  let fxBase = 0
  const parts = currencies.map((currency) => {
    const a = then.get(currency)
    const b = now.get(currency)
    if (a?.amount && b?.amount) fxBase += a.value
    const amountBefore = a?.amount ?? 0
    const amountAfter = b?.amount ?? 0
    const price = b && b.amount ? b.value / b.amount : a && a.amount ? a.value / a.amount : 0
    flow += (amountAfter - amountBefore) * price
    return { currency, amountBefore, amountAfter, valueBefore: a?.value ?? 0, valueAfter: b?.value ?? 0 }
  })
  const valueBefore = parts.reduce((sum, part) => sum + part.valueBefore, 0)
  const valueAfter = parts.reduce((sum, part) => sum + part.valueAfter, 0)
  const valueChange = valueAfter - valueBefore
  return { valueBefore, valueAfter, valueChange, flow, fxEffect: valueChange - flow, fxBase, parts }
}

export type GroupFiatOption = { groupFiat?: boolean }

// SQL for the same rule on stored rows: a fiat Others row is stored as stock "<CODE>..FIAT"
// (fiat-storage.ts) and IBKR cash as a stock row with a broker cash code.
export function sqlCashCondition(alias = ""): string {
  const column = (name: string) => `${alias}${name}`
  const codes = brokerCashSymbols().map((code) => `'${code}'`).join(", ")
  return `(${column("asset_type")} = 'stock' AND (${column("symbol")} GLOB '[A-Z][A-Z][A-Z]..FIAT' OR UPPER(${column("symbol")}) IN (${codes})))`
}

// Display identity expressions: with groupFiat every cash row reads as fiat USD.
export function sqlDisplayIdentity(alias = "") {
  const cash = sqlCashCondition(alias)
  return {
    type: `CASE WHEN ${cash} THEN '${COMBINED_FIAT_TYPE}' ELSE ${alias}asset_type END`,
    key: `CASE WHEN ${cash} THEN '${COMBINED_FIAT_SYMBOL}' ELSE UPPER(TRIM(${alias}symbol)) END`,
    trimmed: `CASE WHEN ${cash} THEN '${COMBINED_FIAT_SYMBOL}' ELSE TRIM(${alias}symbol) END`,
    symbol: `CASE WHEN ${cash} THEN '${COMBINED_FIAT_SYMBOL}' ELSE ${alias}symbol END`,
  }
}

// Gives each cash row the combined identity without summing, for code that already adds
// values per identity (value deltas, per-snapshot totals).
export function relabelFiatRows<T extends Typed>(rows: T[], enabled: boolean): T[] {
  if (!enabled || !rows.some(isCombinableFiat)) return rows
  return rows.map((row) => isCombinableFiat(row)
    ? { ...row, symbol: COMBINED_FIAT_SYMBOL, assetType: COMBINED_FIAT_TYPE }
    : row)
}

type ProfitCoin = Typed & {
  value: number | null; isUnknown?: true; percentage?: number | null;
  buyAmount: number; sellAmount: number; costAvgPrice: number; sellAvgPrice: number;
  realSpentValue?: number; unrecordedChange?: number;
}

// P&L rows (calculateTotalProfit().coins) for display: the combined row's P&L is the sum of
// each currency's P&L; its buys and sells are their USD values at price 1. The percentage is
// null ("—"): the per-currency bases are not comparable.
export function combineProfitCoins<T extends ProfitCoin>(coins: T[], enabled: boolean): T[] {
  if (!enabled || !coins.some(isCombinableFiat)) return coins
  const cash = coins.filter(isCombinableFiat)
  const unknown = cash.some((coin) => coin.isUnknown || coin.value === null)
  const sum = (pick: (coin: T) => number) => cash.reduce((total, coin) => total + pick(coin), 0)
  const combined = {
    ...cash[0],
    percentage: null,
    symbol: COMBINED_FIAT_SYMBOL,
    assetType: COMBINED_FIAT_TYPE,
    value: unknown ? null : sum((coin) => coin.value ?? 0),
    ...(unknown ? { isUnknown: true as const } : {}),
    buyAmount: sum((coin) => coin.buyAmount * coin.costAvgPrice),
    sellAmount: sum((coin) => coin.sellAmount * coin.sellAvgPrice),
    costAvgPrice: 1,
    sellAvgPrice: 1,
    realSpentValue: sum((coin) => coin.realSpentValue ?? 0),
    ...(cash.some((coin) => coin.unrecordedChange !== undefined) ? { unrecordedChange: sum((coin) => coin.unrecordedChange ?? 0) } : {}),
  } as T
  const index = coins.findIndex(isCombinableFiat)
  const rest = coins.filter((coin) => !isCombinableFiat(coin))
  return [...rest.slice(0, index), combined, ...rest.slice(index)]
}

// Trailing arguments for a display query: none when off, so calls stay exactly as before.
export function groupFiatArgs(groupFiat: boolean): [] | [GroupFiatOption] {
  return groupFiat ? [{ groupFiat: true }] : []
}
