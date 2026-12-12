import { beforeEach, expect, it, vi } from "vitest";
import type { TransactionModel } from "./types";
import { TRANSACTION_HANDLER } from "./entities/transactions";
import { findNoiseTransactions } from "./noise-transactions";

vi.mock("./entities/transactions", () => ({
  TRANSACTION_HANDLER: { listTransactions: vi.fn() },
}));

const row = (id: number, symbol: string, wallet: string, amount: number, price: number,
  assetType: "crypto" | "stock" = "crypto"): TransactionModel => ({
  id, uuid: "snapshot", assetID: 1, assetType, symbol, wallet, amount, price, txnType: "sell",
  txnCreatedAt: `2026-12-0${id}T00:00:00.000Z`, createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
});

beforeEach(() => vi.mocked(TRANSACTION_HANDLER.listTransactions).mockReset());

it("reads stored transactions and groups only verified sub-cent amount noise by symbol and wallet", async () => {
  vi.mocked(TRANSACTION_HANDLER.listTransactions).mockResolvedValue([
    { ...row(0, "BTC", "Main (2)", 1, 60_000), txnType: "buy", txnCreatedAt: "2026-11-30T00:00:00.000Z" },
    { ...row(0, "BTC", "Elsewhere", 1, 60_000), txnType: "buy", txnCreatedAt: "2026-11-30T00:00:00.000Z" },
    row(1, "BTC", "Main (2)", 1e-13, 60_000),
    row(2, "BTC", "Main (2)", 2e-13, 60_000),
    row(3, "BTC", "Elsewhere", 1e-13, 60_000),
    row(4, "BTC", "Main (2)", 0.00001, 60_000),
    row(5, "BTC", "Main (2)", 1e-9, 20_000_000),
    row(6, "BTC", "Main (2)", 1e-13, 0),
    row(7, "AAPL", "Main (2)", 1e-13, 200, "stock"),
  ]);
  const groups = await findNoiseTransactions("BTC", "crypto");
  expect(groups).toEqual([
    expect.objectContaining({
      symbol: "BTC", wallet: "Main (2)", count: 2,
      totalValueUSD: 1.8e-8, rows: [expect.objectContaining({ id: 2 }), expect.objectContaining({ id: 1 })],
    }),
    expect.objectContaining({
      symbol: "BTC", wallet: "Elsewhere", count: 1, rows: [expect.objectContaining({ id: 3 })],
    }),
  ]);
  expect(groups[0].totalAmount).toBeCloseTo(3e-13, 20);
});

it("uses the prior holding for the value and 0.1% cap, without treating a new tiny holding as noise", async () => {
  vi.mocked(TRANSACTION_HANDLER.listTransactions).mockResolvedValue([
    row(4, "BTC", "Main", 0.00001, 60_000),
    row(2, "BTC", "Main", 1e-7, 60_000),
    { ...row(1, "BTC", "Main", 1, 60_000), txnType: "buy" },
    { ...row(3, "DOGE", "Other", 1e-7, 0.000001), txnType: "buy" },
  ]);
  const groups = await findNoiseTransactions();
  expect(groups).toHaveLength(1);
  expect(groups[0].rows.map((item) => item.id)).toEqual([2]);
});

it("lists only the legacy Main (2) screenshot rows at each row's own price", async () => {
  vi.mocked(TRANSACTION_HANDLER.listTransactions).mockResolvedValue([
    { ...row(0, "BTC", "Main (2)", 2.1e-7, 47_300), txnType: "buy", txnCreatedAt: "2026-12-09T00:00:00.000Z" },
    { ...row(1, "BTC", "Main (1)", 0.0008, 48_637.5), txnType: "buy" },
    { ...row(2, "BTC", "Main (2)", 2.5e-8, 47_300), txnCreatedAt: "2026-12-10T00:00:00.000Z" },
    { ...row(3, "BTC", "Main (1)", 0.0002, 43_750), txnCreatedAt: "2026-12-10T12:00:00.000Z" },
    { ...row(4, "BTC", "Main (2)", 2.5e-8, 48_900), txnCreatedAt: "2026-12-11T00:00:00.000Z" },
  ]);
  const groups = await findNoiseTransactions("BTC", "crypto");
  expect(groups).toHaveLength(1);
  expect(groups[0]).toMatchObject({ symbol: "BTC", wallet: "Main (2)", count: 2 });
  expect(groups[0].rows.map(({ id }) => id)).toEqual([4, 2]);
});
