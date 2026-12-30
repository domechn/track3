import type { OtherKind, TokenConfig } from "./datafetch/types"
import { currencyAlias, isSupportedCurrencyCode } from "./entities/currency"

type OtherEntry = TokenConfig["others"][number]

export function isFiatCode(symbol: string): boolean {
  const code = symbol.trim()
  return /^[A-Za-z]{3}$/.test(code) && isSupportedCurrencyCode(code)
}

// Only a confirmed answer on a code the app knows makes an entry fiat.
export function isFiatOther(entry: Pick<OtherEntry, "symbol" | "kind">): boolean {
  return entry.kind === "fiat" && isFiatCode(entry.symbol)
}

// The add/rename prompt is shown once, while the entry has a fiat code and no answer.
export function needsFiatKindAnswer(entry: Pick<OtherEntry, "symbol" | "kind">): boolean {
  return isFiatCode(entry.symbol) && entry.kind === undefined
}

// Existing entries without an answer get the non-blocking "Set as fiat" action.
export function canSetAsFiat(entry: Pick<OtherEntry, "symbol" | "kind">): boolean {
  return needsFiatKindAnswer(entry)
}

// Renaming to another code drops the old answer so the new code is asked about.
export function withOtherSymbol<T extends Pick<OtherEntry, "symbol" | "kind">>(entry: T, symbol: string): T {
  if (symbol.trim().toUpperCase() === entry.symbol.trim().toUpperCase()) return { ...entry, symbol }
  const next = { ...entry, symbol }
  delete next.kind
  return next
}

// The stored custom price is kept on fiat entries so answering No later restores it.
export function withOtherKind<T extends Pick<OtherEntry, "symbol" | "kind">>(entry: T, kind: OtherKind): T {
  return { ...entry, kind, ...(kind === "fiat" ? { symbol: entry.symbol.trim().toUpperCase() } : {}) }
}

export function fiatCurrencyName(code: string, locale: string): string {
  const upper = code.trim().toUpperCase()
  try {
    const name = new Intl.DisplayNames([locale === "zh" ? "zh-CN" : "en"], { type: "currency" }).of(upper)
    if (name && name !== upper) return name
  } catch { /* Older WebKit without Intl.DisplayNames uses the English list below. */ }
  return currencyAlias(upper) ?? upper
}

// Custom prices belong to non-fiat entries only. A fiat entry keeps its old price
// unused, and that price must never reach a crypto or stock with the same symbol.
export function hasActiveCustomPrice(entry: Pick<OtherEntry, "symbol" | "kind" | "price">): boolean {
  return !!entry.price && !isFiatOther(entry)
}

export function findOtherEntry<T extends Pick<OtherEntry, "symbol" | "kind">>(
  others: readonly T[] | undefined, symbol: string, assetType: string,
): T | undefined {
  const wanted = symbol.trim().toUpperCase()
  return others?.find((item) => item.symbol?.trim().toUpperCase() === wanted &&
    isFiatOther(item) === (assetType === "fiat"))
}
