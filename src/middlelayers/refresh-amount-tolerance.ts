export function amountDifferenceIsNoise(before: number, after: number, priceUSD: number): boolean {
  const difference = Math.abs(after - before);
  return Number.isFinite(priceUSD) && priceUSD > 0
    && difference <= Math.max(1e-9, 1e-9 * Math.max(Math.abs(before), Math.abs(after)))
    && difference * priceUSD < 0.01;
}

export function amountsMatchForRefresh(before: number, after: number, priceUSD: number): boolean {
  // A newly present or fully vanished holding keeps its existing transaction semantics.
  return before === 0 || after === 0
    ? before === after
    : amountDifferenceIsNoise(before, after, priceUSD);
}
