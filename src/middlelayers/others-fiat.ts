import type { OtherKind, TokenConfig } from "./datafetch/types"
import { currencyAlias, isSupportedCurrencyCode } from "./entities/currency"

type OtherEntry = TokenConfig["others"][number]
type KindFields = Pick<OtherEntry, "symbol" | "kind" | "kindSymbol">

const normalized = (symbol: string | undefined) => (symbol ?? "").trim().toUpperCase()

// The answer counts only for the symbol it was given for. 0.9.32 keeps unknown fields when
// it renames an entry, so a rename there leaves a stale answer that must not carry over.
export function answeredKind(entry: KindFields): OtherKind | undefined {
  if (entry.kind !== "fiat" && entry.kind !== "crypto") return undefined
  return normalized(entry.kindSymbol) === normalized(entry.symbol) ? entry.kind : undefined
}

export function isFiatCode(symbol: string): boolean {
  const code = symbol.trim()
  return /^[A-Za-z]{3}$/.test(code) && isSupportedCurrencyCode(code)
}

// Only a confirmed answer on a code the app knows makes an entry fiat.
export function isFiatOther(entry: KindFields): boolean {
  return answeredKind(entry) === "fiat" && isFiatCode(entry.symbol)
}

// The add/rename prompt is shown once, while the entry has a fiat code and no answer.
export function needsFiatKindAnswer(entry: KindFields): boolean {
  return isFiatCode(entry.symbol) && answeredKind(entry) === undefined
}

// Existing entries without an answer get the non-blocking "Set as fiat" action.
export function canSetAsFiat(entry: KindFields): boolean {
  return needsFiatKindAnswer(entry)
}

// Renaming to another code drops the old answer so the new code is asked about.
export function withOtherSymbol<T extends KindFields>(entry: T, symbol: string): T {
  if (normalized(symbol) === normalized(entry.symbol)) return { ...entry, symbol }
  const next = { ...entry, symbol }
  delete next.kind
  delete next.kindSymbol
  return next
}

// The stored custom price is kept on fiat entries so answering No later restores it.
export function withOtherKind<T extends KindFields>(entry: T, kind: OtherKind): T {
  return {
    ...entry, kind, kindSymbol: normalized(entry.symbol),
    ...(kind === "fiat" ? { symbol: normalized(entry.symbol) } : {}),
  }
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
export function hasActiveCustomPrice(entry: KindFields & Pick<OtherEntry, "price">): boolean {
  return !!entry.price && !isFiatOther(entry)
}

export function findOtherEntry<T extends KindFields>(
  others: readonly T[] | undefined, symbol: string, assetType: string,
): T | undefined {
  const wanted = symbol.trim().toUpperCase()
  return others?.find((item) => item.symbol?.trim().toUpperCase() === wanted &&
    isFiatOther(item) === (assetType === "fiat"))
}
