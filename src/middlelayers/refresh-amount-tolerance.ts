export function amountDifferenceIsNoise(before: number, after: number, priceUSD: number | undefined): boolean {
  const difference = Math.abs(after - before);
  return typeof priceUSD === "number" && Number.isFinite(priceUSD) && priceUSD > 0
    && difference * priceUSD < 0.01
    && (Math.max(Math.abs(before), Math.abs(after)) * priceUSD < 1
      || difference <= 0.001 * Math.max(Math.abs(before), Math.abs(after)));
}

export function amountsMatchForRefresh(before: number, after: number, priceUSD: number | undefined): boolean {
  // A newly present or fully vanished holding keeps its existing transaction semantics.
  return before === 0 || after === 0
    ? before === after
    : amountDifferenceIsNoise(before, after, priceUSD);
}
