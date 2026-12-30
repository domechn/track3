import { listStoredCurrencyRates } from "./configuration"

// USD per unit for each fiat code from the saved currency rates. Used to show a fiat
// Others entry in the list before a refresh has priced it; it never fetches or writes.
export async function storedFiatUnitPrices(): Promise<Record<string, number>> {
  const prices: Record<string, number> = { USD: 1 }
  const rates = await listStoredCurrencyRates().catch(() => [])
  for (const { currency, rate } of rates) {
    if (Number.isFinite(rate) && rate > 0) prices[currency.toUpperCase()] = 1 / rate
  }
  return prices
}

// The price the last refresh saved wins, so the list matches the snapshot totals.
export function fiatUnitPrice(code: string, saved: number | undefined, rates: Record<string, number>): number {
  if (saved !== undefined && Number.isFinite(saved) && saved > 0) return saved
  return rates[code.trim().toUpperCase()] ?? Number.NaN
}
