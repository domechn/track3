import { useEffect, useState } from "react"
import { calculateTotalProfit, getAvailableDates, queryLatestAssetsPercentage, queryTotalValue } from "@/middlelayers/charts"
import { summaryPresetRange } from "@/middlelayers/summary-range"
import { combineProfitCoins } from "@/middlelayers/fiat-combine"
import { useGroupFiat } from "@/contexts/group-fiat"
import { getAssetIdentity } from "@/middlelayers/datafetch/utils/coins"
import { hasHistoryFor, shareReturnFromProfit, type ShareHolding, type ShareInput, type ShareRange, type ShareReturnData } from "./model"

type Base = Omit<ShareInput, "returns"> & { dates: Date[] }

// Explicit field copy: wallet, source and any other row fields never reach the card model.
export function toShareHoldings(rows: readonly { coin: string; assetType: ShareHolding["assetType"]; amount: number; value: number; percentage: number }[]): ShareHolding[] {
  return rows.map((row) => ({
    key: getAssetIdentity({ symbol: row.coin, assetType: row.assetType }),
    symbol: row.coin,
    assetType: row.assetType,
    amount: row.amount,
    value: row.value,
    percentage: row.percentage,
  }))
}

// The card lists only positive holdings, so their shares are taken of the positive sum and
// add up to 100% even when a holding has a negative value.
export function positiveShares(holdings: readonly ShareHolding[]): ShareHolding[] {
  const positive = holdings.reduce((sum, holding) => sum + Math.max(0, holding.value), 0)
  return holdings.map((holding) => ({ ...holding, percentage: positive > 0 && holding.value > 0 ? holding.value / positive * 100 : 0 }))
}

// Read-only: the latest snapshot's holdings (queryLatestAssetsPercentage), its partial flag
// (queryTotalValue) and, per range, the cost-basis profit the Profit page shows
// (calculateTotalProfit over summaryPresetRange). The total is the sum of the same rows the
// card lists, so a blacklisted coin left in the latest snapshot is in neither.
// With groupFiat (display only) fiat and broker cash is one USD holding and its P/L is the sum
// of each currency's P/L.
export async function loadShareBase(groupFiat = false): Promise<Base> {
  const [rows, total, dates] = await Promise.all([(groupFiat ? queryLatestAssetsPercentage(undefined, { groupFiat }) : queryLatestAssetsPercentage()), queryTotalValue(), getAvailableDates()])
  const holdings = toShareHoldings(rows)
  return {
    holdings: positiveShares(holdings),
    totalValue: holdings.reduce((sum, holding) => sum + holding.value, 0),
    partial: !!total.partial,
    asOf: dates.at(-1) ?? null,
    dates,
  }
}

export async function loadShareReturn(dates: readonly Date[], range: ShareRange, groupFiat = false): Promise<ShareReturnData> {
  if (!hasHistoryFor(dates, range)) return { status: "unavailable", reason: "history" }
  const dateRange = summaryPresetRange(dates, range)
  if (!dateRange) return { status: "unavailable", reason: "history" }
  try {
    const profit = await calculateTotalProfit(dateRange)
    return shareReturnFromProfit({ ...profit, coins: combineProfitCoins(profit.coins, groupFiat) }, getAssetIdentity)
  } catch {
    return { status: "unavailable", reason: "error" }
  }
}

export function useShareData(open: boolean, range: ShareRange, needReturns: boolean) {
  const [base, setBase] = useState<Base | null>(null)
  const [failed, setFailed] = useState(false)
  const [returns, setReturns] = useState<Partial<Record<ShareRange, ShareReturnData>>>({})
  const groupFiat = useGroupFiat()

  useEffect(() => {
    if (!open) return
    let active = true
    setBase(null)
    setFailed(false)
    setReturns({})
    loadShareBase(groupFiat).then((value) => { if (active) setBase(value) }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [open, groupFiat])

  useEffect(() => {
    if (!open || !base || !needReturns || returns[range]) return
    let active = true
    setReturns((current) => ({ ...current, [range]: { status: "loading" } }))
    void loadShareReturn(base.dates, range, groupFiat).then((value) => {
      if (active) setReturns((current) => ({ ...current, [range]: value }))
    })
    return () => {
      active = false
      setReturns((current) => current[range]?.status === "loading" ? { ...current, [range]: undefined } : current)
    }
  }, [open, base, range, needReturns])

  const input: ShareInput | null = base ? {
    holdings: base.holdings,
    totalValue: base.totalValue,
    partial: base.partial,
    asOf: base.asOf,
    returns: returns[range] ?? { status: "loading" },
  } : null
  return { input, failed }
}
