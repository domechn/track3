import type { AssetType } from "../datafetch/types"

// Fiat holdings (Others entries confirmed as a currency) are never written with
// asset_type "fiat": 0.9.32 and older only accept crypto or stock rows and reject a whole
// refresh that carries anything else. They are stored as stock rows whose symbol is
// `<CODE>..FIAT`. No exchange ticker contains "..", IBKR positions with that form are
// dropped (see ibkr.ts), and the form passes every 0.9.32 symbol rule, so the row can never
// collide with a real crypto or stock identity. Only this app maps it back to fiat.
// See docs/sync.md "Fiat holdings and older devices".
const STORED_FIAT_SUFFIX = "..FIAT"
const STORED_FIAT_PATTERN = /^([A-Z]{3})\.\.FIAT$/

export function storedFiatSymbol(code: string): string {
  const upper = code.trim().toUpperCase()
  if (!/^[A-Z]{3}$/.test(upper)) throw new Error("fiat holding needs a three-letter currency code")
  return `${upper}${STORED_FIAT_SUFFIX}`
}

export function isStoredFiatSymbol(symbol: unknown): boolean {
  return typeof symbol === "string" && STORED_FIAT_PATTERN.test(symbol)
}

type TypedRow = { asset_type?: unknown; assetType?: unknown; symbol?: unknown }
const TYPE_KEYS = ["asset_type", "assetType"] as const

// Rows can carry the type under asset_type (database), assetType (app) or both.
function typeKeys(row: TypedRow): Array<(typeof TYPE_KEYS)[number]> {
  return TYPE_KEYS.filter((key) => key in row)
}

// In-app form -> stored form. Rows that are not fiat are returned unchanged (same object).
export function encodeStoredAssetRow<T extends object>(row: T): T {
  const typed = row as TypedRow
  const keys = typeKeys(typed)
  if (!keys.some((key) => typed[key] === "fiat")) return row
  const next: Record<string, unknown> = { ...row, symbol: storedFiatSymbol(String(typed.symbol ?? "")) }
  for (const key of keys) next[key] = "stock"
  return next as T
}

export function encodeStoredAssetRows<T extends object>(rows: T[]): T[] {
  return rows.map(encodeStoredAssetRow)
}

// Stored form -> in-app form. Only a stock row with the reserved symbol becomes fiat.
export function decodeStoredAssetRow<T extends object>(row: T): T {
  if (!row || typeof row !== "object") return row
  const typed = row as TypedRow
  const keys = typeKeys(typed)
  if (!keys.length || !keys.every((key) => typed[key] === "stock") || !isStoredFiatSymbol(typed.symbol)) return row
  const next: Record<string, unknown> = { ...row, symbol: String(typed.symbol).slice(0, 3) }
  for (const key of keys) next[key] = "fiat"
  return next as T
}

export function decodeStoredAssetRows<T extends object>(rows: T[]): T[] {
  return rows.map(decodeStoredAssetRow)
}

// The (type, symbol) pair to use in SQL parameters that match stored rows.
export function storedIdentity(asset: { assetType: AssetType | string; symbol: string }): { assetType: "crypto" | "stock" | string; symbol: string } {
  return asset.assetType === "fiat"
    ? { assetType: "stock", symbol: storedFiatSymbol(asset.symbol) }
    : { assetType: asset.assetType, symbol: asset.symbol }
}

// Stored symbols a symbol-only query must match: the symbol itself and, for a
// three-letter code, the stored fiat form. Callers filter the decoded rows by type.
export function storedSymbolsFor(symbol: string): string[] {
  return /^[A-Za-z]{3}$/.test(symbol.trim()) ? [symbol, storedFiatSymbol(symbol)] : [symbol]
}

export function storedSymbolCondition(symbol: string, column = "symbol"): { sql: string; values: string[] } {
  const values = storedSymbolsFor(symbol)
  return { sql: `${column} IN (${values.map(() => "?").join(", ")})`, values }
}

// The symbol to show for a stored symbol when the row type is not at hand.
export function plainSymbol(symbol: string): string {
  return isStoredFiatSymbol(symbol) ? symbol.slice(0, 3) : symbol
}
