import type { AssetType } from "../datafetch/types";
import { isBrokerCashSymbol } from "./currency";

export const INSIGNIFICANT_HOLDING_USD = 1;

export function isInsignificantHolding(holding: {
  symbol: string;
  assetType: AssetType;
  wallet?: string;
  value: number;
  price?: number;
  customPrice?: unknown;
  isStableCoin?: boolean;
  isBrokerCash?: boolean;
}): boolean {
  return Number.isFinite(holding.value) &&
    (!("price" in holding) ||
      typeof holding.price === "number" && Number.isFinite(holding.price) && holding.price > 0) &&
    holding.value < INSIGNIFICANT_HOLDING_USD &&
    !holding.customPrice &&
    !(holding.isBrokerCash ??
      (holding.assetType === "stock" && isBrokerCashSymbol(holding.symbol)));
}
