import type { AssetType } from "./datafetch/types"

// The hide list (blacklist) holds token symbols. It hides crypto and stock rows with that
// symbol, never a fiat holding with the same code: hiding a spam "CAD" token must not drop
// the user's CAD cash.
export function isHiddenAsset(
  hidden: ReadonlySet<string> | readonly string[],
  asset: { symbol: string; assetType?: AssetType | string },
): boolean {
  if (asset.assetType === "fiat") return false
  const symbol = asset.symbol.trim().toUpperCase()
  return "has" in hidden ? hidden.has(symbol) || hidden.has(asset.symbol.toUpperCase())
    : hidden.includes(symbol) || hidden.includes(asset.symbol.toUpperCase())
}
