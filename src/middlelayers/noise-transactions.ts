import type { AssetType } from "./datafetch/types";
import { TRANSACTION_HANDLER } from "./entities/transactions";
import { amountDifferenceIsNoise } from "./refresh-amount-tolerance";
import type { TransactionModel } from "./types";

export type NoiseTransactionGroup = {
  symbol: string;
  wallet: string;
  assetType: AssetType;
  count: number;
  totalAmount: number;
  totalValueUSD: number;
  rows: TransactionModel[];
};

export async function findNoiseTransactions(symbol?: string, assetType?: AssetType): Promise<NoiseTransactionGroup[]> {
  const transactions = await TRANSACTION_HANDLER.listTransactions(symbol);
  const groups = new Map<string, NoiseTransactionGroup>();
  const holdings = new Map<string, number>();
  for (const row of [...transactions].sort((a, b) =>
    a.txnCreatedAt.localeCompare(b.txnCreatedAt) || a.id - b.id)) {
    if (assetType && row.assetType !== assetType) continue;
    const key = `${row.assetType}:${row.symbol}:${row.wallet}`;
    if (!Number.isFinite(row.amount) || row.amount < 0) continue;
    const before = holdings.get(key) ?? 0;
    const after = before + (row.txnType === "buy" || row.txnType === "deposit" ? row.amount : -row.amount);
    holdings.set(key, after);
    if (before <= 0 || after <= 0 || !amountDifferenceIsNoise(before, after, row.price)) continue;
    let group = groups.get(key);
    if (!group) {
      group = { symbol: row.symbol, wallet: row.wallet, assetType: row.assetType,
        count: 0, totalAmount: 0, totalValueUSD: 0, rows: [] };
      groups.set(key, group);
    }
    group.count++;
    group.totalAmount += row.amount;
    group.totalValueUSD += row.amount * row.price;
    group.rows.push(row);
  }
  return [...groups.values()].map((group) => ({
    ...group,
    rows: group.rows.sort((a, b) => b.txnCreatedAt.localeCompare(a.txnCreatedAt) || b.id - a.id),
  }));
}
