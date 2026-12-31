import type { AssetType } from "@/middlelayers/datafetch/types";
import {
  COMBINED_FIAT_SYMBOL, COMBINED_FIAT_TYPE, combinedFiatChange, isCombinableFiat, type GroupFiatOption,
} from "@/middlelayers/fiat-combine";

type HoldingPoint = {
  uuid: string;
  assetType: AssetType;
  symbol: string;
  amount: number;
  value: number;
};

export function displayWeekPercent(value?: number): string {
  if (value === undefined) return "—";
  const signed = Math.abs(value) < 0.05 ? 0 : value;
  return `${signed > 0 ? "+" : signed < 0 ? "−" : ""}${Math.abs(signed).toFixed(1)}%`;
}

export function holdingsWeekPriceChanges(
  rows: readonly HoldingPoint[],
  fromId: string,
  toId: string,
  options: GroupFiatOption = {},
): Record<string, number> {
  if (options.groupFiat) {
    const cash = rows.filter(isCombinableFiat);
    const others = holdingsWeekPriceChanges(rows.filter((row) => !isCombinableFiat(row)), fromId, toId);
    // The combined row's "price" move is the exchange-rate effect on the currency held, from
    // each currency's own amounts and values; money moved in or out is not a price change.
    const change = combinedFiatChange(cash.filter((row) => row.uuid === fromId), cash.filter((row) => row.uuid === toId));
    const hasBoth = cash.some((row) => row.uuid === fromId) && cash.some((row) => row.uuid === toId);
    return hasBoth && change.valueBefore > 0
      ? { ...others, [`${COMBINED_FIAT_TYPE}:${COMBINED_FIAT_SYMBOL}`]: change.fxEffect / change.valueBefore * 100 }
      : others;
  }
  const totals = new Map<string, { fromAmount: number; fromValue: number; toAmount: number; toValue: number }>();
  for (const row of rows) {
    if (row.uuid !== fromId && row.uuid !== toId) continue;
    const key = `${row.assetType}:${row.symbol}`;
    const item = totals.get(key) ?? { fromAmount: 0, fromValue: 0, toAmount: 0, toValue: 0 };
    if (row.uuid === fromId) {
      item.fromAmount += row.amount;
      item.fromValue += row.value;
    } else {
      item.toAmount += row.amount;
      item.toValue += row.value;
    }
    totals.set(key, item);
  }
  return Object.fromEntries([...totals].flatMap(([key, item]) => {
    if (item.fromAmount <= 0 || item.toAmount <= 0 || item.fromValue <= 0) return [];
    const fromPrice = item.fromValue / item.fromAmount;
    const toPrice = item.toValue / item.toAmount;
    return [[key, (toPrice / fromPrice - 1) * 100]];
  }));
}
