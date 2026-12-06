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
  for (const row of transactions) {
    if (assetType && row.assetType !== assetType) continue;
    if (!Number.isFinite(row.amount) || row.amount < 0 || !Number.isFinite(row.price) || row.price <= 0) continue;
    if (!amountDifferenceIsNoise(0, row.amount, row.price)) continue;
    const key = `${row.assetType}:${row.symbol}:${row.wallet}`;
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
